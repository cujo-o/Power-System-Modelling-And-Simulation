# Contributing to the National Power System Modelling & Simulation Platform

Thank you for contributing to this open-source power systems research platform maintained by the **Machine Learning 4 Power Systems (ML4PS)** research group at FUT Minna.

## Ways to Contribute

- **Solver & Physics Improvements:** Enhance AC power flow convergence, transformer/shunt modelling, contingency analysis, dynamic swing models, or electricity market algorithms.
- **Grid Benchmark Cases:** Contribute validated, anonymized MATPOWER (`.m`) or pandapower (`.json`) test cases under `national-power-platform/backend/examples/`.
- **Visualization & UX:** Improve the interactive Single-Line Diagram, time-domain plots, accessibility, or export formats.
- **Bug Reports & Documentation:** File reproducible issues with case parameters and expected vs. observed engineering metrics.

## Local Development Setup

### 1. Fork & Clone

```bash
git clone https://github.com/cujo-o/Power-System-Modelling-And-Simulation.git
cd Power-System-Modelling-And-Simulation
```

### 2. Backend (FastAPI + pandapower)

```bash
cd national-power-platform/backend
python -m venv venv
.\venv\Scripts\Activate.ps1   # macOS/Linux: source venv/bin/activate
pip install -r requirements.txt pytest httpx
uvicorn main:app --reload --port 8000
```

### 3. Frontend (Next.js + TypeScript)

```bash
cd national-power-platform/frontend
npm ci
cp .env.example .env.local
# Point NEXT_PUBLIC_API_URL=http://localhost:8000 in .env.local
npm run dev
```

## Verification Before Opening a Pull Request

GitHub Actions CI runs the same checks automatically on every pull request:

```bash
# Backend unit & integration tests
cd national-power-platform/backend
pytest -v

# Frontend typecheck, lint, and production build
cd national-power-platform/frontend
npx tsc --noEmit
npm run lint
npm run build
```

## Pull Request Guidelines

1. Create a focused feature or bugfix branch from `main` (e.g., `feat/tap-changer-control` or `fix/sld-orthogonal-routing`).
2. Keep backend routers thin — place engineering calculations inside `backend/services/` and add unit tests in `backend/tests/`.
3. Never commit secrets, `.env` files, or proprietary utility datasets without clearance.
4. Explain physical assumptions, formulas, and test evidence clearly in the PR description.

## Code of Conduct

All contributors are expected to follow our [Code of Conduct](CODE_OF_CONDUCT.md).
