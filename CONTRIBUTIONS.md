# Engineering Contributions vs. Upstream Base

**Career Intelligence AI** (`career-intelligence-ai`) is built on top of the open-source [career-ops](https://github.com/career-ops-hq/career-ops) project by Santiago Fernández de Valderrama (`@santifer`), licensed under the MIT License (upstream release commit `22a615d`).

This document clearly separates the upstream foundation from custom engineering additions.

---

## Upstream Foundation (`career-ops` @ `22a615d`)

- Multi-CLI agent skill router (`.agents/skills/career-ops/SKILL.md`, `AGENTS.md`) and mode playbooks (`modes/`)
- Structured `A–H` job evaluation framework, CV fact-verification gate (`verify-cv-facts.mjs`), and HTML/PDF/LaTeX CV builders (`generate-pdf.mjs`, `build-cv-html.mjs`, `build-cv-latex.mjs`)
- Core ATS provider adapters (`providers/`), board URL registry (`lib/ats-board-url.mjs`), and directory locking protocol (`lib/dir-lock.mjs`)
- Local-first Next.js dashboard (`web/`) with pipeline, tracker, portals, explore, and scheduled-scans views

---

## Custom Engineering Contributions

### 1. Multi-Channel Discovery, Funding & Enrichment Pipeline
- **`discover-india.mjs`**: 5-channel deterministic orchestrator scanning tracked portals, 600-board public ATS networks, newly resolved funded/expanding startup boards, and `robots.txt`-compliant custom career pages with strict `<=72h` publication verification (`dateOnly` + missing-date isolation) and zero-duplicate pipeline synchronization.
- **`company-funded.mjs`**: Enhanced multi-currency funding parser supporting INR/crore/lakh/USD/million formats, headline-priority extraction (preventing historical funding figures from overwriting current round amounts), rumor rejection, and source deduplication.
- **`lib/discovery-enrichment.mjs`**: Business expansion signal classifier (separating confirmed hiring/GCC launches from general news), domain-ownership-verified corporate recruitment contact extractor, and deterministic candidate skill matcher.
- **`lib/daily-digest.mjs`**: Pure 10-section daily Markdown digest generator (`reports/daily-digest-YYYY-MM-DD.md`) with strict separation of rule-based matches vs. AI-evaluated scores and verified `<=72h` vs. undated listings.

### 2. Persistent ATS Board Availability Cache & Provider Expansion
- **`lib/board-availability-cache.mjs` & `scan-ats-full.mjs`**: Persistent board availability cache classifying permanent `404`/`410` obsolete slugs, `429` rate limits, timeouts, and transient outages to avoid hammering dead endpoints on daily runs.
- **`discover-ats.mjs` & `lib/ats-board-url.mjs`**: Added `keka` and `kula` ATS provider resolution and board URL construction with updated `tests/ats-board-url.test.mjs` coverage.

### 3. Dual-Stack NAT64 Security Hardening
- **`providers/_dns-cache.mjs` & `tests/providers/nat64-guard.test.mjs`**: Added DNS-level NAT64 filtering that strips synthesized `64:ff9b::/96` addresses only when a native public IPv4 address is present, while failing closed on NAT64-only, local-use (`64:ff9b:1::/48`), private, loopback, or metadata IP responses.

### 4. Resilient Unattended Windows Scheduler & Catch-Up State Machine
- **`web/src/lib/discovery-run-state.mjs`**: Persistent atomic run-state manager (`data/discovery-run-state.json`) with configurable timezone/schedule (default `Asia/Kolkata` `02:00`), same-day automatic duplicate prevention, `--force` manual override, bounded 15-minute offline retries (`MAX_OFFLINE_RETRIES = 4`), multi-day single catch-up coalescing, unexpected-shutdown (`status: "running"`) recovery, `complete`/`partial`/`failed`/`pending` classification, and 14-day log retention.
- **`web/scripts/scheduled-jobs-runner.mjs` & `web/scripts/install-scan-schedule.ps1`**: Added `india-discovery` engine support, pre-flight internet connectivity checks, daily + `AtLogOn` + 15-minute triggers (`StartWhenAvailable`, `WakeToRun = False`, `RunLevel = Limited`), and complete isolation from AI quota/auth failures.

### 5. Localhost Discovery Dashboard, Portable Launcher & Demo Mode
- **`web/src/app/discovery/` (`page.tsx`, `loading.tsx`), `web/src/app/api/discovery/route.ts`, `web/src/components/discovery-view.tsx`, `web/src/lib/discovery-data.ts`**: Added Discovery & Digest dashboard UI showing confirmed 72h roles, funded startups, expanding companies, verified contacts, Markdown digests, last successful run, next scheduled run, pending catch-up badges, and recent errors.
- **`web/src/lib/scheduler-status.ts`**: Fixed Windows PowerShell hashtable parsing (`\n` vs `; `) so `/api/scheduler` accurately reports live Windows Task Scheduler state.
- **`web/scripts/dashboard-launcher.mjs` & `web/scripts/install-dashboard-shortcut.ps1`**: Single-instance loopback (`127.0.0.1:3000`) silent dashboard launcher and portable Windows Startup + Desktop shortcut installer.
- **`scripts/demo-mode.mjs`**: Isolated synthetic portfolio demo seeder and launcher.

### 6. Test Isolation Fixes
- **`tests/verify-cv-facts-structured-fields.test.mjs`**: Isolated child `build-cv-latex.mjs` execution to the test's temporary `CAREER_OPS_ROOT` so synthetic fixtures do not collide with a user's `cv.md`.
- **`web/server.mjs` & `web/tests/lib/server-launcher.test.mjs`**: Added `CAREER_OPS_WEB_NO_PARENT_RESOLVE` isolation support for missing-install launcher tests on hosts with parent `node_modules`.
