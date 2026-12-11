#!/usr/bin/env node
/**
 * demo-mode.mjs — Synthetic portfolio demonstration seeder & isolated launcher.
 *
 * Populates an isolated data directory (default: temporary directory under os.tmpdir())
 * with 100% fictional candidate, job posting, funding, expansion, run-state, and
 * application tracker data so reviewers can explore the dashboard safely without
 * touching or exposing any real personal files.
 *
 * Usage:
 *   node scripts/demo-mode.mjs --seed-dir <dir>
 *   node scripts/demo-mode.mjs --serve [--port 3005]
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { renderDailyDigest } from "../lib/daily-digest.mjs";
import { isMainModule } from "../lib/is-main-module.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function seedSyntheticDemoRoot(targetDir) {
  const root = path.resolve(targetDir);
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  fs.mkdirSync(path.join(root, "data", "logs"), { recursive: true });
  fs.mkdirSync(path.join(root, "output"), { recursive: true });
  fs.mkdirSync(path.join(root, "reports"), { recursive: true });
  fs.mkdirSync(path.join(root, "modes"), { recursive: true });

  fs.writeFileSync(
    path.join(root, "cv.md"),
    `# Jordan Rivera — Software Engineer\n\n**Location:** Bengaluru, India (Remote-ready)\n**Experience:** 3 years\n\n## Experience\n\n### CloudScale Labs — Bengaluru\n**Software Engineer** | 2023 – Present\n- Built distributed Node.js and TypeScript microservices handling 12k req/min.\n- Developed React + Next.js operational dashboards and automated CI pipelines.\n\n## Skills\nTypeScript, Node.js, React, Next.js, Java, PostgreSQL, Docker\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, "config", "profile.yml"),
    `candidate:\n  name: Jordan Rivera\n  location: Bengaluru, India\n  years_experience: 3\nlanguage:\n  output: en\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, "modes", "_profile.md"),
    `# Candidate Targeting Profile (Synthetic Demo)\n\n- Target roles: Software Engineer, Full-Stack Engineer, Backend Engineer\n- Locations: Bengaluru, Remote (India)\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, "portals.yml"),
    `title_filter:\n  positive:\n    - Software Engineer\n    - Backend Engineer\n    - Full-Stack Engineer\n  negative:\n    - Intern\n    - Director\n    - Principal\nlocation_filter:\n  allow:\n    - India\n    - Bengaluru\n    - Remote\n  block:\n    - United States\n    - Europe\ntracked_companies:\n  - name: VertexPulse AI\n    ats: greenhouse\n    careers_url: https://job-boards.greenhouse.io/vertexpulse-demo\n    enabled: true\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, "data", "applications.md"),
    `# Applications Tracker\n\n| # | Date | Company | Role | Score | Status | PDF | Report | Notes | URL |\n|---|------|---------|------|-------|--------|-----|--------|-------|-----|\n| 001 | 2026-12-10 | VertexPulse AI | Software Engineer (Backend) | 4.6/5 | Evaluated | - | - | Synthetic demo entry | https://example.invalid/jobs/vertexpulse-001 |\n| 002 | 2026-12-09 | FinBridge Systems | Full-Stack Engineer | 4.3/5 | Applied | - | - | Synthetic demo entry | https://example.invalid/jobs/finbridge-002 |\n`,
    "utf8",
  );

  fs.writeFileSync(
    path.join(root, "data", "pipeline.md"),
    `# Pipeline — Pending URLs\n\n## Pending\n\n- [ ] https://example.invalid/jobs/kestrel-swe-003 | Kestrel Cloud | Software Engineer (Platform) | Bengaluru, India | posted: 2026-12-11 | yrs: 2-4\n\n## Processed\n`,
    "utf8",
  );

  const demoDate = "2026-12-11";
  const discoveryPayload = {
    generated_at: demoDate,
    generated_iso: `${demoDate}T02:04:12+05:30`,
    max_age_days: 3,
    funding_window_days: 30,
    preferences_summary: "Synthetic Demo | Bengaluru & India-eligible remote | Full-time | 1–4 yrs target experience",
    summary: {
      total_unique_scanned: 1420,
      filtered_counts: { title: 1290, location: 94, country_eligibility: 4, age_over_3d: 26, employment_type: 4 },
      seen_pipeline_count: 1,
      pipeline_added_count: 1,
      pipeline_skipped_duplicates: 0,
      unreachable_breakdown: { obsolete_404: 48, confirmed_dead: 12, rate_limited_429: 3, timeout: 2, cached_skipped: 184 },
      filtering_explanation: "Evaluated 1420 synthetic postings across 5 discovery channels.",
      zero_match_reason: "",
      channels: { tracked_portals: 420, public_ats_network: 960, funded_or_expanding_ats: 32, custom_non_ats: 8 },
    },
    funded_companies: [
      {
        company: "VertexPulse AI",
        round: "Series A",
        amount: "Rs 85 Cr",
        currency: "INR",
        announcement_date: "2026-12-04",
        verification_status: "confirmed",
        india_evidence: ["Bengaluru engineering HQ"],
        career_portal_url: "https://example.invalid/vertexpulse/careers",
        source_url: "https://example.invalid/news/vertexpulse-series-a",
      },
      {
        company: "Kestrel Cloud",
        round: "Seed",
        amount: "$6.5 million",
        currency: "USD",
        announcement_date: "2026-12-07",
        verification_status: "confirmed",
        india_evidence: ["Bengaluru product & platform team"],
        career_portal_url: "https://example.invalid/kestrel/careers",
        source_url: "https://example.invalid/news/kestrel-seed",
      },
    ],
    expanding_companies: [
      {
        company: "NorthStar Payments",
        expansion_type: "new_bengaluru_gcc",
        location: "Bengaluru, India",
        announcement_date: "2026-12-06",
        hiring_confirmed: true,
        supporting_evidence: "Opening new 80-seat Bengaluru engineering hub.",
        career_portal_url: "https://example.invalid/northstar/careers",
        source_url: "https://example.invalid/news/northstar-gcc",
      },
    ],
    newly_resolved_portals: [
      { name: "VertexPulse AI", ats: "greenhouse", careers_url: "https://example.invalid/vertexpulse/careers" },
    ],
    confirmed_72h_jobs: [
      {
        company: "VertexPulse AI",
        title: "Software Engineer (Backend & Platform)",
        location: "Bengaluru, Karnataka, India",
        remote_eligibility: "Hybrid / India Remote",
        posting_date: "2026-12-10",
        required_experience: "2–4 years",
        required_skills: ["Node.js", "TypeScript", "PostgreSQL", "Docker"],
        matching_skills: ["Node.js", "TypeScript", "PostgreSQL", "Docker"],
        missing_skills: [],
        ai_evaluated: false,
        match_score: null,
        funding_or_expansion: "Raised Rs 85 Cr INR Series A (2026-12-04)",
        url: "https://example.invalid/jobs/vertexpulse-001",
        recruitment_email: "careers@vertexpulse.example.invalid",
        recruitment_email_source: "https://example.invalid/vertexpulse/careers",
        evidence_urls: ["https://example.invalid/jobs/vertexpulse-001"],
        priority: "P1 - Review",
        source_channel: "Channel 3/4: Funded/Expanding ATS",
      },
      {
        company: "Kestrel Cloud",
        title: "Full-Stack Software Engineer",
        location: "Bengaluru, India",
        remote_eligibility: "Remote (India)",
        posting_date: "2026-12-11",
        required_experience: "1–3 years",
        required_skills: ["React", "Next.js", "TypeScript", "Node.js"],
        matching_skills: ["React", "Next.js", "TypeScript", "Node.js"],
        missing_skills: [],
        ai_evaluated: false,
        match_score: null,
        funding_or_expansion: "Raised $6.5 million USD Seed (2026-12-07)",
        url: "https://example.invalid/jobs/kestrel-swe-003",
        evidence_urls: ["https://example.invalid/jobs/kestrel-swe-003"],
        priority: "P1 - Review",
        source_channel: "Channel 2: Public ATS Network",
      },
    ],
    high_priority_matches: [],
    stretch_opportunities: [
      {
        company: "NorthStar Payments",
        title: "Senior Platform Engineer (5+ yrs)",
        location: "Bengaluru, India",
        remote_eligibility: "On-site / Hybrid",
        posting_date: "2026-12-10",
        required_experience: "5+ years",
        required_skills: ["Java", "Kubernetes", "PostgreSQL"],
        matching_skills: ["Java", "PostgreSQL"],
        missing_skills: ["Kubernetes"],
        ai_evaluated: false,
        match_score: null,
        funding_or_expansion: "New Bengaluru GCC expansion (2026-12-06)",
        url: "https://example.invalid/jobs/northstar-stretch",
        priority: "Stretch (>4 yrs)",
        source_channel: "Channel 1: Tracked Portals",
      },
    ],
    unverified_date_jobs: [],
    companies_to_monitor: [],
    verified_recruitment_contacts: [
      {
        company: "VertexPulse AI",
        email: "careers@vertexpulse.example.invalid",
        verification_basis: "Matched official company domain",
        source_url: "https://example.invalid/vertexpulse/careers",
      },
    ],
    source_diagnostics: [
      { source: "public_ats_network", status: "ok", detail: "Scanned 600 demo boards; 184 cached obsolete skipped." },
    ],
  };

  fs.writeFileSync(path.join(root, "output", `india-discovery-${demoDate}.json`), `${JSON.stringify(discoveryPayload, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(root, "output", "india-discovery-latest.json"), `${JSON.stringify(discoveryPayload, null, 2)}\n`, "utf8");
  fs.writeFileSync(path.join(root, "reports", `daily-digest-${demoDate}.md`), renderDailyDigest(discoveryPayload), "utf8");

  const runState = {
    version: 1,
    timezone: "Asia/Kolkata",
    scheduledTimeIst: "02:00",
    status: "complete",
    scheduledDay: demoDate,
    triggerSource: "scheduled",
    startedAt: `${demoDate}T02:00:05+05:30`,
    endedAt: `${demoDate}T02:04:12+05:30`,
    durationMs: 247000,
    pid: null,
    lastSuccessfulDate: demoDate,
    lastSuccessfulRunAt: `${demoDate}T02:04:12+05:30`,
    lastCompletedOrPartialDate: demoDate,
    lastRunStatus: "complete",
    lastError: null,
    errors: [],
    retryCount: 0,
    maxRetries: 4,
    retryDay: null,
    nextRetryAt: null,
    retriesExhausted: false,
    pendingCatchUp: false,
    missedDays: 0,
    lastSummary: {
      generatedAt: demoDate,
      confirmed72hCount: 2,
      fundedCount: 2,
      expandingCount: 1,
      contactsCount: 1,
      pipelineAdded: 1,
      pipelineSkippedDuplicates: 0,
      reportPath: `reports/daily-digest-${demoDate}.md`,
      latestJsonPath: "output/india-discovery-latest.json",
      transientErrorCount: 0,
    },
    history: [
      {
        id: "11111111-1111-4111-8111-111111111111",
        scheduledDay: demoDate,
        triggerSource: "scheduled",
        status: "complete",
        startedAt: `${demoDate}T02:00:05+05:30`,
        endedAt: `${demoDate}T02:04:12+05:30`,
        durationMs: 247000,
        retryAttempt: 0,
        error: null,
        summary: null,
      },
    ],
  };
  fs.writeFileSync(path.join(root, "data", "discovery-run-state.json"), `${JSON.stringify(runState, null, 2)}\n`, "utf8");

  fs.writeFileSync(
    path.join(root, "data", "scheduled-jobs.json"),
    `${JSON.stringify({
      jobs: [
        {
          id: "22222222-2222-4222-8222-222222222222",
          name: "Daily India Discovery (Demo)",
          engine: "india-discovery",
          every: 1,
          unit: "days",
          timezone: "Asia/Kolkata",
          startAt: "2026-12-10T20:30:00.000Z",
          nextRunAt: "2026-12-11T20:30:00.000Z",
          status: "active",
          filters: { positive: ["Software Engineer"], negative: ["Intern"], allow: ["India", "Bengaluru"], block: ["United States"], sinceDays: 3, limitPerAts: 150 },
          createdAt: "2026-12-10T10:00:00.000Z",
          updatedAt: "2026-12-11T02:04:12.000Z",
          lastRunAt: "2026-12-11T02:04:12.000Z",
          rolesFoundCount: 2,
        },
      ],
      runs: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          jobId: "22222222-2222-4222-8222-222222222222",
          at: "2026-12-11T02:04:12.000Z",
          durationMs: 247000,
          state: "success",
          attempt: 1,
          message: "India discovery completed: 2 confirmed <=72h roles, 1 added to pipeline.",
          rolesFound: 2,
          engine: "india-discovery",
        },
      ],
      queue: [],
    }, null, 2)}\n`,
    "utf8",
  );

  return root;
}

function flagValue(argv, flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : undefined;
}

if (isMainModule(import.meta.url)) {
  const argv = process.argv.slice(2);
  const seedDir = flagValue(argv, "--seed-dir") || fs.mkdtempSync(path.join(os.tmpdir(), "career-intel-demo-"));
  const root = seedSyntheticDemoRoot(seedDir);
  if (argv.includes("--serve")) {
    const port = flagValue(argv, "--port") || "3005";
    const child = spawn(process.execPath, [path.join(REPO_ROOT, "web", "server.mjs"), "start", "-p", port], {
      cwd: path.join(REPO_ROOT, "web"),
      env: { ...process.env, CAREER_OPS_ROOT: root, PORT: port, HOSTNAME: "127.0.0.1" },
      stdio: "inherit",
    });
    child.on("exit", (code) => {
      process.exitCode = code ?? 0;
    });
  } else {
    console.log(JSON.stringify({ demoRoot: root, command: `CAREER_OPS_ROOT="${root}" node web/server.mjs start -p 3005` }, null, 2));
  }
}
