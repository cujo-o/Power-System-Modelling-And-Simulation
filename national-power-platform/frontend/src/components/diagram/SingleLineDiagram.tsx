'use client';

import React, { useState, useRef, useEffect, useMemo, useCallback } from 'react';
import {
  Maximize2,
  RotateCcw,
  Download,
  Image as ImageIcon,
  FileSpreadsheet,
  Search,
  Layers,
  X,
  Compass,
  Power,
  ZoomIn,
  ZoomOut,
  Play,
  Tag,
} from 'lucide-react';
import { BusData, LineData } from '@/types/grid';

interface SingleLineDiagramProps {
  buses: BusData[];
  lines: LineData[];
  trippedLines: number[];
  toggleLine: (id: number) => void;
  resetTrippedLines: () => void;
  selectedBusId: number | null;
  setSelectedBusId: (id: number | null) => void;
  modelName: string;
}

interface Point {
  x: number;
  y: number;
}

interface BranchGeometry {
  pathData: string;
  reversePathData: string;
  anchorX: number;
  anchorY: number;
  badgeAngleDeg: number;
  textFlipped: boolean;
  pixelLength: number;
}

/** Clips a segment endpoint cleanly onto a busbar rectangle centered at `center`. */
function getBusBorderPoint(center: Point, target: Point, halfW = 42, halfH = 4): Point {
  const dx = target.x - center.x;
  const dy = target.y - center.y;
  if (Math.abs(dx) < 1e-4 && Math.abs(dy) < 1e-4) return center;
  const scaleX = Math.abs(dx) > 0 ? halfW / Math.abs(dx) : Infinity;
  const scaleY = Math.abs(dy) > 0 ? halfH / Math.abs(dy) : Infinity;
  const s = Math.min(scaleX, scaleY);
  return {
    x: center.x + dx * s,
    y: center.y + dy * s,
  };
}

/** Orientation test checking whether segments (p1, p2) and (p3, p4) intersect. */
function segmentsIntersect(p1: Point, p2: Point, p3: Point, p4: Point): boolean {
  const ccw = (a: Point, b: Point, c: Point) =>
    (c.y - a.y) * (b.x - a.x) > (b.y - a.y) * (c.x - a.x);
  return ccw(p1, p3, p4) !== ccw(p2, p3, p4) && ccw(p1, p2, p3) !== ccw(p1, p2, p4);
}

/** Picks the two widest open angular sectors around a bus for placing generator/load symbols. */
function computeDecoratorAngles(
  busPos: Point,
  neighborPositions: Point[]
): { genAngle: number; loadAngle: number } {
  if (neighborPositions.length === 0) {
    return { genAngle: -Math.PI / 2, loadAngle: Math.PI / 2 };
  }

  const angles = neighborPositions
    .map((np) => Math.atan2(np.y - busPos.y, np.x - busPos.x))
    .sort((a, b) => a - b);

  const gaps: { diff: number; mid: number }[] = [];
  for (let i = 0; i < angles.length; i++) {
    const a1 = angles[i];
    const a2 = angles[(i + 1) % angles.length];
    let diff = a2 - a1;
    if (diff <= 0) diff += 2 * Math.PI;
    let mid = a1 + diff / 2.0;
    if (mid > Math.PI) mid -= 2 * Math.PI;
    gaps.push({ diff, mid });
  }

  gaps.sort((a, b) => b.diff - a.diff);
  const genAngle = gaps[0].mid;
  const loadAngle = gaps.length > 1 ? gaps[1].mid : genAngle + Math.PI;
  return { genAngle, loadAngle };
}

function serializeSvgWithBounds(svgEl: SVGSVGElement): string {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const rect = svgEl.getBoundingClientRect();
  const width = Math.max(1200, Math.round(rect.width || 1200));
  const height = Math.max(820, Math.round(rect.height || 820));
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', `0 0 ${width} ${height}`);
  return new XMLSerializer().serializeToString(clone);
}

/** Returns nominal voltage stroke color matching IEEE multi-kV schematic conventions. */
function voltageClassColor(vnKv?: number): string {
  if (!vnKv) return '#0f172a';
  if (vnKv >= 300) return '#1e293b';
  if (vnKv >= 100) return '#0369a1';
  return '#475569';
}

interface CanonicalEdge {
  u: number;
  v: number;
  isTx: boolean;
}

/** Runs compact force-directed + bounding-box separation on a single connected component. */
function layoutComponentNodes(
  compNodes: number[],
  buses: BusData[],
  globalAdj: number[][],
  allEdges: CanonicalEdge[]
): Map<number, Point> {
  const M = compNodes.length;
  const result = new Map<number, Point>();
  if (M === 0) return result;
  if (M === 1) {
    result.set(compNodes[0], { x: 0, y: 0 });
    return result;
  }
  if (M === 2) {
    result.set(compNodes[0], { x: -85, y: 0 });
    result.set(compNodes[1], { x: 85, y: 0 });
    return result;
  }

  const localIdxOf = new Map<number, number>();
  compNodes.forEach((gIdx, lIdx) => localIdxOf.set(gIdx, lIdx));

  const localAdj: number[][] = Array.from({ length: M }, () => []);
  const localEdges: CanonicalEdge[] = [];
  for (const e of allEdges) {
    const lu = localIdxOf.get(e.u);
    const lv = localIdxOf.get(e.v);
    if (lu !== undefined && lv !== undefined) {
      localAdj[lu].push(lv);
      localAdj[lv].push(lu);
      localEdges.push({ u: lu, v: lv, isTx: e.isTx });
    }
  }

  const nodeDegree = compNodes.map((gIdx) => globalAdj[gIdx].length);
  const posArr: Point[] = Array.from({ length: M }, () => ({ x: 0, y: 0 }));

  // Detect mixed-voltage hierarchical topology (e.g. 330 kV backbone + 132 kV feeders)
  const kvs = compNodes.map((gIdx) => Math.round(buses[gIdx]?.vn_kv ?? 330));
  const maxKv = Math.max(...kvs);
  const hvLocals: number[] = [];
  const lvLocals: number[] = [];
  kvs.forEach((kv, lIdx) => {
    if (kv >= maxKv * 0.8) hvLocals.push(lIdx);
    else lvLocals.push(lIdx);
  });
  const isHierarchical = hvLocals.length >= 4 && lvLocals.length >= 8;

  if (isHierarchical) {
    // Phase 1: Layout HV backbone (e.g. 330 kV substations) first in a spacious landscape ring
    const hvSet = new Set(hvLocals);
    const hvMap = new Map<number, number>();
    hvLocals.forEach((lIdx, hIdx) => hvMap.set(lIdx, hIdx));
    const H = hvLocals.length;
    const hvEdges: [number, number][] = [];
    const hvAdj: number[][] = Array.from({ length: H }, () => []);
    for (const e of localEdges) {
      if (hvSet.has(e.u) && hvSet.has(e.v)) {
        const hu = hvMap.get(e.u)!;
        const hv = hvMap.get(e.v)!;
        hvAdj[hu].push(hv);
        hvAdj[hv].push(hu);
        hvEdges.push([hu, hv]);
      }
    }

    const hvVisited = new Set<number>();
    const hvBfs: number[] = [];
    for (let i = 0; i < H; i++) {
      if (hvVisited.has(i)) continue;
      const q = [i];
      hvVisited.add(i);
      while (q.length > 0) {
        const curr = q.shift()!;
        hvBfs.push(curr);
        for (const nbr of hvAdj[curr]) {
          if (!hvVisited.has(nbr)) {
            hvVisited.add(nbr);
            q.push(nbr);
          }
        }
      }
    }

    const hvRadius = Math.min(720, Math.max(260, H * 11.5));
    const hvPos: Point[] = Array.from({ length: H }, () => ({ x: 0, y: 0 }));
    hvBfs.forEach((hIdx, ord) => {
      const theta = (ord / H) * 2 * Math.PI;
      hvPos[hIdx] = {
        x: Math.cos(theta) * hvRadius * 1.48,
        y: Math.sin(theta) * hvRadius * 0.82,
      };
    });

    const hvIdeal = 210;
    const hvKSq = hvIdeal * hvIdeal;
    const hvIters = 105;
    let hvTemp = Math.min(180, hvRadius * 0.6);
    const hvDt = hvTemp / hvIters;
    for (let it = 0; it < hvIters; it++) {
      const dxArr = new Float64Array(H);
      const dyArr = new Float64Array(H);
      for (let i = 0; i < H; i++) {
        for (let j = i + 1; j < H; j++) {
          const dx = hvPos[i].x - hvPos[j].x;
          const dy = hvPos[i].y - hvPos[j].y;
          if (Math.abs(dx) > 900 || Math.abs(dy) > 700) continue;
          const dist = Math.hypot(dx * 0.85, dy * 1.15) || 1;
          if (dist < 820) {
            const f = (hvKSq * 1.1) / dist;
            const fx = (dx / dist) * f;
            const fy = (dy / dist) * f;
            dxArr[i] += fx;
            dyArr[i] += fy;
            dxArr[j] -= fx;
            dyArr[j] -= fy;
          }
        }
      }
      for (const [u, v] of hvEdges) {
        const dx = hvPos[v].x - hvPos[u].x;
        const dy = hvPos[v].y - hvPos[u].y;
        const dist = Math.hypot(dx, dy) || 1;
        const f = (dist * dist) / hvIdeal;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        dxArr[u] += fx;
        dyArr[u] += fy;
        dxArr[v] -= fx;
        dyArr[v] -= fy;
      }
      for (let i = 0; i < H; i++) {
        dxArr[i] += -hvPos[i].x * 0.012;
        dyArr[i] += -hvPos[i].y * 0.022;
        const dLen = Math.hypot(dxArr[i], dyArr[i]) || 1;
        const step = Math.min(dLen, hvTemp);
        hvPos[i].x += (dxArr[i] / dLen) * step;
        hvPos[i].y += (dyArr[i] / dLen) * step;
      }
      hvTemp -= hvDt;
    }

    // Transfer spacious HV backbone coordinates and compute HV centroid
    let hvCx = 0;
    let hvCy = 0;
    hvLocals.forEach((lIdx, hIdx) => {
      posArr[lIdx] = { x: hvPos[hIdx].x * 1.55, y: hvPos[hIdx].y * 1.55 };
      hvCx += posArr[lIdx].x;
      hvCy += posArr[lIdx].y;
    });
    hvCx /= H;
    hvCy /= H;

    // Phase 2: Multi-source BFS from all HV hubs to seed LV feeders radially around their parent HV substation
    const ownerHv = new Int32Array(M).fill(-1);
    const hopDist = new Int32Array(M).fill(999);
    const bfsQ: number[] = [];
    for (const hLocal of hvLocals) {
      ownerHv[hLocal] = hLocal;
      hopDist[hLocal] = 0;
      bfsQ.push(hLocal);
    }
    let qHead = 0;
    while (qHead < bfsQ.length) {
      const curr = bfsQ[qHead++];
      for (const nbr of localAdj[curr]) {
        if (hopDist[nbr] > hopDist[curr] + 1) {
          hopDist[nbr] = hopDist[curr] + 1;
          ownerHv[nbr] = ownerHv[curr];
          bfsQ.push(nbr);
        }
      }
    }

    const lvGroups = new Map<number, number[]>();
    for (const lIdx of lvLocals) {
      const parent = ownerHv[lIdx] >= 0 ? ownerHv[lIdx] : hvLocals[0];
      if (!lvGroups.has(parent)) lvGroups.set(parent, []);
      lvGroups.get(parent)!.push(lIdx);
    }

    lvGroups.forEach((members, parentHv) => {
      members.sort((a, b) => hopDist[a] - hopDist[b] || a - b);
      const pPos = posArr[parentHv];
      const baseAngle = Math.atan2(pPos.y - hvCy, pPos.x - hvCx);
      const count = members.length;
      const spread = Math.min(Math.PI * 1.75, Math.max(Math.PI * 0.75, count * 0.28));
      members.forEach((lIdx, idx) => {
        const frac = count === 1 ? 0 : idx / (count - 1) - 0.5;
        const ang = baseAngle + frac * spread;
        const rad = 95 + Math.min(6, hopDist[lIdx]) * 58 + (idx % 2) * 26;
        posArr[lIdx] = {
          x: pPos.x + Math.cos(ang) * rad,
          y: pPos.y + Math.sin(ang) * rad,
        };
      });
    });

    // Phase 3: Joint relaxation keeping 132 kV pockets tight around their 330/132 kV transformers
    const jointIters = 70;
    let temp = 95;
    const dt = temp / jointIters;
    const baseKSq = 105 * 105;
    for (let it = 0; it < jointIters; it++) {
      const dispX = new Float64Array(M);
      const dispY = new Float64Array(M);

      for (let i = 0; i < M; i++) {
        const ix = posArr[i].x;
        const iy = posArr[i].y;
        for (let j = i + 1; j < M; j++) {
          const dx = ix - posArr[j].x;
          const dy = iy - posArr[j].y;
          if (Math.abs(dx) > 360 || Math.abs(dy) > 290) continue;
          const dist = Math.hypot(dx * 0.86, dy * 1.14) || 1;
          if (dist < 330) {
            const f = (baseKSq * 0.82) / dist;
            const fx = (dx / dist) * f;
            const fy = (dy / dist) * f;
            dispX[i] += fx;
            dispY[i] += fy;
            dispX[j] -= fx;
            dispY[j] -= fy;
          }
        }
      }

      for (const e of localEdges) {
        const dx = posArr[e.v].x - posArr[e.u].x;
        const dy = posArr[e.v].y - posArr[e.u].y;
        const dist = Math.hypot(dx, dy) || 1;
        const bothHv = hvSet.has(e.u) && hvSet.has(e.v);
        const targetLen = e.isTx
          ? 92
          : bothHv
          ? 210
          : nodeDegree[e.u] <= 1 || nodeDegree[e.v] <= 1
          ? 82
          : 102;
        const f = (dist * dist) / targetLen;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        dispX[e.u] += fx;
        dispY[e.u] += fy;
        dispX[e.v] -= fx;
        dispY[e.v] -= fy;
      }

      for (let i = 0; i < M; i++) {
        dispX[i] += (hvCx - posArr[i].x) * 0.008;
        dispY[i] += (hvCy - posArr[i].y) * 0.015;
        const dLen = Math.hypot(dispX[i], dispY[i]) || 1;
        // Anchor HV hubs with slightly gentler step so macro geography stays stable
        const maxStep = hvSet.has(i) ? temp * 0.45 : temp;
        const step = Math.min(dLen, maxStep);
        posArr[i].x += (dispX[i] / dLen) * step;
        posArr[i].y += (dispY[i] / dLen) * step;
      }
      temp -= dt;
    }
  } else {
    // Single-voltage compact landscape BFS + force-directed layout
    const visited = new Set<number>();
    const bfsOrder: number[] = [];
    for (let i = 0; i < M; i++) {
      if (visited.has(i)) continue;
      const queue = [i];
      visited.add(i);
      while (queue.length > 0) {
        const curr = queue.shift()!;
        bfsOrder.push(curr);
        for (const nbr of localAdj[curr]) {
          if (!visited.has(nbr)) {
            visited.add(nbr);
            queue.push(nbr);
          }
        }
      }
    }

    const radius = M <= 8 ? 140 : Math.min(440, M * 7.5);
    const rx = radius * 1.45;
    const ry = radius * 0.78;
    bfsOrder.forEach((lIdx, orderIdx) => {
      const theta = (orderIdx / M) * 2 * Math.PI;
      posArr[lIdx] = {
        x: Math.cos(theta) * rx,
        y: Math.sin(theta) * ry,
      };
    });

    const idealEdgeLen = M <= 10 ? 145 : Math.max(94, 130 - M * 0.35);
    const kSq = idealEdgeLen * idealEdgeLen;
    const iterations = M > 120 ? 65 : M > 30 ? 120 : 95;
    let temp = Math.min(130, radius * 0.65);
    const dt = temp / iterations;
    const minEdgeDist = 56;
    const enableNodeEdgeRepulsion = M <= 150;
    const enableEdgeUncrossing = localEdges.length <= 160;

    for (let it = 0; it < iterations; it++) {
      const dispX = new Float64Array(M);
      const dispY = new Float64Array(M);

      for (let i = 0; i < M; i++) {
        const ix = posArr[i].x;
        const iy = posArr[i].y;
        for (let j = i + 1; j < M; j++) {
          const dx = ix - posArr[j].x;
          const dy = iy - posArr[j].y;
          if (Math.abs(dx) > 520 || Math.abs(dy) > 420) continue;
          const dist = Math.hypot(dx * 0.85, dy * 1.15) || 1.0;
          if (dist < 480) {
            const f = (kSq * 0.85) / dist;
            const fx = (dx / dist) * f;
            const fy = (dy / dist) * f;
            dispX[i] += fx;
            dispY[i] += fy;
            dispX[j] -= fx;
            dispY[j] -= fy;
          }
        }
      }

      for (const e of localEdges) {
        const dx = posArr[e.v].x - posArr[e.u].x;
        const dy = posArr[e.v].y - posArr[e.u].y;
        const dist = Math.hypot(dx, dy) || 1.0;
        const targetLen =
          nodeDegree[e.u] <= 1 || nodeDegree[e.v] <= 1 ? idealEdgeLen * 0.78 : idealEdgeLen;
        const f = (dist * dist) / targetLen;
        const fx = (dx / dist) * f;
        const fy = (dy / dist) * f;
        dispX[e.u] += fx;
        dispY[e.u] += fy;
        dispX[e.v] -= fx;
        dispY[e.v] -= fy;
      }

      for (let i = 0; i < M; i++) {
        dispX[i] += -posArr[i].x * 0.014;
        dispY[i] += -posArr[i].y * 0.026;
      }

      if (enableNodeEdgeRepulsion) {
        for (const e of localEdges) {
          const ax = posArr[e.u].x;
          const ay = posArr[e.u].y;
          const bx = posArr[e.v].x;
          const by = posArr[e.v].y;
          const abx = bx - ax;
          const aby = by - ay;
          const abSq = abx * abx + aby * aby;
          if (abSq < 1.0) continue;

          const minX = Math.min(ax, bx) - minEdgeDist;
          const maxX = Math.max(ax, bx) + minEdgeDist;
          const minY = Math.min(ay, by) - minEdgeDist;
          const maxY = Math.max(ay, by) + minEdgeDist;

          for (let kIdx = 0; kIdx < M; kIdx++) {
            if (kIdx === e.u || kIdx === e.v) continue;
            const px = posArr[kIdx].x;
            const py = posArr[kIdx].y;
            if (px < minX || px > maxX || py < minY || py > maxY) continue;

            const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / abSq));
            if (t <= 0.08 || t >= 0.92) continue;

            const diffX = px - (ax + t * abx);
            const diffY = py - (ay + t * aby);
            const dist = Math.hypot(diffX, diffY) || 1.0;
            if (dist < minEdgeDist) {
              const push = (minEdgeDist - dist) * 1.6;
              const nx = (diffX / dist) * push;
              const ny = (diffY / dist) * push;
              dispX[kIdx] += nx;
              dispY[kIdx] += ny;
              dispX[e.u] -= nx * 0.35 * (1 - t);
              dispY[e.u] -= ny * 0.35 * (1 - t);
              dispX[e.v] -= nx * 0.35 * t;
              dispY[e.v] -= ny * 0.35 * t;
            }
          }
        }
      }

      if (enableEdgeUncrossing) {
        for (let i = 0; i < localEdges.length; i++) {
          const e1 = localEdges[i];
          for (let j = i + 1; j < localEdges.length; j++) {
            const e2 = localEdges[j];
            if (e1.u === e2.u || e1.u === e2.v || e1.v === e2.u || e1.v === e2.v) continue;
            if (!segmentsIntersect(posArr[e1.u], posArr[e1.v], posArr[e2.u], posArr[e2.v])) {
              continue;
            }

            const d1x = posArr[e1.v].x - posArr[e1.u].x;
            const d1y = posArr[e1.v].y - posArr[e1.u].y;
            const len1 = Math.hypot(d1x, d1y) || 1;
            const norm1x = -d1y / len1;
            const norm1y = d1x / len1;

            const d2x = posArr[e2.v].x - posArr[e2.u].x;
            const d2y = posArr[e2.v].y - posArr[e2.u].y;
            const len2 = Math.hypot(d2x, d2y) || 1;
            const norm2x = -d2y / len2;
            const norm2y = d2x / len2;

            const pushMag = 14.0;
            dispX[e1.u] += norm2x * pushMag;
            dispY[e1.u] += norm2y * pushMag;
            dispX[e1.v] += norm2x * pushMag;
            dispY[e1.v] += norm2y * pushMag;
            dispX[e2.u] += norm1x * pushMag;
            dispY[e2.u] += norm1y * pushMag;
            dispX[e2.v] += norm1x * pushMag;
            dispY[e2.v] += norm1y * pushMag;
          }
        }
      }

      for (let i = 0; i < M; i++) {
        const dLen = Math.hypot(dispX[i], dispY[i]) || 1.0;
        const step = Math.min(dLen, temp);
        posArr[i].x += (dispX[i] / dLen) * step;
        posArr[i].y += (dispY[i] / dLen) * step;
      }

      temp -= dt;
    }
  }

  // Width-aware bounding-box separation guaranteeing zero overlapping busbars or labels
  const estHalfW = compNodes.map((_, lIdx) =>
    Math.min(54, Math.max(32, 24 + (nodeDegree[lIdx] || 1) * 4.5))
  );
  const minDy = 80;
  const sepPasses = M > 200 ? 28 : 34;
  for (let pass = 0; pass < sepPasses; pass++) {
    let moved = false;
    for (let i = 0; i < M; i++) {
      for (let j = i + 1; j < M; j++) {
        const minDx = estHalfW[i] + estHalfW[j] + 44;
        const dx = posArr[j].x - posArr[i].x;
        const dy = posArr[j].y - posArr[i].y;
        const absDx = Math.abs(dx);
        const absDy = Math.abs(dy);
        if (absDx < minDx && absDy < minDy) {
          moved = true;
          const overlapX = minDx - absDx;
          const overlapY = minDy - absDy;
          if (overlapX < overlapY * 1.15) {
            const pushX = overlapX / 2 + 2;
            const sign = dx >= 0 ? 1 : -1;
            posArr[j].x += sign * pushX;
            posArr[i].x -= sign * pushX;
          } else {
            const pushY = overlapY / 2 + 2;
            const sign = dy >= 0 ? 1 : -1;
            posArr[j].y += sign * pushY;
            posArr[i].y -= sign * pushY;
          }
        }
      }
    }
    if (!moved) break;
  }

  compNodes.forEach((gIdx, lIdx) => {
    result.set(gIdx, { x: posArr[lIdx].x, y: posArr[lIdx].y });
  });
  return result;
}

/**
 * Computes a deterministic, component-aware, hierarchical multi-voltage SLD layout.
 * Always uses ALL canonical branches regardless of breaker state so distances stay locked.
 */
function computeGridLayout(currentBuses: BusData[], currentLines: LineData[]): Record<number, Point> {
  const N = currentBuses.length;
  if (N === 0) return {};

  const idToIndex = new Map<number, number>();
  currentBuses.forEach((b, i) => idToIndex.set(b.id, i));

  const adj: number[][] = Array.from({ length: N }, () => []);
  const edgePairs: CanonicalEdge[] = [];
  const seenEdges = new Set<string>();

  const sortedLines = [...currentLines].sort((a, b) => a.id - b.id);
  sortedLines.forEach((l) => {
    const u = idToIndex.get(l.from_bus);
    const v = idToIndex.get(l.to_bus);
    if (u !== undefined && v !== undefined && u !== v) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      if (!seenEdges.has(key)) {
        seenEdges.add(key);
        adj[u].push(v);
        adj[v].push(u);
        const isTx =
          Boolean(l.is_transformer) ||
          Math.abs((currentBuses[u]?.vn_kv ?? 330) - (currentBuses[v]?.vn_kv ?? 330)) > 1;
        edgePairs.push({ u, v, isTx });
      }
    }
  });

  // Partition into connected components (sorted largest -> smallest)
  const visited = new Set<number>();
  const components: number[][] = [];
  for (let i = 0; i < N; i++) {
    if (visited.has(i)) continue;
    const comp: number[] = [];
    const queue = [i];
    visited.add(i);
    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      for (const nbr of adj[curr]) {
        if (!visited.has(nbr)) {
          visited.add(nbr);
          queue.push(nbr);
        }
      }
    }
    components.push(comp);
  }
  components.sort((a, b) => b.length - a.length || a[0] - b[0]);

  const finalPositions: Record<number, Point> = {};

  if (components.length === 1) {
    const placed = layoutComponentNodes(components[0], currentBuses, adj, edgePairs);
    placed.forEach((pt, gIdx) => {
      finalPositions[currentBuses[gIdx].id] = {
        x: Math.round(pt.x + 820),
        y: Math.round(pt.y + 500),
      };
    });
    return finalPositions;
  }

  // Multi-component shelf packing (multi-bus islands + compact bottom grid for isolated buses)
  const multiComps = components.filter((c) => c.length >= 2);
  const singleNodes = components.filter((c) => c.length === 1).map((c) => c[0]);

  interface PackedBox {
    width: number;
    height: number;
    nodes: Array<{ gIdx: number; x: number; y: number }>;
  }

  const boxes: PackedBox[] = [];

  for (const comp of multiComps) {
    const placed = layoutComponentNodes(comp, currentBuses, adj, edgePairs);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    placed.forEach((pt) => {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    });
    const nodes: Array<{ gIdx: number; x: number; y: number }> = [];
    placed.forEach((pt, gIdx) => {
      nodes.push({ gIdx, x: pt.x - minX, y: pt.y - minY });
    });
    boxes.push({
      width: Math.max(140, maxX - minX + 120),
      height: Math.max(90, maxY - minY + 100),
      nodes,
    });
  }

  if (singleNodes.length > 0) {
    const cols = Math.min(8, Math.max(4, Math.ceil(Math.sqrt(singleNodes.length * 1.6))));
    const cellW = 165;
    const cellH = 90;
    const nodes = singleNodes.map((gIdx, idx) => ({
      gIdx,
      x: (idx % cols) * cellW,
      y: Math.floor(idx / cols) * cellH,
    }));
    boxes.push({
      width: Math.min(cols, singleNodes.length) * cellW + 80,
      height: Math.ceil(singleNodes.length / cols) * cellH + 60,
      nodes,
    });
  }

  const totalArea = boxes.reduce((acc, b) => acc + (b.width + 110) * (b.height + 110), 0);
  const targetRowWidth = Math.max(
    1600,
    boxes[0]?.width ?? 1600,
    Math.sqrt(totalArea * 1.8)
  );
  const gutter = 110;
  let cursorX = 120;
  let cursorY = 120;
  let rowHeight = 0;

  for (const box of boxes) {
    if (cursorX > 120 && cursorX + box.width > targetRowWidth) {
      cursorX = 120;
      cursorY += rowHeight + gutter;
      rowHeight = 0;
    }
    for (const item of box.nodes) {
      finalPositions[currentBuses[item.gIdx].id] = {
        x: Math.round(cursorX + item.x),
        y: Math.round(cursorY + item.y),
      };
    }
    cursorX += box.width + gutter;
    rowHeight = Math.max(rowHeight, box.height);
  }

  return finalPositions;
}

export const SingleLineDiagram: React.FC<SingleLineDiagramProps> = ({
  buses = [],
  lines = [],
  trippedLines = [],
  toggleLine,
  resetTrippedLines,
  selectedBusId,
  setSelectedBusId,
  modelName,
}) => {
  const [viewStyle, setViewStyle] = useState<'orthogonal' | 'direct'>('orthogonal');
  const [animateFlowOverride, setAnimateFlowOverride] = useState<{
    model: string;
    enabled: boolean;
  } | null>(null);
  const [showFlowLabels, setShowFlowLabels] = useState<boolean>(true);
  const [voltageFilter, setVoltageFilter] = useState<number | 'ALL'>('ALL');
  const [selectedRegion, setSelectedRegion] = useState<{ model: string; id: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [hoveredLineId, setHoveredLineId] = useState<number | null>(null);

  // Viewport transform state
  const [scale, setScale] = useState<number>(0.85);
  const [pan, setPan] = useState<Point>({ x: 80, y: 60 });
  const [isPanning, setIsPanning] = useState<boolean>(false);
  const panStartRef = useRef<Point>({ x: 0, y: 0 });

  // Draggable bus coordinates (strictly locked across breaker toggles and re-solves)
  const [busPositions, setBusPositions] = useState<Record<number, Point>>({});
  const busPositionsRef = useRef<Record<number, Point>>({});
  const busesRef = useRef<BusData[]>(buses);
  const linesRef = useRef<LineData[]>(lines);

  const [draggingBusId, setDraggingBusId] = useState<number | null>(null);
  const draggingBusIdRef = useRef<number | null>(null);
  const dragOffsetRef = useRef<Point>({ x: 0, y: 0 });
  const hasDraggedRef = useRef<boolean>(false);
  const rafRef = useRef<number | null>(null);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const currentModelRef = useRef<string>('');

  const scaleRef = useRef<number>(scale);
  const panRef = useRef<Point>(pan);

  useEffect(() => {
    busPositionsRef.current = busPositions;
    busesRef.current = buses;
    linesRef.current = lines;
    scaleRef.current = scale;
    panRef.current = pan;
  }, [busPositions, buses, lines, scale, pan]);

  // Default animated flow particles off on massive networks (>150 branches) for crisp 60 FPS overview
  const animateFlow =
    animateFlowOverride && animateFlowOverride.model === modelName
      ? animateFlowOverride.enabled
      : lines.length <= 150;

  const trippedSet = useMemo(() => new Set(trippedLines), [trippedLines]);
  const selectedBus = useMemo(
    () => (selectedBusId === null ? null : buses.find((b) => b.id === selectedBusId) ?? null),
    [buses, selectedBusId]
  );
  const hoveredLine = useMemo(
    () => (hoveredLineId === null ? null : lines.find((l) => l.id === hoveredLineId) ?? null),
    [lines, hoveredLineId]
  );
  const busById = useMemo(() => {
    const map = new Map<number, BusData>();
    buses.forEach((b) => map.set(b.id, b));
    return map;
  }, [buses]);

  // Regional catchment / island partitions for isolated region focus on large or multi-island grids
  const focusRegions = useMemo(() => {
    if (buses.length <= 80) return [];
    const adjIds = new Map<number, number[]>();
    buses.forEach((b) => adjIds.set(b.id, []));
    lines.forEach((l) => {
      adjIds.get(l.from_bus)?.push(l.to_bus);
      adjIds.get(l.to_bus)?.push(l.from_bus);
    });

    // 1. Disconnected multi-island grids -> partition by connected components
    const visited = new Set<number>();
    const comps: number[][] = [];
    for (const b of buses) {
      if (visited.has(b.id)) continue;
      const comp: number[] = [];
      const q = [b.id];
      visited.add(b.id);
      while (q.length > 0) {
        const curr = q.shift()!;
        comp.push(curr);
        for (const nbr of adjIds.get(curr) || []) {
          if (!visited.has(nbr)) {
            visited.add(nbr);
            q.push(nbr);
          }
        }
      }
      comps.push(comp);
    }

    if (comps.filter((c) => c.length >= 2).length > 1) {
      return comps
        .filter((c) => c.length >= 2)
        .sort((a, b) => b.length - a.length)
        .map((c) => {
          const hubId = c.reduce((best, id) =>
            (adjIds.get(id)?.length || 0) > (adjIds.get(best)?.length || 0) ? id : best
          );
          const hub = busById.get(hubId);
          return {
            id: `comp-${hubId}`,
            name: hub?.name || `Bus #${hubId}`,
            label: `${hub?.name || `Bus #${hubId}`} (${Math.round(hub?.vn_kv || 132)} kV • ${c.length})`,
            busIds: c,
            busIdSet: new Set(c),
          };
        });
    }

    // 2. Unified multi-voltage grids (e.g. 330/132 kV) -> multi-source BFS HV catchment per 330 kV hub
    const maxKv = Math.max(...buses.map((b) => Math.round(b.vn_kv || 330)));
    const hvBuses = buses.filter((b) => Math.round(b.vn_kv || 330) >= maxKv * 0.8);
    const lvBuses = buses.filter((b) => Math.round(b.vn_kv || 330) < maxKv * 0.8);

    if (hvBuses.length >= 4 && lvBuses.length >= 8) {
      const ownerHv = new Map<number, number>();
      const dist = new Map<number, number>();
      const queue: number[] = [];

      hvBuses.forEach((hb) => {
        ownerHv.set(hb.id, hb.id);
        dist.set(hb.id, 0);
        queue.push(hb.id);
      });

      let head = 0;
      while (head < queue.length) {
        const curr = queue[head++];
        const currDist = dist.get(curr) ?? 0;
        const currOwner = ownerHv.get(curr)!;
        for (const nbr of adjIds.get(curr) || []) {
          if (!dist.has(nbr)) {
            dist.set(nbr, currDist + 1);
            ownerHv.set(nbr, currOwner);
            queue.push(nbr);
          }
        }
      }

      const groups = new Map<number, number[]>();
      buses.forEach((b) => {
        const owner = ownerHv.get(b.id);
        if (owner === undefined) return;
        if (!groups.has(owner)) groups.set(owner, []);
        groups.get(owner)!.push(b.id);
      });

      return Array.from(groups.entries())
        .filter(([, ids]) => ids.length >= 2)
        .map(([hubId, ids]) => {
          const hub = busById.get(hubId);
          const hubName = hub?.name || `Bus #${hubId}`;
          return {
            id: `hub-${hubId}`,
            name: `${hubName} Area`,
            label: `${hubName} Area (${ids.length} buses)`,
            busIds: ids,
            busIdSet: new Set(ids),
          };
        })
        .sort((a, b) => b.busIds.length - a.busIds.length || a.name.localeCompare(b.name));
    }

    // 3. Large single-voltage grid -> high-degree hub 2-hop neighborhoods
    const candidates = buses.filter((b) => (adjIds.get(b.id)?.length || 0) >= 4);
    return candidates
      .map((hub) => {
        const hood = new Set<number>([hub.id]);
        (adjIds.get(hub.id) || []).forEach((n1) => {
          hood.add(n1);
          (adjIds.get(n1) || []).forEach((n2) => hood.add(n2));
        });
        const ids = Array.from(hood);
        return {
          id: `hub-${hub.id}`,
          name: `${hub.name} Area`,
          label: `${hub.name} Area (${ids.length} buses)`,
          busIds: ids,
          busIdSet: hood,
        };
      })
      .sort((a, b) => b.busIds.length - a.busIds.length)
      .slice(0, 18);
  }, [buses, lines, busById]);

  const activeRegion = useMemo(
    () =>
      !selectedRegion || selectedRegion.model !== modelName
        ? null
        : focusRegions.find((r) => r.id === selectedRegion.id) ?? null,
    [selectedRegion, modelName, focusRegions]
  );

  const regionScopedBuses = useMemo(() => {
    if (!activeRegion) return buses;
    return buses.filter((b) => activeRegion.busIdSet.has(b.id));
  }, [buses, activeRegion]);

  // Distinct nominal voltage classes for multi-voltage filtering (e.g. 330 kV vs 132 kV)
  const voltageClasses = useMemo(() => {
    const counts = new Map<number, number>();
    buses.forEach((b) => {
      const kv = Math.round(b.vn_kv || 330);
      counts.set(kv, (counts.get(kv) || 0) + 1);
    });
    return Array.from(counts.entries())
      .map(([kv, count]) => ({ kv, count }))
      .sort((a, b) => b.kv - a.kv);
  }, [buses]);

  const regionVoltageCountMap = useMemo(() => {
    const counts = new Map<number, number>();
    regionScopedBuses.forEach((b) => {
      const kv = Math.round(b.vn_kv || 330);
      counts.set(kv, (counts.get(kv) || 0) + 1);
    });
    return counts;
  }, [regionScopedBuses]);

  const effectiveVoltageFilter: number | 'ALL' =
    voltageFilter !== 'ALL' && voltageClasses.some((vc) => vc.kv === voltageFilter)
      ? voltageFilter
      : 'ALL';

  const visibleBuses = useMemo(() => {
    if (effectiveVoltageFilter === 'ALL') return regionScopedBuses;
    return regionScopedBuses.filter(
      (b) => Math.round(b.vn_kv || 330) === effectiveVoltageFilter
    );
  }, [regionScopedBuses, effectiveVoltageFilter]);

  const visibleBusIdSet = useMemo(
    () => new Set(visibleBuses.map((b) => b.id)),
    [visibleBuses]
  );

  const visibleLines = useMemo(() => {
    if (!activeRegion && effectiveVoltageFilter === 'ALL') return lines;
    return lines.filter(
      (l) => visibleBusIdSet.has(l.from_bus) && visibleBusIdSet.has(l.to_bus)
    );
  }, [lines, activeRegion, effectiveVoltageFilter, visibleBusIdSet]);

  const txCount = useMemo(
    () => visibleLines.filter((l) => l.is_transformer).length,
    [visibleLines]
  );

  const isFiltered = activeRegion !== null || effectiveVoltageFilter !== 'ALL';

  const computeLayout = useCallback((): Record<number, Point> => {
    return computeGridLayout(busesRef.current, linesRef.current);
  }, []);

  /** Fits the viewport cleanly around a given subset of bus IDs (or all buses if omitted). */
  const fitBusIds = useCallback((targetIds?: number[], maxZoom = 1.35) => {
    const posMap = busPositionsRef.current;
    const pts = targetIds
      ? targetIds.map((id) => posMap[id]).filter((p): p is Point => Boolean(p))
      : Object.values(posMap);
    if (pts.length === 0) return;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    pts.forEach((p) => {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    });

    const padX = 120;
    const padY = 100;
    const w = Math.max(160, maxX - minX + padX * 2);
    const h = Math.max(140, maxY - minY + padY * 2);
    const containerW = containerRef.current?.clientWidth || 1200;
    const containerH = containerRef.current?.clientHeight || 740;

    // Fit full grid down to 6% so 369-bus national networks never clip edges
    const fitScale = Math.min(containerW / w, containerH / h, maxZoom);
    const newScale = Math.max(0.06, fitScale);
    const newPan = {
      x: (containerW - (maxX - minX) * newScale) / 2 - minX * newScale,
      y: (containerH - (maxY - minY) * newScale) / 2 - minY * newScale,
    };

    setScale(newScale);
    setPan(newPan);
    scaleRef.current = newScale;
    panRef.current = newPan;
  }, []);

  const handleAutoFit = useCallback(() => {
    if (!isFiltered) {
      fitBusIds();
    } else {
      fitBusIds(visibleBuses.map((b) => b.id));
    }
  }, [isFiltered, visibleBuses, fitBusIds]);

  /** Zooms smoothly around the center of the viewport canvas. */
  const zoomByFactor = useCallback((factor: number) => {
    const container = containerRef.current;
    const cx = (container?.clientWidth || 1200) / 2;
    const cy = (container?.clientHeight || 820) / 2;
    const currScale = scaleRef.current;
    const currPan = panRef.current;
    const nextScale = Math.min(3.5, Math.max(0.06, currScale * factor));
    const worldX = (cx - currPan.x) / currScale;
    const worldY = (cy - currPan.y) / currScale;
    const nextPan = {
      x: cx - worldX * nextScale,
      y: cy - worldY * nextScale,
    };
    setScale(nextScale);
    setPan(nextPan);
    scaleRef.current = nextScale;
    panRef.current = nextPan;
  }, []);

  // Recompute layout ONLY when switching models or placing genuinely brand-new buses
  // (NEVER re-runs on breaker trips, reclosures, or AC re-solves!)
  const busIdSignature = useMemo(
    () =>
      buses
        .map((b) => b.id)
        .sort((a, b) => a - b)
        .join(','),
    [buses]
  );

  useEffect(() => {
    if (!busesRef.current || busesRef.current.length === 0) return;

    const isNewModel = currentModelRef.current !== modelName;
    currentModelRef.current = modelName;
    const storageKey = `ml4ps_sld_pos_v4_${modelName || 'default'}`;

    const existing = busPositionsRef.current;
    const currentBusList = busesRef.current;

    if (
      !isNewModel &&
      Object.keys(existing).length > 0 &&
      currentBusList.every((b) => existing[b.id] !== undefined)
    ) {
      return;
    }

    let fitTimer: ReturnType<typeof setTimeout> | null = null;
    const frameId = requestAnimationFrame(() => {
      // If same model gained newly planned buses, keep every existing bus locked in place
      if (!isNewModel && Object.keys(existing).length > 0) {
        const merged = { ...existing };
        const pts = Object.values(existing);
        const maxX = pts.reduce((m, p) => Math.max(m, p.x), 800);
        const avgY = pts.reduce((s, p) => s + p.y, 0) / Math.max(1, pts.length);
        let added = 0;
        currentBusList.forEach((b) => {
          if (merged[b.id] === undefined) {
            merged[b.id] = { x: Math.round(maxX + 160), y: Math.round(avgY + added * 95) };
            added++;
          }
        });
        busPositionsRef.current = merged;
        setBusPositions(merged);
        if (typeof window !== 'undefined') {
          try {
            localStorage.setItem(storageKey, JSON.stringify(merged));
          } catch {}
        }
        return;
      }

      if (typeof window !== 'undefined') {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          try {
            const parsed = JSON.parse(saved);
            if (currentBusList.every((b) => parsed[b.id] !== undefined)) {
              busPositionsRef.current = parsed;
              setBusPositions(parsed);
              if (isNewModel) {
                fitTimer = setTimeout(() => fitBusIds(), 60);
              }
              return;
            }
          } catch {}
        }
      }

      const layout = computeLayout();
      busPositionsRef.current = layout;
      setBusPositions(layout);

      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem(storageKey, JSON.stringify(layout));
        } catch {}
      }
      fitTimer = setTimeout(() => fitBusIds(), 80);
    });

    return () => {
      cancelAnimationFrame(frameId);
      if (fitTimer) clearTimeout(fitTimer);
    };
  }, [modelName, busIdSignature, computeLayout, fitBusIds]);

  // Non-passive wheel zoom centered on cursor
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const rect = container.getBoundingClientRect();
      const mouseX = e.clientX - rect.left;
      const mouseY = e.clientY - rect.top;

      let zoomFactor: number;
      if (e.ctrlKey) {
        const clampedDelta = Math.max(-30, Math.min(30, e.deltaY));
        zoomFactor = Math.exp(-clampedDelta * 0.005);
      } else {
        const clampedDelta = Math.max(-80, Math.min(80, e.deltaY));
        zoomFactor = Math.exp(-clampedDelta * 0.0018);
      }

      zoomFactor = Math.min(1.06, Math.max(0.94, zoomFactor));

      const currScale = scaleRef.current;
      const currPan = panRef.current;
      const nextScale = Math.min(3.5, Math.max(0.06, currScale * zoomFactor));

      const mouseWorldX = (mouseX - currPan.x) / currScale;
      const mouseWorldY = (mouseY - currPan.y) / currScale;

      const nextPan = {
        x: mouseX - mouseWorldX * nextScale,
        y: mouseY - mouseWorldY * nextScale,
      };

      setScale(nextScale);
      setPan(nextPan);
      scaleRef.current = nextScale;
      panRef.current = nextPan;
    };

    container.addEventListener('wheel', handleNativeWheel, { passive: false });
    return () => container.removeEventListener('wheel', handleNativeWheel);
  }, []);

  const getSvgCoordinates = useCallback((clientX: number, clientY: number): Point => {
    if (!svgRef.current) return { x: 0, y: 0 };
    const rect = svgRef.current.getBoundingClientRect();
    return {
      x: (clientX - rect.left - panRef.current.x) / scaleRef.current,
      y: (clientY - rect.top - panRef.current.y) / scaleRef.current,
    };
  }, []);

  // Window-level mouse drag and pan listeners throttled to animation frames
  useEffect(() => {
    const handleWindowMouseMove = (e: MouseEvent) => {
      const activeBusId = draggingBusIdRef.current;
      if (activeBusId === null && !isPanning) return;

      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      const clientX = e.clientX;
      const clientY = e.clientY;

      rafRef.current = requestAnimationFrame(() => {
        if (draggingBusIdRef.current !== null) {
          hasDraggedRef.current = true;
          const busId = draggingBusIdRef.current;
          const mouseWorld = getSvgCoordinates(clientX, clientY);
          const newPos = {
            x: mouseWorld.x - dragOffsetRef.current.x,
            y: mouseWorld.y - dragOffsetRef.current.y,
          };
          setBusPositions((prev) => {
            const next = { ...prev, [busId]: newPos };
            busPositionsRef.current = next;
            return next;
          });
        } else if (isPanning) {
          const nextPan = {
            x: clientX - panStartRef.current.x,
            y: clientY - panStartRef.current.y,
          };
          setPan(nextPan);
          panRef.current = nextPan;
        }
      });
    };

    const handleWindowMouseUp = () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      if (isPanning) setIsPanning(false);
      if (draggingBusIdRef.current !== null) {
        draggingBusIdRef.current = null;
        setDraggingBusId(null);
        if (typeof window !== 'undefined' && modelName) {
          try {
            localStorage.setItem(
              `ml4ps_sld_pos_v4_${modelName}`,
              JSON.stringify(busPositionsRef.current)
            );
          } catch {}
        }
      }
    };

    window.addEventListener('mousemove', handleWindowMouseMove);
    window.addEventListener('mouseup', handleWindowMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [isPanning, modelName, getSvgCoordinates]);

  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    setIsPanning(true);
    panStartRef.current = { x: e.clientX - panRef.current.x, y: e.clientY - panRef.current.y };
  };

  const handleBusMouseDown = (e: React.MouseEvent, busId: number) => {
    e.stopPropagation();
    if (e.button !== 0) return;

    const mouseWorld = getSvgCoordinates(e.clientX, e.clientY);
    const busPos = busPositionsRef.current[busId] || { x: 200, y: 200 };

    draggingBusIdRef.current = busId;
    setDraggingBusId(busId);
    hasDraggedRef.current = false;
    dragOffsetRef.current = {
      x: mouseWorld.x - busPos.x,
      y: mouseWorld.y - busPos.y,
    };
  };

  const handleResetLayout = () => {
    if (typeof window !== 'undefined' && modelName) {
      localStorage.removeItem(`ml4ps_sld_pos_v4_${modelName}`);
    }
    const fresh = computeLayout();
    setBusPositions(fresh);
    busPositionsRef.current = fresh;
    if (typeof window !== 'undefined' && modelName) {
      try {
        localStorage.setItem(`ml4ps_sld_pos_v4_${modelName}`, JSON.stringify(fresh));
      } catch {}
    }
    setTimeout(() => {
      if (isFiltered) {
        fitBusIds(visibleBuses.map((b) => b.id));
      } else {
        fitBusIds();
      }
    }, 60);
  };

  const handleSearchSelect = (busId: number) => {
    const bus = busById.get(busId);
    if (activeRegion && !activeRegion.busIdSet.has(busId)) {
      setSelectedRegion(null);
    }
    if (
      bus &&
      effectiveVoltageFilter !== 'ALL' &&
      Math.round(bus.vn_kv || 330) !== effectiveVoltageFilter
    ) {
      setVoltageFilter('ALL');
    }
    const pos = busPositions[busId];
    if (pos && containerRef.current) {
      const containerW = containerRef.current.clientWidth;
      const containerH = containerRef.current.clientHeight;
      const targetScale = Math.max(scaleRef.current, 0.9);
      const nextPan = {
        x: containerW / 2 - pos.x * targetScale,
        y: containerH / 2 - pos.y * targetScale,
      };
      setScale(targetScale);
      setPan(nextPan);
      scaleRef.current = targetScale;
      panRef.current = nextPan;
      setSelectedBusId(busId);
    }
  };

  const exportAsPNG = () => {
    if (!svgRef.current) return;
    const svgStr = serializeSvgWithBounds(svgRef.current);
    const canvas = document.createElement('canvas');
    canvas.width = 3000;
    canvas.height = 2000;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    const svgBlob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(svgBlob);

    img.onload = () => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const a = document.createElement('a');
      a.href = canvas.toDataURL('image/png');
      a.download = `SLD_${modelName || 'Grid'}.png`;
      a.click();
      URL.revokeObjectURL(url);
    };
    img.src = url;
  };

  const exportAsSVG = () => {
    if (!svgRef.current) return;
    const source = serializeSvgWithBounds(svgRef.current);
    const blob = new Blob([source], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SLD_${modelName || 'Grid'}.svg`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const exportAsCSV = () => {
    const rows = [
      'ELEMENT,ID,NAME,FROM_BUS,TO_BUS,FLOW_MW,LOADING_PERCENT,VOLTAGE_PU,ANGLE_DEG,STATUS',
    ];
    buses.forEach((b) => {
      rows.push(
        `BUS,#${b.id},"${b.name.replace(/"/g, '""')}",-,-,${b.p_mw ?? 0},-,${(b.v_pu ?? 1.0).toFixed(
          3
        )},${(b.va_deg ?? 0.0).toFixed(2)},${b.in_service === false ? 'ISOLATED' : 'OPERATIONAL'}`
      );
    });
    lines.forEach((l) => {
      const isTripped = trippedSet.has(l.id) || l.in_service === false;
      const flow = l.flow_mw ?? l.p_mw ?? 0;
      const load = l.loading_percent ?? 0;
      rows.push(
        `${l.is_transformer ? 'TRANSFORMER' : 'LINE'},#${l.id},"${l.name.replace(/"/g, '""')}",#${
          l.from_bus
        },#${l.to_bus},${isTripped ? 0 : flow.toFixed(1)},${
          isTripped ? 0 : load.toFixed(1)
        }%,-,-,${isTripped ? 'OPEN' : 'IN_SERVICE'}`
      );
    });

    const blob = new Blob([rows.join('\n') + '\n'], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Topology_${modelName || 'Grid'}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  // Canonical topology maps sorted by line ID — strictly independent of tripped/open state
  // so opening a line NEVER shifts parallel circuit spacing, busbar widths, or decorator angles!
  const canonicalTopologyKey = useMemo(
    () =>
      [...lines]
        .sort((a, b) => a.id - b.id)
        .map((l) => `${l.id}:${l.from_bus}-${l.to_bus}`)
        .join('|'),
    [lines]
  );

  const busHalfWidths = useMemo(() => {
    const degree = new Map<number, number>();
    lines.forEach((l) => {
      degree.set(l.from_bus, (degree.get(l.from_bus) || 0) + 1);
      degree.set(l.to_bus, (degree.get(l.to_bus) || 0) + 1);
    });
    const widths: Record<number, number> = {};
    buses.forEach((b) => {
      const deg = degree.get(b.id) || 1;
      widths[b.id] = Math.min(54, Math.max(32, 24 + deg * 4.5));
    });
    return widths;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busIdSignature, canonicalTopologyKey]);

  const busNeighborsMap = useMemo(() => {
    const map = new Map<number, number[]>();
    lines.forEach((l) => {
      if (!map.has(l.from_bus)) map.set(l.from_bus, []);
      if (!map.has(l.to_bus)) map.set(l.to_bus, []);
      map.get(l.from_bus)!.push(l.to_bus);
      map.get(l.to_bus)!.push(l.from_bus);
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonicalTopologyKey]);

  const busDecoratorAngles = useMemo(() => {
    const result: Record<number, { genAngle: number; loadAngle: number }> = {};
    buses.forEach((b) => {
      const bPos = busPositions[b.id];
      if (!bPos) return;
      const nbrIds = busNeighborsMap.get(b.id) || [];
      const nbrPositions: Point[] = [];
      for (const nid of nbrIds) {
        const np = busPositions[nid];
        if (np) nbrPositions.push(np);
      }
      result[b.id] = computeDecoratorAngles(bPos, nbrPositions);
    });
    return result;
  }, [buses, busNeighborsMap, busPositions]);

  // Deterministic parallel circuit lane offsets and rank fractions (immutable on trip/reclose)
  const { multiLineOffsets, parallelMeta } = useMemo(() => {
    const corridorMap = new Map<string, number[]>();
    [...lines]
      .sort((a, b) => a.id - b.id)
      .forEach((l) => {
        const key =
          l.from_bus < l.to_bus ? `${l.from_bus}_${l.to_bus}` : `${l.to_bus}_${l.from_bus}`;
        if (!corridorMap.has(key)) corridorMap.set(key, []);
        corridorMap.get(key)!.push(l.id);
      });

    const offsetMap = new Map<number, number>();
    const metaMap = new Map<number, { idx: number; count: number }>();
    corridorMap.forEach((lineIds) => {
      const count = lineIds.length;
      lineIds.forEach((id, idx) => {
        offsetMap.set(id, (idx - (count - 1) / 2) * 14);
        metaMap.set(id, { idx, count });
      });
    });
    return { multiLineOffsets: offsetMap, parallelMeta: metaMap };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canonicalTopologyKey]);

  /**
   * Computes deterministic, busbar-anchored SVG geometry for every branch with
   * busbar obstacle avoidance and horizontal channel staggering in Orthogonal mode.
   * Depends ONLY on busPositions, viewStyle, and canonical topology — NEVER on breaker state!
   */
  const branchGeometries = useMemo(() => {
    const map = new Map<number, BranchGeometry>();
    const sorted = [...lines].sort((a, b) => a.id - b.id);
    const allBusEntries = Object.entries(busPositions).map(([idStr, p]) => ({
      id: Number(idStr),
      x: p.x,
      y: p.y,
      hw: busHalfWidths[Number(idStr)] ?? 36,
    }));

    // Track occupied horizontal channels so distinct corridors never stack on the same Y
    const usedHorizChannels: Array<{ y: number; xMin: number; xMax: number }> = [];
    const enableChannelStagger = sorted.length <= 220;

    const resolveClearMidY = (
      candidateY: number,
      xA: number,
      xB: number,
      busA: number,
      busB: number
    ): number => {
      const xMin = Math.min(xA, xB);
      const xMax = Math.max(xA, xB);
      const isBlocked = (yVal: number): boolean => {
        for (const b of allBusEntries) {
          if (b.id === busA || b.id === busB) continue;
          if (b.x + b.hw + 14 >= xMin && b.x - b.hw - 14 <= xMax && Math.abs(b.y - yVal) < 28) {
            return true;
          }
        }
        if (enableChannelStagger) {
          for (const ch of usedHorizChannels) {
            if (ch.xMax + 8 >= xMin && ch.xMin - 8 <= xMax && Math.abs(ch.y - yVal) < 11) {
              return true;
            }
          }
        }
        return false;
      };

      let bestY = candidateY;
      if (isBlocked(bestY)) {
        const maxSteps = enableChannelStagger ? 8 : 5;
        for (let step = 1; step <= maxSteps; step++) {
          const up = candidateY - step * 13;
          if (!isBlocked(up)) {
            bestY = up;
            break;
          }
          const down = candidateY + step * 13;
          if (!isBlocked(down)) {
            bestY = down;
            break;
          }
        }
      }
      if (enableChannelStagger && xMax - xMin > 12) {
        usedHorizChannels.push({ y: bestY, xMin, xMax });
      }
      return bestY;
    };

    // Pre-assign clean horizontal pin X slots on top/bottom faces for orthogonal routing
    const pinSlotX = new Map<string, number>();
    if (viewStyle === 'orthogonal') {
      const busSides = new Map<string, Array<{ lineId: number; otherX: number }>>();
      sorted.forEach((l) => {
        const pA = busPositions[l.from_bus];
        const pB = busPositions[l.to_bus];
        if (!pA || !pB) return;
        const sideA = pB.y >= pA.y ? 'bottom' : 'top';
        const sideB = pA.y >= pB.y ? 'bottom' : 'top';
        const keyA = `${l.from_bus}_${sideA}`;
        const keyB = `${l.to_bus}_${sideB}`;
        if (!busSides.has(keyA)) busSides.set(keyA, []);
        if (!busSides.has(keyB)) busSides.set(keyB, []);
        busSides.get(keyA)!.push({ lineId: l.id, otherX: pB.x });
        busSides.get(keyB)!.push({ lineId: l.id, otherX: pA.x });
      });

      busSides.forEach((entries, sideKey) => {
        const busId = Number(sideKey.split('_')[0]);
        const bPos = busPositions[busId];
        if (!bPos) return;
        const halfW = (busHalfWidths[busId] ?? 36) - 6;
        entries.sort((a, b) => a.otherX - b.otherX || a.lineId - b.lineId);
        const count = entries.length;
        entries.forEach((entry, idx) => {
          const frac = count === 1 ? 0 : (idx / (count - 1)) * 2 - 1;
          pinSlotX.set(`${entry.lineId}_${busId}`, bPos.x + frac * halfW);
        });
      });
    }

    sorted.forEach((line) => {
      const rawPosA = busPositions[line.from_bus];
      const rawPosB = busPositions[line.to_bus];
      if (!rawPosA || !rawPosB) return;

      const canonicalFlip = line.from_bus > line.to_bus ? -1 : 1;
      const laneOffset = (multiLineOffsets.get(line.id) || 0) * canonicalFlip;
      const pMeta = parallelMeta.get(line.id) || { idx: 0, count: 1 };
      // Stagger parallel circuit pills along the branch so adjacent circuits never overlap badges
      const anchorFrac = pMeta.count > 1 ? (pMeta.idx + 1) / (pMeta.count + 1) : 0.5;
      const halfWA = busHalfWidths[line.from_bus] ?? 36;
      const halfWB = busHalfWidths[line.to_bus] ?? 36;

      if (viewStyle === 'orthogonal') {
        const xA = pinSlotX.get(`${line.id}_${line.from_bus}`) ?? rawPosA.x;
        const xB = pinSlotX.get(`${line.id}_${line.to_bus}`) ?? rawPosB.x;
        const yA = rawPosB.y >= rawPosA.y ? rawPosA.y + 3.5 : rawPosA.y - 3.5;
        const yB = rawPosA.y >= rawPosB.y ? rawPosB.y + 3.5 : rawPosB.y - 3.5;

        const rawMidY =
          Math.abs(rawPosA.y - rawPosB.y) < 18
            ? rawPosA.y + (laneOffset !== 0 ? laneOffset * 1.4 : -28)
            : (yA + yB) / 2 + laneOffset * 0.55;
        const midY = resolveClearMidY(rawMidY, xA, xB, line.from_bus, line.to_bus);

        const pathData = `M ${xA} ${yA} L ${xA} ${midY} L ${xB} ${midY} L ${xB} ${yB}`;
        const reversePathData = `M ${xB} ${yB} L ${xB} ${midY} L ${xA} ${midY} L ${xA} ${yA}`;
        const seg1 = Math.abs(midY - yA);
        const seg2 = Math.abs(xB - xA);
        const seg3 = Math.abs(yB - midY);
        const pixelLength = seg1 + seg2 + seg3;

        // Place breaker & MW badge on the longest clear straight segment
        let anchorX = xA + (xB - xA) * anchorFrac;
        let anchorY = midY;
        if (seg2 < 52 && seg1 >= seg3 && seg1 >= seg2) {
          anchorX = xA;
          anchorY = yA + (midY - yA) * anchorFrac;
        } else if (seg2 < 52 && seg3 > seg1) {
          anchorX = xB;
          anchorY = midY + (yB - midY) * anchorFrac;
        }

        map.set(line.id, {
          pathData,
          reversePathData,
          anchorX,
          anchorY,
          badgeAngleDeg: 0,
          textFlipped: false,
          pixelLength,
        });
      } else {
        // Direct mode: anchor parallel lines cleanly inside the busbar width (never floating!)
        const cdx = rawPosB.x - rawPosA.x;
        const cdy = rawPosB.y - rawPosA.y;
        const cLen = Math.hypot(cdx, cdy) || 1;
        const normX = -cdy / cLen;

        const attachA = {
          x: Math.max(
            rawPosA.x - halfWA + 4,
            Math.min(rawPosA.x + halfWA - 4, rawPosA.x + normX * laneOffset)
          ),
          y: rawPosA.y + (cdy >= 0 ? 3.5 : -3.5),
        };
        const attachB = {
          x: Math.max(
            rawPosB.x - halfWB + 4,
            Math.min(rawPosB.x + halfWB - 4, rawPosB.x + normX * laneOffset)
          ),
          y: rawPosB.y + (cdy >= 0 ? -3.5 : 3.5),
        };

        const posA = Math.abs(laneOffset) > 0 ? attachA : getBusBorderPoint(rawPosA, rawPosB, halfWA, 4);
        const posB = Math.abs(laneOffset) > 0 ? attachB : getBusBorderPoint(rawPosB, rawPosA, halfWB, 4);

        const dx = posB.x - posA.x;
        const dy = posB.y - posA.y;
        const pixelLength = Math.hypot(dx, dy);
        const angleDeg = (Math.atan2(dy, dx) * 180) / Math.PI;
        const textFlipped = angleDeg > 90 || angleDeg < -90;

        map.set(line.id, {
          pathData: `M ${posA.x} ${posA.y} L ${posB.x} ${posB.y}`,
          reversePathData: `M ${posB.x} ${posB.y} L ${posA.x} ${posA.y}`,
          anchorX: posA.x + dx * anchorFrac,
          anchorY: posA.y + dy * anchorFrac,
          badgeAngleDeg: angleDeg,
          textFlipped,
          pixelLength,
        });
      }
    });

    return map;
  }, [lines, busPositions, viewStyle, busHalfWidths, multiLineOffsets, parallelMeta]);

  const showDetailedBadges = showFlowLabels && scale >= 0.32;
  const showBusSubLabels = scale >= 0.22;
  const maxGridKv = voltageClasses[0]?.kv ?? 330;

  return (
    <div className="space-y-3 max-w-7xl mx-auto py-1">
      {/* Toolbar */}
      <div className="flex flex-col gap-2.5 pb-2.5 border-b border-slate-200">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-xs text-slate-600 font-semibold">
              {modelName} • {visibleBuses.length}
              {isFiltered ? `/${buses.length}` : ''} Substations • {visibleLines.length}
              {isFiltered ? `/${lines.length}` : ''} Branches
              {txCount > 0 ? ` (${txCount} Tx)` : ''}
            </p>

            {/* Voltage-Level Filter Pills (shown for multi-voltage 330/132 kV networks) */}
            {voltageClasses.length > 1 && (
              <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold">
                <button
                  onClick={() => {
                    setVoltageFilter('ALL');
                    const ids = activeRegion ? activeRegion.busIds : undefined;
                    setTimeout(() => fitBusIds(ids), 20);
                  }}
                  className={`px-2 py-0.5 rounded-md transition ${
                    effectiveVoltageFilter === 'ALL'
                      ? 'bg-[#500b50] text-white shadow-2xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All ({regionScopedBuses.length})
                </button>
                {voltageClasses.map((vc) => {
                  const scopedCount = regionVoltageCountMap.get(vc.kv) ?? 0;
                  return (
                    <button
                      key={vc.kv}
                      onClick={() => {
                        setVoltageFilter(vc.kv);
                        const ids = regionScopedBuses
                          .filter((b) => Math.round(b.vn_kv || 330) === vc.kv)
                          .map((b) => b.id);
                        setTimeout(() => fitBusIds(ids), 20);
                      }}
                      className={`px-2 py-0.5 rounded-md transition ${
                        effectiveVoltageFilter === vc.kv
                          ? 'bg-[#500b50] text-white shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {vc.kv} kV ({scopedCount})
                    </button>
                  );
                })}
              </div>
            )}

            {/* Regional Isolation Filter for Large / Multi-Island Grids */}
            {focusRegions.length > 0 && (
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Focus Region Filter"
                  value={activeRegion ? activeRegion.id : 'ALL'}
                  onChange={(e) => {
                    const val = e.target.value;
                    setVoltageFilter('ALL');
                    if (val === 'ALL') {
                      setSelectedRegion(null);
                      setTimeout(() => fitBusIds(), 20);
                    } else {
                      const target = focusRegions.find((r) => r.id === val);
                      if (target) {
                        setSelectedRegion({ model: modelName, id: target.id });
                        setTimeout(() => fitBusIds(target.busIds, 1.2), 20);
                      }
                    }
                  }}
                  className={`px-2.5 py-1 text-[11px] font-bold rounded-lg border focus:outline-none focus:border-[#500b50] ${
                    activeRegion
                      ? 'bg-purple-50 border-purple-300 text-[#500b50]'
                      : 'bg-white border-slate-300 text-slate-700'
                  }`}
                >
                  <option value="ALL">Focus Region: All ({buses.length})</option>
                  {focusRegions.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                </select>

                {activeRegion && (
                  <button
                    onClick={() => {
                      setSelectedRegion(null);
                      setVoltageFilter('ALL');
                      setTimeout(() => fitBusIds(), 20);
                    }}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-purple-200 bg-purple-50 hover:bg-purple-100 text-[#500b50] text-[11px] font-bold transition"
                    title="Show all substations across the full grid"
                  >
                    <X className="h-3 w-3" />
                    <span>Full Grid</span>
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Substation Search */}
            <div className="relative">
              <Search className="absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                placeholder="Search Substation..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#500b50] w-44 font-bold text-slate-800"
              />
              {searchQuery && (
                <div className="absolute top-full left-0 mt-1 w-64 bg-white border border-slate-200 rounded-xl shadow-xl z-50 max-h-52 overflow-y-auto divide-y divide-slate-100">
                  {buses
                    .filter(
                      (b) =>
                        b.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
                        String(b.id).includes(searchQuery)
                    )
                    .map((b) => (
                      <button
                        key={b.id}
                        onClick={() => {
                          handleSearchSelect(b.id);
                          setSearchQuery('');
                        }}
                        className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50 flex items-center justify-between font-bold"
                      >
                        <span className="text-slate-900 truncate">
                          {b.name}{' '}
                          <span className="text-[10px] font-semibold text-slate-400">
                            ({Math.round(b.vn_kv || 330)}kV)
                          </span>
                        </span>
                        <span className="font-mono text-slate-400 text-[10px]">#{b.id}</span>
                      </button>
                    ))}
                </div>
              )}
            </div>

            {trippedLines.length > 0 && (
              <button
                onClick={resetTrippedLines}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition shadow-2xs"
                title="Reclose all tripped breakers"
              >
                <Power className="h-3.5 w-3.5" />
                <span>Reclose All ({trippedLines.length})</span>
              </button>
            )}

            {/* Flow Animation & Value Toggles */}
            <button
              onClick={() =>
                setAnimateFlowOverride({ model: modelName, enabled: !animateFlow })
              }
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition shadow-2xs ${
                animateFlow
                  ? 'border-blue-300 bg-blue-50 text-blue-800'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title="Toggle animated power-flow direction markers"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Flow</span>
            </button>

            <button
              onClick={() => setShowFlowLabels((v) => !v)}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs font-bold transition shadow-2xs ${
                showFlowLabels
                  ? 'border-purple-300 bg-purple-50 text-[#500b50]'
                  : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
              title="Toggle MW power-flow value badges on branches"
            >
              <Tag className="h-3.5 w-3.5" />
              <span>MW</span>
            </button>

            {/* Line Routing Style */}
            <div className="flex rounded-xl border border-slate-200 bg-white p-0.5 text-xs font-bold shadow-2xs">
              <button
                onClick={() => setViewStyle('orthogonal')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition ${
                  viewStyle === 'orthogonal'
                    ? 'bg-[#500b50] text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Orthogonal</span>
              </button>
              <button
                onClick={() => setViewStyle('direct')}
                className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition ${
                  viewStyle === 'direct'
                    ? 'bg-[#500b50] text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <Compass className="h-3.5 w-3.5" />
                <span>Direct</span>
              </button>
            </div>

            <button
              onClick={handleResetLayout}
              className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition shadow-2xs"
              title="Recalculate automatic bus layout"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset</span>
            </button>

            {/* Explicit Zoom Controls: - | % | + | Fit */}
            <div className="flex items-center rounded-xl border border-slate-200 bg-white p-0.5 shadow-2xs text-xs font-mono font-bold text-slate-700">
              <button
                onClick={() => zoomByFactor(0.85)}
                className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600"
                title="Zoom Out"
              >
                <ZoomOut className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 tabular-nums text-[11px]">{Math.round(scale * 100)}%</span>
              <button
                onClick={() => zoomByFactor(1.18)}
                className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600"
                title="Zoom In"
              >
                <ZoomIn className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={handleAutoFit}
                className="p-1.5 hover:bg-slate-100 rounded-lg text-slate-600 border-l border-slate-200 ml-0.5 pl-2"
                title="Fit Network to View"
              >
                <Maximize2 className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Exports */}
            <div className="flex items-center rounded-xl border border-slate-200 bg-white p-0.5 shadow-2xs text-xs font-bold">
              <button
                onClick={exportAsPNG}
                className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 transition"
                title="Export PNG"
              >
                <ImageIcon className="h-3.5 w-3.5 text-cyan-600" />
                <span>PNG</span>
              </button>
              <button
                onClick={exportAsSVG}
                className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 transition border-l border-slate-200"
                title="Export SVG"
              >
                <Download className="h-3.5 w-3.5 text-emerald-600" />
                <span>SVG</span>
              </button>
              <button
                onClick={exportAsCSV}
                className="flex items-center gap-1 px-2.5 py-1.5 hover:bg-slate-100 rounded text-slate-700 transition border-l border-slate-200"
                title="Export CSV Telemetry"
              >
                <FileSpreadsheet className="h-3.5 w-3.5 text-amber-600" />
                <span>CSV</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Main SVG Schematic Canvas */}
      <div className="relative w-full">
        <div
          ref={containerRef}
          onMouseDown={handleCanvasMouseDown}
          className={`h-[78vh] min-h-[620px] max-h-[860px] w-full rounded-2xl border border-slate-300 bg-white relative overflow-hidden shadow-xs select-none ${
            isPanning ? 'cursor-grabbing' : draggingBusId !== null ? 'cursor-move' : 'cursor-grab'
          }`}
        >
          {buses.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center text-xs text-slate-400 pointer-events-none z-10">
              Select or upload a grid model to render the Single-Line Diagram.
            </div>
          )}

          <svg ref={svgRef} className="w-full h-full" style={{ width: '100%', height: '100%' }}>
            <defs>
              <pattern id="sldDotGrid" width="32" height="32" patternUnits="userSpaceOnUse">
                <circle cx="16" cy="16" r="0.8" fill="#cbd5e1" opacity="0.7" />
              </pattern>
            </defs>

            <rect
              x="-10000"
              y="-10000"
              width="30000"
              height="30000"
              fill="url(#sldDotGrid)"
              pointerEvents="none"
            />

            <g transform={`translate(${pan.x}, ${pan.y}) scale(${scale})`}>
              {/* Transmission Lines, Transformers, Animated Flow Arrows & Inline Breakers */}
              {visibleLines.map((line) => {
                const geom = branchGeometries.get(line.id);
                if (!geom) return null;

                const isTripped = trippedSet.has(line.id) || line.in_service === false;
                const isHovered = hoveredLineId === line.id;
                const loadingPercent = line.loading_percent ?? 0;
                const isOverload = !isTripped && loadingPercent > 100;
                const isWarn = !isTripped && !isOverload && loadingPercent >= 85;
                const flow = line.flow_mw ?? line.p_mw ?? 0;
                const absFlow = Math.abs(flow);

                const fromBus = busById.get(line.from_bus);
                const nominalColor = line.is_transformer
                  ? '#500b50'
                  : voltageClassColor(fromBus?.vn_kv);

                const lineColor = isTripped
                  ? '#dc2626'
                  : isOverload
                  ? '#dc2626'
                  : isWarn
                  ? '#d97706'
                  : isHovered
                  ? '#1565c0'
                  : nominalColor;

                const flowArrowColor = isOverload
                  ? '#dc2626'
                  : isWarn
                  ? '#d97706'
                  : '#1d4ed8';

                const activePath = flow >= 0 ? geom.pathData : geom.reversePathData;
                // Faster arrow glide on heavier MW transfers, bounded cleanly between 1.8s and 6.5s
                const animDuration = Math.max(1.8, Math.min(6.5, 5.8 - Math.min(absFlow, 600) / 160));
                const showAnimatedFlow =
                  animateFlow && !isTripped && absFlow > 0.5 && geom.pixelLength >= 40;

                return (
                  <g
                    key={`line-${line.id}`}
                    className="cursor-pointer"
                    onMouseEnter={() => setHoveredLineId(line.id)}
                    onMouseLeave={() => setHoveredLineId(null)}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleLine(line.id);
                    }}
                  >
                    {/* Invisible wide hit-target for effortless hovering and clicking */}
                    <path d={geom.pathData} fill="none" stroke="transparent" strokeWidth="16" />

                    {/* Subtle white halo underneath to keep line crossings readable */}
                    <path
                      d={geom.pathData}
                      fill="none"
                      stroke="#ffffff"
                      strokeWidth="5"
                      strokeLinejoin="round"
                      strokeLinecap="round"
                      pointerEvents="none"
                    />

                    {/* Primary branch conductor */}
                    <path
                      d={geom.pathData}
                      fill="none"
                      stroke={lineColor}
                      strokeWidth={isHovered ? 3.2 : isOverload ? 2.8 : 2.1}
                      strokeDasharray={isTripped ? '7 5' : undefined}
                      strokeOpacity={isTripped ? 0.5 : 0.95}
                      strokeLinejoin="round"
                      strokeLinecap="round"
                    />

                    {/* Animated directional power-flow triangles */}
                    {showAnimatedFlow && (
                      <g pointerEvents="none">
                        {[0, 0.5].map((phase) => (
                          <polygon
                            key={phase}
                            points="-4.2,-3.2 4.8,0 -4.2,3.2"
                            fill={flowArrowColor}
                            opacity="0.92"
                          >
                            <animateMotion
                              dur={`${animDuration.toFixed(2)}s`}
                              begin={`${(-phase * animDuration).toFixed(2)}s`}
                              repeatCount="indefinite"
                              rotate="auto"
                              path={activePath}
                            />
                          </polygon>
                        ))}
                      </g>
                    )}

                    {/* Midpoint IEEE Transformer / Circuit Breaker & MW Badge */}
                    <g
                      transform={`translate(${geom.anchorX}, ${geom.anchorY}) rotate(${geom.badgeAngleDeg})`}
                    >
                      {line.is_transformer ? (
                        /* Standard IEEE overlapping dual-winding transformer symbol */
                        <g>
                          <circle
                            cx="-5.5"
                            cy="0"
                            r="7.5"
                            fill="#ffffff"
                            stroke={isTripped ? '#dc2626' : '#500b50'}
                            strokeWidth="2"
                          />
                          <circle
                            cx="5.5"
                            cy="0"
                            r="7.5"
                            fill="#ffffff"
                            fillOpacity="0.85"
                            stroke={isTripped ? '#dc2626' : '#0284c7'}
                            strokeWidth="2"
                          />
                          {isTripped && (
                            <line
                              x1="-12"
                              y1="-10"
                              x2="12"
                              y2="10"
                              stroke="#dc2626"
                              strokeWidth="2"
                            />
                          )}
                        </g>
                      ) : (
                        /* Standard IEEE inline circuit breaker square (solid = closed, hollow = open) */
                        <g>
                          <rect
                            x="-5.5"
                            y="-5.5"
                            width="11"
                            height="11"
                            rx="1.5"
                            fill={isTripped ? '#ffffff' : lineColor}
                            stroke={isTripped ? '#dc2626' : '#ffffff'}
                            strokeWidth={isTripped ? '2' : '1.4'}
                          />
                          {!isTripped && (
                            <rect
                              x="-5.5"
                              y="-5.5"
                              width="11"
                              height="11"
                              rx="1.5"
                              fill="none"
                              stroke={lineColor}
                              strokeWidth="1.2"
                            />
                          )}
                        </g>
                      )}

                      {/* Compact MW / OPEN telemetry pill positioned cleanly beside the breaker */}
                      {showDetailedBadges && geom.pixelLength >= 80 && (
                        <g transform={geom.textFlipped ? 'translate(0, -12) rotate(180)' : 'translate(0, -12)'}>
                          <rect
                            x="-22"
                            y="-6.5"
                            width="44"
                            height="12.5"
                            rx="2.5"
                            fill="#ffffff"
                            fillOpacity="0.96"
                            stroke={isTripped ? '#fca5a5' : isOverload ? '#fca5a5' : '#cbd5e1'}
                            strokeWidth="0.9"
                          />
                          <text
                            x="0"
                            y="2.2"
                            textAnchor="middle"
                            fontSize="7.5"
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="800"
                            fill={
                              isTripped
                                ? '#dc2626'
                                : isOverload
                                ? '#dc2626'
                                : isWarn
                                ? '#b45309'
                                : '#1d4f91'
                            }
                          >
                            {isTripped ? 'OPEN' : `${absFlow.toFixed(0)} MW`}
                          </text>
                        </g>
                      )}
                    </g>
                  </g>
                );
              })}

              {/* IEEE Busbars with Generator / Load Symbols & V∠θ Telemetry */}
              {visibleBuses.map((bus) => {
                const pos = busPositions[bus.id];
                if (!pos) return null;

                const halfW = busHalfWidths[bus.id] ?? 40;
                const isSelected = selectedBusId === bus.id;
                const isDragging = draggingBusId === bus.id;
                const isIsolated = bus.in_service === false || (bus.v_pu ?? 1.0) <= 0.01;
                const vVal = bus.v_pu ?? 1.0;
                const vaVal = bus.va_deg ?? 0.0;
                const isUnder = !isIsolated && vVal < 0.95;
                const isOver = !isIsolated && vVal > 1.05;

                const busBarColor = isIsolated
                  ? '#94a3b8'
                  : isUnder
                  ? '#dc2626'
                  : isOver
                  ? '#d97706'
                  : isSelected
                  ? '#500b50'
                  : voltageClassColor(bus.vn_kv);

                const isGen =
                  Boolean(bus.is_gen) ||
                  (bus.p_mw ?? 0) < -20 ||
                  /\b(gs|ps|slack)\b/i.test(bus.name || '');

                const hasLoad = Boolean(bus.is_load) || (bus.p_mw ?? 0) > 10;
                const { genAngle, loadAngle } = busDecoratorAngles[bus.id] || {
                  genAngle: -Math.PI / 2,
                  loadAngle: Math.PI / 2,
                };

                const genStubLen = 28;
                const genX = Math.cos(genAngle) * genStubLen;
                const genY = Math.sin(genAngle) * genStubLen;
                const genBorder = getBusBorderPoint(
                  pos,
                  { x: pos.x + genX, y: pos.y + genY },
                  halfW,
                  4
                );
                const relGenBorderX = genBorder.x - pos.x;
                const relGenBorderY = genBorder.y - pos.y;

                const loadStartX = Math.cos(loadAngle) * 7;
                const loadStartY = Math.sin(loadAngle) * 7;
                const loadEndX = Math.cos(loadAngle) * 26;
                const loadEndY = Math.sin(loadAngle) * 26;
                const loadAngleDeg = (loadAngle * 180) / Math.PI;

                return (
                  <g
                    key={`bus-${bus.id}`}
                    transform={`translate(${pos.x}, ${pos.y})`}
                    onMouseDown={(e) => handleBusMouseDown(e, bus.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (!hasDraggedRef.current) {
                        setSelectedBusId(bus.id);
                      }
                    }}
                    className="cursor-move group"
                  >
                    {/* Wide transparent hit target for smooth grabbing/clicking */}
                    <rect
                      x={-halfW - 6}
                      y="-14"
                      width={(halfW + 6) * 2}
                      height="28"
                      fill="transparent"
                    />

                    {isSelected && (
                      <rect
                        x={-halfW - 8}
                        y="-22"
                        width={(halfW + 8) * 2}
                        height="44"
                        rx="6"
                        fill="#500b50"
                        fillOpacity="0.10"
                        stroke="#500b50"
                        strokeWidth="1.8"
                        strokeDasharray="4 2"
                      />
                    )}

                    {/* IEEE Synchronous Generator Symbol */}
                    {isGen && (
                      <g>
                        <line
                          x1={relGenBorderX}
                          y1={relGenBorderY}
                          x2={genX}
                          y2={genY}
                          stroke="#1e293b"
                          strokeWidth="1.7"
                        />
                        <circle
                          cx={genX}
                          cy={genY}
                          r="11.5"
                          fill="#ffffff"
                          stroke="#1e293b"
                          strokeWidth="1.8"
                        />
                        <path
                          d={`M ${genX - 5.5} ${genY} Q ${genX - 2.75} ${genY - 5} ${genX} ${genY} T ${genX + 5.5} ${genY}`}
                          fill="none"
                          stroke="#1e293b"
                          strokeWidth="1.7"
                        />
                        {showDetailedBadges && (
                          <text
                            x={genX}
                            y={genY - 15}
                            textAnchor="middle"
                            fontSize="8.5"
                            fill="#0f766e"
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="800"
                          >
                            {Math.abs(bus.p_mw ?? 0).toFixed(0)} MW
                          </text>
                        )}
                      </g>
                    )}

                    {/* IEEE Bulk Load Symbol */}
                    {hasLoad && !isGen && (
                      <g>
                        <line
                          x1={loadStartX}
                          y1={loadStartY}
                          x2={loadEndX}
                          y2={loadEndY}
                          stroke="#334155"
                          strokeWidth="1.7"
                        />
                        <g transform={`translate(${loadEndX}, ${loadEndY}) rotate(${loadAngleDeg})`}>
                          <polygon points="0,-4 8,0 0,4" fill="#334155" />
                        </g>
                        {showDetailedBadges && (
                          <text
                            x={loadEndX + Math.cos(loadAngle) * 14}
                            y={loadEndY + Math.sin(loadAngle) * 14 + 3}
                            textAnchor="middle"
                            fontSize="8"
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fontWeight="800"
                            fill="#475569"
                          >
                            {Math.max(0, bus.p_mw ?? 0).toFixed(0)} MW
                          </text>
                        )}
                      </g>
                    )}

                    {/* Crisp IEEE Horizontal Busbar */}
                    <rect
                      x={-halfW}
                      y="-3.5"
                      width={halfW * 2}
                      height="7"
                      rx="1.5"
                      fill={busBarColor}
                      stroke="#ffffff"
                      strokeWidth="0.9"
                      className={isDragging ? 'filter drop-shadow-md' : 'group-hover:filter drop-shadow-xs'}
                    />

                    {/* Bus Substation Name (always shown for HV backbone, selected bus, or zoomed-in views) */}
                    {(showBusSubLabels ||
                      isSelected ||
                      Math.round(bus.vn_kv || 330) >= maxGridKv * 0.8) && (
                      <text
                        x="0"
                        y="-9"
                        textAnchor="middle"
                        fontSize={Math.round(bus.vn_kv || 330) >= maxGridKv * 0.8 ? '10' : '9'}
                        fontFamily="system-ui, -apple-system, sans-serif"
                        fontWeight="800"
                        fill={isSelected ? '#500b50' : '#0f172a'}
                        stroke="#ffffff"
                        strokeWidth="3.2"
                        paintOrder="stroke"
                      >
                        {bus.name}
                      </text>
                    )}

                    {/* Live V∠θ Telemetry */}
                    {(showBusSubLabels || isSelected) && (
                      <text
                        x="0"
                        y="16"
                        textAnchor="middle"
                        fontSize="8"
                        fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                        fontWeight="800"
                        fill={
                          isIsolated
                            ? '#94a3b8'
                            : isUnder
                            ? '#dc2626'
                            : isOver
                            ? '#b45309'
                            : '#1d4f91'
                        }
                        stroke="#ffffff"
                        strokeWidth="3"
                        paintOrder="stroke"
                      >
                        {isIsolated ? 'ISOLATED' : `${vVal.toFixed(3)}∠${vaVal.toFixed(1)}°`}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>

          {/* Compact Branch Hover Telemetry HUD (Bottom-Left) */}
          {hoveredLine && (
            <div className="absolute bottom-3 left-3 z-20 rounded-xl border border-slate-300 bg-white/95 backdrop-blur-md shadow-lg px-3.5 py-2.5 text-[11px] font-sans pointer-events-none max-w-xs">
              <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-1.5 mb-1.5">
                <span className="font-black text-slate-900 truncate">{hoveredLine.name}</span>
                <span
                  className={`px-1.5 py-0.5 rounded text-[9px] font-black uppercase shrink-0 ${
                    trippedSet.has(hoveredLine.id) || hoveredLine.in_service === false
                      ? 'bg-rose-100 text-rose-700'
                      : (hoveredLine.loading_percent ?? 0) > 100
                      ? 'bg-rose-100 text-rose-700'
                      : 'bg-emerald-100 text-emerald-700'
                  }`}
                >
                  {trippedSet.has(hoveredLine.id) || hoveredLine.in_service === false
                    ? 'OPEN'
                    : hoveredLine.is_transformer
                    ? 'TX CLOSED'
                    : 'CLOSED'}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-x-4 gap-y-1 font-mono text-[10px]">
                <span className="text-slate-500">Flow:</span>
                <span className="font-bold text-slate-900 text-right">
                  {trippedSet.has(hoveredLine.id)
                    ? '0.0 MW'
                    : `${(hoveredLine.flow_mw ?? hoveredLine.p_mw ?? 0).toFixed(1)} MW`}
                </span>
                <span className="text-slate-500">Loading:</span>
                <span className="font-bold text-slate-900 text-right">
                  {trippedSet.has(hoveredLine.id)
                    ? '0.0%'
                    : `${(hoveredLine.loading_percent ?? 0).toFixed(1)}%`}
                </span>
                <span className="text-slate-500">Losses:</span>
                <span className="font-bold text-slate-900 text-right">
                  {(hoveredLine.losses_mw ?? 0).toFixed(2)} MW
                </span>
                {hoveredLine.is_transformer ? (
                  <>
                    <span className="text-slate-500">Rating:</span>
                    <span className="font-bold text-slate-900 text-right">
                      {hoveredLine.sn_mva ?? 300} MVA ({hoveredLine.vn_hv_kv}/{hoveredLine.vn_lv_kv} kV)
                    </span>
                  </>
                ) : (
                  <>
                    <span className="text-slate-500">Length:</span>
                    <span className="font-bold text-slate-900 text-right">
                      {hoveredLine.length_km ?? 1} km
                    </span>
                  </>
                )}
              </div>
              <p className="text-[10px] text-slate-400 mt-1.5 pt-1 border-t border-slate-100">
                Click branch to {trippedSet.has(hoveredLine.id) ? 'reclose' : 'trip'} circuit breaker
              </p>
            </div>
          )}

          {/* Compact Schematic Legend (Bottom-Right) */}
          <div className="absolute bottom-3 right-3 z-10 rounded-xl border border-slate-200 bg-white/92 backdrop-blur-xs shadow-xs px-3 py-2 text-[10px] text-slate-600 pointer-events-none flex flex-wrap items-center gap-x-3.5 gap-y-1 max-w-xl">
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="h-1.5 w-4 rounded-xs bg-[#1e293b]" />
              <span>Normal Bus (0.95–1.05 pu)</span>
            </span>
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="h-1.5 w-4 rounded-xs bg-amber-500" />
              <span>Over V / Warn ≥85%</span>
            </span>
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="h-1.5 w-4 rounded-xs bg-rose-600" />
              <span>Under V / Overload &gt;100%</span>
            </span>
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="h-2.5 w-2.5 rounded-[2px] bg-[#1e293b]" />
              <span>Closed CB</span>
            </span>
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="h-2.5 w-2.5 rounded-[2px] border-2 border-rose-600 bg-white" />
              <span>Open CB</span>
            </span>
            {txCount > 0 && (
              <span className="flex items-center gap-1.5 font-semibold">
                <span className="inline-flex items-center">
                  <span className="h-2.5 w-2.5 rounded-full border-2 border-[#500b50] bg-white" />
                  <span className="-ml-1 h-2.5 w-2.5 rounded-full border-2 border-sky-600 bg-white/80" />
                </span>
                <span>330/132 kV Tx</span>
              </span>
            )}
            <span className="flex items-center gap-1.5 font-semibold">
              <span className="text-blue-700 font-black">▶</span>
              <span>Real Power Flow (MW)</span>
            </span>
          </div>

          {/* Live Bus Telemetry Inspector */}
          {selectedBus && (
            <div className="absolute top-4 right-4 z-20 w-80 rounded-2xl border border-slate-300 bg-white/95 backdrop-blur-md shadow-2xl p-4 text-xs font-sans">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="h-3 w-3 rounded-full bg-[#500b50] shrink-0" />
                  <span className="font-black text-slate-900 text-sm truncate">
                    Bus {selectedBus.id} ({selectedBus.name})
                  </span>
                </div>
                <button
                  onClick={() => setSelectedBusId(null)}
                  className="p-1 rounded-md text-slate-400 hover:text-slate-700 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="mt-3 overflow-hidden rounded-xl border border-slate-200">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-200">
                    <tr>
                      <th className="py-1 px-2.5">Property</th>
                      <th className="py-1 px-2.5">Value</th>
                      <th className="py-1 px-2.5">Units</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-slate-800">
                    <tr className="bg-slate-50/70 font-bold text-slate-500 text-[10px]">
                      <td colSpan={3} className="py-1 px-2.5 uppercase tracking-wider">
                        Static Topology
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Bus ID</td>
                      <td className="py-1 px-2.5 font-mono font-bold">{selectedBus.id}</td>
                      <td className="py-1 px-2.5 text-slate-400">-</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Zone</td>
                      <td className="py-1 px-2.5 font-semibold">
                        {selectedBus.zone || 'Transmission'}
                      </td>
                      <td className="py-1 px-2.5 text-slate-400">-</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Base kV</td>
                      <td className="py-1 px-2.5 font-mono font-bold">
                        {selectedBus.vn_kv || 330.0}
                      </td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">kV</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Voltage Envelope</td>
                      <td className="py-1 px-2.5 font-mono font-bold text-slate-700">0.95 – 1.05</td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">pu</td>
                    </tr>

                    <tr className="bg-slate-50/70 font-bold text-slate-500 text-[10px]">
                      <td colSpan={3} className="py-1 px-2.5 uppercase tracking-wider">
                        Power Flow Result
                      </td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Voltage |V|</td>
                      <td className="py-1 px-2.5 font-mono font-black text-[#500b50]">
                        {(selectedBus.v_pu ?? 1.0).toFixed(4)}
                      </td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">pu</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Phase Angle</td>
                      <td className="py-1 px-2.5 font-mono font-bold">
                        {(selectedBus.va_deg ?? 0.0).toFixed(2)}
                      </td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">deg</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Active Power</td>
                      <td className="py-1 px-2.5 font-mono font-black">
                        {(selectedBus.p_mw ?? 0).toFixed(1)}
                      </td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">MW</td>
                    </tr>
                    <tr>
                      <td className="py-1 px-2.5 font-bold">Reactive Power</td>
                      <td className="py-1 px-2.5 font-mono font-bold">
                        {(selectedBus.q_mvar ?? 0).toFixed(1)}
                      </td>
                      <td className="py-1 px-2.5 text-slate-500 font-mono">MVAR</td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="mt-3">
                <span className="text-[10px] uppercase font-black text-slate-500 block tracking-wider mb-1.5">
                  Connected Branches
                </span>
                <div className="space-y-1.5 max-h-36 overflow-y-auto pr-1">
                  {lines
                    .filter((l) => l.from_bus === selectedBus.id || l.to_bus === selectedBus.id)
                    .map((l) => {
                      const isTripped = trippedSet.has(l.id) || l.in_service === false;
                      return (
                        <div
                          key={l.id}
                          className="flex items-center justify-between p-1.5 rounded-lg border border-slate-200 bg-slate-50 text-[10px]"
                        >
                          <div className="truncate pr-2">
                            <span className="font-bold text-slate-900 block truncate">
                              {l.name}
                            </span>
                            <span className="font-mono text-slate-500 text-[9px] font-semibold">
                              {isTripped ? '0.0' : (l.flow_mw ?? l.p_mw ?? 0).toFixed(1)} MW •{' '}
                              {isTripped ? '0' : (l.loading_percent ?? 0).toFixed(0)}% load
                            </span>
                          </div>
                          <button
                            onClick={() => toggleLine(l.id)}
                            className={`px-2 py-0.5 rounded font-black transition shrink-0 ${
                              isTripped
                                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                : 'bg-rose-600 text-white hover:bg-rose-700'
                            }`}
                          >
                            {isTripped ? 'Reclose' : 'Trip CB'}
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
