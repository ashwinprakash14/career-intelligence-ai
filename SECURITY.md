# Security & Safety Architecture

**Career Intelligence AI** runs entirely locally on your workstation and enforces defense-in-depth controls across network fetching, content parsing, credential handling, and automation boundaries.

## Core Security Guarantees

1. **Human-in-the-Loop Automation:** The system **never** automatically submits job applications, **never** sends emails to recruiters, and **never** creates accounts or makes purchases.
2. **Loopback-Only Web Server:** `web/server.mjs` binds explicitly to `127.0.0.1` (`localhost:3000`) by default, rejecting external LAN access unless explicitly configured via `CAREER_OPS_WEB_ALLOWED_HOSTS`.
3. **SSRF & Dual-Stack NAT64 Protection (`providers/_ip-guard.mjs`, `providers/_dns-cache.mjs`):**
   - Blocks private, loopback, link-local, cloud metadata (`169.254.169.254`), and ULA addresses before connecting and across every HTTP redirect hop.
   - Strips synthesized `64:ff9b::/96` NAT64 IPv6 records only when a valid native public IPv4 address is also returned, failing closed on NAT64-only or local-use (`64:ff9b:1::/48`) responses.
4. **Prompt-Injection Defense (`posting-guard.mjs`):** External job descriptions, company pages, and recruiter messages are treated strictly as untrusted data, sanitized for hidden HTML/invisible characters/instruction-shaped lines prior to AI evaluation.
5. **Crawler Etiquette (`robots-check.mjs`, `lib/board-availability-cache.mjs`):** Honors `robots.txt` disallow rules, enforces per-host pacing, and caches permanent `404`/`410` ATS boards to prevent repeated requests.
6. **Least-Privilege Scheduling:** Windows Task Scheduler runs under the current user's `Interactive` / `Limited` token without administrator rights and without storing passwords, API keys, or OAuth tokens in task arguments.
7. **Factual CV Integrity (`verify-cv-facts.mjs`):** Tailored HTML and LaTeX CVs are gated against primary user-authored sources (`cv.md`, `article-digest.md`) to prevent fabricated metrics, employers, or credentials.
