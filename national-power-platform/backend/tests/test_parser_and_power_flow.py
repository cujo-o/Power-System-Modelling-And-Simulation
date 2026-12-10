"""Tests for MATPOWER parser (including inter-voltage transformers) and AC power flow overrides."""

from models.schemas import (
    BusOverrideElement,
    GeneratorOverrideElement,
    LineOverrideElement,
    LoadOverrideElement,
    PowerFlowVariables,
    WideAreaScenarioElement,
)
from services.parser import parse_matpower_m_file
from services.power_flow import solve_power_flow


def test_parse_mixed_voltage_creates_transformer(matpower_mixed_kv: str):
    net = parse_matpower_m_file(matpower_mixed_kv, "case_nesi_330_132.m")
    assert len(net.bus) == 4
    assert len(net.line) == 2
    assert len(net.trafo) == 1

    # Disjoint sequential branch indices prevent API ID collisions between lines and transformers
    assert set(net.line.index).isdisjoint(set(net.trafo.index))
    trafo = net.trafo.iloc[0]
    assert trafo["vn_hv_kv"] == 330.0
    assert trafo["vn_lv_kv"] == 132.0
    assert trafo["sn_mva"] == 250.0


def test_power_flow_surfaces_transformer_telemetry_and_trips(matpower_mixed_kv: str):
    net = parse_matpower_m_file(matpower_mixed_kv, "case_nesi_330_132.m")
    result = solve_power_flow(net, model_name="Mixed 330/132kV")

    assert result["converged"] is True
    assert len(result["lines"]) == 3

    trafos = [br for br in result["lines"] if br.get("is_transformer")]
    assert len(trafos) == 1
    tx = trafos[0]
    assert tx["vn_hv_kv"] == 330.0
    assert tx["vn_lv_kv"] == 132.0
    assert abs(tx["flow_mw"]) > 50.0
    assert tx["loading_percent"] > 0.0

    # Tripping the transformer isolates the downstream 132 kV buses cleanly
    tripped = solve_power_flow(net, model_name="Mixed 330/132kV", tripped_lines=[tx["id"]])
    tx_after = next(br for br in tripped["lines"] if br["id"] == tx["id"])
    assert tx_after["in_service"] is False
    assert tx_after["flow_mw"] == 0.0


def test_power_flow_applies_ac_element_overrides_and_disruptions(matpower_330kv: str):
    net = parse_matpower_m_file(matpower_330kv, "case_nesi_mini.m")
    base = solve_power_flow(net, model_name="NESI Mini")
    assert base["converged"] is True

    # 1. Increasing generator dispatch at Bus #2 via Hydro physics changes network AC flows
    hydro_vars = PowerFlowVariables(
        generatorOverrides={
            2: GeneratorOverrideElement(
                busId=2,
                primeMover="Hydro",
                waterIntakeM3s=320.0,
                netHeadM=95.0,
                turbineEfficiency=92.0,
            )
        }
    )
    hydro_res = solve_power_flow(net, model_name="NESI Mini", pf_variables=hydro_vars)
    assert hydro_res["converged"] is True
    base_line3 = next(l for l in base["lines"] if l["id"] == 3)
    hydro_line3 = next(l for l in hydro_res["lines"] if l["id"] == 3)
    assert abs(hydro_line3["flow_mw"]) > abs(base_line3["flow_mw"])

    # 2. Local capacitive shunt MVAR at load Bus #3 raises AC bus voltage
    shunt_vars = PowerFlowVariables(
        busOverrides={3: BusOverrideElement(shunt_mvar=80.0)}
    )
    shunt_res = solve_power_flow(net, model_name="NESI Mini", pf_variables=shunt_vars)
    v3_base = next(b["v_pu"] for b in base["buses"] if b["id"] == 3)
    v3_shunt = next(b["v_pu"] for b in shunt_res["buses"] if b["id"] == 3)
    assert v3_shunt > v3_base

    # 3. Load override & disabled load reduce total AC demand
    load_vars = PowerFlowVariables(
        loadOverrides={3: LoadOverrideElement(busId=3, pMw=90.0)},
        disabledLoads=[4],
    )
    load_res = solve_power_flow(net, model_name="NESI Mini", pf_variables=load_vars)
    assert load_res["converged"] is True
    assert load_res["total_load_mw"] < base["total_load_mw"]

    # 4. Line rating override changes thermal loading %
    line_vars = PowerFlowVariables(
        lineOverrides={1: LineOverrideElement(thermal_rating_mw=150.0)}
    )
    line_res = solve_power_flow(net, model_name="NESI Mini", pf_variables=line_vars)
    base_l1 = next(l for l in base["lines"] if l["id"] == 1)
    ovr_l1 = next(l for l in line_res["lines"] if l["id"] == 1)
    assert ovr_l1["loading_percent"] > base_l1["loading_percent"]

    # 5. Wide-area Hydro flooding reduces hydro output and depresses frequency below 50 Hz
    flood_vars = PowerFlowVariables(
        wideAreaScenario=WideAreaScenarioElement(
            activeEvent="HYDRO_FLOOD_SURGE",
            severityPercent=60.0,
            autoRecoveryEnabled=False,
        )
    )
    flood_res = solve_power_flow(net, model_name="NESI Mini", pf_variables=flood_vars)
    assert flood_res["converged"] is True
    assert flood_res["frequency"] < 50.0


def test_bundled_open_source_10bus_benchmark_converges():
    import os

    sample_path = os.path.join(
        os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
        "examples",
        "case_nesi_sample_10bus.m",
    )
    net = parse_matpower_m_file(sample_path)
    assert len(net.bus) == 10
    assert len(net.trafo) == 1
    assert len(net.line) == 10

    res = solve_power_flow(net, model_name="case_nesi_sample_10bus.m")
    assert res["converged"] is True
    assert len(res["buses"]) == 10
    assert len(res["lines"]) == 11
    assert any(br.get("is_transformer") for br in res["lines"])


def test_impedance_transformers_and_sgen_power_balance():
    """Models exported via pandapower `from_mpc` store 330/132 kV transformers in `net.impedance` and PQ gens in `net.sgen`."""
    import pandapower as pp

    net = pp.create_empty_network(f_hz=50.0, sn_mva=100.0)
    b1 = pp.create_bus(net, vn_kv=330.0, name="EGBIN 3", index=1)
    b2 = pp.create_bus(net, vn_kv=330.0, name="AJA 3", index=2)
    b3 = pp.create_bus(net, vn_kv=132.0, name="AJA 132", index=3)
    b4 = pp.create_bus(net, vn_kv=132.0, name="LEKKI 1", index=4)

    pp.create_ext_grid(net, bus=b1, vm_pu=1.04, name="Egbin Slack")
    pp.create_sgen(net, bus=b2, p_mw=30.0, q_mvar=5.0, name="Aja IPP")
    pp.create_load(net, bus=b3, p_mw=45.0, q_mvar=9.0, name="Aja 132 Load")
    pp.create_load(net, bus=b4, p_mw=35.0, q_mvar=7.0, name="Lekki Load")

    pp.create_line_from_parameters(
        net, from_bus=b1, to_bus=b2, length_km=25.0,
        r_ohm_per_km=0.032, x_ohm_per_km=0.31, c_nf_per_km=11.0, max_i_ka=1.2,
        name="EGBIN 3 - AJA 3", index=0,
    )
    pp.create_line_from_parameters(
        net, from_bus=b3, to_bus=b4, length_km=18.0,
        r_ohm_per_km=0.08, x_ohm_per_km=0.38, c_nf_per_km=9.0, max_i_ka=0.6,
        name="AJA 132 - LEKKI 1", index=1,
    )
    pp.create_impedance(
        net, from_bus=b2, to_bus=b3, rft_pu=0.0012, xft_pu=0.12, sn_mva=150.0, name="", index=0
    )

    res = solve_power_flow(net, model_name="case132_impedance_regression")
    assert res["converged"] is True
    assert res["message"] is None
    assert len(res["lines"]) == 3

    tx = next(br for br in res["lines"] if br.get("is_transformer"))
    assert "330/132kV Tx" in tx["name"]
    assert abs(tx["flow_mw"]) > 70.0
    assert tx["loading_percent"] > 45.0
    assert abs(res["total_gen_mw"] - (res["total_load_mw"] + res["total_losses_mw"])) < 1.0

    # Tripping the 330/132 kV impedance transformer cleanly de-energizes the downstream 132 kV pocket
    tripped = solve_power_flow(net, model_name="case132_impedance_regression", tripped_lines=[tx["id"]])
    assert tripped["converged"] is True
    aja_132 = next(b for b in tripped["buses"] if b["id"] == b3)
    lekki_1 = next(b for b in tripped["buses"] if b["id"] == b4)
    assert aja_132["in_service"] is False and aja_132["v_pu"] == 0.0
    assert lekki_1["in_service"] is False and lekki_1["v_pu"] == 0.0


def test_disconnected_regional_pocket_converges_ac_and_isolates_radial_trips():
    """Pre-existing slackless 132 kV islands converge via AC regional infeeds while newly tripped spurs black out."""
    import pandapower as pp

    net = pp.create_empty_network(f_hz=50.0, sn_mva=100.0)
    b1 = pp.create_bus(net, vn_kv=330.0, name="MAIN 330", index=1)
    b2 = pp.create_bus(net, vn_kv=330.0, name="SPUR 330", index=2)
    b3 = pp.create_bus(net, vn_kv=132.0, name="POCKET HUB", index=3)
    b4 = pp.create_bus(net, vn_kv=132.0, name="POCKET END", index=4)

    pp.create_ext_grid(net, bus=b1, vm_pu=1.04, name="Main Slack")
    pp.create_load(net, bus=b2, p_mw=50.0, q_mvar=10.0)
    pp.create_load(net, bus=b4, p_mw=25.0, q_mvar=5.0)
    pp.create_line_from_parameters(
        net, from_bus=b1, to_bus=b2, length_km=30.0,
        r_ohm_per_km=0.032, x_ohm_per_km=0.31, c_nf_per_km=11.0, max_i_ka=1.2, index=1,
    )
    pp.create_line_from_parameters(
        net, from_bus=b3, to_bus=b4, length_km=20.0,
        r_ohm_per_km=0.08, x_ohm_per_km=0.38, c_nf_per_km=9.0, max_i_ka=0.6, index=2,
    )

    base = solve_power_flow(net, model_name="Multi-Island")
    assert base["converged"] is True
    assert base["message"] is None
    assert all(b["in_service"] for b in base["buses"])

    # Tripping the line inside the 132 kV pocket leaves the hub energized and blacks out the severed end
    tripped = solve_power_flow(net, model_name="Multi-Island", tripped_lines=[2])
    assert tripped["converged"] is True
    end_bus = next(b for b in tripped["buses"] if b["id"] == b4)
    assert end_bus["in_service"] is False and end_bus["v_pu"] == 0.0
