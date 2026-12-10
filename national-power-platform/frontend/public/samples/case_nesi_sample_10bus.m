function mpc = case_nesi_sample_10bus
% Open-source 10-bus Nigerian-inspired 330 kV / 132 kV benchmark network
% Suitable for testing AC power flow, inter-voltage transformers, N-1 outages,
% cascading analysis, governor droop load sharing, and multi-machine CCT.
% License: MIT (ML4PS Research Group, FUT Minna)

mpc.version = '2';
mpc.baseMVA = 100;

%% bus data
% bus_i type Pd Qd Gs Bs area Vm Va baseKV zone Vmax Vmin
mpc.bus = [
    1  3    0    0   0   0  1  1.04  0  330  1  1.05  0.95; % Egbin GS 330kV
    2  2   45   15   0   0  1  1.03  0  330  1  1.05  0.95; % Kainji Hydro 330kV
    3  2   30   10   0   0  1  1.03  0  330  1  1.05  0.95; % Shiroro Hydro 330kV
    4  2   25    8   0   0  1  1.02  0  330  1  1.05  0.95; % Delta Gas 330kV
    5  1  220   75   0  20  1  1.00  0  330  1  1.05  0.95; % Ikeja West 330kV
    6  1  140   45   0   0  1  1.00  0  330  1  1.05  0.95; % Oshogbo 330kV
    7  1  130   40   0   0  1  1.00  0  330  1  1.05  0.95; % Jebba TS 330kV
    8  1  110   35   0  15  1  1.00  0  330  1  1.05  0.95; % Katampe 330kV
    9  1   95   30   0   0  1  0.99  0  132  2  1.05  0.95; % Katampe 132kV
   10  1   70   22   0   0  1  0.98  0  132  2  1.05  0.95; % Gwagwalada 132kV
];

%% generator data
% bus Pg Qg Qmax Qmin Vg mBase status Pmax Pmin
mpc.gen = [
    1  310  0  350 -150  1.04  100  1  600  50;
    2  240  0  220 -100  1.03  100  1  420  40;
    3  190  0  180  -90  1.03  100  1  360  30;
    4  160  0  160  -80  1.02  100  1  300  30;
];

%% branch data
% fbus tbus r x b rateA rateB rateC ratio angle status
mpc.branch = [
    1   5  0.0035  0.030  0.09  500  500  500  0.00  0  1;
    1   5  0.0035  0.030  0.09  500  500  500  0.00  0  1;
    4   5  0.0070  0.055  0.11  420  420  420  0.00  0  1;
    4   6  0.0065  0.050  0.10  420  420  420  0.00  0  1;
    5   6  0.0060  0.048  0.10  450  450  450  0.00  0  1;
    6   7  0.0055  0.045  0.09  450  450  450  0.00  0  1;
    2   7  0.0030  0.025  0.06  450  450  450  0.00  0  1;
    7   3  0.0060  0.048  0.10  450  450  450  0.00  0  1;
    3   8  0.0045  0.038  0.08  450  450  450  0.00  0  1;
    8   9  0.0020  0.036  0.00  300  300  300  1.02  0  1;
    9  10  0.0110  0.058  0.02  180  180  180  0.00  0  1;
];
