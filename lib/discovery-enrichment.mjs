// @ts-check
/**
 * Shared pure helpers for Indian funding/expansion discovery, conservative
 * recruitment email verification, and skill matching against candidate preferences.
 */

import { isIP } from 'node:net';
import { isBlockedAddress } from '../providers/_ip-guard.mjs';
import { decodeEntities } from '../providers/_html-entities.mjs';

export const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.in', 'ymail.com',
  'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com',
  'me.com', 'proton.me', 'protonmail.com', 'aol.com', 'zoho.com',
  'rediffmail.com',
]);

// Priority order per Phase 5E requirements. Lower index = higher priority.
export const RECRUITMENT_LOCAL_PREFIXES = [
  'careers',
  'jobs',
  'talent',
  'recruiting',
  'recruitment',
  'hr',
  'hiring',
  'people',
  'campus',
];

const NON_RECRUITMENT_PREFIX_RE = /^(support|help|info|sales|contact|hello|marketing|press|media|pr|legal|privacy|security|abuse|noreply|no-reply|donotreply|billing|accounts|admin|webmaster|feedback|grievance|nodal|compliance)$/i;

const INDIA_LOCATION_KEYWORDS = [
  'bengaluru', 'bangalore', 'india', 'hyderabad', 'pune', 'chennai',
  'gurugram', 'gurgaon', 'noida', 'mumbai', 'delhi ncr', 'new delhi',
  'ahmedabad', 'kochi', 'thiruvananthapuram', 'kolkata', 'jaipur',
  'indian startup', 'bengaluru-based', 'bangalore-based', 'india gcc',
  'india engineering', 'inc42', 'yourstory', 'entrackr', 'economic times',
];

const RUMOR_PATTERNS = [
  /\bin\s+talks\s+to\b/i,
  /\breportedly\b/i,
  /\brumou?rs?\b/i,
  /\bsources?\s+say\b/i,
  /\bcould\s+raise\b/i,
  /\bmay\s+raise\b/i,
  /\bplans?\s+to\s+raise\b/i,
  /\beyes?\s+(?:to\s+raise|\$)/i,
  /\blikely\s+to\s+raise\b/i,
  /\bseeking\s+(?:to\s+raise|\$)/i,
];

const EXPANSION_PATTERNS = [
  { type: 'gcc', re: /\b(?:global\s+capability\s+cent(?:re|er)s?|gccs?)\b/i },
  { type: 'india_engineering_center', re: /\b(?:engineering\s+cent(?:re|er)|r&d\s+cent(?:re|er)|research\s+(?:and|&)\s+development\s+cent(?:re|er)|tech(?:nology)?\s+cent(?:re|er))\b/i },
  { type: 'tech_hub', re: /\b(?:tech(?:nology)?\s+hub|innovation\s+hub|engineering\s+hub|development\s+hub)\b/i },
  { type: 'new_bengaluru_office', re: /\b(?:new\s+(?:office|campus)|opens?\s+(?:a\s+|its\s+)?(?:new\s+)?(?:bengaluru|bangalore|india|hyderabad|pune|chennai)?\s*office|opening\s+(?:its\s+)?office)\b/i },
  { type: 'hiring_drive', re: /\b(?:hiring\s+drive|mass\s+hiring|plans?\s+to\s+hire|to\s+hire\s+\d+|ramp(?:ing)?\s+up\s+hiring|recruiting\s+(?:engineers|developers|tech\s+talent))\b/i },
  { type: 'engineering_expansion', re: /\b(?:expands?\s+(?:engineering|tech(?:nology)?|product)\s+team|scale(?:s|ing)?\s+(?:engineering|tech(?:nology)?)|doubl(?:e|ing)\s+(?:engineering|headcount))\b/i },
  { type: 'india_expansion', re: /\b(?:expands?\s+(?:operations\s+)?(?:in|into)\s+india|india\s+expansion|entry\s+into\s+india|set(?:s|ting)?\s+up\s+(?:operations|base|presence)\s+in\s+india)\b/i },
];

const HIRING_CONFIRMATION_RE = /\b(?:hiring|to\s+hire|will\s+hire|adding\s+\d+\+?\s*(?:engineers?|developers?|roles?|employees?|jobs?|staff|talent|positions?)|recruit(?:ing|ment)?|open\s+roles?|engineering\s+headcount|software\s+engineers?|developers?|tech\s+talent)\b/i;

const NON_TECH_EXPANSION_EXCLUSIONS = [
  /\b(?:retail\s+store|flagship\s+store|showroom|warehouse|dark\s+store|fulfil?lment\s+cent(?:re|er)|factory|(?:solar\s+)?manufacturing\s+(?:plant|facility)|assembly\s+plant)\b/i,
];

function compact(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

export function stripHtmlTags(html) {
  return compact(
    decodeEntities(
      String(html || '')
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' '),
    ),
  );
}

/**
 * Determine whether text has verifiable Indian operations / location signals.
 * @param {string} text
 * @param {string} [source]
 * @returns {{ matched: boolean, evidence: string[] }}
 */
export function extractIndiaEvidence(text, source = '') {
  const haystack = `${compact(text)}`.toLowerCase();
  const evidence = [];
  for (const kw of INDIA_LOCATION_KEYWORDS) {
    if (['inc42', 'yourstory', 'entrackr', 'economic times'].includes(kw)) continue;
    const escaped = kw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'i');
    if (re.test(haystack) && !evidence.includes(kw)) {
      evidence.push(kw);
    }
  }
  const hasIndianStartupSource = ['inc42', 'yourstory', 'entrackr'].includes(source);
  if (hasIndianStartupSource && evidence.length === 0) {
    evidence.push(`Indian startup press: ${source}`);
  }
  return { matched: evidence.length > 0 || hasIndianStartupSource, evidence };
}

/**
 * Identify whether a funding story is an unverified rumor vs confirmed announcement.
 * @param {string} text
 * @returns {'confirmed' | 'unverified_rumor'}
 */
export function classifyVerificationStatus(text) {
  const s = compact(text);
  if (RUMOR_PATTERNS.some((re) => re.test(s))) return 'unverified_rumor';
  return 'confirmed';
}

function stripHtmlPreservingBreaks(html) {
  return decodeEntities(
    String(html || '')
      .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
      .replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote)>|<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, ' '),
  );
}

const FUNDING_VERB_CONTEXT_RE = /\b(?:raises?|raised|secures?|secured|closes?|closed|bags?|bagged|nets?|netted|lands?|landed|mops?\s+up|mopped\s+up|receives?|received|announces?|announced|snags?|snagged)\b[^.;\n]{0,45}$/i;
const VALUATION_CONTEXT_RE = /\b(?:valu(?:ed|ation)\s+at|arr\b|revenue\b|market\s+cap|total\s+funding|previously\s+raised|earlier\s+raised)\b[^.;\n]{0,35}$/i;

function findMonetaryMatches(segment) {
  const s = compact(segment);
  if (!s) return [];
  const matches = [];
  const collect = (re, formatFn, currency) => {
    for (const m of s.matchAll(re)) {
      const idx = m.index ?? 0;
      const before = s.slice(Math.max(0, idx - 60), idx);
      let score = 0;
      if (FUNDING_VERB_CONTEXT_RE.test(before)) score += 20;
      if (VALUATION_CONTEXT_RE.test(before)) score -= 25;
      matches.push({
        index: idx,
        score,
        amount: formatFn(m),
        currency,
      });
    }
  };

  // INR prefixed forms (₹ / Rs / INR) — check before bare words
  collect(
    /(?:₹|Rs\.?|INR)\s*([\d,.]+)\s*(crores?|cr\.?|million|billion|lakhs?|mn|bn|m|b|k)?\b/gi,
    (m) => compact(m[0]).replace(/\bCr\.$/i, 'Cr'),
    'INR',
  );
  // USD prefixed with $
  collect(
    /\$\s*([\d,.]+)\s*(billion|million|mn|bn|m|b|k)?\b/gi,
    (m) => compact(m[0].replace(/\s+/g, ' ').replace(/^\$\s+/, '$')),
    'USD',
  );
  // USD code or spelled out
  collect(
    /\bUSD\s*([\d,.]+)\s*(billion|million|mn|bn|m|b|k)?\b/gi,
    (m) => compact(`$${m[1]}${m[2] ? ` ${m[2]}` : ''}`),
    'USD',
  );
  collect(
    /\b([\d,.]+)\s*(million|billion|mn|bn)\s*(?:dollars|usd)\b/gi,
    (m) => `$${m[1]} ${m[2]}`,
    'USD',
  );
  // Standalone Indian denomination words (e.g. "50 crore", "75 lakh")
  collect(
    /(?<![₹$\d.])\b([\d,.]+)\s*(crores?|lakhs?)\b/gi,
    (m) => `${m[1]} ${m[2]}`,
    'INR',
  );

  // Deduplicate overlapping matches at identical index; otherwise sort by score desc then earliest index asc.
  const byStart = new Map();
  for (const cand of matches) {
    const prev = byStart.get(cand.index);
    if (!prev || cand.amount.length > prev.amount.length) {
      byStart.set(cand.index, cand);
    }
  }
  return [...byStart.values()].sort((a, b) => (b.score - a.score) || (a.index - b.index));
}

function pickFundingRound(segment) {
  const s = compact(segment);
  if (!s) return '';
  const roundMatch = s.match(
    /\b(?:pre-seed|seed|pre-series\s+[a-h]\d?|series\s+[a-h]\d?|bridge|strategic\s+(?:round|investment|funding)|venture\s+(?:round|funding|debt|financing)|growth\s+(?:round|equity|funding))\b/i,
  );
  if (!roundMatch) return '';
  return roundMatch[0]
    .replace(/\s+/g, ' ')
    .replace(/\bseries\b/i, 'Series')
    .replace(/\bpre-seed\b/i, 'Pre-Seed')
    .replace(/\bpre-series\b/i, 'Pre-Series')
    .replace(/\bseed\b/i, 'Seed')
    .replace(/\bventure\b/i, 'Venture')
    .replace(/\bbridge\b/i, 'Bridge')
    .replace(/\bgrowth\b/i, 'Growth')
    .replace(/\bstrategic\b/i, 'Strategic');
}

/**
 * Extract disclosed funding currency + amount + round + investors where stated.
 * Preserves the headline amount & currency when present instead of letting
 * secondary figures from article body text override it.
 * Supports USD ($ / USD / million dollars) and INR (₹ / Rs / INR / crore / lakh).
 * @param {string} text
 * @param {string} [title='']
 */
export function extractExtendedFundingDetails(text, title = '') {
  const cleanTitle = compact(stripHtmlPreservingBreaks(title));
  const rawWithBreaks = stripHtmlPreservingBreaks(text);
  const raw = compact(rawWithBreaks);

  const titleMoney = findMonetaryMatches(cleanTitle)[0];
  const bodyMoney = findMonetaryMatches(raw)[0];
  const chosenMoney = titleMoney || bodyMoney || null;

  const amount = chosenMoney ? chosenMoney.amount : '';
  const currency = chosenMoney ? chosenMoney.currency : '';
  const round = pickFundingRound(cleanTitle) || pickFundingRound(raw);

  const investors = [];
  const invPattern = /\b(?:led\s+by|backed\s+by|with\s+participation\s+from)\s+([^.;\r\n]{2,70})/gi;
  const invLines = `${cleanTitle}\n${rawWithBreaks}`;
  for (const m of invLines.matchAll(invPattern)) {
    const snippet = compact(m[1])
      .replace(/\b(?:raises?|raised|secured|in\s+series|in\s+a?\s*seed|in\s+pre-?seed|to\s+expand|for\s+its|and\s+other\s+investors|and\s+existing\s+investors|among\s+others).*$/i, '')
      .replace(/[,:;]+$/, '')
      .trim();
    if (snippet && snippet.length >= 2 && !investors.includes(snippet)) investors.push(snippet);
    if (investors.length >= 3) break;
  }

  return { amount, currency, round, investors };
}

/**
 * Detect Indian office, GCC, hub, or engineering hiring expansion announcements.
 * Distinguishes confirmed hiring vs general business expansion.
 * @param {string} title
 * @param {string} text
 * @param {string} [source]
 */
export function classifyExpansionItem(title, text, source = '') {
  const combined = `${compact(title)} ${compact(text)}`;
  if (!combined) return null;
  if (NON_TECH_EXPANSION_EXCLUSIONS.some((re) => re.test(combined))) {
    // Retail/manufacturing expansion is ignored unless software engineering hiring is explicit.
    if (!/\b(?:software|engineering|tech(?:nology)?\s+hub|gcc|r&d)\b/i.test(combined)) return null;
  }

  const india = extractIndiaEvidence(combined, source);
  if (!india.matched) return null;

  let expansionType = '';
  for (const { type, re } of EXPANSION_PATTERNS) {
    if (re.test(combined)) {
      expansionType = type;
      break;
    }
  }
  if (!expansionType) return null;

  const hiringConfirmed = HIRING_CONFIRMATION_RE.test(combined);
  const locationMatch = combined.match(/\b(Bengaluru|Bangalore|Hyderabad|Pune|Chennai|Gurugram|Gurgaon|Noida|Mumbai|Delhi NCR|India)\b/i);
  const location = locationMatch ? locationMatch[1] : 'India';

  return {
    expansion_type: expansionType,
    location,
    hiring_confirmed: hiringConfirmed,
    category: hiringConfirmed ? 'confirmed_hiring_announcement' : 'general_business_expansion',
    india_evidence: india.evidence,
  };
}

/**
 * Extract company name from an expansion headline when phrased cleanly.
 * @param {string} title
 * @returns {string}
 */
export function extractCompanyFromExpansionTitle(title) {
  const t = compact(decodeEntities(String(title || '')))
    .replace(/\s+\|\s+.*$/, '')
    .replace(/\s+-\s+(Inc42|YourStory|Entrackr|ET Tech|Economic Times|TechCrunch|PR Newswire).*$/i, '');
  const patterns = [
    /^([A-Z][A-Za-z0-9&.\- ]{1,55}?)\s+(?:opens?|opening|launches?|launching|expands?|expanding|sets?\s+up|to\s+open|to\s+set\s+up|to\s+hire|plans?\s+to\s+hire|unveils?|establishes?|announces?)\b/,
  ];
  for (const re of patterns) {
    const m = t.match(re);
    if (m?.[1]) {
      const name = compact(m[1]).replace(/'s$/i, '');
      if (name.length >= 2 && name.length <= 60 && !/^(how|why|inside|this|these|indian|india|global)\b/i.test(name)) {
        return name;
      }
    }
  }
  return '';
}

/**
 * Normalize a hostname by stripping leading www. and brackets.
 * @param {string} hostOrUrl
 */
export function registrableHost(hostOrUrl) {
  if (!hostOrUrl) return '';
  let host = String(hostOrUrl).trim().toLowerCase();
  if (host.includes('://')) {
    try { host = new URL(host).hostname.toLowerCase(); } catch { return ''; }
  }
  host = host.replace(/^\[|\]$/g, '').replace(/^www\./, '');
  if (!host || isIP(host)) return '';
  if (host === 'localhost' || /\.(?:localhost|local|internal|arpa|home\.arpa)$/i.test(host)) return '';
  return host;
}

/**
 * Extract root registrable label suffix check for corporate domain matching.
 * Allows exact match or subdomain match (careers.razorpay.com <-> razorpay.com).
 * @param {string} emailHost
 * @param {string} companyDomain
 * @param {string[]} [authorizedDomains]
 */
export function verifyEmailDomainOwnership(emailHost, companyDomain, authorizedDomains = []) {
  const eh = registrableHost(emailHost);
  const cd = registrableHost(companyDomain);
  if (!eh || PERSONAL_EMAIL_DOMAINS.has(eh)) return { verified: false, basis: '' };
  if (cd && (eh === cd || eh.endsWith(`.${cd}`))) {
    return { verified: true, basis: `employer_domain:${cd}` };
  }
  if (cd) {
    // Allow sibling corporate host under same apex when domain shares >=2 trailing labels (e.g., jobs.corp.in vs careers.corp.in)
    const eParts = eh.split('.');
    const cParts = cd.split('.');
    if (eParts.length >= 2 && cParts.length >= 2 && eParts.slice(-2).join('.') === cParts.slice(-2).join('.')) {
      return { verified: true, basis: `shared_apex:${cParts.slice(-2).join('.')}` };
    }
  }
  for (const auth of authorizedDomains || []) {
    const ad = registrableHost(auth);
    if (ad && (eh === ad || eh.endsWith(`.${ad}`))) {
      return { verified: true, basis: `authorized_partner:${ad}` };
    }
  }
  return { verified: false, basis: '' };
}

/**
 * Conservatively extract verified public recruitment emails from HTML or plain text
 * belonging to an official employer page or job description. Never guesses addresses.
 *
 * @param {string} htmlOrText
 * @param {object} opts
 * @param {string} opts.sourceUrl
 * @param {string} [opts.companyDomain]
 * @param {string[]} [opts.authorizedDomains]
 * @returns {{ email: string, localPart: string, domain: string, priority: number, source_url: string, verification_basis: string }[]}
 */
export function extractVerifiedRecruitmentEmails(htmlOrText, { sourceUrl, companyDomain = '', authorizedDomains = [] } = {}) {
  const raw = decodeEntities(String(htmlOrText || ''));
  if (!raw || !sourceUrl) return [];

  let inferredDomain = companyDomain;
  if (!inferredDomain) {
    try {
      const h = new URL(sourceUrl).hostname.toLowerCase();
      // Only infer employer domain from the page URL when it's not a shared ATS host.
      if (!/(greenhouse\.io|lever\.co|ashbyhq\.com|myworkdayjobs\.com|smartrecruiters\.com|workable\.com|keka\.com|kula\.ai|zohorecruit\.)/i.test(h)) {
        inferredDomain = h;
      }
    } catch {
      return [];
    }
  }

  const candidates = new Map();
  // Match mailto: links and visible ASCII emails cleanly.
  const emailRe = /(?:mailto:)?([a-z0-9][a-z0-9._+-]{0,63})@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+)/gi;
  for (const match of raw.matchAll(emailRe)) {
    const localPart = match[1].toLowerCase();
    const domain = match[2].toLowerCase();
    const email = `${localPart}@${domain}`;

    // Skip image/asset false hits or boilerplate examples.
    if (/\.(png|jpg|jpeg|gif|svg|webp|css|js)$/i.test(domain)) continue;
    if (domain === 'example.com' || domain === 'example.org' || domain === 'sentry.io') continue;
    if (NON_RECRUITMENT_PREFIX_RE.test(localPart)) continue;

    // Require recruitment-oriented local part (either exact prefix or prefix+tag/region like careers.india@).
    const idx = RECRUITMENT_LOCAL_PREFIXES.findIndex(
      (prefix) => localPart === prefix || localPart.startsWith(`${prefix}.`) || localPart.startsWith(`${prefix}-`) || localPart.startsWith(`${prefix}_`),
    );
    if (idx === -1) continue;

    const ownership = verifyEmailDomainOwnership(domain, inferredDomain, authorizedDomains);
    if (!ownership.verified) continue;

    if (!candidates.has(email)) {
      candidates.set(email, {
        email,
        localPart,
        domain,
        priority: idx,
        source_url: sourceUrl,
        verification_basis: ownership.basis,
      });
    }
  }

  return [...candidates.values()].sort((a, b) => a.priority - b.priority || a.email.localeCompare(b.email));
}

const PRIMARY_SKILLS = [
  { label: 'Java', re: /\bjava\b(?!script)/i },
  { label: 'Spring Boot', re: /\bspring\s*boot\b|\bspring\s+framework\b/i },
  { label: 'Microservices', re: /\bmicroservices?\b/i },
  { label: 'REST APIs', re: /\brest(?:ful)?\s*apis?\b|\brest\b/i },
  { label: 'React', re: /\breact(?:\.js|js)?\b/i },
  { label: 'Next.js', re: /\bnext\.?js\b/i },
  { label: 'TypeScript', re: /\btypescript\b/i },
  { label: 'JavaScript', re: /\bjavascript\b|\becmascript\b/i },
  { label: 'SQL', re: /\bsql\b|\bmysql\b/i },
];

const SECONDARY_SKILLS = [
  { label: 'Angular', re: /\bangular\b/i },
  { label: 'Node.js', re: /\bnode\.?js\b/i },
  { label: 'PostgreSQL', re: /\bpostgres(?:ql)?\b/i },
  { label: 'MongoDB', re: /\bmongodb\b/i },
  { label: 'HTML', re: /\bhtml5?\b/i },
  { label: 'CSS', re: /\bcss3?\b/i },
  { label: 'Tailwind CSS', re: /\btailwind(?:\s*css)?\b/i },
  { label: 'Git', re: /\bgit\b(?!hub)/i },
  { label: 'GitHub', re: /\bgithub\b/i },
  { label: 'CI/CD', re: /\bci\s*\/\s*cd\b|\bci-cd\b/i },
];

const EXTRA_REQUIRED_SKILLS = [
  { label: 'Python', re: /\bpython\b/i },
  { label: 'Go', re: /\bgolang\b|\bgo\s+(?:language|developer|engineer|backend)\b/i },
  { label: 'AWS', re: /\baws\b|\bamazon web services\b/i },
  { label: 'Kubernetes', re: /\bkubernetes\b|\bk8s\b/i },
  { label: 'Docker', re: /\bdocker\b/i },
  { label: 'Kafka', re: /\bkafka\b/i },
  { label: 'Redis', re: /\bredis\b/i },
  { label: 'GraphQL', re: /\bgraphql\b/i },
];

/**
 * Compute rule-based required/matching/missing skill arrays from JD/title text
 * against the candidate's primary & secondary stack (strictly non-AI heuristic).
 * @param {string} title
 * @param {string} [description]
 */
export function matchCandidateSkills(title, description = '') {
  const haystack = `${compact(title)} ${compact(stripHtmlTags(description))}`;
  const matching = [];
  const required = [];
  const missing = [];

  for (const s of [...PRIMARY_SKILLS, ...SECONDARY_SKILLS]) {
    if (s.re.test(haystack)) {
      matching.push(s.label);
      required.push(s.label);
    }
  }
  for (const s of EXTRA_REQUIRED_SKILLS) {
    if (s.re.test(haystack)) {
      required.push(s.label);
      missing.push(s.label);
    }
  }
  return { required, matching, missing };
}
