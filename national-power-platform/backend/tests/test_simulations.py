"""Tests for load sharing, cascading outages, COI frequency dynamics, and multi-machine CCT."""

from services.cascade import run_cascading_simulation
from services.dynamics import simulate_transient_swing
from services.load_sharing import solve_load_sharing
from services.multi_machine import simulate_multi_machine
from services.parser import parse_matpower_m_file


def test_load_sharing_droop_allocations_and_parallel_corridors(matpower_330kv: str):
    net = parse_matpower_m_file(matpower_330kv, "case_nesi_mini.m")
    res = solve_load_sharing(net, model_name="NESI Mini", load_step_mw=150.0, droop_overrides={"2": 2.5})

    assert len(res["allocations"]) >= 2
    total_delta = sum(a["allocated_delta_mw"] for a in res["allocations"])
    assert abs(total_delta - 150.0) < 0.5
    assert res["settling_frequency_hz"] < 50.0
    # Lines 1 and 2 form a parallel double circuit between Bus 1 and Bus 3
    assert len(res["parallel_corridors"]) == 1
    assert res["parallel_corridors"][0]["circuits_count"] == 2


def test_cascading_simulation_and_island_detection(matpower_330kv: str):
    net = parse_matpower_m_file(matpower_330kv, "case_nesi_mini.m")
    res = run_cascading_simulation(
        base_net=net,
        model_name="NESI Mini",
        initial_tripped_lines=[1, 2, 4],
        overload_threshold_percent=100.0,
        max_cascade_steps=5,
    )
    # Tripping both parallel lines (1, 2) and tie (4) splits Bus 3 from the rest of the grid
    assert len(res["islands"]) >= 2
    assert any(isl["status"] in {"BLACKOUT_ISLAND", "DEFICIT_COLLAPSE"} for isl in res["islands"])


def test_dynamics_damping_and_duration_controls():
    low_d = simulate_transient_swing(disturbance_mw=650.0, damping_D=0.5, sim_duration_s=18.0)
    high_d = simulate_transient_swing(disturbance_mw=650.0, damping_D=5.0, sim_duration_s=18.0)

    assert low_d["time"][-1] == 18.0
    assert high_d["nadir_hz"] > low_d["nadir_hz"]
    assert high_d["settling_hz"] > low_d["settling_hz"]
    assert len(low_d["rocof_protected"]) == len(low_d["time"])
    assert len(low_d["p_mech_mw"]) == len(low_d["time"])
    assert len(low_d["p_shed_mw"]) == len(low_d["time"])
    assert max(low_d["p_mech_mw"]) > 0.0


def test_multi_machine_inertia_overrides_and_transformer_distances(
    matpower_330kv: str, matpower_mixed_kv: str
):
    net = parse_matpower_m_file(matpower_330kv, "case_nesi_mini.m")
    base_mm = simulate_multi_machine(net, fault_bus_id=2, fault_duration_ms=100.0)
    high_h_mm = simulate_multi_machine(
        net,
        fault_bus_id=2,
        fault_duration_ms=100.0,
        inertia_overrides={"2": 10.0},
    )

    assert len(base_mm["machines"]) >= 2
    assert len(base_mm["trajectories"][0]["speeds"]) == len(base_mm["time"])
    m2_base = next(m for m in base_mm["machines"] if m["bus_node"] == "Bus #2")
    m2_high = next(m for m in high_h_mm["machines"] if m["bus_node"] == "Bus #2")
    assert m2_high["inertia_h"] == "10.0 s"
    assert m2_high["cct_ms"] >= m2_base["cct_ms"]

    # Mixed 330/132 kV network should route electrical distance through the transformer
    mixed_net = parse_matpower_m_file(matpower_mixed_kv, "case_nesi_330_132.m")
    mixed_mm = simulate_multi_machine(mixed_net, fault_bus_id=4, fault_duration_ms=100.0)
    assert len(mixed_mm["machines"]) >= 1
    assert mixed_mm["lowest_cct_ms"] > 0.0
