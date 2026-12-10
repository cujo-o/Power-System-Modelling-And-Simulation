"""Shared pytest fixtures and sample MATPOWER cases for backend tests."""

import os
import sys

import pytest

BACKEND_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if BACKEND_ROOT not in sys.path:
    sys.path.insert(0, BACKEND_ROOT)


SAMPLE_330KV_CASE = """
function mpc = case_nesi_mini
mpc.version = '2';
mpc.baseMVA = 100;
mpc.bus = [
    1  3    0    0   0   0  1  1.04  0  330  1  1.05  0.95; % Egbin GS
    2  2   40   15   0   0  1  1.03  0  330  1  1.05  0.95; % Kainji GS
    3  1  180   60   0   0  1  1.00  0  330  1  1.05  0.95; % Ikeja West
    4  1  140   45   0   0  1  1.00  0  330  1  1.05  0.95; % Oshogbo
];
mpc.gen = [
    1  220  0  300 -100  1.04  100  1  500  0;
    2  180  0  200 -100  1.03  100  1  400  0;
];
mpc.branch = [
    1  3  0.004  0.035  0.08  400  400  400  0  0  1;
    1  3  0.004  0.035  0.08  400  400  400  0  0  1;
    2  4  0.006  0.050  0.10  350  350  350  0  0  1;
    3  4  0.005  0.045  0.09  350  350  350  0  0  1;
];
"""

SAMPLE_MIXED_KV_CASE = """
function mpc = case_nesi_330_132
mpc.version = '2';
mpc.baseMVA = 100;
mpc.bus = [
    1  3    0    0   0   0  1  1.04  0  330  1  1.05  0.95; % Shiroro 330kV
    2  1   50   15   0   0  1  1.01  0  330  1  1.05  0.95; % Katampe 330kV
    3  1   75   25   0   0  1  1.00  0  132  1  1.05  0.95; % Katampe 132kV
    4  1   45   12   0   0  1  0.99  0  132  1  1.05  0.95; % Gwagwalada 132kV
];
mpc.gen = [
    1  200  0  300 -100  1.04  100  1  450  0;
];
mpc.branch = [
    1  2  0.005  0.040  0.08  450  450  450  0.00  0  1;
    2  3  0.002  0.035  0.00  250  250  250  1.02  0  1;
    3  4  0.012  0.060  0.02  180  180  180  0.00  0  1;
];
"""


@pytest.fixture
def matpower_330kv() -> str:
    return SAMPLE_330KV_CASE


@pytest.fixture
def matpower_mixed_kv() -> str:
    return SAMPLE_MIXED_KV_CASE
