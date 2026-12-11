import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  MAX_OFFLINE_RETRIES,
  RETRY_INTERVAL_MS,
  appendDiscoveryLog,
  checkInternetConnectivity,
  classifyDiscoveryExecution,
  computeCatchUpStatus,
  discoveryLogFilePath,
  discoveryRunStatePath,
  evaluateDiscoveryRunEligibility,
  istDateKey,
  nextScheduledIstRunIso,
  pruneDiscoveryLogs,
  readDiscoveryRunState,
  recoverInterruptedDiscoveryRun,
  summarizeDiscoveryRunState,
  writeDiscoveryRunStateAtomic,
} from "../../src/lib/discovery-run-state.mjs";
import {
  buildScanCommand,
  executeIndiaDiscoveryJob,
  extractRolesFound,
} from "../../scripts/scheduled-jobs-runner.mjs";
import { ensureDashboardRunning } from "../../scripts/dashboard-launcher.mjs";
import { withResourceLock } from "../../src/lib/scheduled-jobs-store.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");

async function withTempRoot(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "co-phase6-"));
  fs.mkdirSync(path.join(dir, "data"), { recursive: true });
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function makeSuccessPayload(dateStr, overrides = {}) {
  return {
    generated_at: dateStr,
    generated_iso: `${dateStr}T02:01:00+05:30`,
    summary: {
      total_unique_scanned: 500,
      pipeline_added_count: 2,
      pipeline_skipped_duplicates: 1,
    },
    confirmed_72h_jobs: [
      { company: "Acme", title: "Software Engineer", url: "https://example.com/1" },
      { company: "Beta", title: "Backend Engineer", url: "https://example.com/2" },
    ],
    funded_companies: [{ company: "Acme" }],
    expanding_companies: [],
    verified_recruitment_contacts: [],
    source_diagnostics: [],
    artifacts: {
      reportPath: `reports/daily-digest-${dateStr}.md`,
      latestPath: "output/india-discovery-latest.json",
    },
    ...overrides,
  };
}

test("1. buildScanCommand & extractRolesFound handle india-discovery engine", () => {
  const cmd = buildScanCommand({
    engine: "india-discovery",
    filters: { sinceDays: 3, fundingDays: 30, limitPerAts: 150 },
  });
  assert.equal(cmd.script, "discover-india.mjs");
  assert.deepEqual(cmd.args, ["--days", "30", "--max-age-days", "3", "--limit", "150", "--json"]);
  assert.equal(extractRolesFound("india-discovery", JSON.stringify(makeSuccessPayload("2026-12-11"))), 2);
});

test("2. Normal successful execution records IST date, timestamps, summary, and clears pending catch-up", async () => {
  await withTempRoot(async (root) => {
    const t0 = Date.parse("2026-12-11T02:00:05+05:30");
    const t1 = Date.parse("2026-12-11T02:02:10+05:30");
    const payload = makeSuccessPayload("2026-12-11");

    const res = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0,
      endNowMs: t1,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: () => ({ status: 0, stdout: JSON.stringify(payload), stderr: "" }),
    });

    assert.equal(res.state, "success");
    assert.equal(res.discoveryStatus, "complete");
    assert.equal(res.rolesFound, 2);

    const saved = readDiscoveryRunState(discoveryRunStatePath(root));
    assert.equal(saved.status, "complete");
    assert.equal(saved.lastSuccessfulDate, "2026-12-11");
    assert.equal(saved.lastCompletedOrPartialDate, "2026-12-11");
    assert.equal(saved.pendingCatchUp, false);
    assert.equal(saved.durationMs, t1 - t0);
    assert.equal(saved.lastSummary.pipelineAdded, 2);
    assert.equal(saved.history.length, 1);

    // Next scheduled run after Dec 11 02:02 IST must be Dec 12 02:00 IST.
    assert.equal(
      nextScheduledIstRunIso(t1, saved),
      new Date("2026-12-12T02:00:00+05:30").toISOString(),
    );
  });
});

test("3. Simulated missed 2 AM & multi-day login catch-up executes ONE current scan", async () => {
  await withTempRoot(async (root) => {
    const statePath = discoveryRunStatePath(root);
    writeDiscoveryRunStateAtomic(statePath, {
      ...readDiscoveryRunState(statePath),
      status: "complete",
      lastSuccessfulDate: "2026-12-08",
      lastCompletedOrPartialDate: "2026-12-08",
      lastSuccessfulRunAt: "2026-12-08T02:05:00+05:30",
    });

    // Laptop boots and user logs in at 09:30 AM IST on Dec 11 (3 missed days: Dec 9, 10, 11).
    const loginNow = Date.parse("2026-12-11T09:30:00+05:30");
    const catchUp = computeCatchUpStatus(readDiscoveryRunState(statePath), loginNow);
    assert.equal(catchUp.pendingCatchUp, true);
    assert.equal(catchUp.missedDays, 3);

    let spawnCount = 0;
    const res = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: loginNow,
      endNowMs: loginNow + 30_000,
      triggerSource: "login-catchup",
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: () => {
        spawnCount += 1;
        return { status: 0, stdout: JSON.stringify(makeSuccessPayload("2026-12-11")), stderr: "" };
      },
    });

    assert.equal(spawnCount, 1, "Multi-day catch-up must execute exactly one current scan");
    assert.equal(res.discoveryStatus, "complete");
    const after = readDiscoveryRunState(statePath);
    assert.equal(after.lastSuccessfulDate, "2026-12-11");
    assert.equal(after.pendingCatchUp, false);
    assert.equal(after.missedDays, 0);
  });
});

test("4. Offline execution, 15-minute bounded retries, exhaustion, and recovery after network returns", async () => {
  await withTempRoot(async (root) => {
    const t0 = Date.parse("2026-12-11T09:00:00+05:30");
    let spawns = 0;

    // Attempt 1: Offline
    const r1 = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0,
      checkConnectivityFn: async () => ({ online: false, reason: "ENOTFOUND" }),
      spawnFn: () => {
        spawns += 1;
        return { status: 0, stdout: "" };
      },
    });
    assert.equal(spawns, 0);
    assert.equal(r1.offline, true);
    assert.equal(r1.discoveryStatus, "pending");
    assert.equal(r1.retriesExhausted, false);

    // 5 minutes later (within 15-min backoff): skipped without checking network
    const rEarly = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0 + 5 * 60_000,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: () => {
        spawns += 1;
        return { status: 0, stdout: "" };
      },
    });
    assert.equal(rEarly.skipped, true);
    assert.equal(rEarly.skipReason, "retry_backoff_pending");
    assert.equal(spawns, 0);

    // 15 minutes later: network recovers -> runs and succeeds!
    const tRecover = t0 + RETRY_INTERVAL_MS;
    const rRecover = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: tRecover,
      endNowMs: tRecover + 5_000,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: () => {
        spawns += 1;
        return { status: 0, stdout: JSON.stringify(makeSuccessPayload("2026-12-11")), stderr: "" };
      },
    });
    assert.equal(spawns, 1);
    assert.equal(rRecover.discoveryStatus, "complete");
    const state = readDiscoveryRunState(discoveryRunStatePath(root));
    assert.equal(state.retryCount, 0);
    assert.equal(state.pendingCatchUp, false);
    assert.equal(state.lastSuccessfulDate, "2026-12-11");
  });

  // Bounded retry exhaustion preserves pending state until next eligible execution
  await withTempRoot(async (root) => {
    let t = Date.parse("2026-12-11T09:00:00+05:30");
    for (let i = 1; i <= MAX_OFFLINE_RETRIES; i++) {
      const res = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
        nowMs: t,
        checkConnectivityFn: async () => ({ online: false, reason: "offline" }),
      });
      if (i < MAX_OFFLINE_RETRIES) {
        assert.equal(res.discoveryStatus, "pending");
        assert.equal(res.retriesExhausted, false);
      } else {
        assert.equal(res.discoveryStatus, "failed");
        assert.equal(res.retriesExhausted, true);
      }
      t += RETRY_INTERVAL_MS;
    }

    const exhaustedState = readDiscoveryRunState(discoveryRunStatePath(root));
    assert.equal(exhaustedState.lastSuccessfulDate, null);
    assert.equal(computeCatchUpStatus(exhaustedState, t).pendingCatchUp, true);

    // Same-day scheduled tick stays blocked after exhaustion
    const tickCheck = evaluateDiscoveryRunEligibility(exhaustedState, { nowMs: t, triggerSource: "scheduled" });
    assert.equal(tickCheck.shouldRun, false);
    assert.equal(tickCheck.reason, "retries_exhausted");

    // Next eligible login-catchup or next day or --force can run
    const loginCheck = evaluateDiscoveryRunEligibility(exhaustedState, { nowMs: t, triggerSource: "login-catchup" });
    assert.equal(loginCheck.shouldRun, true);
  });
});

test("5. Duplicate execution on the same IST day is blocked unless --force is used", async () => {
  await withTempRoot(async (root) => {
    const t0 = Date.parse("2026-12-11T02:00:00+05:30");
    let spawns = 0;
    const spawnOk = () => {
      spawns += 1;
      return { status: 0, stdout: JSON.stringify(makeSuccessPayload("2026-12-11")), stderr: "" };
    };

    await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: spawnOk,
    });
    assert.equal(spawns, 1);

    // Second automatic run later same IST day -> skipped
    const rDup = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0 + 4 * 3600_000,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: spawnOk,
    });
    assert.equal(rDup.skipped, true);
    assert.equal(rDup.skipReason, "already_completed_today");
    assert.equal(spawns, 1);

    // Explicit manual force run -> executes
    const rForce = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs: t0 + 4 * 3600_000,
      force: true,
      triggerSource: "manual-force",
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: spawnOk,
    });
    assert.equal(rForce.discoveryStatus, "complete");
    assert.equal(spawns, 2);
  });
});

test("6. Concurrent execution attempts are prevented by directory lock, and stale locks recover safely", async () => {
  await withTempRoot(async (root) => {
    const resource = path.join(root, "data", "scheduled-jobs.json.runner");

    // Hold lock and verify concurrent contender fails with LOCK_TIMEOUT
    let blocked = false;
    await withResourceLock(resource, async () => {
      await assert.rejects(
        () => withResourceLock(resource, async () => {}, { timeoutMs: 120, retryMs: 20, staleMs: 60_000 }),
        (err) => {
          blocked = /lock/i.test(err.message);
          return blocked;
        },
      );
    }, { timeoutMs: 500, staleMs: 60_000 });
    assert.equal(blocked, true);

    // Simulate unexpected shutdown: stale lock with dead PID + status === "running"
    const lockDir = `${resource}.lock`;
    fs.mkdirSync(lockDir, { recursive: true });
    fs.writeFileSync(
      path.join(lockDir, "owner.json"),
      JSON.stringify({ pid: 999999, token: "dead-shutdown-token", started_at: "2026-12-11T02:00:00.000Z" }),
    );
    const oldTime = new Date(Date.now() - 120_000);
    fs.utimesSync(lockDir, oldTime, oldTime);

    const statePath = discoveryRunStatePath(root);
    writeDiscoveryRunStateAtomic(statePath, {
      ...readDiscoveryRunState(statePath),
      status: "running",
      startedAt: "2026-12-11T02:00:00.000Z",
      pid: 999999,
      history: [{ id: "interrupted-1", status: "running", scheduledDay: "2026-12-11", startedAt: "2026-12-11T02:00:00.000Z" }],
    });

    const recoveredResult = await withResourceLock(
      resource,
      async () => executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
        nowMs: Date.parse("2026-12-11T09:00:00+05:30"),
        checkConnectivityFn: async () => ({ online: true }),
        spawnFn: () => ({ status: 0, stdout: JSON.stringify(makeSuccessPayload("2026-12-11")), stderr: "" }),
      }),
      { timeoutMs: 1000, staleMs: 50 },
    );

    assert.equal(recoveredResult.discoveryStatus, "complete");
    const after = readDiscoveryRunState(statePath);
    assert.equal(after.status, "complete");
    assert.equal(after.history.some((h) => h.id === "interrupted-1" && h.status === "failed"), true);
    assert.equal(fs.existsSync(lockDir), false);
  });
});

test("7. AI auth/quota failures and partial channel failures never block deterministic discovery or reports", async () => {
  await withTempRoot(async (root) => {
    const nowMs = Date.parse("2026-12-11T02:05:00+05:30");
    const res = await executeIndiaDiscoveryJob(root, { engine: "india-discovery" }, {
      nowMs,
      checkConnectivityFn: async () => ({ online: true }),
      spawnFn: () => ({ status: 0, stdout: JSON.stringify(makeSuccessPayload("2026-12-11")), stderr: "" }),
      aiEvalFn: async () => {
        throw new Error("AI quota exhausted (429)");
      },
    });

    assert.equal(res.state, "success");
    assert.equal(res.discoveryStatus, "partial");
    assert.match(res.message, /AI quota exhausted/);

    const state = readDiscoveryRunState(discoveryRunStatePath(root));
    assert.equal(state.status, "partial");
    assert.equal(state.lastCompletedOrPartialDate, "2026-12-11");
    assert.equal(state.pendingCatchUp, false);
    assert.equal(state.lastSummary.confirmed72hCount, 2);
  });

  // Partial channel failure classification
  const partialClass = classifyDiscoveryExecution({
    exitCode: 0,
    stdout: JSON.stringify(
      makeSuccessPayload("2026-12-11", {
        funded_companies: [],
        source_diagnostics: [
          { source: "funding:inc42", status: "timeout", detail: "timed out" },
          { source: "custom:Zoho", status: "robots_disallowed", detail: "robots.txt" },
        ],
      }),
    ),
  });
  assert.equal(partialClass.status, "partial");
});

test("8. checkInternetConnectivity handles online vs offline probes cleanly", async () => {
  const online = await checkInternetConnectivity({
    fetchFn: async () => ({ status: 200 }),
  });
  assert.equal(online.online, true);

  const offline = await checkInternetConnectivity({
    fetchFn: async () => {
      throw new Error("getaddrinfo ENOTFOUND boards-api.greenhouse.io");
    },
  });
  assert.equal(offline.online, false);
  assert.match(offline.reason, /ENOTFOUND/);
});

test("9. Log retention prunes old discovery logs and summarizes dashboard run state", () => {
  withTempRoot((root) => {
    const nowMs = Date.parse("2026-12-11T10:00:00+05:30");
    const logDir = path.join(root, "data", "logs");
    fs.mkdirSync(logDir, { recursive: true });
    const oldLog = path.join(logDir, "discovery-2026-11-01.log");
    fs.writeFileSync(oldLog, "old\n");
    const oldDate = new Date(nowMs - 20 * 86_400_000);
    fs.utimesSync(oldLog, oldDate, oldDate);

    const freshLog = appendDiscoveryLog(root, "Fresh log line", nowMs);
    const removed = pruneDiscoveryLogs(root, { retentionDays: 14, nowMs });
    assert.deepEqual(removed, ["discovery-2026-11-01.log"]);
    assert.equal(fs.existsSync(oldLog), false);
    assert.equal(fs.existsSync(freshLog), true);

    const summary = summarizeDiscoveryRunState(readDiscoveryRunState(discoveryRunStatePath(root)), nowMs);
    assert.equal(summary.timezone, "Asia/Kolkata");
    assert.equal(summary.pendingCatchUp, true);
    assert.ok(summary.nextScheduledRunAt);
  });
});

test("10. Windows Task Scheduler install script DryRun produces exact unactivated config", { skip: process.platform !== "win32" }, () => {
  const res = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", path.join(REPO_ROOT, "web", "scripts", "install-scan-schedule.ps1"), "-DryRun"],
    { encoding: "utf8", cwd: REPO_ROOT },
  );
  assert.equal(res.status, 0, res.stderr);
  const cfg = JSON.parse(res.stdout);
  assert.equal(cfg.taskName, "career-ops recurring scan");
  assert.equal(cfg.startWhenAvailable, true);
  assert.equal(cfg.wakeToRun, false);
  assert.equal(cfg.logonType, "Interactive");
  assert.equal(cfg.runLevel, "Limited");
  assert.equal(cfg.triggers.length, 3);
});

test("11. dashboard-launcher avoids duplicate starts when already listening and opens /discovery only with --open", async () => {
  let spawned = 0;
  let openedUrl = null;

  const alreadyUp = await ensureDashboardRunning({
    openBrowser: true,
    fetchFn: async () => ({ status: 200 }),
    spawnFn: () => {
      spawned += 1;
      return { pid: 123, unref() {} };
    },
    openFn: (url) => {
      openedUrl = url;
    },
  });

  assert.equal(alreadyUp.status, "already_running");
  assert.equal(spawned, 0);
  assert.equal(openedUrl, "http://127.0.0.1:3000/discovery");

  await withTempRoot(async (root) => {
    let calls = 0;
    let openedSilent = false;
    const coldStart = await ensureDashboardRunning({
      dataRoot: root,
      openBrowser: false,
      fetchFn: async () => {
        calls += 1;
        if (calls <= 2) throw new Error("ECONNREFUSED");
        return { status: 200 };
      },
      spawnFn: () => {
        spawned += 1;
        return { pid: 456, unref() {} };
      },
      openFn: () => {
        openedSilent = true;
      },
    });
    assert.equal(coldStart.status, "started");
    assert.equal(coldStart.pid, 456);
    assert.equal(spawned, 1);
    assert.equal(openedSilent, false);
  });
});
