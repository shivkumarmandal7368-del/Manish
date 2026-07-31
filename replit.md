# Vanguard MX — Gmail Account Checker

A tool for checking Gmail account accessibility in bulk using browser automation (Selenium/Chrome) with a React frontend.

## Architecture

| Component | Tech | Port |
|---|---|---|
| API Server | Node.js (Express) + Python (Selenium/Chrome) | 8080 |
| Web UI | React + Vite + Tailwind | 5173 |

**Key files:**
- `artifacts/api-server/gmail_uc_checker.py` — Main Python Selenium script (~2200+ lines)
- `artifacts/api-server/src/lib/browserLoginChecker.ts` — Node wrapper (Python spawn, concurrency)
- `artifacts/api-server/src/routes/emails.ts` — Express routes (SSE stream endpoint)
- `artifacts/gmail-checker/src/pages/home.tsx` — React frontend

## How to Run

Both workflows start automatically:
- **API Server**: `artifacts/api-server: API Server` → port 8080
- **Web UI**: `artifacts/gmail-checker: web` → port 5173

To reinstall dependencies manually:
```bash
pnpm install
pip install -r artifacts/api-server/requirements.txt
```

## Known Issues

- **Concurrent Chrome crash** (Session 17, unresolved): Checking 2+ accounts simultaneously can cause OOM crashes. Chrome session lock needs to hold for the full session, not just startup. See `AGENT_START_PROMPT.md` for the fix spec.

## User Preferences
