#!/usr/bin/env node
// @ts-check
/**
 * discover-india.mjs — Multi-channel Indian job, funding, expansion & recruitment email
 * discovery orchestrator + daily digest generator (Phases 5C, 5D, 5E, 5F).
 *
 * Read-only on portals.yml and data/applications.md: never writes portals.yml,
 * never submits applications, never sends emails, and never activates schedulers.
 */

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { loadYaml } from './lib/yaml-document.mjs';
import { localToday } from './lib/local-today.mjs';
import { getCareerOpsRoot, getProfilePath, resolveTrackerPath } from './path-resolver.mjs';
import { flagValue, hasFlag, validateFlags } from './lib/cli-flags.mjs';
import { isMainModule } from './lib/is-main-module.mjs';
import { makeHttpCtx, sleep } from './providers/_http.mjs';
import { loadProviders, resolveProvider } from './providers/_registry.mjs';
import { isBlockedAddress } from './providers/_ip-guard.mjs';
import { parseZohoJobsPage } from './providers/zoho-recruit.mjs';
import { buildTitleFilter } from './title-keywords.mjs';
import {
  appendToPipeline,
  appendToScanHistory,
  buildCountryEligibilityFilter,
  buildLocationFilter,
  countryEligibilityText,
  loadSeenUrls,
  PIPELINE_PATH,
  SCAN_HISTORY_PATH,
} from './scan.mjs';
import { canonicalJobKey } from './url-key.mjs';
import { normalizeCompany } from './tracker-utils.mjs';
import { parseYearsRequirement, classifyYears, resolveExperienceFilter } from './jd-years.mjs';
import { htmlToText } from './providers/_html-to-text.mjs';
import { checkLivenessViaApi } from './liveness-api.mjs';
import { robotsAllows } from './robots-check.mjs';
import { discoverFundedCompanies } from './company-funded.mjs';
import { resolveCompany, dedupeAgainstPortals } from './discover-ats.mjs';
import { extractVerifiedRecruitmentEmails, matchCandidateSkills, registrableHost } from './lib/discovery-enrichment.mjs';
import { renderDailyDigest } from './lib/daily-digest.mjs';

const execFileAsync = promisify(execFile);
const ROOT = dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = getCareerOpsRoot();

const PRIORITIZED_INDIA_CUSTOM_NAMES = [
  'Zoho', 'CRED', 'Juspay', 'Flipkart', 'SiMa.ai', 'Isomorph',
  'Soket AI', 'Connect & Heal', 'Oolka', 'NeuralGarage', 'Humyn Labs', 'Away AI',
];

const UNCONFIGURED_INDIA_MONITORS = [
  { company: 'NeuralGarage', careers_url: 'https://www.neuralgarage.com', category: 'India AI Startup (Monitor)', workflow_mode: 'Interactive Antigravity WebSearch / manual check (no verified public ATS)', status: 'No first-party ATS endpoint detected' },
  { company: 'Humyn Labs', careers_url: 'https://www.humynlabs.ai', category: 'India Startup (Monitor)', workflow_mode: 'Interactive Antigravity WebSearch / manual check (no verified public ATS)', status: 'No first-party ATS endpoint detected' },
  { company: 'Away AI', careers_url: '', category: 'India Startup (Monitor)', workflow_mode: 'Interactive Antigravity WebSearch / manual check (no verified public ATS)', status: 'No verified public domain or ATS endpoint' },
];

const USAGE = `Usage:
  node discover-india.mjs [options]

Options:
  --days <n>           Funding/expansion lookback window in days (default: 30)
  --max-age-days <n>   Confirmed fresh job posting cutoff in days (default: 3)
  --limit <n>          Max companies per source in Public ATS scan (default: 150)
  --skip-full-ats      Skip scan-ats-full.mjs channel (faster local run)
  --skip-tracked       Skip portals.yml tracked_companies channel
  --dry-run            Do not write output/ or reports/ files
  --json               Print structured JSON summary
  --self-test          Run offline verification suite
  --help, -h           Show this message
`;

function compact(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

async function mapConcurrent(items, concurrency, worker) {
  const queue = [...items];
  const workers = Array.from({ length: Math.min(concurrency, queue.length || 1) }, async () => {
    while (queue.length > 0) {
      const next = queue.shift();
      if (next !== undefined) await worker(next);
    }
  });
  await Promise.all(workers);
}

function parseIntFlag(raw, fallback, min, max, name) {
  if (raw === undefined || raw === null) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`);
  }
  return n;
}

/**
 * Extract all schema.org `JobPosting` objects from raw HTML (supports single
 * and multi-posting arrays or `@graph` blocks). Leaves `postedAt` undefined
 * when `datePosted` is absent or invalid — never substitutes discovery date.
 * @param {string} html
 * @param {string} pageUrl
 * @param {string} companyName
 */
export function extractJsonLdJobPostings(html, pageUrl, companyName) {
  const jobs = [];
  const src = String(html || '');
  for (const m of src.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    let parsed;
    try {
      parsed = JSON.parse(m[1].trim());
    } catch {
      continue;
    }
    const queue = [parsed];
    for (let i = 0; i < queue.length; i += 1) {
      const node = queue[i];
      if (!node || typeof node !== 'object') continue;
      if (Array.isArray(node)) { queue.push(...node); continue; }
      if (Array.isArray(node['@graph'])) queue.push(...node['@graph']);

      const t = node['@type'];
      const isJob = Array.isArray(t) ? t.includes('JobPosting') : t === 'JobPosting';
      if (!isJob || typeof node.title !== 'string' || !node.title.trim()) continue;

      let jobUrl = pageUrl;
      if (typeof node.url === 'string' && node.url.trim()) {
        try { jobUrl = new URL(node.url.trim(), pageUrl).href; } catch {}
      }
      const loc = Array.isArray(node.jobLocation) ? node.jobLocation[0] : node.jobLocation;
      const addr = loc?.address ?? loc;
      const locParts = [addr?.addressLocality, addr?.addressRegion, addr?.addressCountry]
        .map((v) => (typeof v === 'object' ? v?.name : v))
        .filter((v) => typeof v === 'string' && v.trim());
      const remoteType = typeof node.jobLocationType === 'string' && /telecommute/i.test(node.jobLocationType);
      const location = remoteType
        ? (locParts.length ? `${locParts.join(', ')} (Remote)` : 'Remote')
        : locParts.join(', ');

      const postedMs = typeof node.datePosted === 'string' && node.datePosted.trim()
        ? Date.parse(node.datePosted.trim())
        : NaN;

      const empType = Array.isArray(node.employmentType) ? node.employmentType.join(', ') : (node.employmentType || '');
      const desc = typeof node.description === 'string' ? htmlToText(node.description) : '';
      jobs.push({
        title: compact(node.title),
        company: compact(node.hiringOrganization?.name || node.hiringOrganization || companyName),
        url: jobUrl,
        location,
        description: desc,
        employmentType: typeof empType === 'string' ? empType : '',
        ...(Number.isFinite(postedMs)
          ? { postedAt: postedMs, dateOnly: typeof node.datePosted === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(node.datePosted.trim()) }
          : {}),
        ...(remoteType ? { workplaceType: 'remote', isRemote: true } : {}),
      });
    }
  }
  return jobs;
}

/**
 * Inspect official HTML for Zoho Recruit boards, JSON-LD postings, embedded ATS URLs,
 * and official contact/careers page links.
 * @param {string} html
 * @param {string} pageUrl
 * @param {string} companyName
 */
export function inspectCustomPortalHtml(html, pageUrl, companyName) {
  const src = String(html || '');
  let parsedUrl;
  try {
    parsedUrl = new URL(pageUrl);
  } catch {
    return { jobs: [], embeddedAtsUrls: [], contactUrls: [], method: 'invalid_url' };
  }

  let jobs = [];
  let method = 'none';
  if (/careers\.zohocorp\.com$/i.test(parsedUrl.hostname) || /id=["']jobs["']/i.test(src)) {
    try {
      const zJobs = parseZohoJobsPage(src, { origin: parsedUrl.origin }, companyName);
      if (zJobs.length > 0) {
        jobs = zJobs;
        method = 'zoho_recruit_ssr';
      }
    } catch {}
  }

  if (jobs.length === 0) {
    const ldJobs = extractJsonLdJobPostings(src, pageUrl, companyName);
    if (ldJobs.length > 0) {
      jobs = ldJobs;
      method = 'json_ld';
    }
  }

  const embeddedAtsUrls = [];
  for (const m of src.matchAll(/https?:\/\/(?:job-boards(?:\.eu)?\.greenhouse\.io|boards\.greenhouse\.io|jobs\.(?:eu\.)?lever\.co|jobs\.ashbyhq\.com|[a-z0-9-]+\.wd\d+\.myworkdayjobs\.com|careers\.smartrecruiters\.com|apply\.workable\.com|[a-z0-9-]+\.keka\.com|careers\.kula\.ai)\/[^\s"'<>)]+/gi)) {
    const clean = m[0].replace(/["'<>).,;]+$/, '');
    if (!embeddedAtsUrls.includes(clean)) embeddedAtsUrls.push(clean);
  }

  const contactUrls = [];
  for (const m of src.matchAll(/href=["']([^"']*(?:contact|about|careers|jobs|team)[^"']*)["']/gi)) {
    try {
      const u = new URL(m[1], pageUrl);
      if ((u.protocol === 'https:' || u.protocol === 'http:') && u.hostname === parsedUrl.hostname && !contactUrls.includes(u.href)) {
        contactUrls.push(u.href);
      }
    } catch {}
    if (contactUrls.length >= 4) break;
  }

  return { jobs, embeddedAtsUrls, contactUrls, method };
}

function loadExistingApplicationScores() {
  const scores = new Map();
  const trackerPath = resolveTrackerPath(DATA_ROOT);
  if (!existsSync(trackerPath)) return scores;
  try {
    const lines = readFileSync(trackerPath, 'utf-8').split(/\r?\n/);
    for (const line of lines) {
      if (!line.startsWith('|')) continue;
      const cells = line.split('|').slice(1, -1).map((c) => c.trim());
      if (cells.length < 5 || /^#|^-+$|^Company$/i.test(cells[1] || '')) continue;
      const company = cells[1];
      const role = cells[2];
      const rawScore = cells[4] || '';
      const scoreMatch = rawScore.match(/(\d+(?:\.\d+)?)\s*\/\s*5/);
      if (company && role && scoreMatch) {
        const key = `${normalizeCompany(company)}::${compact(role).toLowerCase()}`;
        scores.set(key, Number(scoreMatch[1]));
      }
    }
  } catch {}
  return scores;
}

function loadSeenUrlsAndHistory({
  pipelinePath = PIPELINE_PATH,
  trackerPath = resolveTrackerPath(DATA_ROOT),
  scanHistoryPath = SCAN_HISTORY_PATH,
} = {}) {
  const seenUrls = new Set();
  for (const file of [pipelinePath, trackerPath, scanHistoryPath]) {
    if (!file || !existsSync(file)) continue;
    try {
      const text = readFileSync(file, 'utf-8');
      for (const m of text.matchAll(/https?:\/\/[^\s|>\t)"']+/g)) {
        try {
          seenUrls.add(canonicalJobKey(m[0]));
        } catch {}
      }
    } catch {}
  }
  return seenUrls;
}

export async function syncConfirmedJobsToPipeline(confirmedJobs, {
  today = localToday(),
  seenUrls = loadSeenUrlsAndHistory(),
  pipelinePath = PIPELINE_PATH,
  scanHistoryPath = SCAN_HISTORY_PATH,
  appendPipelineFn = appendToPipeline,
  appendHistoryFn = appendToScanHistory,
} = {}) {
  const candidates = [];
  for (const job of confirmedJobs || []) {
    if (!job?.url || !job?.posting_date) continue;
    let key = '';
    try { key = canonicalJobKey(job.url); } catch {}
    if (!key || seenUrls.has(key)) continue;
    seenUrls.add(key);

    const postedMs = Date.parse(`${job.posting_date}T00:00:00Z`);
    const noteParts = [
      job.priority && job.priority !== 'P2 - Review' ? job.priority : '',
      job.funding_or_expansion || '',
      job.recruitment_email ? `contact: ${job.recruitment_email}` : '',
    ].filter(Boolean);
    candidates.push({
      url: job.url,
      company: job.company,
      title: job.title,
      location: job.location && job.location !== 'Not stated' ? job.location : '',
      postedAt: Number.isFinite(postedMs) ? postedMs : undefined,
      source: job.source_channel || 'india-discovery',
      note: noteParts.join(' | ').slice(0, 180),
    });
  }
  if (candidates.length === 0) return { added: 0, skippedDuplicates: (confirmedJobs || []).length };

  const added = await appendPipelineFn(candidates, { pipelinePath, scanHistoryPath });
  if (added > 0) {
    await appendHistoryFn(candidates, today, 'added', { scanHistoryPath });
  }
  return { added, skippedDuplicates: Math.max(0, (confirmedJobs || []).length - added) };
}

/**
 * Normalize, filter, experience-classify, and enrich a raw discovered job.
 */
export function evaluateDiscoveredJob(rawJob, {
  titleFilter,
  locFilter,
  eligFilter,
  maxAgeDays = 3,
  nowMs = Date.now(),
  years = 2,
  stretchYears = 2,
  fundingMap = new Map(),
  expansionMap = new Map(),
  emailByCompany = new Map(),
  aiScoreMap = new Map(),
}) {
  const title = compact(rawJob.title);
  const company = compact(rawJob.company);
  const location = compact(rawJob.location);
  const url = compact(rawJob.url);
  if (!title || !company || !url) return { kept: false, reason: 'missing_fields' };

  // Never keep non-fulltime when explicit employmentType says intern/part-time/contract.
  const empLower = String(rawJob.employmentType || '').toLowerCase();
  if (/\b(intern|internship|part[- ]time|contract|temporary|freelance)\b/.test(empLower)) {
    return { kept: false, reason: 'employment_type' };
  }

  if (!titleFilter(title)) return { kept: false, reason: 'title' };
  if (!locFilter(location, url, title, rawJob)) return { kept: false, reason: 'location' };
  if (!eligFilter(countryEligibilityText(rawJob))) return { kept: false, reason: 'country_eligibility' };

  // Strict posting timestamp check: NEVER substitute discovery date when unknown.
  // Date-only strings ('YYYY-MM-DD' or dateOnly: true) are evaluated consistently by calendar day
  // so e.g. '2026-12-08' on '2026-12-11' stays within a 3-day window regardless of UTC hour.
  const isDateOnlyString = typeof rawJob.postedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawJob.postedAt.trim());
  const parsedMs = typeof rawJob.postedAt === 'number'
    ? rawJob.postedAt
    : typeof rawJob.postedAt === 'string' && rawJob.postedAt.trim()
      ? Date.parse(isDateOnlyString ? `${rawJob.postedAt.trim()}T00:00:00Z` : rawJob.postedAt.trim())
      : NaN;
  const isDateOnly = Boolean(rawJob.dateOnly || isDateOnlyString);
  const hasTimestamp = Number.isFinite(parsedMs) && parsedMs > 0;
  const cutoffMs = nowMs - maxAgeDays * 24 * 60 * 60 * 1000;
  if (hasTimestamp) {
    if (isDateOnly) {
      const postedDay = new Date(parsedMs).toISOString().slice(0, 10);
      const cutoffDay = new Date(cutoffMs).toISOString().slice(0, 10);
      if (postedDay < cutoffDay) return { kept: false, reason: 'age_over_3d' };
    } else if (parsedMs < cutoffMs) {
      return { kept: false, reason: 'age_over_3d' };
    }
  }
  if (!hasTimestamp && typeof rawJob.minAgeDays === 'number' && rawJob.minAgeDays > maxAgeDays) {
    return { kept: false, reason: 'age_over_3d' };
  }

  const desc = String(rawJob.description || '');
  const reqYears = desc ? parseYearsRequirement(desc) : null;
  const yearsVerdict = reqYears ? classifyYears(reqYears, { years, stretchYears }) : 'unknown';
  const isStretch = yearsVerdict === 'out';

  const skills = matchCandidateSkills(title, desc);
  const compKey = normalizeCompany(company);
  const fundInfo = fundingMap.get(compKey);
  const expInfo = expansionMap.get(compKey);
  const fundText = fundInfo
    ? `Funded: ${[fundInfo.round, fundInfo.amount, fundInfo.announcement_date].filter(Boolean).join(', ')}`
    : expInfo
      ? `Expanding (${expInfo.expansion_type} @ ${expInfo.location}${expInfo.hiring_confirmed ? ', hiring confirmed' : ''})`
      : '';

  // Check both company-level official pages and explicit JD body text (strict domain ownership verified).
  let emailRec = emailByCompany.get(compKey) || null;
  if (!emailRec && desc) {
    const knownDomain = registrableHost(fundInfo?.official_website || expInfo?.official_website || '');
    const jdEmails = extractVerifiedRecruitmentEmails(desc, { sourceUrl: url, companyDomain: knownDomain });
    if (jdEmails.length > 0) {
      emailRec = jdEmails[0];
    }
  }
  const aiKey = `${compKey}::${title.toLowerCase()}`;
  const aiScore = aiScoreMap.has(aiKey) ? aiScoreMap.get(aiKey) : null;

  const remoteSignals = /\bremote\b/i.test(`${location} ${rawJob.workplaceType || ''}`)
    ? (/india|worldwide|anywhere|global/i.test(location) ? 'India / Global Remote eligible' : 'Remote (verify India eligibility)')
    : 'Bengaluru / On-site or Hybrid';

  let priority = 'P2 - Review';
  if (!hasTimestamp) priority = 'Unverified Date (Review)';
  else if (isStretch) priority = 'P3 - Stretch (>4 yrs)';
  else if ((aiScore !== null && aiScore >= 4.0) || skills.matching.length >= 2 || Boolean(fundText)) priority = 'P1 - Apply';

  return {
    kept: true,
    has_verified_date: hasTimestamp,
    is_stretch: isStretch,
    job: {
      company,
      title,
      location: location || 'Not stated',
      remote_eligibility: remoteSignals,
      posting_date: hasTimestamp ? new Date(parsedMs).toISOString().slice(0, 10) : '',
      required_experience: reqYears?.display && reqYears.display !== 'none stated' ? reqYears.display : 'Not stated (1–4 yrs target)',
      required_skills: skills.required,
      matching_skills: skills.matching,
      missing_skills: skills.missing,
      ai_evaluated: aiScore !== null,
      match_score: aiScore,
      funding_or_expansion: fundText,
      url,
      recruitment_email: emailRec?.email || '',
      recruitment_email_source: emailRec?.source_url || '',
      recruitment_email_basis: emailRec?.verification_basis || '',
      evidence_urls: [url, ...(fundInfo?.source_url ? [fundInfo.source_url] : []), ...(expInfo?.source_url ? [expInfo.source_url] : [])].filter(Boolean),
      priority,
      source_channel: rawJob.source_channel || 'tracked_portals',
    },
  };
}

/**
 * Deduplicate surviving jobs across all channels by canonical URL + normalized company+title.
 * @param {any[]} items
 */
export function deduplicateDiscoveredJobs(items) {
  const seenKeys = new Set();
  const seenPairs = new Set();
  const unique = [];
  for (const item of items) {
    let urlKey = item.url;
    try { urlKey = canonicalJobKey(item.url); } catch {}
    const pairKey = `${normalizeCompany(item.company)}::${compact(item.title).toLowerCase()}`;
    if (seenKeys.has(urlKey) || seenPairs.has(pairKey)) continue;
    seenKeys.add(urlKey);
    seenPairs.add(pairKey);
    unique.push(item);
  }
  return unique;
}

async function safeFetchOfficialHtml(url, ctx, diagnostics, label) {
  let parsed;
  try { parsed = new URL(url); } catch { return ''; }
  const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || host === 'localhost' || host.endsWith('.localhost') || (isIP(host) && isBlockedAddress(host))) {
    diagnostics.push({ source: label, status: 'blocked_address', detail: `Rejected unsafe address: ${url}` });
    return '';
  }
  try {
    const robots = await robotsAllows(url, { timeoutMs: 5000 });
    if (robots && robots.allowed === false) {
      diagnostics.push({ source: label, status: 'robots_disallowed', detail: `Skipped per robots.txt: ${url}` });
      return '';
    }
  } catch {}
  try {
    return await ctx.fetchText(url, { timeoutMs: 10_000 });
  } catch (err) {
    const status = err?.status || err?.cause?.code || err?.code || 'fetch_error';
    diagnostics.push({ source: label, status: String(status), detail: `${url}: ${err?.message || status}` });
    return '';
  }
}

export async function runIndiaDiscovery(opts = {}) {
  const now = opts.now instanceof Date ? new Date(opts.now.getTime()) : new Date();
  const today = localToday(now);
  const days = opts.days ?? 30;
  const maxAgeDays = opts.maxAgeDays ?? 3;
  const limitPerAts = opts.limit ?? 150;
  const ctx = makeHttpCtx();
  const diagnostics = [];

  const portalsPath = process.env.CAREER_OPS_PORTALS || join(DATA_ROOT, 'portals.yml');
  const portals = loadYaml(readFileSync(portalsPath, 'utf-8'));
  const profilePath = getProfilePath(DATA_ROOT);
  const profile = existsSync(profilePath) ? loadYaml(readFileSync(profilePath, 'utf-8')) : {};
  const candidateCountry = typeof profile?.location?.country === 'string' ? profile.location.country : 'India';
  const expCfg = resolveExperienceFilter(portals.experience_filter, profile?.candidate?.years_of_experience);
  const years = expCfg.enabled ? expCfg.years : 2;
  const stretchYears = expCfg.enabled ? expCfg.stretchYears : 2;

  const titleFilter = buildTitleFilter(portals.title_filter);
  const locFilter = buildLocationFilter(portals.location_filter);
  const eligFilter = buildCountryEligibilityFilter(portals.country_eligibility_filter, candidateCountry);

  // Phase 5A + 5B: Funded & expanding Indian companies within 30d.
  const fundingResult = await discoverFundedCompanies({
    days,
    region: 'india',
    mode: 'both',
    limit: 30,
    now,
    dryRun: true,
  });
  const fundedCompanies = fundingResult.companies || [];
  const expandingCompanies = fundingResult.expansions || [];

  for (const diag of fundingResult.diagnostics || []) {
    if (diag.status !== 'ok' || diag.errors?.length) {
      diagnostics.push({ source: `funding:${diag.source}`, status: diag.status, detail: diag.errors.join('; ') || 'No items fetched' });
    }
  }

  // Phase 5C: Preview ATS portal discovery for newly funded/expanding companies (never writes portals.yml).
  const candidateEntities = [];
  for (const c of fundedCompanies) {
    candidateEntities.push({ name: c.company, website: c.official_website || '', source_type: 'funded' });
  }
  for (const e of expandingCompanies) {
    if (!candidateEntities.some((x) => normalizeCompany(x.name) === normalizeCompany(e.company))) {
      candidateEntities.push({ name: e.company, website: e.official_website || '', source_type: 'expanding' });
    }
  }

  const existingEntries = Array.isArray(portals.tracked_companies) ? portals.tracked_companies : [];
  const { fresh: unconfiguredCandidates } = dedupeAgainstPortals(
    candidateEntities.map((c) => ({ name: c.name, careers_url: c.website || `https://${c.name.toLowerCase().replace(/[^a-z0-9]+/g, '')}.invalid` })),
    existingEntries,
  );
  const unconfiguredNames = new Set(unconfiguredCandidates.map((c) => c.name.toLowerCase()));

  const newlyResolvedPortals = [];
  const fundingMap = new Map(fundedCompanies.map((c) => [normalizeCompany(c.company), c]));
  const expansionMap = new Map(expandingCompanies.map((e) => [normalizeCompany(e.company), e]));

  for (const entity of candidateEntities) {
    if (!unconfiguredNames.has(entity.name.toLowerCase())) continue;
    try {
      const res = await resolveCompany(entity, { vendors: ['gh', 'ashby', 'lever', 'workable', 'smartrecruiters', 'keka', 'kula'], includeWorkday: false, ctx });
      if (res?.resolved) {
        newlyResolvedPortals.push(res.resolved);
        const f = fundingMap.get(normalizeCompany(entity.name));
        if (f && !f.career_portal_url) f.career_portal_url = res.resolved.careers_url;
        const ex = expansionMap.get(normalizeCompany(entity.name));
        if (ex && !ex.career_portal_url) ex.career_portal_url = res.resolved.careers_url;
      }
    } catch {}
    await sleep(100);
  }

  const rawCollected = [];
  const providers = await loadProviders(join(ROOT, 'providers'));

  // Channel 1: Existing portals.yml tracked_companies (bounded concurrency, unless --skip-tracked)
  if (!opts.skipTracked) {
    const tracked = existingEntries.filter((e) => e && e.enabled !== false && e.scan_method !== 'websearch');
    console.error(`[discover-india] Channel 1: scanning ${tracked.length} tracked portals (concurrency=8)...`);
    await mapConcurrent(tracked, 8, async (entry) => {
      const resolved = resolveProvider(entry, providers);
      if (!resolved?.provider) return;
      try {
        const jobs = await resolved.provider.fetch(entry, ctx);
        for (const j of jobs || []) {
          rawCollected.push({ ...j, company: j.company || entry.name, source_channel: 'Channel 1: Tracked Portals' });
        }
      } catch (err) {
        diagnostics.push({ source: `tracked:${entry.name}`, status: String(err?.status || 'error'), detail: err?.message || 'fetch failed' });
      }
    });
  }

  // Channel 2: Public ATS network (scan-ats-full.mjs --since 3 --dry-run --board-cache --persist-board-cache --json)
  let publicAtsBreakdown = null;
  if (!opts.skipFullAts) {
    console.error(`[discover-india] Channel 2: scanning Public ATS network (since=${maxAgeDays}d, limit=${limitPerAts})...`);
    try {
      const { stdout } = await execFileAsync('node', [
        join(ROOT, 'scan-ats-full.mjs'),
        '--since', String(maxAgeDays),
        '--ats', 'greenhouse,lever,ashby,workday',
        '--limit', String(limitPerAts),
        '--dry-run',
        '--board-cache',
        ...(opts.dryRun ? [] : ['--persist-board-cache']),
        '--json',
      ], { cwd: ROOT, timeout: 240_000, maxBuffer: 16 * 1024 * 1024 });
      const atsJson = JSON.parse(stdout.trim());
      publicAtsBreakdown = atsJson.unreachableBreakdown || null;
      for (const o of atsJson.offers || []) {
        const isDateOnly = typeof o.postedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(o.postedAt);
        rawCollected.push({
          ...o,
          postedAt: o.postedAt ? Date.parse(isDateOnly ? `${o.postedAt}T00:00:00Z` : o.postedAt) : undefined,
          dateOnly: isDateOnly,
          source_channel: 'Channel 2: Public ATS Network',
        });
      }
      const bd = atsJson.unreachableBreakdown || {};
      const bdText = `obsolete_404=${bd.obsolete_404 ?? 0}, confirmed_dead=${bd.confirmed_dead ?? 0}, rate_limited_429=${bd.rate_limited_429 ?? 0}, timeout=${bd.timeout ?? 0}, cached_skipped=${atsJson.cachedUnavailableSkipped ?? bd.cached_skipped ?? 0}`;
      diagnostics.push({
        source: 'public_ats_network',
        status: atsJson.stoppedByOutage ? 'partial' : 'ok',
        detail: `Scanned ${atsJson.companiesScanned ?? 0} companies (${atsJson.sources?.join(', ') || ''}); kept ${atsJson.postingsKept ?? 0}; unreachable ${atsJson.unreachableBoards ?? 0} (${bdText})`,
      });
    } catch (err) {
      diagnostics.push({ source: 'public_ats_network', status: 'error', detail: err?.message || 'scan-ats-full failed' });
    }
  }

  // Channel 3 & 4: Newly resolved funded/expanding ATS portals (without editing portals.yml)
  for (const board of newlyResolvedPortals) {
    const resolved = resolveProvider(board, providers);
    if (!resolved?.provider) continue;
    try {
      const jobs = await resolved.provider.fetch(board, ctx);
      for (const j of jobs || []) {
        rawCollected.push({ ...j, company: board.name, source_channel: 'Channel 3/4: Funded/Expanding ATS' });
      }
    } catch (err) {
      diagnostics.push({ source: `discovered:${board.name}`, status: 'error', detail: err?.message || 'fetch failed' });
    }
  }

  // Phase 5C + 5E: Safe custom portal SSR inspection & conservative recruitment email extraction
  const emailContacts = [];
  const emailByCompany = new Map();
  const monitorCompanies = [...UNCONFIGURED_INDIA_MONITORS];

  const recordContacts = (company, foundList) => {
    const key = normalizeCompany(company);
    for (const c of foundList) {
      if (!emailByCompany.has(key)) emailByCompany.set(key, c);
      if (!emailContacts.some((x) => x.email === c.email && x.source_url === c.source_url)) {
        emailContacts.push({ company, email: c.email, verification_basis: c.verification_basis, source_url: c.source_url });
      }
    }
  };

  const customTargets = existingEntries.filter(
    (e) => e && e.enabled !== false && (e.scan_method === 'websearch' || PRIORITIZED_INDIA_CUSTOM_NAMES.includes(e.name)),
  );
  // Inspect prioritized Indian websearch targets + recently funded companies with official websites (polite pacing).
  const orderedCustom = [
    ...customTargets.filter((e) => PRIORITIZED_INDIA_CUSTOM_NAMES.includes(e.name)),
    ...customTargets.filter((e) => !PRIORITIZED_INDIA_CUSTOM_NAMES.includes(e.name)),
  ].slice(0, 15);

  console.error(`[discover-india] Channel 3/4: ${newlyResolvedPortals.length} newly resolved ATS portals & Channel 5: ${orderedCustom.length} custom portals...`);
  for (const target of orderedCustom) {
    const html = await safeFetchOfficialHtml(target.careers_url, ctx, diagnostics, `custom:${target.name}`);
    let domainHost = registrableHost(target.careers_url);
    if (!html) {
      monitorCompanies.push({
        company: target.name,
        careers_url: target.careers_url,
        category: 'Non-ATS Portal',
        workflow_mode: 'Interactive Antigravity WebSearch required (HTTP error / challenge)',
        status: 'Unattended HTTP blocked or timed out — do not bypass protections',
      });
      continue;
    }

    const inspected = inspectCustomPortalHtml(html, target.careers_url, target.name);
    if (inspected.jobs.length > 0) {
      for (const j of inspected.jobs) {
        rawCollected.push({ ...j, company: target.name, source_channel: `Channel 5: Verified Non-ATS (${inspected.method})` });
      }
    } else {
      monitorCompanies.push({
        company: target.name,
        careers_url: target.careers_url,
        category: 'WebSearch Handoff (JS/SPA)',
        workflow_mode: 'Interactive Antigravity WebSearch / Playwright required',
        status: inspected.embeddedAtsUrls.length
          ? `Embedded ATS links detected (${inspected.embeddedAtsUrls.length})`
          : 'No SSR JobPosting markup; JS-rendered careers SPA',
      });
    }

    recordContacts(target.name, extractVerifiedRecruitmentEmails(html, { sourceUrl: target.careers_url, companyDomain: domainHost }));

    // Check up to 1 official contact/careers link on the same domain if no email found yet.
    if (!emailByCompany.has(normalizeCompany(target.name)) && inspected.contactUrls.length > 0) {
      const contactUrl = inspected.contactUrls[0];
      await sleep(150);
      const subHtml = await safeFetchOfficialHtml(contactUrl, ctx, diagnostics, `contact:${target.name}`);
      if (subHtml) {
        recordContacts(target.name, extractVerifiedRecruitmentEmails(subHtml, { sourceUrl: contactUrl, companyDomain: domainHost }));
      }
    }
    await sleep(150);
  }

  for (const fc of fundedCompanies) {
    if (!existingEntries.some((e) => normalizeCompany(e.name) === normalizeCompany(fc.company))) {
      monitorCompanies.push({
        company: fc.company,
        careers_url: fc.career_portal_url || fc.official_website || '',
        category: `Funded (${fc.round || 'Recent'}, ${fc.amount || 'Undisclosed'})`,
        workflow_mode: fc.career_portal_url ? 'ATS preview resolved' : 'Interactive discovery / manual review',
        status: fc.career_portal_url ? 'Resolved via discover-ats (pending portals.yml --write approval)' : 'No standard ATS slug resolved',
      });
    }
  }

  // Filter, score, deduplicate, and split all candidate jobs.
  const aiScoreMap = loadExistingApplicationScores();
  const seenUrls = loadSeenUrlsAndHistory();
  const counts = { title: 0, location: 0, country_eligibility: 0, age_over_3d: 0, employment_type: 0 };
  const evaluatedKept = [];

  const dedupedRaw = deduplicateDiscoveredJobs(rawCollected);
  for (const rawJob of dedupedRaw) {
    const res = evaluateDiscoveredJob(rawJob, {
      titleFilter,
      locFilter,
      eligFilter,
      maxAgeDays,
      nowMs: now.getTime(),
      years,
      stretchYears,
      fundingMap,
      expansionMap,
      emailByCompany,
      aiScoreMap,
    });
    if (!res.kept) {
      if (res.reason in counts) counts[res.reason] += 1;
      continue;
    }
    if (res.job.recruitment_email) {
      recordContacts(res.job.company, [{
        email: res.job.recruitment_email,
        verification_basis: res.job.recruitment_email_basis || 'job_description',
        source_url: res.job.recruitment_email_source || res.job.url,
      }]);
    }
    evaluatedKept.push(res);
  }

  // Phase 5D Liveness confirmation for up to 50 surviving jobs before categorizing.
  const confirmedLive = [];
  for (const item of evaluatedKept.slice(0, 50)) {
    try {
      const live = await checkLivenessViaApi(item.job.url, { timeoutMs: 8000 });
      if (live && live.status === 'closed') {
        diagnostics.push({ source: `liveness:${item.job.company}`, status: 'closed', detail: `Filtered closed posting: ${item.job.url}` });
        continue;
      }
    } catch {}
    confirmedLive.push(item);
  }
  for (const item of evaluatedKept.slice(50)) confirmedLive.push(item);

  const confirmed72h = confirmedLive.filter((x) => x.has_verified_date && !x.is_stretch).map((x) => x.job);
  const stretchOpportunities = confirmedLive.filter((x) => x.is_stretch).map((x) => x.job);
  const unverifiedDates = confirmedLive.filter((x) => !x.has_verified_date && !x.is_stretch).map((x) => x.job);
  const highPriority = confirmedLive
    .filter((x) => !x.is_stretch && x.has_verified_date && (x.job.priority === 'P1 - Apply' || (x.job.match_score ?? 0) >= 4))
    .map((x) => x.job);

  const filteringSummary = `Evaluated ${dedupedRaw.length} unique postings across channels: excluded ${counts.title} by title, ${counts.location} by location, ${counts.country_eligibility} by country eligibility, ${counts.employment_type} by employment type, ${counts.age_over_3d} posted >${maxAgeDays} days ago.`;
  const zeroMatchReason = confirmed72h.length === 0
    ? `All matching tracked roles were either posted >${maxAgeDays} days ago (${counts.age_over_3d}) or lacked a verified publication timestamp (${unverifiedDates.length} listed in Section 7). Interactive Antigravity WebSearch can inspect JS-rendered portals in Section 8.`
    : '';

  const payload = {
    generated_at: today,
    generated_iso: now.toISOString(),
    max_age_days: maxAgeDays,
    funding_window_days: days,
    summary: {
      total_unique_scanned: dedupedRaw.length,
      filtered_counts: counts,
      seen_pipeline_count: seenUrls.size,
      pipeline_added_count: 0,
      pipeline_skipped_duplicates: 0,
      unreachable_breakdown: publicAtsBreakdown,
      filtering_explanation: filteringSummary,
      zero_match_reason: zeroMatchReason,
      channels: {
        tracked_portals: rawCollected.filter((j) => j.source_channel === 'Channel 1: Tracked Portals').length,
        public_ats_network: rawCollected.filter((j) => j.source_channel === 'Channel 2: Public ATS Network').length,
        funded_or_expanding_ats: rawCollected.filter((j) => j.source_channel === 'Channel 3/4: Funded/Expanding ATS').length,
        custom_non_ats: rawCollected.filter((j) => String(j.source_channel || '').startsWith('Channel 5:')).length,
      },
    },
    funded_companies: fundedCompanies,
    expanding_companies: expandingCompanies,
    newly_resolved_portals: newlyResolvedPortals,
    confirmed_72h_jobs: confirmed72h,
    high_priority_matches: highPriority,
    stretch_opportunities: stretchOpportunities,
    unverified_date_jobs: unverifiedDates,
    companies_to_monitor: monitorCompanies,
    verified_recruitment_contacts: emailContacts,
    source_diagnostics: diagnostics,
  };

  if (!opts.dryRun) {
    const syncResult = await syncConfirmedJobsToPipeline(confirmed72h, {
      today,
      seenUrls,
    });
    payload.summary.pipeline_added_count = syncResult.added;
    payload.summary.pipeline_skipped_duplicates = syncResult.skippedDuplicates;

    const outDir = join(DATA_ROOT, 'output');
    const reportDir = join(DATA_ROOT, 'reports');
    mkdirSync(outDir, { recursive: true });
    mkdirSync(reportDir, { recursive: true });

    const jsonPath = join(outDir, `india-discovery-${today}.json`);
    const latestPath = join(outDir, 'india-discovery-latest.json');
    const reportPath = join(reportDir, `daily-digest-${today}.md`);
    const md = renderDailyDigest(payload);
    writeFileSync(jsonPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    writeFileSync(latestPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf-8');
    writeFileSync(reportPath, md, 'utf-8');
    payload.artifacts = { jsonPath, latestPath, reportPath };
  }

  return payload;
}

async function selfTest() {
  const html = `<html><head>
    <script type="application/ld+json">
      [
        {"@type":"JobPosting","title":"Backend Engineer (Java)","url":"/jobs/1","datePosted":"2026-12-10","jobLocation":{"address":{"addressLocality":"Bengaluru","addressCountry":"India"}},"description":"3+ years of Java, Spring Boot, Microservices and SQL."},
        {"@type":"JobPosting","title":"Frontend Engineer (React)","url":"/jobs/2","jobLocation":{"address":{"addressLocality":"Bangalore","addressCountry":"India"}},"description":"2 years React and TypeScript."}
      ]
    </script></head><body><a href="mailto:careers@acmeindia.in">Email</a><a href="mailto:support@acmeindia.in">Support</a></body></html>`;
  const inspected = inspectCustomPortalHtml(html, 'https://acmeindia.in/careers', 'Acme India');
  if (inspected.jobs.length !== 2 || inspected.jobs[0].postedAt === undefined || inspected.jobs[1].postedAt !== undefined) {
    throw new Error('JSON-LD multi-job & date distinction test failed');
  }
  const emails = extractVerifiedRecruitmentEmails(html, { sourceUrl: 'https://acmeindia.in/careers', companyDomain: 'acmeindia.in' });
  if (emails.length !== 1 || emails[0].email !== 'careers@acmeindia.in') {
    throw new Error(`Email test failed: ${JSON.stringify(emails)}`);
  }
  const md = renderDailyDigest({ generated_at: '2026-12-11', summary: { filtering_explanation: 'ok' } });
  if (!md.includes('## 1. Executive Summary') || !md.includes('## 10. Failed Sources and Scan Diagnostics')) {
    throw new Error('Daily digest template sections missing');
  }
  console.log('discover-india self-test OK');
}

async function main() {
  const argv = process.argv.slice(2);
  const KNOWN_FLAGS = ['--days', '--max-age-days', '--limit', '--skip-full-ats', '--skip-tracked', '--dry-run', '--json', '--self-test', '--help', '-h'];
  const VALUE_FLAGS = ['--days', '--max-age-days', '--limit'];
  validateFlags(argv, KNOWN_FLAGS, USAGE, { valueFlags: VALUE_FLAGS, requireOperand: true });
  if (hasFlag(argv, '--help') || hasFlag(argv, '-h')) {
    console.log(USAGE);
    return;
  }
  if (hasFlag(argv, '--self-test')) {
    await selfTest();
    return;
  }
  const opts = {
    days: parseIntFlag(flagValue(argv, '--days'), 30, 1, 365, '--days'),
    maxAgeDays: parseIntFlag(flagValue(argv, '--max-age-days'), 3, 1, 90, '--max-age-days'),
    limit: parseIntFlag(flagValue(argv, '--limit'), 150, 1, 500, '--limit'),
    skipFullAts: hasFlag(argv, '--skip-full-ats'),
    skipTracked: hasFlag(argv, '--skip-tracked'),
    dryRun: hasFlag(argv, '--dry-run'),
    json: hasFlag(argv, '--json'),
  };
  const result = await runIndiaDiscovery(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(`India Discovery & Enrichment — ${result.generated_at}`);
    console.log(`Funded: ${result.funded_companies.length} | Expanding: ${result.expanding_companies.length} | Resolved ATS: ${result.newly_resolved_portals.length}`);
    console.log(`Confirmed <=72h: ${result.confirmed_72h_jobs.length} | High-Priority: ${result.high_priority_matches.length} | Stretch (>4y): ${result.stretch_opportunities.length} | Unverified Date: ${result.unverified_date_jobs.length}`);
    console.log(`Verified Recruitment Emails: ${result.verified_recruitment_contacts.length}`);
    if (result.artifacts) {
      console.log(`Daily Digest: ${result.artifacts.reportPath}`);
      console.log(`JSON Snapshot: ${result.artifacts.latestPath}`);
    }
  }
}

if (isMainModule(import.meta.url)) {
  main().catch((err) => {
    console.error(`discover-india: ${err.message}`);
    process.exit(1);
  });
}
