# Career Intelligence AI

**Local-first, deterministic multi-channel job discovery, startup funding/expansion intelligence, and automated Windows catch-up scheduling — built on [career-ops](https://github.com/career-ops-hq/career-ops).**

> **Attribution:** Based on [career-ops](https://github.com/career-ops-hq/career-ops) by Santiago Fernández de Valderrama (`@santifer`), licensed under the [MIT License](LICENSE) (upstream release commit `22a615d`). Career Intelligence AI is an independent fork and is not officially affiliated with or endorsed by `career-ops` (see [TRADEMARK.md](TRADEMARK.md)).

---

## Overview

**Career Intelligence AI** extends the open-source `career-ops` workstation into an automated daily job radar and operations dashboard. It runs deterministic job, funding, expansion, and recruitment-contact discovery on a schedule (with Windows startup/login catch-up and bounded offline retries), synchronizes fresh verified roles into your local pipeline without duplicates, and keeps optional AI evaluation and tailored CV generation strictly human-in-the-loop.

![Synthetic Demo — Discovery & Digest View](docs/demo-discovery.png)

![Synthetic Demo — Scheduled Scans & Run State](docs/demo-scheduled-scans.png)

---

## Problem Statement

Active job searches suffer from three recurring operational problems:
1. **Stale & undated listings:** Aggregators and company boards mix months-old postings with genuinely new roles, wasting evaluation effort.
2. **Missed overnight schedules & brittle automation:** Personal laptops are shut down overnight, causing fixed 2:00 AM cron jobs to miss runs or crash mid-execution without recovery.
3. **AI quota lock-in:** Coupling job discovery to LLM calls causes the entire discovery pipeline to stop whenever API quotas reset or subscriptions expire.

Career Intelligence AI separates **deterministic, zero-token discovery and persistence** from **on-demand AI evaluation and CV tailoring**.

---

## Key Features

- **5-Channel Deterministic Discovery (`discover-india.mjs`):**
  - Scans configured portals (`portals.yml`), 600+ public ATS boards (`scan-ats-full.mjs`), newly resolved funded/expanding startup boards (`discover-ats.mjs`), and `robots.txt`-compliant custom career pages (`JSON-LD JobPosting`).
  - Separates strictly verified `<=72h` roles, `>4y` stretch roles, and undated/unverified listings.
  - Designed with India-focused defaults (Bengaluru / India-eligible remote, INR/crore/lakh funding extraction, `keka`/`kula` ATS resolution), while remaining configurable for other regions and timezones.
- **Multi-Currency Funding & Expansion Enrichment (`company-funded.mjs`, `lib/discovery-enrichment.mjs`):**
  - Extracts INR (crore/lakh) and USD (million/billion) rounds with headline-priority parsing, rumor rejection, and source deduplication.
  - Classifies confirmed GCC/office hiring expansions and extracts domain-verified corporate recruitment emails.
- **Persistent ATS Board Availability Cache (`lib/board-availability-cache.mjs`):**
  - Classifies permanent `404`/`410` obsolete slugs vs. `429` rate limits, timeouts, and transient outages so dead boards are not repeatedly queried.
- **Resilient Unattended Windows Scheduler & Catch-Up (`web/src/lib/discovery-run-state.mjs`, `web/scripts/install-scan-schedule.ps1`):**
  - Daily `02:00` trigger + `AtLogOn` catch-up + `15-minute` bounded offline retries (`MAX_OFFLINE_RETRIES = 4`), `StartWhenAvailable`, and `WakeToRun = False`.
  - Atomic run-state (`data/discovery-run-state.json`), same-day deduplication (configurable timezone, default `Asia/Kolkata`), `--force` manual override, dead-PID lock recovery, and 14-day log retention.
- **Localhost Operations Dashboard (`web/`):**
  - Loopback-only (`127.0.0.1:3000`) Next.js dashboard with `/discovery` and `/scheduled-scans` views, silent single-instance launcher (`web/scripts/dashboard-launcher.mjs`), and synthetic demo mode (`scripts/demo-mode.mjs`).
- **Human-in-the-Loop Safety:**
  - Never submits applications automatically, never sends emails, and never generates tailored CVs unless explicitly triggered for a chosen role.

---

## Technology Stack

- **Runtime & CLI Orchestration:** Node.js (`>=22.13.0`), ESM (`.mjs`), PowerShell / WSH (`.ps1`)
- **Frontend & API:** Next.js `16.4.6` (App Router, Turbopack), React `19`, TypeScript `7`, Tailwind CSS `4`
- **Scraping & Document Generation:** `undici`, `js-yaml`, `playwright` / `playwright-core`, `pdfjs-dist`, LaTeX (`build-cv-latex.mjs`)
- **Testing:** `node --test` (`--experimental-strip-types`)

---

## System Architecture

```mermaid
flowchart TD
    Sched["Windows Task Scheduler / Cron\n(Daily 02:00 + AtLogOn + 15m Retry)"] --> Runner["scheduled-jobs-runner.mjs\n(Dir Lock + Run-State + Net Probe)"]
    Manual["Manual CLI / Dashboard Trigger\n(--india-discovery --force)"] --> Runner

    Runner -->|Offline| Pending["discovery-run-state.json\nstatus: pending, nextRetryAt: +15m"]
    Runner -->|Online| Orch["discover-india.mjs\n(5-Channel Orchestrator)"]

    Orch --> Ch1["Channel 1: Tracked Portals\n(portals.yml)"]
    Orch --> Ch2["Channel 2: Public ATS Network\n(scan-ats-full.mjs + board cache)"]
    Orch --> Ch3["Channels 3-4: Funded & Expanding\n(company-funded.mjs + discover-ats.mjs)"]
    Orch --> Ch5["Channel 5: Custom Career Pages\n(robots.txt + JSON-LD JobPosting)"]

    Ch1 & Ch2 & Ch3 & Ch5 --> Filter["Deterministic Evaluation\nTitle / Location / <=72h Date / Dedup"]
    Filter --> Outputs["Artifacts & State\noutput/india-discovery-latest.json\nreports/daily-digest-YYYY-MM-DD.md\ndata/pipeline.md (zero-dup sync)"]

    Outputs --> Web["Next.js Dashboard (127.0.0.1:3000)\n/discovery & /scheduled-scans"]
    Outputs -.->|Optional & Manual| AI["AI Evaluation / Tailoring\n(agy / Claude / Codex / OpenAI)"]
```

For full architectural details and file-layer boundaries, see [ARCHITECTURE.md](ARCHITECTURE.md), [CONTRIBUTIONS.md](CONTRIBUTIONS.md), and [DATA_CONTRACT.md](DATA_CONTRACT.md).

---

## Security & Reliability Design

- **Dual-Stack NAT64 SSRF Guard (`providers/_dns-cache.mjs`, `providers/_ip-guard.mjs`):** Strips synthesized `64:ff9b::/96` NAT64 DNS answers when a native public IPv4 address exists; fails closed on NAT64-only, local-use (`64:ff9b:1::/48`), private, loopback, or metadata IPs across redirects.
- **Prompt-Injection Isolation (`posting-guard.mjs`):** Sanitizes untrusted job postings prior to AI evaluation.
- **Crawler Compliance (`robots-check.mjs`):** Respects `robots.txt` rules and per-host pacing.
- **Directory Locking (`lib/dir-lock.mjs`):** Atomic `mkdir`-based cross-process locking with PID-liveness checks and guarded stale lock recovery.
- **Loopback Isolation (`web/server.mjs`):** Binds exclusively to `127.0.0.1` by default. See [SECURITY.md](SECURITY.md).

---

## Installation & Configuration

### Prerequisites
- Node.js `>=22.13.0`
- Windows 10/11 (for Task Scheduler & desktop shortcut scripts) or macOS/Linux (core discovery + Next.js dashboard)

### Setup

```bash
# 1. Install core dependencies
npm install

# 2. Install and build the Next.js dashboard
cd web
npm ci
npm run build
cd ..

# 3. Verify setup & inspect missing onboarding files
node doctor.mjs --json
```

### Configuration Examples

Create your own local user-layer files (all gitignored):
- `cv.md` — Your canonical resume (copied/authored from templates)
- `config/profile.yml` — Candidate profile & language settings (from `config/profile.example.yml`)
- `portals.yml` — Tracked company career boards & keyword/location filters (from `portals.example.yml`)

Optional discovery scheduler environment overrides:
```powershell
$env:CAREER_OPS_DISCOVERY_TIMEZONE = "Asia/Kolkata"   # Any valid IANA timezone
$env:CAREER_OPS_DISCOVERY_HOUR = "2"                # Daily scheduled hour (0-23)
$env:CAREER_OPS_DISCOVERY_MINUTE = "0"              # Daily scheduled minute (0-59)
```

---

## Synthetic Demo Mode (Safe Portfolio Preview)

To preview the dashboard with 100% synthetic postings, funding rounds, and run-state without creating personal files:

```bash
node scripts/demo-mode.mjs --serve --port 3005
```

Then open `http://127.0.0.1:3005/discovery` and `http://127.0.0.1:3005/scheduled-scans`.

---

## Windows Scheduler & Dashboard Usage

Preview or install the unattended daily discovery task (`02:00` daily + `AtLogOn` catch-up + `15m` offline retry, `RunLevel: Limited`, `WakeToRun: False`):

```powershell
# Preview configuration without registering
powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-scan-schedule.ps1 -DryRun

# Register Windows Task Scheduler task
powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-scan-schedule.ps1

# Install portable Desktop shortcut & silent login dashboard startup
powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-dashboard-shortcut.ps1
```

See [USER-GUIDE.md](USER-GUIDE.md) for daily usage, manual refresh (`--india-discovery --force`), pause/disable, and uninstall commands.

---

## AI Integration & Quota Limitations

- Discovery, funding/expansion classification, 72h date verification, pipeline sync, Markdown digest rendering, and dashboard updates are **100% deterministic** and require **zero AI tokens**.
- Optional AI evaluation and on-demand CV/cover letter drafting support multiple CLIs (`agy`, `claude`, `codex`, `opencode`, `pi`, etc.). If AI quota runs out or a subscription expires, scheduled discovery and daily reports continue operating unaffected.

---

## Testing & Observed Results

```bash
# Syntax verification across all .mjs modules
npm run lint

# Discovery self-test & Phase 6 scheduler suite
node discover-india.mjs --self-test
node --experimental-strip-types --test web/tests/lib/phase6-discovery-scheduler.test.mjs

# Web typecheck, production build, and unit suite
cd web
npm run typecheck
npm run build
npm test
```

**Observed results on this sanitized repository:**
- `npm run lint`: `2903` `.mjs` files passed syntax check.
- `web` `npm run typecheck` & `npm run build`: passed (`0` errors).
- `web` `npm test`: `3888` tests total (`3742` passed, `0` failed, `146` browser-integration tests skipped without `*_TEST_URL`).
- Core regression batch (`255` targeted test files): `1472` passed, `13` skipped; `pipeline-lock.test.mjs` and `web-import-guard.test.mjs` require an initialized `.git` repository (`git ls-files`) and are verified once `git init` is run; `tests/verify-cv-facts-structured-fields.test.mjs` was updated to isolate child `build-cv-latex.mjs` calls and passes.

---

## Known Limitations

- **India-focused defaults:** `discover-india.mjs`, `company-funded.mjs`, and `lib/discovery-enrichment.mjs` ship with Indian funding RSS feeds, INR/crore/lakh parsers, and Bengaluru/India-remote defaults; non-India searches should customize `portals.yml` and `CAREER_OPS_DISCOVERY_TIMEZONE`.
- **Interactive Windows logon:** The Windows Task Scheduler job uses `LogonType: Interactive` (no stored credentials, no elevation), so the user session must be logged in for scheduled or catch-up runs to execute.
- **Manual AI evaluation:** Unattended `agy -p` evaluation is kept opt-in/manual due to CLI tool-permission constraints and external quota limits.

---

## Upstream Attribution & Licensing

- **Code License:** [MIT License](LICENSE) (`Copyright (c) 2026 Santiago Fernández de Valderrama`).
- **Employer Registry Data:** [employers/LICENSE](employers/LICENSE) (`CC BY 4.0`).
- **Trademark Policy:** [TRADEMARK.md](TRADEMARK.md).
- **Upstream Project:** [https://github.com/career-ops-hq/career-ops](https://github.com/career-ops-hq/career-ops) (based on release commit `22a615d`).
