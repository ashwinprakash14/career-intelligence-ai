// @ts-check
/**
 * Persistent ATS board availability cache for daily unattended runs.
 * Distinguishes verified live boards, obsolete 404/410 slugs, confirmed dead
 * maintenance pages, HTTP 429 rate-limits, timeouts, and transient errors.
 * Never bypasses anti-bot protections or rate limits — respects cooldown windows.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { renameSyncWithRetry } from './rename-retry.mjs';

export const COOLDOWN_MS = Object.freeze({
  confirmed_dead: 30 * 86_400_000,
  obsolete_404_first: 7 * 86_400_000,
  obsolete_404_repeat: 30 * 86_400_000,
  rate_limited_429: 12 * 3_600_000,
  timeout: 2 * 3_600_000,
  transient_network: 3_600_000,
});

export function boardAvailKey(ats, board) {
  return `${ats}\t${board}`;
}

/**
 * Classify a provider fetch failure cleanly.
 * @param {any} err
 * @returns {'obsolete_404' | 'confirmed_dead' | 'rate_limited_429' | 'timeout' | 'transient_network'}
 */
export function classifyBoardError(err) {
  const status = Number(err?.status || 0);
  const msg = String(err?.message || '');
  const code = String(err?.code || '');
  if (err?.firstPage === false) return 'transient_network';
  if (/confirmed dead|maintenance page/i.test(msg) || status === 410) return 'confirmed_dead';
  if (status === 404) return 'obsolete_404';
  if (status === 429 || /Too Many Requests|cf-mitigated|rate.?limit/i.test(msg)) return 'rate_limited_429';
  if (err?.name === 'AbortError' || /timed out|timeout|ETIMEDOUT|ESOCKETTIMEDOUT/i.test(`${code} ${msg}`)) {
    return 'timeout';
  }
  return 'transient_network';
}

export function loadBoardAvailability(file) {
  const entries = new Map();
  if (!file || !existsSync(file)) return entries;
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const rawEntries = parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {};
    for (const [k, v] of Object.entries(rawEntries)) {
      if (v && typeof v === 'object' && typeof v.state === 'string') {
        entries.set(k, v);
      }
    }
  } catch {
    // Corrupt cache is rebuilt harmlessly on next sweep.
  }
  return entries;
}

export function saveBoardAvailability(file, entries, now = Date.now()) {
  if (!file) return;
  mkdirSync(dirname(file), { recursive: true });
  const serialized = {};
  for (const [k, v] of [...entries.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    serialized[k] = v;
  }
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(
    tmp,
    `${JSON.stringify({ version: 1, updated_at: new Date(now).toISOString(), entries: serialized }, null, 2)}\n`,
    'utf8',
  );
  renameSyncWithRetry(tmp, file);
}

export function shouldSkipCachedBoard(entries, ats, board, now = Date.now()) {
  const row = entries?.get(boardAvailKey(ats, board));
  if (!row || row.state === 'verified') return false;
  const skipUntil = Number(row.skip_until_ms || 0);
  return Number.isFinite(skipUntil) && now < skipUntil;
}

export function recordBoardAvailable(entries, ats, board, now = Date.now()) {
  if (!entries) return;
  const k = boardAvailKey(ats, board);
  const prev = entries.get(k);
  entries.set(k, {
    ats,
    board,
    state: 'verified',
    last_ok_at: new Date(now).toISOString(),
    ok_count: (prev?.state === 'verified' ? prev.ok_count || 0 : 0) + 1,
  });
}

export function recordBoardUnavailable(entries, ats, board, err, now = Date.now()) {
  const kind = classifyBoardError(err);
  if (!entries) return kind;
  const k = boardAvailKey(ats, board);
  const prev = entries.get(k);
  const misses = prev?.state === kind ? (prev.misses || 1) + 1 : 1;
  let cooldownMs = COOLDOWN_MS.transient_network;
  if (kind === 'confirmed_dead') cooldownMs = COOLDOWN_MS.confirmed_dead;
  else if (kind === 'obsolete_404') cooldownMs = misses >= 2 ? COOLDOWN_MS.obsolete_404_repeat : COOLDOWN_MS.obsolete_404_first;
  else if (kind === 'rate_limited_429') cooldownMs = COOLDOWN_MS.rate_limited_429;
  else if (kind === 'timeout') cooldownMs = COOLDOWN_MS.timeout;

  entries.set(k, {
    ats,
    board,
    state: kind,
    misses,
    status: Number(err?.status || 0) || null,
    last_error: String(err?.message || kind).slice(0, 180),
    last_checked_at: new Date(now).toISOString(),
    skip_until_ms: now + cooldownMs,
  });
  return kind;
}

export function summarizeBoardAvailability(entries) {
  const summary = {
    verified: 0,
    obsolete_404: 0,
    confirmed_dead: 0,
    rate_limited_429: 0,
    timeout: 0,
    transient_network: 0,
  };
  if (!entries) return summary;
  for (const row of entries.values()) {
    if (row?.state && Object.hasOwn(summary, row.state)) {
      summary[row.state] += 1;
    }
  }
  return summary;
}
