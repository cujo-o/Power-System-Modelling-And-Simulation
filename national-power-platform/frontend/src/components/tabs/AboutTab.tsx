'use client';

import React, { useState } from 'react';
import Image from 'next/image';
import {
  Cpu,
  Layers,
  Zap,
  ShieldCheck,
  Code2,
  BookOpen,
  ExternalLink,
  Copy,
  Check,
  Download,
  Bug,
  GitPullRequest,
} from 'lucide-react';
import { API_BASE } from '@/lib/apiClient';

const REPO_URL = 'https://github.com/cujo-o/Power-System-Modelling-And-Simulation';

const BIBTEX_CITATION = `@software{ml4ps_nesi_platform_2026,
  author       = {{Machine Learning 4 Power Systems (ML4PS) Research Group}},
  title        = {{National Power System Modelling and Simulation Platform (Nigeria)}},
  institution  = {Federal University of Technology, Minna},
  year         = {2026},
  license      = {MIT},
  url          = {${REPO_URL}}
}`;

export const AboutTab: React.FC = () => {
  const [imgError, setImgError] = useState(false);
  const [copiedBibtex, setCopiedBibtex] = useState(false);

  const handleCopyBibtex = async () => {
    try {
      await navigator.clipboard.writeText(BIBTEX_CITATION);
      setCopiedBibtex(true);
      setTimeout(() => setCopiedBibtex(false), 2000);
    } catch {}
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 py-2 text-slate-800">
      <div className="flex items-center gap-3.5 pb-4 border-b border-slate-200">
        {!imgError ? (
          <Image
            src="/ml4ps-logo.png"
            alt="ML4PS Logo"
            width={48}
            height={48}
            unoptimized
            className="h-12 w-12 object-contain rounded-xl bg-white p-1 border border-purple-200 shadow-xs shrink-0"
            onError={() => setImgError(true)}
          />
        ) : (
          <div className="h-12 w-12 rounded-xl border border-purple-200 bg-purple-50 flex items-center justify-center shrink-0 shadow-xs">
            <Zap className="h-6 w-6 text-[#500b50] fill-[#500b50]" />
          </div>
        )}

        <div>
          <h2 className="text-xl font-black text-slate-900 tracking-tight">About the Platform</h2>
          <p className="text-xs text-slate-500 font-medium mt-0.5">
            Machine Learning 4 Power Systems (ML4PS) • FUT Minna
          </p>
        </div>
      </div>

      <div className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs space-y-2">
        <h3 className="font-bold text-sm text-slate-900">
          National Power System Modelling &amp; Simulation Platform
        </h3>
        <p className="text-xs text-slate-600 leading-relaxed">
          Developed by the ML4PS research group at the Federal University of Technology, Minna, this open-source platform supports analysis of the Nigerian Electricity Supply Industry (NESI) 330 kV and 132 kV transmission networks. It combines steady-state AC power flow, contingency and cascading outage analysis, transient frequency and rotor-angle stability, wholesale market clearing, and interactive single-line diagram visualization.
        </p>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-[#500b50]">
            <Cpu className="h-4 w-4" />
            <h4 className="font-bold text-xs text-slate-900">AC Power Flow Engine</h4>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Multi-stage pandapower AC solver supporting Newton-Raphson, Iwamoto optimal damping, fast-decoupled load flow, inter-voltage transformers, and DC fallback for stressed topologies.
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-[#500b50]">
            <Layers className="h-4 w-4" />
            <h4 className="font-bold text-xs text-slate-900">Stability &amp; Contingency Analysis</h4>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            N-1 breaker switching, sequential thermal cascading with island detection, governor droop load sharing, COI frequency response with RoCoF and 4-stage UFLS, and multi-machine CCT estimation.
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-[#500b50]">
            <Zap className="h-4 w-4" />
            <h4 className="font-bold text-xs text-slate-900">Interactive Single-Line Diagram</h4>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            IEEE-style orthogonal and direct SVG topology with locked layout across breaker trips, animated power-flow indicators, transformer symbols, inline breaker controls, and PNG/SVG/CSV export.
          </p>
        </div>

        <div className="p-4 rounded-xl border border-slate-200 bg-white shadow-xs space-y-1.5">
          <div className="flex items-center gap-2 text-[#500b50]">
            <ShieldCheck className="h-4 w-4" />
            <h4 className="font-bold text-xs text-slate-900">Grid Code Compliance</h4>
          </div>
          <p className="text-xs text-slate-600 leading-relaxed">
            Automated auditing against Nigerian Grid Code operating limits (0.95–1.05 pu bus voltage envelope and continuous branch thermal limits) with shareable scenario JSON files.
          </p>
        </div>
      </div>

      {/* Open-Source Community, Benchmark & Citation */}
      <div className="p-5 rounded-xl border border-slate-200 bg-white shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <Code2 className="h-4 w-4 text-[#500b50]" />
            <h3 className="font-bold text-sm text-slate-900">Open Source &amp; Research Reproducibility</h3>
          </div>
          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-bold w-fit">
            MIT License
          </span>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed">
          Released under the MIT License for universities, grid operators, and power systems researchers. Contributions, solver enhancements, and anonymized benchmark cases are welcome.
        </p>

        <div className="flex flex-wrap gap-2">
          <a
            href={REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#500b50] hover:bg-[#680f68] text-white text-xs font-bold transition"
          >
            <Code2 className="h-3.5 w-3.5" />
            <span>GitHub Repository</span>
            <ExternalLink className="h-3 w-3 opacity-80" />
          </a>

          <a
            href={`${REPO_URL}/blob/main/CONTRIBUTING.md`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold transition"
          >
            <GitPullRequest className="h-3.5 w-3.5 text-[#500b50]" />
            <span>Contribute</span>
          </a>

          <a
            href={`${REPO_URL}/issues/new/choose`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold transition"
          >
            <Bug className="h-3.5 w-3.5 text-rose-600" />
            <span>Report Issue</span>
          </a>

          <a
            href={`${API_BASE}/docs`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 text-xs font-bold transition"
          >
            <BookOpen className="h-3.5 w-3.5 text-blue-600" />
            <span>OpenAPI Docs</span>
          </a>

          <a
            href="/samples/case_nesi_sample_10bus.m"
            download="case_nesi_sample_10bus.m"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 text-xs font-bold transition"
          >
            <Download className="h-3.5 w-3.5" />
            <span>Sample 10-Bus Case (.m)</span>
          </a>
        </div>

        {/* BibTeX Citation Box */}
        <div className="pt-2 space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Cite This Platform (BibTeX)
            </span>
            <button
              type="button"
              onClick={handleCopyBibtex}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] font-bold text-slate-700 transition"
            >
              {copiedBibtex ? (
                <>
                  <Check className="h-3 w-3 text-emerald-600" />
                  <span className="text-emerald-700">Copied</span>
                </>
              ) : (
                <>
                  <Copy className="h-3 w-3" />
                  <span>Copy BibTeX</span>
                </>
              )}
            </button>
          </div>
          <pre className="p-3 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed">
            {BIBTEX_CITATION}
          </pre>
        </div>
      </div>

      <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between text-xs text-slate-600 gap-1">
        <div>
          <span className="font-bold text-slate-800">Federal University of Technology, Minna</span>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Department of Electrical &amp; Electronics Engineering
          </p>
        </div>
        <span className="font-mono text-[11px] text-slate-400">ML4PS • MIT Open Source • 2026</span>
      </div>
    </div>
  );
};
