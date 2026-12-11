#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import * as yaml from "js-yaml";
import {
  isSafeScheduledId,
  withResourceLock,
  withScheduledStore,
} from "../src/lib/scheduled-jobs-store.mjs";
import { nextScheduledRun } from "../src/lib/scheduled-cadence.mjs";
import { isMainModule } from "../../lib/is-main-module.mjs";
import { scheduledRunnerResourcePath, scheduledStorePath } from "../src/lib/scheduled-runner-path.mjs";
import { getCareerOpsRoot } from "../../path-resolver.mjs";
import { pollLinkedInInbox } from "../../lib/linkedin-auto.mjs";
import { getProfilePath } from "../src/lib/core/profile-path.mjs";
import { scanFailureMessage } from "../src/lib/scheduled-scan-error.mjs";
import {
  appendDiscoveryLog,
  applyAttemptOutcome,
  checkInternetConnectivity,
  classifyDiscoveryExecution,
  discoveryRunStatePath,
  evaluateDiscoveryRunEligibility,
  pruneDiscoveryLogs,
  readDiscoveryRunState,
  recoverInterruptedDiscoveryRun,
  writeDiscoveryRunStateAtomic,
} from "../src/lib/discovery-run-state.mjs";

const CODE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const MAX_RUNS = 100;
export const MAX_ATTEMPTS = 3;
export const SCAN_TIMEOUT_MS = 25 * 60 * 1_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
export const QUEUE_CLAIM_STALE_MS = 30 * 1_000;

const nowIso = () => new Date().toISOString();

export const nextFutureRun = nextScheduledRun;

export function enqueueDueJobs(store, nowMs = Date.now()) {
  let queued = 0;
  for (const job of store.jobs) {
    if (job.status !== "active") continue;
    const dueAt = job.nextRunAt || job.startAt;
    const dueMs = Date.parse(dueAt);
    if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

    if (!store.queue.some((item) => item.jobId === job.id)) {
      store.queue.push({ id: randomUUID(), jobId: job.id, queuedAt: new Date(nowMs).toISOString() });
      queued += 1;
    }

    const nextRunAt = nextScheduledRun(job.startAt, job.every, job.unit, nowMs, job.timezone || "UTC");
    if (nextRunAt) job.nextRunAt = nextRunAt;
    job.updatedAt = new Date(nowMs).toISOString();
  }
  return queued;
}

function claimIsStale(item, nowMs) {
  if (!item.claimToken || !item.claimedAt) return false;
  const claimedMs = Date.parse(item.claimedAt);
  return !Number.isFinite(claimedMs) || nowMs - claimedMs >= QUEUE_CLAIM_STALE_MS;
}

function claimQueueItem(store, item, job, nowMs) {
  if (item.claimToken && !claimIsStale(item, nowMs)) return null;
  if (item.claimToken) {
    const staleRun = item.runId && store.runs.find((run) => run.id === item.runId);
    if (staleRun) {
      staleRun.state = "queued";
      staleRun.message = "Requeued after an interrupted worker.";
    }
  }
  const claimToken = randomUUID();
  item.claimToken = claimToken;
  item.claimedAt = new Date(nowMs).toISOString();
  if (!item.runId || !isSafeScheduledId(item.runId)) item.runId = randomUUID();
  const run = store.runs.find((candidate) => candidate.id === item.runId);
  if (run) {
    run.state = "running";
    run.at = new Date(nowMs).toISOString();
    run.attempt = (run.attempt || 0) + 1;
  } else {
    store.runs.unshift({ id: item.runId, jobId: job.id, at: new Date(nowMs).toISOString(), state: "running", attempt: 1, engine: job.engine || "full" });
  }
  return { job: structuredClone(job), queueId: item.id, runId: item.runId, claimToken };
}

export function claimDueJob(store, nowMs = Date.now()) {
  for (const item of store.queue) {
    const job = store.jobs.find((candidate) => candidate.id === item.jobId && candidate.status === "active");
    if (!job) continue;
    const claim = claimQueueItem(store, item, job, nowMs);
    if (claim) return claim;
  }
  return null;
}

export function claimManualJob(store, jobId, nowMs = Date.now()) {
  const job = store.jobs.find((candidate) => candidate.id === jobId && candidate.status !== "deleted");
  if (!job) return null;
  let item = store.queue.find((candidate) => candidate.jobId === jobId);
  if (!item) {
    item = { id: randomUUID(), jobId, queuedAt: new Date(nowMs).toISOString() };
    store.queue.push(item);
  }
  return claimQueueItem(store, item, job, nowMs);
}

export const runnerResourcePath = scheduledRunnerResourcePath;

function numericFilter(value, fallback, minimum, maximum = Number.POSITIVE_INFINITY) {
  if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

export function buildScanCommand(job) {
  const filters = job.filters || {};
  if (job.engine === "india-discovery") {
    const days = numericFilter(filters.fundingDays, 30, 1, 365);
    const maxAgeDays = numericFilter(filters.sinceDays, 3, 1, 90);
    const limit = numericFilter(filters.limitPerAts, 150, 1, 500);
    return {
      script: "discover-india.mjs",
      args: ["--days", String(days), "--max-age-days", String(maxAgeDays), "--limit", String(limit), "--json"],
    };
  }
  const sinceDays = numericFilter(filters.sinceDays, 7, 1);
  if (job.engine === "portals") {
    return {
      script: "scan.mjs",
      args: ["--since", String(sinceDays), "--quiet"],
    };
  }

  const ats = Array.isArray(filters.ats) && filters.ats.length
    ? filters.ats.join(",")
    : "greenhouse,lever,ashby,workday";
  const limit = numericFilter(filters.limitPerAts, 150, 50, 500);
  return {
    script: "scan-ats-full.mjs",
    args: ["--since", String(sinceDays), "--ats", ats, "--limit", String(limit), "--json"],
  };
}

export function extractRolesFound(engine, stdout) {
  if (engine === "india-discovery") {
    try {
      const trimmed = String(stdout || "").trim();
      const idx = trimmed.indexOf("{");
      if (idx < 0) return 0;
      const result = JSON.parse(trimmed.slice(idx));
      return Array.isArray(result.confirmed_72h_jobs) ? result.confirmed_72h_jobs.length : 0;
    } catch {
      return 0;
    }
  }
  if (engine === "full") {
    try {
      const result = JSON.parse(stdout);
      return Number.isFinite(Number(result.postingsKept)) ? Number(result.postingsKept) : 0;
    } catch {
      return 0;
    }
  }
  const match = stdout.match(/New offers added:\s*(\d+)/i);
  return match ? Number(match[1]) : 0;
}

function writeJobPortals(root, job) {
  if (!isSafeScheduledId(job.id)) throw new Error("Invalid scheduled job identifier.");
  const portalsPath = path.join(root, "portals.yml");
  const base = yaml.load(fs.readFileSync(portalsPath, "utf8"));
  if (!base || typeof base !== "object") throw new Error("portals.yml must contain a mapping");

  const filters = job.filters || {};
  const positive = Array.isArray(filters.positive)
    ? filters.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  const fallbackPositive = Array.isArray(base.title_filter?.positive)
    ? base.title_filter.positive.filter((value) => typeof value === "string" && value.trim())
    : [];
  if (!positive.length && !fallbackPositive.length) {
    throw new Error("Scheduled scans require title keywords in the job or portals.yml title_filter.positive.");
  }
  base.title_filter = {
    ...(base.title_filter || {}),
    positive: positive.length ? positive : fallbackPositive,
    negative: Array.isArray(filters.negative) ? filters.negative : [],
  };
  if (base.title_filter_full) base.title_filter_full = { ...base.title_filter_full, ...base.title_filter };
  base.location_filter = {
    ...(base.location_filter || {}),
    allow: Array.isArray(filters.allow) ? filters.allow : [],
    block: Array.isArray(filters.block) ? filters.block : [],
    block_hard: Array.isArray(filters.blockHard) ? filters.blockHard : [],
    always_allow: Array.isArray(filters.alwaysAllow) ? filters.alwaysAllow : [],
  };

  const tempDir = path.join(root, "data", "tmp");
  fs.mkdirSync(tempDir, { recursive: true });
  const tempPath = path.join(tempDir, `scheduled-${job.id}-${randomUUID()}.yml`);
  fs.writeFileSync(tempPath, yaml.dump(base, { lineWidth: 120, noRefs: true }), "utf8");
  return tempPath;
}

function readFullCheckpoint(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, "data", "cache", "ats-full-checkpoint.json"), "utf8"));
  } catch {
    return null;
  }
}

function checkpointCurrentResumable(current) {
  if (current === null) return true;
  if (!current || typeof current !== "object" || Array.isArray(current)) return false;
  if (typeof current.name !== "string") return false;
  if (!Number.isInteger(current.resumeAt) || current.resumeAt < 0) return false;
  if (!Number.isInteger(current.datasetLen) || current.datasetLen < 0) return false;
  if (current.deferred === undefined) return true;
  return Array.isArray(current.deferred)
    && current.deferred.every((index) => Number.isInteger(index) && index >= 0);
}

function hasResumableCheckpointShape(root) {
  const checkpoint = readFullCheckpoint(root);
  if (!checkpoint || checkpoint.version !== 1) return false;
  return checkpointCurrentResumable(checkpoint.current);
}

function parseFullScanResult(stdout) {
  try {
    const result = JSON.parse(stdout);
    if (!result || typeof result !== "object" || Array.isArray(result)) return null;
    return result;
  } catch {
    return null;
  }
}

function stoppedSweepMessage(saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  const known = Number.isFinite(count);
  const resume = checkpointAvailable === true ? " The next run continues this sweep." : "";
  if (saved === true && known) {
    return `Sweep stopped before it finished. Saved ${count} matching role${count === 1 ? "" : "s"}.${resume}`;
  }
  if (saved === false && known && count > 0) {
    return `Sweep stopped before it finished. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  }
  return `Sweep stopped before it finished.${resume}`;
}

function stoppedSweepResult(startedAt, attempt, saved, postingsKept, checkpointAvailable) {
  const count = Number(postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: stoppedSweepMessage(saved, postingsKept, checkpointAvailable),
  };
}

function outageStoppedMessage(parsed) {
  const count = Number(parsed.postingsKept);
  const known = Number.isFinite(count);
  const saved = parsed.saved === true;
  let message;
  if (saved && known) {
    message = `Resolver stopped the sweep. Saved ${count} matching role${count === 1 ? "" : "s"}.`;
  } else if (saved !== true && known && count > 0) {
    message = `Resolver stopped the sweep. ${count} matching role${count === 1 ? "" : "s"} were not saved.`;
  } else {
    message = "Resolver stopped the sweep.";
  }
  if (parsed.outageCheckpointWritten === true) {
    message += " The next run continues this sweep.";
  }
  return message;
}

function outageStoppedResult(startedAt, attempt, parsed) {
  const count = Number(parsed.postingsKept);
  return {
    state: "failed",
    attempt,
    rolesFound: parsed.saved === true && Number.isFinite(count) ? count : 0,
    durationMs: Date.now() - startedAt,
    message: outageStoppedMessage(parsed),
  };
}

/*
 * Keep the temporary portal overlay scoped to each retry. A thrown setup or
 * spawn error is retryable just like a non-zero scanner exit, while cleanup
 * still runs before the next attempt. A scanner that ran into the timeout is
 * not retried: the same sweep would hit the same limit, three times over.
 */

export async function executeIndiaDiscoveryJob(root, job, options = {}) {
  const {
    spawnFn = spawnSync,
    checkConnectivityFn = checkInternetConnectivity,
    nowMs = Date.now(),
    force = false,
    triggerSource = "scheduled",
    aiEvalFn = null,
    maxRetries,
    retryIntervalMs,
  } = options;

  const stateFile = discoveryRunStatePath(root);
  const state = readDiscoveryRunState(stateFile);
  const recovered = recoverInterruptedDiscoveryRun(state, nowMs);
  if (recovered) {
    appendDiscoveryLog(root, "Recovered interrupted running discovery state after unexpected shutdown.", nowMs);
  }

  const eligibility = evaluateDiscoveryRunEligibility(state, { nowMs, force, triggerSource });
  if (!eligibility.shouldRun) {
    if (recovered) writeDiscoveryRunStateAtomic(stateFile, state);
    appendDiscoveryLog(root, `Skipped discovery (${eligibility.reason}) for ${eligibility.scheduledDay}.`, nowMs);
    return {
      state: "cancelled",
      discoveryStatus: state.status,
      skipped: true,
      skipReason: eligibility.reason,
      attempt: 0,
      rolesFound: 0,
      durationMs: 0,
      message: `Skipped automatic discovery: ${eligibility.reason}.`,
    };
  }

  const conn = await checkConnectivityFn();
  if (!conn?.online) {
    const errMsg = `Offline (${conn?.reason || "network unreachable"}); retry scheduled in 15 minutes.`;
    applyAttemptOutcome(state, {
      nowMs,
      startedAtMs: nowMs,
      todayKey: eligibility.scheduledDay,
      triggerSource,
      status: "pending",
      error: errMsg,
      errorCode: "OFFLINE",
      ...(maxRetries !== undefined ? { maxRetries } : {}),
      ...(retryIntervalMs !== undefined ? { retryIntervalMs } : {}),
    });
    writeDiscoveryRunStateAtomic(stateFile, state);
    appendDiscoveryLog(root, `Offline check failed (attempt ${state.retryCount}/${state.maxRetries}): ${errMsg}`, nowMs);
    pruneDiscoveryLogs(root, { nowMs });
    return {
      state: state.retriesExhausted ? "failed" : "queued",
      discoveryStatus: state.status,
      offline: true,
      retriesExhausted: state.retriesExhausted,
      nextRetryAt: state.nextRetryAt,
      attempt: state.retryCount,
      rolesFound: 0,
      durationMs: 0,
      message: state.lastError,
    };
  }

  const runId = randomUUID();
  const startedAtMs = nowMs;
  const command = buildScanCommand(job);

  state.status = "running";
  state.scheduledDay = eligibility.scheduledDay;
  state.triggerSource = triggerSource;
  state.startedAt = new Date(startedAtMs).toISOString();
  state.endedAt = null;
  state.durationMs = null;
  state.pid = process.pid;
  state.history = [
    {
      id: runId,
      scheduledDay: eligibility.scheduledDay,
      triggerSource,
      status: "running",
      startedAt: state.startedAt,
      endedAt: null,
      durationMs: null,
      retryAttempt: state.retryCount,
      error: null,
      summary: null,
    },
    ...(state.history || []),
  ].slice(0, 30);
  writeDiscoveryRunStateAtomic(stateFile, state);
  appendDiscoveryLog(root, `Starting India discovery (${triggerSource}, reason=${eligibility.reason}, missedDays=${eligibility.missedDays})`, startedAtMs);

  const spawnResult = spawnFn(
    process.execPath,
    [command.script, ...command.args],
    {
      cwd: CODE_ROOT,
      env: {
        ...process.env,
        CAREER_OPS_ROOT: root,
        ...(process.env.CAREER_OPS_PROFILE?.trim() ? { CAREER_OPS_PROFILE: getProfilePath(root) } : {}),
      },
      encoding: "utf8",
      timeout: SCAN_TIMEOUT_MS,
      maxBuffer: MAX_OUTPUT_BYTES,
      windowsHide: true,
    },
  );

  let parsedPayload = null;
  if (spawnResult.status === 0 && spawnResult.stdout) {
    try {
      const trimmed = String(spawnResult.stdout).trim();
      const idx = trimmed.indexOf("{");
      if (idx >= 0) parsedPayload = JSON.parse(trimmed.slice(idx));
    } catch {
      parsedPayload = null;
    }
  }

  // Optional AI evaluation hook must NEVER prevent deterministic discovery or report generation.
  if (parsedPayload && typeof aiEvalFn === "function") {
    try {
      await aiEvalFn(parsedPayload);
    } catch (aiErr) {
      parsedPayload.ai_warning = `AI evaluation skipped (${aiErr instanceof Error ? aiErr.message : String(aiErr)}); deterministic discovery preserved.`;
    }
  }

  const classified = classifyDiscoveryExecution({
    exitCode: spawnResult.status,
    stdout: parsedPayload ? JSON.stringify(parsedPayload) : (spawnResult.stdout || ""),
    stderr: spawnResult.stderr || "",
    spawnError: spawnResult.error || null,
  });

  const finishedAtMs = typeof options.endNowMs === "number" ? options.endNowMs : Date.now();
  applyAttemptOutcome(state, {
    runId,
    nowMs: finishedAtMs,
    startedAtMs,
    todayKey: eligibility.scheduledDay,
    triggerSource,
    status: classified.status,
    error: classified.error,
    errorCode: classified.status === "failed" ? "SCAN_FAILED" : classified.status === "partial" ? "PARTIAL_DISCOVERY" : null,
    summary: classified.summary,
    ...(maxRetries !== undefined ? { maxRetries } : {}),
    ...(retryIntervalMs !== undefined ? { retryIntervalMs } : {}),
  });
  writeDiscoveryRunStateAtomic(stateFile, state);
  appendDiscoveryLog(
    root,
    `Finished India discovery status=${state.status} confirmed72h=${classified.summary?.confirmed72hCount ?? 0} pipelineAdded=${classified.summary?.pipelineAdded ?? 0}${state.lastError ? ` error=${state.lastError}` : ""}`,
    finishedAtMs,
  );
  pruneDiscoveryLogs(root, { nowMs: finishedAtMs });

  const rolesFound = classified.summary?.confirmed72hCount ?? 0;
  return {
    state: classified.status === "failed" ? "failed" : "success",
    discoveryStatus: state.status,
    attempt: Math.max(1, state.retryCount),
    rolesFound,
    durationMs: Math.max(0, finishedAtMs - startedAtMs),
    message:
      classified.status === "complete"
        ? `India discovery completed: ${rolesFound} confirmed <=72h role${rolesFound === 1 ? "" : "s"}, ${classified.summary?.pipelineAdded ?? 0} added to pipeline.`
        : classified.status === "partial"
          ? `India discovery partially completed (${classified.error}). Found ${rolesFound} <=72h role${rolesFound === 1 ? "" : "s"}.`
          : classified.error || "India discovery failed.",
  };
}

export function executeJob(root, job, options = {}) {
  const spawnFn = options.spawnFn || spawnSync;
  const startedAt = Date.now();
  let lastError = "Scan failed";
  let finalAttempt = MAX_ATTEMPTS;

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    let tempPortals = null;
    try {
      tempPortals = writeJobPortals(root, job);
      const command = buildScanCommand(job);
      const args = [...command.args];
      if (command.script === "scan-ats-full.mjs" && hasResumableCheckpointShape(root)) args.push("--resume-if-compatible");
      const scanRunId = `${startedAt}-${attempt}-${randomUUID()}`;
      const result = spawnFn(
        process.execPath,
        [command.script, ...args],
        {
          cwd: CODE_ROOT,
          env: {
            ...process.env,
            CAREER_OPS_ROOT: root,
            CAREER_OPS_PORTALS: tempPortals,
            // The scanner stamps this on partialSave. A timeout drops stdout,
            // and a fallback checkpoint write keeps the previous savedAt, so
            // the timestamp cannot say which attempt saved the roles.
            CAREER_OPS_SCAN_RUN: scanRunId,
            // The scanner runs with cwd = the checkout; a relative override is
            // resolved here, the way the web resolves it, so both read one file.
            ...(process.env.CAREER_OPS_PROFILE?.trim() ? { CAREER_OPS_PROFILE: getProfilePath(root) } : {}),
          },
          encoding: "utf8",
          timeout: SCAN_TIMEOUT_MS,
          maxBuffer: MAX_OUTPUT_BYTES,
          windowsHide: true,
        },
      );

      if (result.status === 0) {
        const engine = job.engine || "full";
        if (engine === "full") {
          const parsed = parseFullScanResult(result.stdout || "");
          if (parsed?.stoppedByOutage === true) {
            return outageStoppedResult(startedAt, attempt, parsed);
          }
          if (parsed && parsed.stoppedEarly !== true) {
            const rolesFound = extractRolesFound(engine, result.stdout || "");
            return {
              state: "success",
              attempt,
              rolesFound,
              durationMs: Date.now() - startedAt,
              message: `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
            };
          }
          if (parsed?.stoppedEarly === true) {
            return stoppedSweepResult(startedAt, attempt, parsed.saved, parsed.postingsKept, parsed.checkpointAvailable === true);
          }
          // spawnSync with a timeout drops the handler's stdout and still reports status 0.
          // partialSave counts only when this attempt stamped it. An older
          // count stays in the checkpoint and is not reported as this run's.
          if (result.error?.code === "ETIMEDOUT") {
            const checkpoint = readFullCheckpoint(root);
            const partial = checkpoint?.partialSave;
            const thisRun = partial?.runId === scanRunId;
            const available = Boolean(checkpoint?.current) && hasResumableCheckpointShape(root);
            return stoppedSweepResult(
              startedAt,
              attempt,
              thisRun ? partial.saved : undefined,
              thisRun ? partial.postingsKept : undefined,
              available,
            );
          }
          return {
            state: "failed",
            attempt,
            rolesFound: 0,
            durationMs: Date.now() - startedAt,
            message: "Scanner exited 0 without a readable result.",
          };
        }
        const rolesFound = extractRolesFound(engine, result.stdout || "");
        return {
          state: "success",
          attempt,
          rolesFound,
          durationMs: Date.now() - startedAt,
          message: `Scan finished with ${rolesFound} matching role${rolesFound === 1 ? "" : "s"}.`,
        };
      }
      lastError = scanFailureMessage(result, { timeoutMs: SCAN_TIMEOUT_MS });
      if (result.error?.code === "ETIMEDOUT") {
        finalAttempt = attempt;
        break;
      }
    } catch (error) {
      lastError = scanFailureMessage({ error });
    } finally {
      if (tempPortals) {
        try {
          fs.rmSync(tempPortals, { force: true });
        } catch {
          // Temporary filter cleanup is best effort.
        }
      }
    }
  }

  return {
    state: "failed",
    attempt: finalAttempt,
    rolesFound: 0,
    durationMs: Date.now() - startedAt,
    message: lastError,
  };
}

export async function recordCompletion(storePath, claim, result, inMemoryStore = null) {
  const at = nowIso();
  const apply = (store) => {
    const job = claim.job;
    const queueItem = claim.queueId && store.queue.find((item) => item.id === claim.queueId && item.claimToken === claim.claimToken);
    // A stale worker may finish after another worker reclaimed the item. Its
    // result must not overwrite the newer claim's run or job metadata.
    if (claim.queueId && !queueItem) return;
    const current = store.jobs.find((item) => item.id === job.id);
    if (current) {
      current.lastRunAt = at;
      current.rolesFoundCount = result.rolesFound;
      current.updatedAt = at;
      if (result.state === "failed") current.lastError = result.message;
      else delete current.lastError;
    }

    const run = store.runs.find((item) => item.id === claim.runId && item.jobId === job.id);
    if (run) Object.assign(run, { at, durationMs: result.durationMs, state: result.state, attempt: result.attempt, message: result.message, rolesFound: result.rolesFound, engine: job.engine || "full" });
    else store.runs.unshift({ id: claim.runId || randomUUID(), jobId: job.id, at, durationMs: result.durationMs, state: result.state, attempt: result.attempt, message: result.message, rolesFound: result.rolesFound, engine: job.engine || "full" });
    store.queue = store.queue.filter((item) => !(item.id === claim.queueId && item.claimToken === claim.claimToken));
    if (store.runs.length > MAX_RUNS) store.runs = store.runs.slice(0, MAX_RUNS);
  };
  if (inMemoryStore) apply(inMemoryStore);
  else await withScheduledStore(storePath, apply);
}

async function takeDueJob(storePath) {
  return withScheduledStore(storePath, (store) => {
    enqueueDueJobs(store);
    return claimDueJob(store);
  });
}

function requestedJobId(args) {
  const index = args.indexOf("--job");
  return index >= 0 ? args[index + 1] || null : null;
}

function requestedTriggerSource(args) {
  const index = args.indexOf("--trigger");
  return index >= 0 && args[index + 1] ? args[index + 1] : "scheduled";
}

function defaultIndiaDiscoveryJob() {
  return {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Daily India Discovery",
    engine: "india-discovery",
    status: "active",
    filters: { sinceDays: 3, fundingDays: 30, limitPerAts: 150 },
    timezone: "Asia/Kolkata",
  };
}

async function takeIndiaCatchUpClaim(root, storePath, nowMs, triggerSource) {
  const state = readDiscoveryRunState(discoveryRunStatePath(root));
  const eligibility = evaluateDiscoveryRunEligibility(state, { nowMs, force: false, triggerSource });
  if (!eligibility.shouldRun) return null;
  return withScheduledStore(storePath, (store) => {
    const job = store.jobs.find((item) => item.status === "active" && item.engine === "india-discovery");
    if (!job) return null;
    if (store.queue.some((item) => item.jobId === job.id && item.claimToken && Date.now() - Date.parse(item.claimedAt || "") < QUEUE_CLAIM_STALE_MS)) {
      return null;
    }
    return claimManualJob(store, job.id, nowMs);
  });
}

async function main() {
  const argv = process.argv.slice(2);
  const root = getCareerOpsRoot();
  const manualJobId = requestedJobId(argv);
  const forceRun = argv.includes("--force");
  const indiaFlag = argv.includes("--india-discovery");
  const triggerSource = forceRun ? "manual-force" : requestedTriggerSource(argv);
  const storePath = scheduledStorePath(root);
  const runnerResource = runnerResourcePath(storePath);

  return withResourceLock(
    runnerResource,
    async () => {
      if (indiaFlag) {
        const res = await executeIndiaDiscoveryJob(root, defaultIndiaDiscoveryJob(), {
          force: forceRun,
          triggerSource: forceRun ? "manual-force" : triggerSource,
        });
        if (res.state === "failed") throw new Error(res.message);
        return { status: res.skipped ? "idle" : res.discoveryStatus, ...res };
      }

      // The inbox belongs to the 15-minute worker. Running one job by hand does not drain it.
      // The poll shares this lock so two workers cannot plan the same alert.
      if (!manualJobId) {
        try {
          await pollLinkedInInbox(root, {
            log: (line) => process.stderr.write(`${line}\n`),
          });
        } catch (error) {
          process.stderr.write(`linkedin inbox: ${error instanceof Error ? error.message : String(error)}\n`);
        }
      }
      let claim;
      if (manualJobId) {
        if (!isSafeScheduledId(manualJobId)) throw new Error("Invalid scheduled job identifier.");
        claim = await withScheduledStore(storePath, (store) => {
          const job = store.jobs.find((item) => item.id === manualJobId && item.status !== "deleted");
          if (!job) throw new Error("Scheduled job not found.");
          const manualClaim = claimManualJob(store, manualJobId);
          if (!manualClaim) throw new Error("Scheduled job is already running.");
          return manualClaim;
        });
      } else {
        claim = await takeDueJob(storePath);
        if (!claim) {
          claim = await takeIndiaCatchUpClaim(root, storePath, Date.now(), triggerSource);
        }
      }

      if (!claim) {
        pruneDiscoveryLogs(root);
        return { status: "idle" };
      }

      const result = claim.job.engine === "india-discovery"
        ? await executeIndiaDiscoveryJob(root, claim.job, {
            force: Boolean(manualJobId) || forceRun,
            triggerSource: manualJobId ? "manual" : triggerSource,
          })
        : executeJob(root, claim.job);
      await recordCompletion(storePath, claim, result);
      if (result.state === "failed") throw new Error(result.message);
      return { status: result.skipped ? "idle" : "success", jobId: claim.job.id, ...result };
    },
    { timeoutMs: 1_000, staleMs: SCAN_TIMEOUT_MS * MAX_ATTEMPTS + 60_000 },
  );
}

if (isMainModule(import.meta.url)) {
  main()
    .then((result) => {
      process.stdout.write(`${JSON.stringify(result)}\n`);
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    });
}
