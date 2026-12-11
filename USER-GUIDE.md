# Career Intelligence AI — User Guide

> **Safety guarantees:** Career Intelligence AI **never** automatically submits job applications, **never** sends emails on your behalf, **never** exposes your dashboard outside `127.0.0.1`, and **never** generates unnecessary tailored resumes for every discovered posting.

---

## 1. Morning Workflow

1. Log into your computer.
2. If you installed the optional Windows silent startup entry, the localhost dashboard starts silently on `http://127.0.0.1:3000` (no browser tab or terminal window opens automatically).
3. If the Windows scheduled discovery task (`career-ops recurring scan`) missed its `02:00` scheduled run while your laptop was off, `AtLogOn` + `StartWhenAvailable` runs **one current catch-up scan** (~1 minute after login), or retries every 15 minutes (up to 4 times) if offline.
4. Double-click your **Career Intelligence AI** Desktop shortcut (or open `http://127.0.0.1:3000/discovery`).
5. Review **Confirmed 72h** jobs, **Funded** startups, **Expanding** companies, and **Verified Contacts**, then choose specific high-fit roles to evaluate or apply to manually.

---

## 2. Opening the Dashboard

- **Windows Desktop Shortcut (recommended):** Run the portable installer once from `<repo-root>`:
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-dashboard-shortcut.ps1
  ```
  Then double-click **Career Intelligence AI** on your Desktop (`%USERPROFILE%\Desktop\Career Intelligence AI.lnk`). It checks `127.0.0.1:3000`, starts the production server silently if needed, waits until it responds, and opens `http://127.0.0.1:3000/discovery`.
- **Cross-platform manual launch:**
  ```bash
  node web/scripts/dashboard-launcher.mjs --open
  ```
- **Synthetic demo mode (safe portfolio preview with zero personal data):**
  ```bash
  node scripts/demo-mode.mjs --serve --port 3005
  ```
  Then open `http://127.0.0.1:3005/discovery`.

---

## 3. Viewing Daily Reports & Manual Refresh

- **In the Dashboard:** Visit `/discovery` -> **Daily Digest** tab (`reports/daily-digest-YYYY-MM-DD.md`), or click **Refresh** to reload the latest JSON/Markdown snapshot from disk.
- **Manual discovery run (respects same-day duplicate protection):**
  ```bash
  node web/scripts/scheduled-jobs-runner.mjs --india-discovery
  ```
- **Manual force run (re-runs even if today already succeeded):**
  ```bash
  node web/scripts/scheduled-jobs-runner.mjs --india-discovery --force
  ```

---

## 4. AI Job Evaluation & Tailored Resumes

1. Pick a role from `/discovery` or `/pipeline`.
2. Run an interactive evaluation via your preferred AI coding CLI (`agy`, `claude`, `codex`, `opencode`, etc.) using `/career-ops` or the `/pipeline` dashboard view.
3. Generate tailored CVs (`pdf` / `latex`) and cover letters (`cover`) **on demand only** for roles you decide to pursue. Every generated CV passes `verify-cv-facts.mjs` against your `cv.md`.

---

## 5. Managing Windows Automation & Shortcuts

- **Install scheduled discovery (`02:00` daily + login catch-up + 15m offline retry):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-scan-schedule.ps1
  ```
- **Pause / Resume scheduled task:**
  ```powershell
  Disable-ScheduledTask -TaskName "career-ops recurring scan"
  Enable-ScheduledTask -TaskName "career-ops recurring scan"
  ```
- **Uninstall scheduled task:**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\uninstall-scan-schedule.ps1
  ```
- **Uninstall Windows Desktop shortcut & silent login startup:**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File web\scripts\install-dashboard-shortcut.ps1 -Uninstall
  ```

---

## 6. AI Quota & Troubleshooting

- **When AI quota runs out or a subscription expires:** Scheduled job discovery, funding/expansion enrichment, 72h date filtering, pipeline deduplication, Markdown digests, and the localhost dashboard continue operating 100% independently. Only optional AI scoring and tailored drafting pause until quota resets.
- **Custom timezone or schedule:** Set `CAREER_OPS_DISCOVERY_TIMEZONE` (e.g. `UTC`, `America/New_York`, default `Asia/Kolkata`), `CAREER_OPS_DISCOVERY_HOUR` (default `2`), and `CAREER_OPS_DISCOVERY_MINUTE` (default `0`).
- **Logs:** Scheduler logs live in `data/scheduled-jobs.log` and `data/logs/discovery-YYYY-MM-DD.log` (14-day retention); dashboard logs live in `data/logs/dashboard.log`.
