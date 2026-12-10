"""Steady-state AC power flow solver with adaptive fallback stages, transformer support, and operational overrides."""

import copy
import math
import re
from typing import Dict, List, Optional

import networkx as nx
import numpy as np
import pandapower as pp

from config import CONDUCTOR_CATALOG, settings
from models.schemas import GeneratorOverrideElement, PowerFlowVariables

SQRT_3 = math.sqrt(3.0)
HYDRO_NAME_RE = re.compile(r"kainji|jebba|shiroro|zungeru|hydro", re.IGNORECASE)


def clean_float(val, fallback: float = 0.0) -> float:
    """Safely converts a numeric value to a finite Python float."""
    try:
        parsed = float(val)
        return fallback if (math.isnan(parsed) or math.isinf(parsed)) else parsed
    except (TypeError, ValueError):
        return fallback


def pd_isna(val) -> bool:
    """Checks whether a scalar value is None or NaN without importing pandas."""
    if val is None:
        return True
    try:
        return math.isnan(float(val))
    except (TypeError, ValueError):
        return False


def compute_trafo_id_offset(net: pp.pandapowerNet) -> int:
    """
    Returns an integer offset for transformer API IDs when `net.trafo.index` overlaps
    `net.line.index` (e.g., imported pandapower JSON cases). MATPOWER cases parsed by
    `parser.py` already assign disjoint sequential branch indices, giving offset 0.
    """
    if not hasattr(net, "trafo") or len(net.trafo) == 0:
        return 0
    if not hasattr(net, "line") or len(net.line) == 0:
        return 0
    line_ids = set(int(i) for i in net.line.index)
    trafo_ids = set(int(i) for i in net.trafo.index)
    if line_ids.isdisjoint(trafo_ids):
        return 0
    return int(max(line_ids)) + 1000


def compute_impedance_id_offset(net: pp.pandapowerNet) -> int:
    """
    Returns a deterministic integer offset for `net.impedance` branch API IDs
    (used by pandapower MATPOWER imports for inter-voltage transformers) so they
    never collide with `net.line` or `net.trafo` API IDs.
    """
    if not hasattr(net, "impedance") or len(net.impedance) == 0:
        return 0
    occupied = set()
    if hasattr(net, "line") and len(net.line) > 0:
        occupied.update(int(i) for i in net.line.index)
    if hasattr(net, "trafo") and len(net.trafo) > 0:
        trafo_offset = compute_trafo_id_offset(net)
        occupied.update(int(i) + trafo_offset for i in net.trafo.index)
    imp_ids = set(int(i) for i in net.impedance.index)
    if occupied.isdisjoint(imp_ids):
        return 0
    return int(max(occupied)) + 1000


def _compute_generator_override_mw(ovr: GeneratorOverrideElement, current_p_mw: float) -> float:
    """Evaluates generator active power dispatch (MW) from prime-mover physics or direct setpoint."""
    pm = (ovr.primeMover or "").strip()
    if pm == "Hydro" and ovr.waterIntakeM3s is not None and ovr.netHeadM is not None:
        eff = (ovr.turbineEfficiency if ovr.turbineEfficiency is not None else 90.0) / 100.0
        return round(max(0.0, (eff * 9.81 * ovr.netHeadM * ovr.waterIntakeM3s) / 1000.0), 2)

    if pm == "Thermal (Gas)" and ovr.gasPressureBar is not None:
        base_cap = ovr.ratedMw if ovr.ratedMw is not None else max(100.0, abs(current_p_mw) * 1.25)
        pressure_ratio = min(1.15, max(0.0, ovr.gasPressureBar / 45.0))
        temp_derate = (
            max(0.75, 1.0 - (ovr.ambientTempC - 30.0) * 0.004)
            if (ovr.ambientTempC is not None and ovr.ambientTempC > 30.0)
            else 1.0
        )
        return round(max(0.0, base_cap * 0.85 * pressure_ratio * temp_derate), 2)

    if pm == "Solar / Distributed" and ovr.irradianceWm2 is not None:
        base_cap = ovr.ratedMw if ovr.ratedMw is not None else max(50.0, abs(current_p_mw))
        irr_factor = max(0.0, ovr.irradianceWm2 / 1000.0)
        cloud_pct = min(95.0, max(0.0, ovr.cloudCoverPct if ovr.cloudCoverPct is not None else 0.0))
        return round(max(0.0, base_cap * irr_factor * (1.0 - cloud_pct / 100.0)), 2)

    if ovr.activeMw is not None:
        return round(max(0.0, ovr.activeMw), 2)
    return round(max(0.0, abs(current_p_mw)), 2)


def solve_power_flow(
    base_net: Optional[pp.pandapowerNet],
    model_name: str = "Active Model",
    pf_variables: Optional[PowerFlowVariables] = None,
    tripped_lines: Optional[List[int]] = None,
) -> dict:
    """
    Solves steady-state AC power flow on a deep copy of `base_net`.

    Applies regional planning additions (new buses, tie lines, generators), global
    operational setpoints (demand scaling, power factor, slack voltage, switched shunt
    MVAR, thermal derating), per-element overrides (bus, branch, generator prime-mover,
    and load overrides), wide-area disruption scenarios, and N-1 branch outages before
    executing a multi-stage numerical AC solver with DC fallback.
    """
    if base_net is None or len(base_net.bus) == 0:
        return {
            "converged": False,
            "model_name": "No Active Model",
            "frequency": settings.F_NOMINAL_HZ,
            "total_gen_mw": 0.0,
            "total_load_mw": 0.0,
            "total_losses_mw": 0.0,
            "buses": [],
            "lines": [],
            "message": "No active grid model in memory. Select or upload a model.",
        }

    # Capture baseline connectivity before N-1 trips/bus outages so we distinguish
    # pre-existing regional sub-transmission islands from newly isolated blackouts.
    base_graph = nx.Graph()
    for b_id, b_row in base_net.bus.iterrows():
        if bool(b_row.get("in_service", True)):
            base_graph.add_node(int(b_id))
    if hasattr(base_net, "line") and len(base_net.line) > 0:
        for _, l_row in base_net.line.iterrows():
            if bool(l_row.get("in_service", True)):
                u, v = int(l_row["from_bus"]), int(l_row["to_bus"])
                if u in base_graph and v in base_graph:
                    base_graph.add_edge(u, v)
    if hasattr(base_net, "trafo") and len(base_net.trafo) > 0:
        for _, t_row in base_net.trafo.iterrows():
            if bool(t_row.get("in_service", True)):
                u, v = int(t_row["hv_bus"]), int(t_row["lv_bus"])
                if u in base_graph and v in base_graph:
                    base_graph.add_edge(u, v)
    if hasattr(base_net, "impedance") and len(base_net.impedance) > 0:
        for _, imp_row in base_net.impedance.iterrows():
            if bool(imp_row.get("in_service", True)):
                u, v = int(imp_row["from_bus"]), int(imp_row["to_bus"])
                if u in base_graph and v in base_graph:
                    base_graph.add_edge(u, v)

    base_ext_buses = (
        set(int(b) for b in base_net.ext_grid["bus"].tolist())
        if hasattr(base_net, "ext_grid") and len(base_net.ext_grid) > 0
        else set()
    )
    base_gen_buses = (
        set(
            int(g["bus"])
            for _, g in base_net.gen.iterrows()
            if bool(g.get("in_service", True))
        )
        if hasattr(base_net, "gen") and len(base_net.gen) > 0
        else set()
    )
    base_load_buses = (
        set(int(b) for b in base_net.load["bus"].tolist())
        if hasattr(base_net, "load") and len(base_net.load) > 0
        else set()
    )
    # Designate one canonical regional infeed anchor per pre-existing slackless island
    # so post-contingency radial splits still black out downstream buses accurately.
    base_infeed_buses: set[int] = set()
    for comp in nx.connected_components(base_graph):
        if comp & base_ext_buses or comp & base_gen_buses:
            continue
        if len(comp) >= 2:
            hub_bus = max(comp, key=lambda b: (base_graph.degree(b), -b))
            base_infeed_buses.add(int(hub_bus))
        elif len(comp) == 1:
            single_b = next(iter(comp))
            if single_b in base_load_buses:
                base_infeed_buses.add(int(single_b))

    net = copy.deepcopy(base_net)
    vars_deck = pf_variables or PowerFlowVariables()
    outages = set(tripped_lines or [])
    trafo_offset = compute_trafo_id_offset(net)
    imp_offset = compute_impedance_id_offset(net)

    # 1. Apply regional planning additions with deterministic bus IDs
    next_bus_id = int(net.bus.index.max()) + 1 if len(net.bus) > 0 else 1
    for nb in vars_deck.newBuses:
        assigned_id = next_bus_id
        next_bus_id += 1
        pp.create_bus(net, vn_kv=nb.vn_kv, name=nb.name, zone=nb.zone, index=assigned_id)
        if nb.p_mw > 0:
            pp.create_load(
                net,
                bus=assigned_id,
                p_mw=nb.p_mw,
                q_mvar=nb.q_mvar,
                name=f"{nb.name} Load",
            )

    existing_branch_ids = set(int(i) for i in net.line.index)
    if hasattr(net, "trafo") and len(net.trafo) > 0:
        existing_branch_ids.update(int(i) + trafo_offset for i in net.trafo.index)
    if hasattr(net, "impedance") and len(net.impedance) > 0:
        existing_branch_ids.update(int(i) + imp_offset for i in net.impedance.index)
    next_line_id = (max(existing_branch_ids) + 1) if existing_branch_ids else 1

    for nl in vars_deck.newLines:
        if nl.from_bus in net.bus.index and nl.to_bus in net.bus.index and nl.from_bus != nl.to_bus:
            spec = CONDUCTOR_CATALOG.get(nl.conductor_type, CONDUCTOR_CATALOG["Bison 330kV"])
            pp.create_line_from_parameters(
                net,
                from_bus=nl.from_bus,
                to_bus=nl.to_bus,
                length_km=max(1.0, nl.length_km),
                r_ohm_per_km=spec.r_ohm_per_km,
                x_ohm_per_km=spec.x_ohm_per_km,
                c_nf_per_km=spec.c_nf_per_km,
                max_i_ka=spec.max_i_ka,
                name=nl.name,
                index=next_line_id,
            )
            next_line_id += 1

    for ng in vars_deck.newGenerators:
        if ng.bus in net.bus.index:
            pp.create_gen(
                net,
                bus=ng.bus,
                p_mw=ng.p_mw,
                vm_pu=ng.vm_pu,
                max_p_mw=max(ng.p_max_mw, ng.p_mw),
                min_p_mw=0.0,
                name=ng.name,
            )

    # 2. Apply N-1 line, transformer, and impedance-branch breaker outages
    for branch_id in outages:
        if branch_id in net.line.index:
            net.line.at[branch_id, "in_service"] = False
            continue
        if hasattr(net, "trafo") and len(net.trafo) > 0:
            raw_tid = branch_id - trafo_offset
            if raw_tid in net.trafo.index:
                net.trafo.at[raw_tid, "in_service"] = False
                continue
        if hasattr(net, "impedance") and len(net.impedance) > 0:
            raw_iid = branch_id - imp_offset
            if raw_iid in net.impedance.index:
                net.impedance.at[raw_iid, "in_service"] = False

    # 3. Guarantee a valid slack reference bus
    if len(net.ext_grid) == 0:
        if len(net.gen) > 0:
            slack_gen_idx = net.gen["p_mw"].idxmax()
            slack_bus = int(net.gen.at[slack_gen_idx, "bus"])
            pp.create_ext_grid(net, bus=slack_bus, vm_pu=vars_deck.slackVoltagePu, name="Slack Reference")
            net.gen.drop(slack_gen_idx, inplace=True)
        else:
            pp.create_ext_grid(
                net, bus=int(net.bus.index[0]), vm_pu=vars_deck.slackVoltagePu, name="Reference Grid"
            )
    else:
        net.ext_grid["vm_pu"] = vars_deck.slackVoltagePu

    # 4. Apply global load scaling, power factor, generation scaling, thermal derating, and shunts
    load_scale = max(0.2, min(3.0, vars_deck.loadMultiplier))
    pf = max(0.70, min(1.0, vars_deck.targetPowerFactor))
    tan_phi = math.tan(math.acos(pf))

    if len(net.load) > 0:
        net.load["p_mw"] = net.load["p_mw"] * load_scale
        # Preserve native measured reactive power when targetPowerFactor is at its default (0.90)
        # so multi-voltage models with measured Q are not pushed past voltage collapse.
        use_native_q = (
            abs(vars_deck.targetPowerFactor - 0.90) < 1e-6
            and "q_mvar" in net.load
            and net.load["q_mvar"].notna().any()
            and float(net.load["q_mvar"].fillna(0.0).abs().sum()) > 1e-3
        )
        if use_native_q:
            net.load["q_mvar"] = net.load["q_mvar"].fillna(net.load["p_mw"] * tan_phi) * load_scale
        else:
            net.load["q_mvar"] = net.load["p_mw"] * tan_phi

    if len(net.gen) > 0:
        net.gen["p_mw"] = net.gen["p_mw"] * load_scale
        if "max_p_mw" in net.gen:
            net.gen["max_p_mw"] = np.maximum(net.gen["max_p_mw"].fillna(0.0), net.gen["p_mw"]) * 1.25
        voltage_shift = vars_deck.slackVoltagePu - 1.05
        if "vm_pu" in net.gen:
            net.gen["vm_pu"] = np.clip(net.gen["vm_pu"] + voltage_shift, 0.95, 1.12)

    if hasattr(net, "sgen") and len(net.sgen) > 0:
        net.sgen["p_mw"] = net.sgen["p_mw"] * load_scale
        if "q_mvar" in net.sgen:
            net.sgen["q_mvar"] = net.sgen["q_mvar"] * load_scale

    derating = max(0.5, min(1.5, vars_deck.thermalDeratingFactor))
    if derating != 1.0:
        if len(net.line) > 0:
            net.line["max_i_ka"] = net.line["max_i_ka"] * derating
        if hasattr(net, "trafo") and len(net.trafo) > 0:
            net.trafo["sn_mva"] = net.trafo["sn_mva"] * derating
        if hasattr(net, "impedance") and len(net.impedance) > 0:
            net.impedance["sn_mva"] = net.impedance["sn_mva"] * derating

    if vars_deck.shuntMvarCompensation != 0.0:
        if len(net.load) > 0:
            target_buses = net.load.sort_values(by="p_mw", ascending=False)["bus"].head(4).values
            q_split = -vars_deck.shuntMvarCompensation / len(target_buses)
            for b_id in target_buses:
                pp.create_shunt(net, bus=int(b_id), q_mvar=q_split, p_mw=0.0)
        else:
            pp.create_shunt(net, bus=int(net.bus.index[0]), q_mvar=-vars_deck.shuntMvarCompensation, p_mw=0.0)

    # 5. Apply per-element overrides (buses, branches, generators, loads) and track net power imbalance
    net_power_delta_mw = 0.0
    disabled_buses = set(vars_deck.disabledBuses or [])
    disabled_gens = set(vars_deck.disabledGenerators or [])
    disabled_loads = set(vars_deck.disabledLoads or [])

    # 5a. Bus metadata, voltage setpoints, local shunt banks, and bus isolation
    for b_id, b_ovr in (vars_deck.busOverrides or {}).items():
        if b_id not in net.bus.index:
            continue
        if b_ovr.name:
            net.bus.at[b_id, "name"] = b_ovr.name
        if b_ovr.vn_kv is not None:
            net.bus.at[b_id, "vn_kv"] = b_ovr.vn_kv
        if b_ovr.zone:
            net.bus.at[b_id, "zone"] = b_ovr.zone
        if b_ovr.in_service is False:
            disabled_buses.add(b_id)
        if b_ovr.v_pu_setpoint is not None:
            if len(net.ext_grid) > 0:
                net.ext_grid.loc[net.ext_grid["bus"] == b_id, "vm_pu"] = b_ovr.v_pu_setpoint
            if len(net.gen) > 0:
                net.gen.loc[net.gen["bus"] == b_id, "vm_pu"] = b_ovr.v_pu_setpoint
        if b_ovr.shunt_mvar is not None and abs(b_ovr.shunt_mvar) > 1e-4:
            # Positive capacitor bank MVAR injects reactive power -> negative pandapower q_mvar
            pp.create_shunt(net, bus=int(b_id), q_mvar=-b_ovr.shunt_mvar, p_mw=0.0, name=f"Shunt Override #{b_id}")

    for b_id in disabled_buses:
        if b_id in net.bus.index:
            net.bus.at[b_id, "in_service"] = False
            if len(net.line) > 0:
                incident = (net.line["from_bus"] == b_id) | (net.line["to_bus"] == b_id)
                net.line.loc[incident, "in_service"] = False
            if hasattr(net, "trafo") and len(net.trafo) > 0:
                incident_tr = (net.trafo["hv_bus"] == b_id) | (net.trafo["lv_bus"] == b_id)
                net.trafo.loc[incident_tr, "in_service"] = False
            if hasattr(net, "impedance") and len(net.impedance) > 0:
                incident_imp = (net.impedance["from_bus"] == b_id) | (net.impedance["to_bus"] == b_id)
                net.impedance.loc[incident_imp, "in_service"] = False

    # 5b. Line, transformer, and impedance-branch physical / rating overrides
    for l_id, l_ovr in (vars_deck.lineOverrides or {}).items():
        if l_id in net.line.index:
            if l_ovr.name:
                net.line.at[l_id, "name"] = l_ovr.name
            if l_ovr.length_km is not None:
                net.line.at[l_id, "length_km"] = l_ovr.length_km
            if l_ovr.r_ohm_per_km is not None:
                net.line.at[l_id, "r_ohm_per_km"] = l_ovr.r_ohm_per_km
            if l_ovr.x_ohm_per_km is not None:
                net.line.at[l_id, "x_ohm_per_km"] = l_ovr.x_ohm_per_km
            if l_ovr.thermal_rating_mw is not None:
                f_bus = int(net.line.at[l_id, "from_bus"])
                vn_kv = clean_float(net.bus.at[f_bus, "vn_kv"], 330.0) if f_bus in net.bus.index else 330.0
                net.line.at[l_id, "max_i_ka"] = max(0.05, l_ovr.thermal_rating_mw / (SQRT_3 * vn_kv))
            if l_ovr.in_service is False:
                net.line.at[l_id, "in_service"] = False
            continue
        if hasattr(net, "trafo") and len(net.trafo) > 0:
            raw_tid = l_id - trafo_offset
            if raw_tid in net.trafo.index:
                if l_ovr.name:
                    net.trafo.at[raw_tid, "name"] = l_ovr.name
                if l_ovr.thermal_rating_mw is not None:
                    net.trafo.at[raw_tid, "sn_mva"] = max(10.0, l_ovr.thermal_rating_mw)
                if l_ovr.in_service is False:
                    net.trafo.at[raw_tid, "in_service"] = False
                continue
        if hasattr(net, "impedance") and len(net.impedance) > 0:
            raw_iid = l_id - imp_offset
            if raw_iid in net.impedance.index:
                if l_ovr.name:
                    net.impedance.at[raw_iid, "name"] = l_ovr.name
                if l_ovr.thermal_rating_mw is not None:
                    net.impedance.at[raw_iid, "sn_mva"] = max(10.0, l_ovr.thermal_rating_mw)
                if l_ovr.in_service is False:
                    net.impedance.at[raw_iid, "in_service"] = False

    # 5c. Generator dispatch, prime-mover physics, voltage setpoint, and service state overrides
    for b_id, g_ovr in (vars_deck.generatorOverrides or {}).items():
        if b_id not in net.bus.index:
            continue
        if g_ovr.name:
            net.bus.at[b_id, "name"] = g_ovr.name

        if g_ovr.inService is False:
            disabled_gens.add(b_id)
            continue

        gen_rows = net.gen.index[net.gen["bus"] == b_id].tolist() if len(net.gen) > 0 else []
        ext_rows = net.ext_grid.index[net.ext_grid["bus"] == b_id].tolist() if len(net.ext_grid) > 0 else []

        if gen_rows:
            prev_p = float(net.gen.loc[gen_rows, "p_mw"].sum())
            target_p = _compute_generator_override_mw(g_ovr, prev_p)
            net_power_delta_mw += target_p - prev_p
            per_unit_p = target_p / len(gen_rows)
            net.gen.loc[gen_rows, "p_mw"] = per_unit_p
            if g_ovr.vmPu is not None:
                net.gen.loc[gen_rows, "vm_pu"] = g_ovr.vmPu
            if g_ovr.ratedMw is not None and "max_p_mw" in net.gen:
                net.gen.loc[gen_rows, "max_p_mw"] = max(g_ovr.ratedMw / len(gen_rows), per_unit_p)
        elif ext_rows:
            if g_ovr.vmPu is not None:
                net.ext_grid.loc[ext_rows, "vm_pu"] = g_ovr.vmPu
            if g_ovr.ratedMw is not None and "max_p_mw" in net.ext_grid:
                net.ext_grid.loc[ext_rows, "max_p_mw"] = g_ovr.ratedMw
        else:
            target_p = _compute_generator_override_mw(g_ovr, 100.0)
            net_power_delta_mw += target_p
            pp.create_gen(
                net,
                bus=int(b_id),
                p_mw=target_p,
                vm_pu=g_ovr.vmPu if g_ovr.vmPu is not None else 1.03,
                max_p_mw=max(g_ovr.ratedMw or target_p * 1.25, target_p, 50.0),
                min_p_mw=0.0,
                name=g_ovr.name or str(net.bus.at[b_id, "name"]),
            )

    for b_id in disabled_gens:
        if len(net.gen) > 0:
            mask = (net.gen["bus"] == b_id) & (net.gen["in_service"].astype(bool))
            if mask.any():
                net_power_delta_mw -= float(net.gen.loc[mask, "p_mw"].sum())
                net.gen.loc[mask, "in_service"] = False

    # 5d. Load demand and service state overrides
    protected_load_buses = set()
    for b_id, ld_ovr in (vars_deck.loadOverrides or {}).items():
        if b_id not in net.bus.index:
            continue
        if ld_ovr.uflsProtected:
            protected_load_buses.add(b_id)
        if ld_ovr.name:
            net.bus.at[b_id, "name"] = ld_ovr.name
        if ld_ovr.inService is False:
            disabled_loads.add(b_id)
            continue

        load_rows = net.load.index[net.load["bus"] == b_id].tolist() if len(net.load) > 0 else []
        if load_rows:
            prev_p = float(net.load.loc[load_rows, "p_mw"].sum())
            if ld_ovr.pMw is not None:
                net_power_delta_mw -= ld_ovr.pMw - prev_p
                net.load.loc[load_rows, "p_mw"] = ld_ovr.pMw / len(load_rows)
                if ld_ovr.qMvar is None:
                    eff_pf = ld_ovr.powerFactor if ld_ovr.powerFactor is not None else pf
                    eff_tan = math.tan(math.acos(max(0.5, min(1.0, eff_pf))))
                    net.load.loc[load_rows, "q_mvar"] = (ld_ovr.pMw / len(load_rows)) * eff_tan
            if ld_ovr.qMvar is not None:
                net.load.loc[load_rows, "q_mvar"] = ld_ovr.qMvar / len(load_rows)
        elif ld_ovr.pMw is not None and ld_ovr.pMw > 0:
            net_power_delta_mw -= ld_ovr.pMw
            q_val = ld_ovr.qMvar if ld_ovr.qMvar is not None else ld_ovr.pMw * tan_phi
            pp.create_load(
                net,
                bus=int(b_id),
                p_mw=ld_ovr.pMw,
                q_mvar=q_val,
                name=f"Load Override #{b_id}",
            )

    for b_id in disabled_loads:
        if len(net.load) > 0:
            mask = (net.load["bus"] == b_id) & (net.load["in_service"].astype(bool))
            if mask.any():
                net_power_delta_mw += float(net.load.loc[mask, "p_mw"].sum())
                net.load.loc[mask, "in_service"] = False

    # 5e. Wide-area disruption scenarios applied directly to network physics before AC solve
    scenario = vars_deck.wideAreaScenario
    if scenario and scenario.activeEvent and scenario.activeEvent != "NONE":
        sev = max(0.0, min(100.0, scenario.severityPercent)) / 100.0
        event = scenario.activeEvent

        if event == "GAS_PIPELINE_RUPTURE" and len(net.gen) > 0:
            for g_idx, g_row in net.gen.iterrows():
                if not bool(g_row.get("in_service", True)):
                    continue
                b_id = int(g_row["bus"])
                b_name = str(net.bus.at[b_id, "name"]) if b_id in net.bus.index else str(g_row.get("name", ""))
                if not HYDRO_NAME_RE.search(b_name):
                    old_p = clean_float(g_row["p_mw"], 0.0)
                    loss_p = old_p * sev * 0.65
                    net.gen.at[g_idx, "p_mw"] = max(0.0, old_p - loss_p)
                    net_power_delta_mw -= loss_p
                    if "vm_pu" in net.gen:
                        net.gen.at[g_idx, "vm_pu"] = max(0.92, clean_float(g_row["vm_pu"], 1.02) - sev * 0.025)

        elif event == "HYDRO_FLOOD_SURGE" and len(net.gen) > 0:
            for g_idx, g_row in net.gen.iterrows():
                if not bool(g_row.get("in_service", True)):
                    continue
                b_id = int(g_row["bus"])
                b_name = str(net.bus.at[b_id, "name"]) if b_id in net.bus.index else str(g_row.get("name", ""))
                if HYDRO_NAME_RE.search(b_name):
                    old_p = clean_float(g_row["p_mw"], 0.0)
                    loss_p = old_p * sev * 0.40
                    net.gen.at[g_idx, "p_mw"] = max(0.0, old_p - loss_p)
                    net_power_delta_mw -= loss_p

        elif event == "CYBER_SCADA_ATTACK":
            v_drop = sev * 0.045
            if len(net.ext_grid) > 0:
                net.ext_grid["vm_pu"] = np.clip(net.ext_grid["vm_pu"] - v_drop, 0.90, 1.08)
            if len(net.gen) > 0 and "vm_pu" in net.gen:
                net.gen["vm_pu"] = np.clip(net.gen["vm_pu"] - v_drop, 0.90, 1.08)

        elif event == "DISTRIBUTED_CLOUD_TRANSIENT" and len(net.load) > 0:
            # Behind-the-meter PV drop raises net bulk substation demand
            active_mask = net.load["in_service"].astype(bool)
            added_p = float(net.load.loc[active_mask, "p_mw"].sum()) * (sev * 0.15)
            net.load.loc[active_mask, "p_mw"] = net.load.loc[active_mask, "p_mw"] * (1.0 + sev * 0.15)
            net.load.loc[active_mask, "q_mvar"] = net.load.loc[active_mask, "p_mw"] * tan_phi
            net_power_delta_mw -= added_p

        if scenario.autoRecoveryEnabled:
            # Automated AVR boost and emergency non-critical load relief on severe deficits
            if len(net.ext_grid) > 0:
                net.ext_grid["vm_pu"] = np.clip(net.ext_grid["vm_pu"] + 0.015, 0.95, 1.06)
            if len(net.gen) > 0 and "vm_pu" in net.gen:
                net.gen["vm_pu"] = np.clip(net.gen["vm_pu"] + 0.015, 0.95, 1.06)
            if net_power_delta_mw < -200.0 and len(net.load) > 0:
                shed_factor = min(0.15, sev * 0.12)
                sheddable = net.load["in_service"].astype(bool) & (~net.load["bus"].isin(protected_load_buses))
                if sheddable.any():
                    shed_mw = float(net.load.loc[sheddable, "p_mw"].sum()) * shed_factor
                    net.load.loc[sheddable, "p_mw"] = net.load.loc[sheddable, "p_mw"] * (1.0 - shed_factor)
                    net.load.loc[sheddable, "q_mvar"] = net.load.loc[sheddable, "q_mvar"] * (1.0 - shed_factor)
                    net_power_delta_mw += shed_mw

    # Record authentic generator buses before adding any virtual regional slack infeeds
    gen_bus_set = set(net.gen["bus"].tolist()) if len(net.gen) > 0 else set()
    if len(net.ext_grid) > 0:
        gen_bus_set.update(net.ext_grid["bus"].tolist())
    if hasattr(net, "sgen") and len(net.sgen) > 0:
        gen_bus_set.update(net.sgen["bus"].tolist())
    load_bus_set = set(net.load["bus"].tolist()) if len(net.load) > 0 else set()

    # 6. Resolve connected components via NetworkX to prevent singular Jacobians on
    #    multi-island 132/330 kV models and post-contingency split topologies.
    active_graph = nx.Graph()
    for b_id, b_row in net.bus.iterrows():
        if bool(b_row.get("in_service", True)):
            active_graph.add_node(int(b_id))
    if hasattr(net, "line") and len(net.line) > 0:
        for _, l_row in net.line.iterrows():
            if bool(l_row.get("in_service", True)):
                u, v = int(l_row["from_bus"]), int(l_row["to_bus"])
                if u in active_graph and v in active_graph:
                    active_graph.add_edge(u, v)
    if hasattr(net, "trafo") and len(net.trafo) > 0:
        for _, t_row in net.trafo.iterrows():
            if bool(t_row.get("in_service", True)):
                u, v = int(t_row["hv_bus"]), int(t_row["lv_bus"])
                if u in active_graph and v in active_graph:
                    active_graph.add_edge(u, v)
    if hasattr(net, "impedance") and len(net.impedance) > 0:
        for _, imp_row in net.impedance.iterrows():
            if bool(imp_row.get("in_service", True)):
                u, v = int(imp_row["from_bus"]), int(imp_row["to_bus"])
                if u in active_graph and v in active_graph:
                    active_graph.add_edge(u, v)

    online_ext_buses = (
        set(
            int(b)
            for b in net.ext_grid["bus"].tolist()
            if b in active_graph
        )
        if len(net.ext_grid) > 0
        else set()
    )
    online_gens_df = (
        net.gen[net.gen["in_service"].astype(bool)] if len(net.gen) > 0 else net.gen
    )
    infeed_v_pu = min(1.03, max(0.98, vars_deck.slackVoltagePu - 0.02))

    for comp in nx.connected_components(active_graph):
        if comp & online_ext_buses:
            continue

        comp_gens = (
            online_gens_df[online_gens_df["bus"].isin(comp)]
            if len(online_gens_df) > 0
            else online_gens_df
        )
        comp_infeeds = comp & base_infeed_buses

        if len(comp_gens) > 0:
            # Promote the largest online generator in this island to its local slack reference
            slack_gen_idx = comp_gens["p_mw"].idxmax()
            s_bus = int(net.gen.at[slack_gen_idx, "bus"])
            s_vm = clean_float(net.gen.at[slack_gen_idx, "vm_pu"], infeed_v_pu) if "vm_pu" in net.gen else infeed_v_pu
            pp.create_ext_grid(net, bus=s_bus, vm_pu=s_vm, name="Island Slack")
            net.gen.drop(slack_gen_idx, inplace=True)
            online_gens_df = net.gen[net.gen["in_service"].astype(bool)] if len(net.gen) > 0 else net.gen
            online_ext_buses.add(s_bus)
        elif comp_infeeds:
            # Pre-existing disconnected regional pocket anchored at its canonical hub bus
            ref_bus = min(comp_infeeds)
            ref_v = infeed_v_pu if len(comp) >= 2 else 1.0
            pp.create_ext_grid(net, bus=int(ref_bus), vm_pu=ref_v, name="Regional Infeed")
            online_ext_buses.add(int(ref_bus))
        else:
            # Post-contingency blackout island separated from slack and infeed with zero generation
            net.bus.loc[list(comp), "in_service"] = False

    # Pre-aggregate per-bus loads and generators once (O(N)) for DC fallback
    active_loads = net.load[net.load["in_service"].astype(bool)] if len(net.load) > 0 else net.load
    active_gens = net.gen[net.gen["in_service"].astype(bool)] if len(net.gen) > 0 else net.gen
    load_p_by_bus: Dict[int, float] = (
        active_loads.groupby("bus")["p_mw"].sum().to_dict() if len(active_loads) > 0 else {}
    )
    gen_p_by_bus: Dict[int, float] = (
        active_gens.groupby("bus")["p_mw"].sum().to_dict() if len(active_gens) > 0 else {}
    )

    # 7. Multi-stage AC solver with DC linearized approximation fallback
    converged = False
    used_dc_fallback = False
    solver_notice: Optional[str] = None

    solver_stages = [
        ("nr", {"init": "flat", "max_iteration": 50, "tolerance_mva": 1e-3, "enforce_q_limits": False}, None),
        ("nr", {"init": "dc", "max_iteration": 60, "tolerance_mva": 1e-3, "enforce_q_limits": False}, None),
        ("nr", {"init": "auto", "max_iteration": 60, "tolerance_mva": 1e-3, "enforce_q_limits": False}, None),
        (
            "nr",
            {
                "init": "flat",
                "max_iteration": 80,
                "tolerance_mva": 1e-3,
                "enforce_q_limits": False,
                "iwamoto_multiplier": True,
            },
            "Solved via Iwamoto damped AC power flow.",
        ),
        ("fdpb", {"max_iteration": 80, "tolerance_mva": 1e-3}, "Solved via fast-decoupled AC power flow."),
    ]

    for algo, kwargs, notice in solver_stages:
        try:
            pp.runpp(net, algorithm=algo, numba=False, **kwargs)
            if bool(net.converged):
                converged = True
                solver_notice = notice
                break
        except Exception:
            continue

    if not converged:
        try:
            pp.rundcpp(net, numba=False)
            converged = True
            used_dc_fallback = True
            solver_notice = "AC power flow did not converge; showing DC linearized approximation."

            slack_v = vars_deck.slackVoltagePu
            shunt_boost = (vars_deck.shuntMvarCompensation / 1000.0) * 0.08
            has_res_bus = hasattr(net, "res_bus")

            for idx in net.bus.index:
                b_load_p = float(load_p_by_bus.get(idx, 0.0))
                b_load_q = b_load_p * tan_phi
                b_gen_p = float(gen_p_by_bus.get(idx, 0.0))
                if idx in gen_bus_set:
                    calc_v = slack_v
                    calc_q = b_gen_p * 0.35 - b_load_q
                else:
                    ang = (
                        abs(clean_float(net.res_bus.at[idx, "va_degree"], 2.0))
                        if (has_res_bus and idx in net.res_bus.index)
                        else 2.0
                    )
                    v_drop = (b_load_p * 0.00028 + b_load_q * 0.00042) + (ang * 0.0075) * (load_scale ** 0.85)
                    calc_v = max(0.81, slack_v - v_drop + shunt_boost)
                    calc_q = b_load_q

                net.res_bus.at[idx, "vm_pu"] = round(calc_v, 3)
                net.res_bus.at[idx, "q_mvar"] = round(calc_q, 1)
        except Exception as exc:
            converged = False
            solver_notice = f"Power flow calculation failed: {exc}"

    # 8. Extract bus telemetry
    has_res_bus = hasattr(net, "res_bus")
    buses_out = []
    for idx in net.bus.index:
        row = net.bus.loc[idx]
        bus_in_service = bool(row.get("in_service", True))
        v_pu, va_deg, p_mw, q_mvar = 1.0, 0.0, 0.0, 0.0

        if has_res_bus and idx in net.res_bus.index:
            v_pu = clean_float(net.res_bus.at[idx, "vm_pu"], 1.0)
            va_deg = clean_float(net.res_bus.at[idx, "va_degree"], 0.0)
            p_mw = clean_float(net.res_bus.at[idx, "p_mw"], 0.0)
            raw_q = net.res_bus.at[idx, "q_mvar"]
            if pd_isna(raw_q):
                q_mvar = float(load_p_by_bus.get(idx, 0.0)) * tan_phi
            else:
                q_mvar = clean_float(raw_q, 0.0)

        if not bus_in_service:
            v_pu = 0.0
            p_mw = 0.0
            q_mvar = 0.0

        zone_val = row.get("zone")
        zone_str = str(zone_val) if zone_val is not None and str(zone_val) != "nan" else "Transmission"

        buses_out.append({
            "id": int(idx),
            "name": str(row.get("name", f"Bus #{idx}")),
            "zone": zone_str,
            "vn_kv": clean_float(row.get("vn_kv"), 330.0),
            "v_pu": round(v_pu, 3),
            "va_deg": round(va_deg, 2),
            "p_mw": round(p_mw, 1),
            "q_mvar": round(q_mvar, 1),
            "is_gen": idx in gen_bus_set,
            "is_load": idx in load_bus_set,
            "in_service": bus_in_service,
        })

    # 9. Extract transmission line and transformer telemetry in a unified branch list
    has_res_line = hasattr(net, "res_line")
    lines_out = []
    for idx in net.line.index:
        l_row = net.line.loc[idx]
        in_srv = bool(l_row.get("in_service", True))
        flow_mw, loading, losses = 0.0, 0.0, 0.0

        if in_srv and has_res_line and idx in net.res_line.index:
            flow_mw = clean_float(net.res_line.at[idx, "p_from_mw"], 0.0)
            loading = clean_float(net.res_line.at[idx, "loading_percent"], 0.0)
            losses = clean_float(net.res_line.at[idx, "pl_mw"], 0.0)

        lines_out.append({
            "id": int(idx),
            "name": str(l_row.get("name", f"Line #{idx}")),
            "from_bus": int(l_row["from_bus"]),
            "to_bus": int(l_row["to_bus"]),
            "length_km": round(clean_float(l_row.get("length_km"), 1.0), 2),
            "r_ohm_per_km": round(clean_float(l_row.get("r_ohm_per_km"), 0.035), 4),
            "x_ohm_per_km": round(clean_float(l_row.get("x_ohm_per_km"), 0.32), 4),
            "max_i_ka": round(clean_float(l_row.get("max_i_ka"), 1.0), 3),
            "in_service": in_srv,
            "is_transformer": False,
            "loading_percent": round(loading, 1),
            "flow_mw": round(flow_mw, 1),
            "p_mw": round(flow_mw, 1),
            "losses_mw": round(losses, 2),
        })

    has_res_trafo = hasattr(net, "res_trafo")
    if hasattr(net, "trafo") and len(net.trafo) > 0:
        for t_idx in net.trafo.index:
            t_row = net.trafo.loc[t_idx]
            in_srv = bool(t_row.get("in_service", True))
            flow_mw, loading, losses = 0.0, 0.0, 0.0

            if in_srv and has_res_trafo and t_idx in net.res_trafo.index:
                flow_mw = clean_float(net.res_trafo.at[t_idx, "p_hv_mw"], 0.0)
                loading = clean_float(net.res_trafo.at[t_idx, "loading_percent"], 0.0)
                losses = clean_float(net.res_trafo.at[t_idx, "pl_mw"], 0.0)

            lines_out.append({
                "id": int(t_idx) + trafo_offset,
                "name": str(t_row.get("name", f"Transformer #{t_idx}")),
                "from_bus": int(t_row["hv_bus"]),
                "to_bus": int(t_row["lv_bus"]),
                "in_service": in_srv,
                "is_transformer": True,
                "sn_mva": round(clean_float(t_row.get("sn_mva"), 300.0), 1),
                "vn_hv_kv": round(clean_float(t_row.get("vn_hv_kv"), 330.0), 1),
                "vn_lv_kv": round(clean_float(t_row.get("vn_lv_kv"), 132.0), 1),
                "vk_percent": round(clean_float(t_row.get("vk_percent"), 10.0), 2),
                "loading_percent": round(loading, 1),
                "flow_mw": round(flow_mw, 1),
                "p_mw": round(flow_mw, 1),
                "losses_mw": round(losses, 2),
            })

    has_res_imp = hasattr(net, "res_impedance")
    if hasattr(net, "impedance") and len(net.impedance) > 0:
        for i_idx in net.impedance.index:
            imp_row = net.impedance.loc[i_idx]
            in_srv = bool(imp_row.get("in_service", True))
            f_bus = int(imp_row["from_bus"])
            t_bus = int(imp_row["to_bus"])
            vn_f = clean_float(net.bus.at[f_bus, "vn_kv"], 330.0) if f_bus in net.bus.index else 330.0
            vn_t = clean_float(net.bus.at[t_bus, "vn_kv"], 132.0) if t_bus in net.bus.index else 132.0
            is_tx = abs(vn_f - vn_t) > 1.0
            vn_hv = max(vn_f, vn_t)
            vn_lv = min(vn_f, vn_t)
            sn_mva = max(1.0, clean_float(imp_row.get("sn_mva"), 150.0))

            flow_mw, loading, losses = 0.0, 0.0, 0.0
            if in_srv and has_res_imp and i_idx in net.res_impedance.index:
                p_from = clean_float(net.res_impedance.at[i_idx, "p_from_mw"], 0.0)
                q_from = clean_float(net.res_impedance.at[i_idx, "q_from_mvar"], 0.0)
                p_to = clean_float(net.res_impedance.at[i_idx, "p_to_mw"], 0.0)
                q_to = clean_float(net.res_impedance.at[i_idx, "q_to_mvar"], 0.0)
                flow_mw = p_from
                s_max = max(math.hypot(p_from, q_from), math.hypot(p_to, q_to))
                loading = (s_max / sn_mva) * 100.0
                losses = clean_float(net.res_impedance.at[i_idx, "pl_mw"], 0.0)

            raw_name = str(imp_row.get("name") or "").strip()
            if not raw_name or raw_name.lower() == "nan":
                f_name = str(net.bus.at[f_bus, "name"]) if f_bus in net.bus.index else f"Bus #{f_bus}"
                t_name = str(net.bus.at[t_bus, "name"]) if t_bus in net.bus.index else f"Bus #{t_bus}"
                raw_name = (
                    f"{f_name} - {t_name} ({int(round(vn_hv))}/{int(round(vn_lv))}kV Tx)"
                    if is_tx
                    else f"{f_name} - {t_name}"
                )

            rft = clean_float(imp_row.get("rft_pu"), 0.002)
            xft = clean_float(imp_row.get("xft_pu"), 0.12)
            lines_out.append({
                "id": int(i_idx) + imp_offset,
                "name": raw_name,
                "from_bus": f_bus,
                "to_bus": t_bus,
                "in_service": in_srv,
                "is_transformer": is_tx,
                "sn_mva": round(sn_mva, 1),
                "vn_hv_kv": round(vn_hv, 1),
                "vn_lv_kv": round(vn_lv, 1),
                "vk_percent": round(math.hypot(rft, xft) * 100.0, 2),
                "loading_percent": round(loading, 1),
                "flow_mw": round(flow_mw, 1),
                "p_mw": round(flow_mw, 1),
                "losses_mw": round(losses, 2),
            })

    lines_out.sort(key=lambda item: item["id"])

    # 10. Compute accurate system totals and primary settling frequency
    gen_res = clean_float(net.res_gen["p_mw"].sum(), 0.0) if (hasattr(net, "res_gen") and len(net.res_gen) > 0) else 0.0
    sgen_res = clean_float(net.res_sgen["p_mw"].sum(), 0.0) if (hasattr(net, "res_sgen") and len(net.res_sgen) > 0) else 0.0
    ext_res = clean_float(net.res_ext_grid["p_mw"].sum(), 0.0) if (hasattr(net, "res_ext_grid") and len(net.res_ext_grid) > 0) else 0.0
    load_res = clean_float(net.res_load["p_mw"].sum(), 0.0) if (hasattr(net, "res_load") and len(net.res_load) > 0) else 0.0
    line_loss_res = clean_float(net.res_line["pl_mw"].sum(), 0.0) if (has_res_line and len(net.res_line) > 0) else 0.0
    trafo_loss_res = clean_float(net.res_trafo["pl_mw"].sum(), 0.0) if (has_res_trafo and len(net.res_trafo) > 0) else 0.0
    imp_loss_res = clean_float(net.res_impedance["pl_mw"].sum(), 0.0) if (has_res_imp and len(net.res_impedance) > 0) else 0.0

    total_gen = round(max(0.0, gen_res + sgen_res + ext_res), 1)
    total_load = round(max(0.0, load_res), 1)
    total_losses = round(max(0.0, line_loss_res + trafo_loss_res + imp_loss_res), 1)

    if total_gen == 0.0 and not used_dc_fallback:
        total_gen = round(sum(abs(b["p_mw"]) for b in buses_out if b["p_mw"] < 0), 1)
    if total_load == 0.0:
        total_load = round(sum(b["p_mw"] for b in buses_out if b["p_mw"] > 0), 1)

    freq_delta = net_power_delta_mw / settings.DEFAULT_GRID_STIFFNESS_MW_PER_HZ
    settled_freq = round(max(47.5, min(51.5, settings.F_NOMINAL_HZ + freq_delta)), 3)

    return {
        "converged": converged,
        "model_name": model_name,
        "frequency": settled_freq,
        "total_gen_mw": total_gen,
        "total_load_mw": total_load,
        "total_losses_mw": total_losses,
        "buses": buses_out,
        "lines": lines_out,
        "message": solver_notice,
    }
