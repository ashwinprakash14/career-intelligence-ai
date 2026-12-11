import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";

export const DISCOVERY_TIMEZONE = process.env.CAREER_OPS_DISCOVERY_TIMEZONE || "Asia/Kolkata";
export const DAILY_RUN_HOUR_IST = Number.isInteger(Number(process.env.CAREER_OPS_DISCOVERY_HOUR))
  ? Number(process.env.CAREER_OPS_DISCOVERY_HOUR)
  : 2;
export const DAILY_RUN_MINUTE_IST = Number.isInteger(Number(process.env.CAREER_OPS_DISCOVERY_MINUTE))
  ? Number(process.env.CAREER_OPS_DISCOVERY_MINUTE)
  : 0;
export const RETRY_INTERVAL_MS = 15 * 60_000;
export const MAX_OFFLINE_RETRIES = 4;
export const LOG_RETENTION_DAYS = 14;
export const MAX_RUNNER_LOG_BYTES = 5 * 1024 * 1024;
export const MAX_HISTORY_ENTRIES = 30;
export const MAX_RECENT_ERRORS = 10;

const IST_OFFSET_MS = 330 * 60_000; // UTC+05:30 (fixed, no DST in India)

export function discoveryRunStatePath(root) {
  return path.join(root, "data", "discovery-run-state.json");
}

export function discoveryLogDir(root) {
  return path.join(root, "data", "logs");
}

export function discoveryLogFilePath(root, nowMs = Date.now()) {
  return path.join(discoveryLogDir(root), `discovery-${istDateKey(nowMs)}.log`);
}

export function istDateKey(nowMs = Date.now(), timezone = DISCOVERY_TIMEZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(nowMs));
  const map = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day}`;
}

export function istClockParts(nowMs = Date.now(), timezone = DISCOVERY_TIMEZONE) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(nowMs));
  const map = Object.fromEntries(parts.filter((p) => p.type !== "literal").map((p) => [p.type, Number(p.value)]));
  return {
    dateKey: istDateKey(nowMs, timezone),
    year: map.year,
    month: map.month,
    day: map.day,
    hour: map.hour,
    minute: map.minute,
    second: map.second,
  };
}

export function istDaySlotMs(
  dateKey,
  hour = DAILY_RUN_HOUR_IST,
  minute = DAILY_RUN_MINUTE_IST,
  timezone = DISCOVERY_TIMEZONE,
) {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) {
    throw new Error(`Invalid date key: ${dateKey}`);
  }
  if (timezone === "Asia/Kolkata" || timezone === "Asia/Calcutta") {
    return Date.UTC(y, m - 1, d, hour, minute, 0, 0) - IST_OFFSET_MS;
  }
  // General IANA timezone wall-clock resolution (DST-safe).
  const wallUtc = Date.UTC(y, m - 1, d, hour, minute, 0, 0);
  const offsetAt = (instant) => {
    const p = istClockParts(instant, timezone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - instant;
  };
  const candidates = [...new Set([-86_400_000, 0, 86_400_000].map((delta) => wallUtc - offsetAt(wallUtc + delta)))];
  const exact = candidates.filter((c) => c + offsetAt(c) === wallUtc);
  return exact.length ? Math.min(...exact) : Math.max(...candidates);
}

export function shiftIstDateKey(dateKey, deltaDays) {
  const [y, m, d] = String(dateKey).split("-").map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(utc.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function diffIstDays(olderDateKey, newerDateKey) {
  if (!olderDateKey || !newerDateKey) return 0;
  const [y1, m1, d1] = olderDateKey.split("-").map(Number);
  const [y2, m2, d2] = newerDateKey.split("-").map(Number);
  if (![y1, m1, d1, y2, m2, d2].every(Number.isInteger)) return 0;
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.max(0, Math.round((t2 - t1) / 86_400_000));
}

export function emptyDiscoveryRunState() {
  return {
    version: 1,
    timezone: DISCOVERY_TIMEZONE,
    scheduledTimeIst: "02:00",
    status: "idle",
    scheduledDay: null,
    triggerSource: null,
    startedAt: null,
    endedAt: null,
    durationMs: null,
    pid: null,
    lastSuccessfulDate: null,
    lastSuccessfulRunAt: null,
    lastCompletedOrPartialDate: null,
    lastRunStatus: null,
    lastError: null,
    errors: [],
    retryCount: 0,
    maxRetries: MAX_OFFLINE_RETRIES,
    retryDay: null,
    nextRetryAt: null,
    retriesExhausted: false,
    pendingCatchUp: false,
    missedDays: 0,
    lastSummary: null,
    history: [],
  };
}

export function readDiscoveryRunState(filePath) {
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return emptyDiscoveryRunState();
    }
    return {
      ...emptyDiscoveryRunState(),
      ...raw,
      errors: Array.isArray(raw.errors) ? raw.errors : [],
      history: Array.isArray(raw.history) ? raw.history : [],
    };
  } catch (err) {
    if (err?.code === "ENOENT") return emptyDiscoveryRunState();
    throw new Error(`Invalid discovery run-state at ${filePath}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export function writeDiscoveryRunStateAtomic(filePath, state) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tempPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    fs.writeFileSync(tempPath, `${JSON.stringify(state, null, 2)}\n`, "utf8");
    fs.renameSync(tempPath, filePath);
  } finally {
    try {
      fs.rmSync(tempPath, { force: true });
    } catch {
      // Best-effort cleanup
    }
  }
}

export function nextScheduledIstRunIso(nowMs = Date.now(), state = null) {
  const todayKey = istDateKey(nowMs);
  const todaySlotMs = istDaySlotMs(todayKey);
  const completedToday =
    state?.lastSuccessfulDate === todayKey || state?.lastCompletedOrPartialDate === todayKey;
  if (nowMs < todaySlotMs && !completedToday) {
    return new Date(todaySlotMs).toISOString();
  }
  const tomorrowKey = shiftIstDateKey(todayKey, 1);
  return new Date(istDaySlotMs(tomorrowKey)).toISOString();
}

export function computeCatchUpStatus(state, nowMs = Date.now()) {
  const todayKey = istDateKey(nowMs);
  const todaySlotMs = istDaySlotMs(todayKey);
  const lastDoneDate = state?.lastCompletedOrPartialDate || state?.lastSuccessfulDate || null;
  const completedToday = lastDoneDate === todayKey;

  if (completedToday) {
    return { pendingCatchUp: false, missedDays: 0, todayKey };
  }

  const pastTodaySlot = nowMs >= todaySlotMs;
  if (!lastDoneDate) {
    return {
      pendingCatchUp: pastTodaySlot || Boolean(state?.pendingCatchUp),
      missedDays: pastTodaySlot ? 1 : 0,
      todayKey,
    };
  }

  const gap = diffIstDays(lastDoneDate, todayKey);
  // If yesterday was done (gap === 1) and it's before 02:00 IST today, not missed yet.
  // If gap > 1 (or pastTodaySlot and gap >= 1), catch-up is pending.
  const missedDays = pastTodaySlot ? gap : Math.max(0, gap - 1);
  return {
    pendingCatchUp: missedDays > 0 || Boolean(state?.pendingCatchUp),
    missedDays,
    todayKey,
  };
}

/**
 * Recover cleanly when an unexpected Windows shutdown/crash left status === "running"
 * even though the execution lock is no longer held.
 */
export function recoverInterruptedDiscoveryRun(state, nowMs = Date.now()) {
  if (state.status !== "running") return false;
  const interruptedAt = new Date(nowMs).toISOString();
  const message = "Previous discovery run was interrupted by an unexpected shutdown.";
  state.status = "failed";
  state.lastRunStatus = "failed";
  state.endedAt = state.endedAt || interruptedAt;
  state.pid = null;
  state.lastError = message;
  state.pendingCatchUp = true;
  state.errors = [
    { at: interruptedAt, status: "failed", code: "INTERRUPTED_SHUTDOWN", message },
    ...(state.errors || []),
  ].slice(0, MAX_RECENT_ERRORS);
  if (state.history?.length && state.history[0]?.status === "running") {
    state.history[0] = {
      ...state.history[0],
      status: "failed",
      endedAt: interruptedAt,
      error: message,
    };
  }
  return true;
}

/**
 * Decide whether an automatic or manual discovery run should execute now.
 */
export function evaluateDiscoveryRunEligibility(state, options = {}) {
  const {
    nowMs = Date.now(),
    force = false,
    triggerSource = "scheduled",
  } = options;

  const todayKey = istDateKey(nowMs);
  const todaySlotMs = istDaySlotMs(todayKey);
  const catchUp = computeCatchUpStatus(state, nowMs);

  if (force) {
    return {
      shouldRun: true,
      reason: "manual_force",
      scheduledDay: todayKey,
      pendingCatchUp: catchUp.pendingCatchUp,
      missedDays: catchUp.missedDays,
    };
  }

  const lastDoneDate = state?.lastCompletedOrPartialDate || state?.lastSuccessfulDate || null;
  if (lastDoneDate === todayKey) {
    return {
      shouldRun: false,
      reason: "already_completed_today",
      scheduledDay: todayKey,
      pendingCatchUp: false,
      missedDays: 0,
    };
  }

  // Before today's 02:00 IST slot: only run if there is a genuinely missed earlier day on login/catch-up.
  if (nowMs < todaySlotMs && catchUp.missedDays === 0 && !state?.pendingCatchUp) {
    return {
      shouldRun: false,
      reason: "before_scheduled_time",
      scheduledDay: todayKey,
      pendingCatchUp: false,
      missedDays: 0,
    };
  }

  // Respect bounded retry state for the same IST day unless a fresh login/startup catch-up triggers.
  if (state?.retryDay === todayKey) {
    if (state.retriesExhausted) {
      if (triggerSource === "login-catchup") {
        return {
          shouldRun: true,
          reason: "login_catchup_after_exhausted_retries",
          scheduledDay: todayKey,
          pendingCatchUp: true,
          missedDays: Math.max(1, catchUp.missedDays),
        };
      }
      return {
        shouldRun: false,
        reason: "retries_exhausted",
        scheduledDay: todayKey,
        pendingCatchUp: true,
        missedDays: Math.max(1, catchUp.missedDays),
      };
    }
    if (state.nextRetryAt) {
      const nextRetryMs = Date.parse(state.nextRetryAt);
      if (Number.isFinite(nextRetryMs) && nowMs < nextRetryMs) {
        return {
          shouldRun: false,
          reason: "retry_backoff_pending",
          scheduledDay: todayKey,
          nextRetryAt: state.nextRetryAt,
          pendingCatchUp: true,
          missedDays: Math.max(1, catchUp.missedDays),
        };
      }
    }
  }

  return {
    shouldRun: true,
    reason: catchUp.missedDays > 0 ? "catch_up_missed_day" : "due_daily_run",
    scheduledDay: todayKey,
    pendingCatchUp: catchUp.missedDays > 0,
    missedDays: catchUp.missedDays,
  };
}

/**
 * Lightweight connectivity check before starting discovery.
 * Any HTTP response from at least one probe confirms network connectivity.
 */
export async function checkInternetConnectivity(options = {}) {
  const {
    urls = [
      "https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=false",
      "https://api.lever.co/v0/postings/lever?mode=json",
    ],
    timeoutMs = 5_000,
    fetchFn = globalThis.fetch,
  } = options;

  const failures = [];
  for (const url of urls) {
    try {
      const res = await fetchFn(url, {
        method: "HEAD",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res && typeof res.status === "number") {
        return { online: true, probe: url, status: res.status };
      }
    } catch (err) {
      failures.push(`${url}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return {
    online: false,
    reason: failures[0] || "Network unreachable",
    failures,
  };
}

const TRANSIENT_DIAGNOSTIC_STATUSES = new Set(["error", "fetch_error", "timeout", "rate_limited", "5xx"]);

export function classifyDiscoveryExecution({ exitCode, stdout = "", stderr = "", spawnError = null }) {
  if (spawnError) {
    return {
      status: "failed",
      error: spawnError instanceof Error ? spawnError.message : String(spawnError),
      summary: null,
      aiWarning: null,
    };
  }
  if (exitCode !== 0) {
    const line = String(stderr || stdout || "").trim().split(/\r?\n/).filter(Boolean).pop();
    return {
      status: "failed",
      error: line || `discover-india exited with code ${exitCode}`,
      summary: null,
      aiWarning: null,
    };
  }

  let parsed = null;
  try {
    const trimmed = String(stdout || "").trim();
    const jsonStart = trimmed.indexOf("{");
    if (jsonStart >= 0) {
      parsed = JSON.parse(trimmed.slice(jsonStart));
    }
  } catch {
    parsed = null;
  }

  if (!parsed || typeof parsed !== "object" || !parsed.summary) {
    return {
      status: "failed",
      error: "discover-india exited 0 without readable JSON summary.",
      summary: null,
      aiWarning: null,
    };
  }

  const diagnostics = Array.isArray(parsed.source_diagnostics) ? parsed.source_diagnostics : [];
  const transientErrors = diagnostics.filter((d) => {
    const s = String(d?.status || "").toLowerCase();
    return TRANSIENT_DIAGNOSTIC_STATUSES.has(s) || /^5\d\d$/.test(s);
  });

  // Check if major channels failed (e.g. funding completely failed, or >50% of diagnostics are transient errors, or AI warning attached)
  const fundingErrors = transientErrors.filter((d) => String(d?.source || "").startsWith("funding:"));
  const fundedCount = Array.isArray(parsed.funded_companies) ? parsed.funded_companies.length : 0;
  const confirmed72hCount = Array.isArray(parsed.confirmed_72h_jobs) ? parsed.confirmed_72h_jobs.length : 0;
  const expandingCount = Array.isArray(parsed.expanding_companies) ? parsed.expanding_companies.length : 0;
  const contactsCount = Array.isArray(parsed.verified_recruitment_contacts) ? parsed.verified_recruitment_contacts.length : 0;

  const hasSeverePartialFailure =
    (fundingErrors.length > 0 && fundedCount === 0) ||
    transientErrors.length >= 3 ||
    Boolean(parsed.ai_warning);

  const summary = {
    generatedAt: parsed.generated_at || null,
    confirmed72hCount,
    fundedCount,
    expandingCount,
    contactsCount,
    pipelineAdded: Number(parsed.summary?.pipeline_added_count || 0),
    pipelineSkippedDuplicates: Number(parsed.summary?.pipeline_skipped_duplicates || 0),
    reportPath: parsed.artifacts?.reportPath || null,
    latestJsonPath: parsed.artifacts?.latestPath || null,
    transientErrorCount: transientErrors.length,
  };

  if (hasSeverePartialFailure) {
    const firstDetail = parsed.ai_warning || transientErrors[0]?.detail || "Partial source failures occurred during discovery.";
    return {
      status: "partial",
      error: firstDetail,
      summary,
      aiWarning: parsed.ai_warning || null,
    };
  }

  return {
    status: "complete",
    error: null,
    summary,
    aiWarning: null,
  };
}

export function applyAttemptOutcome(state, outcome) {
  const {
    runId = randomUUID(),
    nowMs = Date.now(),
    startedAtMs = nowMs,
    todayKey = istDateKey(nowMs),
    triggerSource = "scheduled",
    status,
    error = null,
    errorCode = null,
    summary = null,
    maxRetries = MAX_OFFLINE_RETRIES,
    retryIntervalMs = RETRY_INTERVAL_MS,
  } = outcome;

  const endedAt = new Date(nowMs).toISOString();
  const startedAt = new Date(startedAtMs).toISOString();
  const durationMs = Math.max(0, nowMs - startedAtMs);

  state.scheduledDay = todayKey;
  state.triggerSource = triggerSource;
  state.startedAt = startedAt;
  state.endedAt = endedAt;
  state.durationMs = durationMs;
  state.pid = null;
  state.maxRetries = maxRetries;

  if (status === "complete" || status === "partial") {
    state.status = status;
    state.lastRunStatus = status;
    state.lastCompletedOrPartialDate = todayKey;
    if (status === "complete") {
      state.lastSuccessfulDate = todayKey;
      state.lastSuccessfulRunAt = endedAt;
      state.lastError = null;
    } else {
      state.lastError = error;
    }
    state.retryCount = 0;
    state.retryDay = null;
    state.nextRetryAt = null;
    state.retriesExhausted = false;
    state.pendingCatchUp = false;
    state.missedDays = 0;
    state.lastSummary = summary;
  } else {
    // pending (offline) or failed
    const prevCount = state.retryDay === todayKey ? Number(state.retryCount || 0) : 0;
    const nextCount = prevCount + 1;
    const exhausted = nextCount >= maxRetries;
    const effectiveStatus = exhausted ? "failed" : status === "pending" ? "pending" : "failed";

    state.status = effectiveStatus;
    state.lastRunStatus = effectiveStatus;
    state.retryDay = todayKey;
    state.retryCount = nextCount;
    state.retriesExhausted = exhausted;
    state.nextRetryAt = exhausted ? null : new Date(nowMs + retryIntervalMs).toISOString();
    state.pendingCatchUp = true;
    state.lastError = error || (effectiveStatus === "pending" ? "Offline: waiting to retry." : "Discovery run failed.");
    state.errors = [
      { at: endedAt, status: effectiveStatus, code: errorCode || effectiveStatus.toUpperCase(), message: state.lastError },
      ...(state.errors || []),
    ].slice(0, MAX_RECENT_ERRORS);
  }

  state.history = [
    {
      id: runId,
      scheduledDay: todayKey,
      triggerSource,
      status: state.status,
      startedAt,
      endedAt,
      durationMs,
      retryAttempt: state.retryCount,
      error: state.lastError,
      summary,
    },
    ...(state.history || []).filter((item) => item.id !== runId),
  ].slice(0, MAX_HISTORY_ENTRIES);

  return state;
}

export function appendDiscoveryLog(root, message, nowMs = Date.now()) {
  try {
    const file = discoveryLogFilePath(root, nowMs);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = `[${new Date(nowMs).toISOString()}] ${message}\n`;
    fs.appendFileSync(file, line, "utf8");
    return file;
  } catch {
    return null;
  }
}

export function pruneDiscoveryLogs(root, options = {}) {
  const {
    retentionDays = LOG_RETENTION_DAYS,
    maxRunnerLogBytes = MAX_RUNNER_LOG_BYTES,
    nowMs = Date.now(),
  } = options;

  const removed = [];
  const logDir = discoveryLogDir(root);
  const cutoffMs = nowMs - retentionDays * 86_400_000;

  if (fs.existsSync(logDir)) {
    for (const entry of fs.readdirSync(logDir)) {
      if (!/^discovery-\d{4}-\d{2}-\d{2}\.log$/.test(entry)) continue;
      const full = path.join(logDir, entry);
      try {
        const st = fs.statSync(full);
        if (st.mtimeMs < cutoffMs) {
          fs.rmSync(full, { force: true });
          removed.push(entry);
        }
      } catch {
        // ignore unreadable entries
      }
    }
  }

  const runnerLog = path.join(root, "data", "scheduled-jobs.log");
  try {
    if (fs.existsSync(runnerLog)) {
      const st = fs.statSync(runnerLog);
      if (st.size > maxRunnerLogBytes) {
        const content = fs.readFileSync(runnerLog, "utf8");
        const keep = content.slice(-Math.floor(maxRunnerLogBytes / 2));
        const firstNewline = keep.indexOf("\n");
        fs.writeFileSync(runnerLog, firstNewline >= 0 ? keep.slice(firstNewline + 1) : keep, "utf8");
      }
    }
  } catch {
    // best-effort log trim
  }

  return removed;
}

export function summarizeDiscoveryRunState(state, nowMs = Date.now()) {
  const s = state || emptyDiscoveryRunState();
  const catchUp = computeCatchUpStatus(s, nowMs);
  return {
    timezone: s.timezone || DISCOVERY_TIMEZONE,
    scheduledTimeIst: s.scheduledTimeIst || "02:00",
    status: s.status || "idle",
    lastRunStatus: s.lastRunStatus || null,
    lastSuccessfulDate: s.lastSuccessfulDate || null,
    lastSuccessfulRunAt: s.lastSuccessfulRunAt || null,
    lastCompletedOrPartialDate: s.lastCompletedOrPartialDate || null,
    nextScheduledRunAt: nextScheduledIstRunIso(nowMs, s),
    pendingCatchUp: catchUp.pendingCatchUp,
    missedDays: catchUp.missedDays,
    retryCount: Number(s.retryCount || 0),
    maxRetries: Number(s.maxRetries || MAX_OFFLINE_RETRIES),
    nextRetryAt: s.nextRetryAt || null,
    retriesExhausted: Boolean(s.retriesExhausted),
    lastError: s.lastError || null,
    recentErrors: Array.isArray(s.errors) ? s.errors.slice(0, 5) : [],
    lastSummary: s.lastSummary || null,
  };
}
