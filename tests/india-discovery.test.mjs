// tests/india-discovery.test.mjs — offline unit tests for Phase 5A–5F helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dirname, join } from 'node:path';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const spec = (rel) => pathToFileURL(join(ROOT, rel)).href;

const {
  extractVerifiedRecruitmentEmails,
  verifyEmailDomainOwnership,
  classifyVerificationStatus,
  extractExtendedFundingDetails,
  classifyExpansionItem,
  matchCandidateSkills,
} = await import(spec('lib/discovery-enrichment.mjs'));
const { buildCandidates, buildExpansionCandidates, parseRssItems } = await import(spec('company-funded.mjs'));
const { evaluateDiscoveredJob, deduplicateDiscoveredJobs, inspectCustomPortalHtml, syncConfirmedJobsToPipeline } = await import(spec('discover-india.mjs'));
const {
  classifyBoardError,
  recordBoardAvailable,
  recordBoardUnavailable,
  shouldSkipCachedBoard,
  saveBoardAvailability,
  loadBoardAvailability,
  summarizeBoardAvailability,
} = await import(spec('lib/board-availability-cache.mjs'));
const { renderDailyDigest } = await import(spec('lib/daily-digest.mjs'));
const { buildTitleFilter } = await import(spec('title-keywords.mjs'));
const { buildLocationFilter, buildCountryEligibilityFilter } = await import(spec('scan.mjs'));

test('funding extraction supports INR/USD Indian sources, rumor rejection, and source deduplication', () => {
  const detailsInr = extractExtendedFundingDetails('ZFunds raises ₹50 Cr in Series A round led by Stellaris Venture Partners <img src="https://img-cdn.example/x.jpg"/>');
  assert.equal(detailsInr.amount, '₹50 Cr');
  assert.equal(detailsInr.currency, 'INR');
  assert.equal(detailsInr.round, 'Series A');
  assert.equal(detailsInr.investors[0], 'Stellaris Venture Partners');

  assert.equal(classifyVerificationStatus('Startup X in talks to raise $20M from VCs'), 'unverified_rumor');
  assert.equal(classifyVerificationStatus('Startup X reportedly plans to raise $10M'), 'unverified_rumor');
  assert.equal(classifyVerificationStatus('Oolka raises $45 Mn in Series B round led by Bessemer'), 'confirmed');

  const items = [
    ...parseRssItems(`<?xml version="1.0"?><rss><channel>
      <item>
        <title>Frido raises Rs 250 Cr in Series A from Claypond Capital</title>
        <link>https://yourstory.com/2026/12/frido</link>
        <pubDate>Thu, 10 Dec 2026 09:00:00 +0000</pubDate>
        <description>Pune-based brand https://frido.in expanding.</description>
      </item>
      <item>
        <title>RumorCo in talks to raise $15M Series A</title>
        <link>https://inc42.com/buzz/rumorco</link>
        <pubDate>Thu, 10 Dec 2026 09:00:00 +0000</pubDate>
        <description>Bengaluru startup reportedly in talks.</description>
      </item>
    </channel></rss>`, { source: 'inc42' }),
    ...parseRssItems(`<?xml version="1.0"?><rss><channel>
      <item>
        <title>Frido Raises ₹250 Cr To Expand in Bengaluru</title>
        <link>https://inc42.com/buzz/frido</link>
        <pubDate>Fri, 11 Dec 2026 06:00:00 +0000</pubDate>
        <description>Bengaluru team expansion.</description>
      </item>
    </channel></rss>`, { source: 'inc42' }),
  ];

  const now = new Date('2026-12-11T12:00:00Z');
  const candidates = buildCandidates(items, { days: 30, region: 'india', excludeRumors: true, now, limit: 10 });
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].company, 'Frido');
  assert.equal(candidates[0].verification_status, 'confirmed');
  assert.equal(candidates[0].funding.sources.length, 2);
  assert.equal(candidates[0].announcement_date, '2026-12-10');
  assert.equal(candidates[0].discovered_at, '2026-12-11');

  // Regression tests for INR / crore / lakh / USD / million and multi-figure articles (QpiAI, The Healthy Binge)
  const qpiai = extractExtendedFundingDetails(
    '<p>Bengaluru startup QpiAI has raised Rs 50 Cr from Pennives Venture. Earlier, it had secured $32 million across prior tranches.</p>',
    'Exclusive: QpiAI raises Rs 50 Cr from Pennives and other investors',
  );
  assert.equal(qpiai.amount, 'Rs 50 Cr');
  assert.equal(qpiai.currency, 'INR');
  assert.equal(qpiai.round, '');

  const healthyBinge = extractExtendedFundingDetails(
    '<p>Pune snacking startup raised Rs 7.5 Cr in seed round led by Avacado LLC.</p><p>The company previously targeted $9 million revenue across Bengaluru and India.</p>',
    'The Healthy Binge raises Rs 7.5 Cr in seed round led by Avacado LLC',
  );
  assert.equal(healthyBinge.amount, 'Rs 7.5 Cr');
  assert.equal(healthyBinge.currency, 'INR');
  assert.equal(healthyBinge.round, 'Seed');
  assert.equal(healthyBinge.investors[0], 'Avacado LLC');

  const lakhRound = extractExtendedFundingDetails('DevCo raises ₹75 lakh in pre-seed round led by Campus Fund');
  assert.equal(lakhRound.amount, '₹75 lakh');
  assert.equal(lakhRound.currency, 'INR');
  assert.equal(lakhRound.round, 'Pre-Seed');

  const multiNoHeadline = extractExtendedFundingDetails(
    'India SaaS Co closed INR 120 crore Series B at a valuation of $150 million. Earlier raised $8 million.',
    'India SaaS Co announces fresh capital',
  );
  assert.equal(multiNoHeadline.amount, 'INR 120 crore');
  assert.equal(multiNoHeadline.currency, 'INR');
  assert.equal(multiNoHeadline.round, 'Series B');

  const usdHeadline = extractExtendedFundingDetails('AcmeCloud secures $25 million in Series A funding', 'AcmeCloud raises $25M Series A');
  assert.equal(usdHeadline.amount, '$25M');
  assert.equal(usdHeadline.currency, 'USD');
});

test('expansion classifier separates confirmed hiring announcements from general business expansion', () => {
  const hiring = classifyExpansionItem(
    'Acme Tech opens new Bengaluru engineering center, to hire 200 developers',
    'The India GCC will recruit backend and full-stack software engineers.',
    'yourstory',
  );
  assert.ok(hiring);
  assert.equal(hiring.hiring_confirmed, true);
  assert.equal(hiring.category, 'confirmed_hiring_announcement');

  const generalOnly = classifyExpansionItem(
    'BetaCorp opens new Bengaluru office',
    'BetaCorp announced a new office space for regional partnerships.',
    'inc42',
  );
  assert.ok(generalOnly);
  assert.equal(generalOnly.hiring_confirmed, false);
  assert.equal(generalOnly.category, 'general_business_expansion');

  const manufacturing = classifyExpansionItem(
    'SolarCo raises $10M to set up solar manufacturing facility in India',
    'Plant construction begins next quarter.',
    'entrackr',
  );
  assert.equal(manufacturing, null);

  const expanded = buildExpansionCandidates([
    {
      source: 'inc42',
      title: 'Acme Tech launches Bengaluru tech hub, plans to hire 100 engineers',
      url: 'https://inc42.com/buzz/acmetech-hub',
      observedDate: { value: '2026-12-09', precision: 'day', date: new Date('2026-12-09T00:00:00Z') },
      text: 'Bengaluru hub hiring Java and React developers.',
    },
  ], { days: 30, now: new Date('2026-12-11T12:00:00Z') });
  assert.equal(expanded.length, 1);
  assert.equal(expanded[0].hiring_confirmed, true);
});

test('recruitment email extractor enforces employer domain ownership and rejects support/personal emails', () => {
  const html = `
    <p>Contact customer care at support@razorpay.com or sales@razorpay.com.</p>
    <p>Recruitment: send applications to careers@razorpay.com or talent@razorpay.com.</p>
    <p>Do not trust fake@gmail.com or hr@attacker-domain.org.</p>
  `;
  const verified = extractVerifiedRecruitmentEmails(html, {
    sourceUrl: 'https://razorpay.com/careers',
    companyDomain: 'razorpay.com',
  });
  assert.deepEqual(verified.map((v) => v.email), ['careers@razorpay.com', 'talent@razorpay.com']);
  assert.equal(verified[0].source_url, 'https://razorpay.com/careers');
  assert.equal(verifyEmailDomainOwnership('gmail.com', 'razorpay.com').verified, false);
  assert.equal(verifyEmailDomainOwnership('jobs.razorpay.com', 'razorpay.com').verified, true);
});

test('vacancy evaluation separates verified <=72h dates from undated jobs, labels >4y stretch, and deduplicates across channels', () => {
  const titleFilter = buildTitleFilter({
    positive: ['Software Engineer', 'word:SDE', 'Java Developer', 'React Developer'],
    negative: ['word:Intern', 'word:Staff unless Member of Technical Staff'],
  });
  const locFilter = buildLocationFilter({
    always_allow: ['India'],
    allow: ['India', 'Bengaluru', 'Bangalore', 'Worldwide'],
    block: ['United States', 'Europe', 'EMEA'],
    remote_title_fallback: false,
  });
  const eligFilter = buildCountryEligibilityFilter({ exclusionary: ['us only'] }, 'India');
  const nowMs = Date.parse('2026-12-11T12:00:00Z');

  const fresh = evaluateDiscoveredJob({
    company: 'Acme India',
    title: 'SDE 1 (Java / Spring Boot)',
    location: 'Bengaluru, India',
    url: 'https://jobs.acmeindia.in/1?utm_source=scan',
    postedAt: Date.parse('2026-12-10T10:00:00Z'),
    description: '2-4 years experience with Java, Spring Boot, Microservices, React, SQL.',
    source_channel: 'Channel 1',
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(fresh.kept, true);
  assert.equal(fresh.has_verified_date, true);
  assert.equal(fresh.is_stretch, false);

  const undated = evaluateDiscoveredJob({
    company: 'Acme India',
    title: 'React Developer',
    location: 'Remote - India',
    url: 'https://jobs.acmeindia.in/2',
    description: '2 years experience in React and TypeScript.',
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(undated.kept, true);
  assert.equal(undated.has_verified_date, false);
  assert.equal(undated.job.posting_date, '');

  const stretch = evaluateDiscoveredJob({
    company: 'Acme India',
    title: 'Software Engineer',
    location: 'Bengaluru, India',
    url: 'https://jobs.acmeindia.in/3',
    postedAt: Date.parse('2026-12-10T10:00:00Z'),
    description: 'Minimum 5+ years of backend software development experience required.',
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(stretch.kept, true);
  assert.equal(stretch.is_stretch, true);

  const stale = evaluateDiscoveredJob({
    company: 'Acme India',
    title: 'Software Engineer',
    location: 'Bengaluru, India',
    url: 'https://jobs.acmeindia.in/4',
    postedAt: Date.parse('2026-12-01T10:00:00Z'),
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(stale.kept, false);
  assert.equal(stale.reason, 'age_over_3d');

  const deduped = deduplicateDiscoveredJobs([fresh.job, { ...fresh.job, url: 'https://jobs.acmeindia.in/1', source_channel: 'Channel 2' }]);
  assert.equal(deduped.length, 1);

  const skills = matchCandidateSkills('Full-Stack Java Developer', 'Spring Boot, Microservices, React, Next.js, TypeScript, Kafka');
  assert.ok(skills.matching.includes('Java') && skills.matching.includes('Spring Boot') && skills.matching.includes('React'));
  assert.ok(skills.missing.includes('Kafka'));
});

test('daily digest generator includes all 10 required sections and separates zero-match explanations cleanly', () => {
  const zeroReport = renderDailyDigest({
    generated_at: '2026-12-11',
    summary: { filtering_explanation: 'Excluded 500 by title.', zero_match_reason: 'All matching postings were >3 days old.' },
    funded_companies: [],
    expanding_companies: [],
    confirmed_72h_jobs: [],
    high_priority_matches: [],
    stretch_opportunities: [],
    unverified_date_jobs: [],
    companies_to_monitor: [],
    verified_recruitment_contacts: [],
    source_diagnostics: [],
  });
  for (let i = 1; i <= 10; i++) {
    assert.match(zeroReport, new RegExp(`## ${i}\\. `));
  }
  assert.match(zeroReport, /No confirmed jobs with explicit posting dates within the last 72 hours/);
  assert.match(zeroReport, /Not publicly available/);

  const customInspected = inspectCustomPortalHtml(
    `<script type="application/ld+json">{"@type":"JobPosting","title":"Java Developer","url":"https://corp.in/j/1","datePosted":"2026-12-10"}</script>`,
    'https://corp.in/careers',
    'Corp In',
  );
  assert.equal(customInspected.jobs.length, 1);
  assert.equal(customInspected.method, 'json_ld');
  assert.equal(customInspected.jobs[0].dateOnly, true);
});

test('date-only handling, pipeline deduplication sync, and board availability cache behave consistently', async (t) => {
  const titleFilter = buildTitleFilter({ positive: ['Software Engineer', 'Java Developer'], negative: ['word:Intern'] });
  const locFilter = buildLocationFilter({ always_allow: ['India'], allow: ['Bengaluru', 'India'], block: ['US'], remote_title_fallback: false });
  const eligFilter = buildCountryEligibilityFilter({ exclusionary: ['us only'] }, 'India');
  const nowMs = Date.parse('2026-12-11T19:00:00Z');

  // Date-only 3 calendar days ago ('2026-12-08') stays eligible regardless of UTC hour.
  const dateOnlyIn = evaluateDiscoveredJob({
    company: 'Acme',
    title: 'Software Engineer',
    location: 'Bengaluru, India',
    url: 'https://acme.example/jobs/d1',
    postedAt: '2026-12-08',
    dateOnly: true,
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(dateOnlyIn.kept, true);
  assert.equal(dateOnlyIn.has_verified_date, true);
  assert.equal(dateOnlyIn.job.posting_date, '2026-12-08');

  // Date-only 4 calendar days ago ('2026-12-07') is excluded.
  const dateOnlyOut = evaluateDiscoveredJob({
    company: 'Acme',
    title: 'Software Engineer',
    location: 'Bengaluru, India',
    url: 'https://acme.example/jobs/d2',
    postedAt: '2026-12-07',
    dateOnly: true,
  }, { titleFilter, locFilter, eligFilter, maxAgeDays: 3, nowMs });
  assert.equal(dateOnlyOut.kept, false);
  assert.equal(dateOnlyOut.reason, 'age_over_3d');

  // Safe pipeline sync deduplicates against existing pipeline.md & repeated sync calls
  const tmpDir = mkdtempSync(join(tmpdir(), 'co-sync-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const pipelinePath = join(tmpDir, 'pipeline.md');
  const scanHistoryPath = join(tmpDir, 'scan-history.tsv');
  writeFileSync(pipelinePath, '# Pipeline\n\n## Pending\n\n- [ ] https://acme.example/jobs/existing | ExistingCo | Software Engineer\n\n## Processed\n', 'utf-8');

  const seenUrls = new Set(['https://acme.example/jobs/existing']);
  const firstSync = await syncConfirmedJobsToPipeline([
    { ...dateOnlyIn.job, url: 'https://acme.example/jobs/existing' },
    dateOnlyIn.job,
  ], { today: '2026-12-11', seenUrls, pipelinePath, scanHistoryPath });
  assert.equal(firstSync.added, 1);
  const secondSync = await syncConfirmedJobsToPipeline([dateOnlyIn.job], {
    today: '2026-12-11',
    seenUrls: new Set(),
    pipelinePath,
    scanHistoryPath,
  });
  assert.equal(secondSync.added, 0);
  const written = readFileSync(pipelinePath, 'utf-8');
  assert.match(written, /https:\/\/acme\.example\/jobs\/d1/);

  // Board availability classification & cache persistence
  assert.equal(classifyBoardError({ status: 404, message: 'HTTP 404' }), 'obsolete_404');
  assert.equal(classifyBoardError({ status: 429, message: 'HTTP 429 Too Many Requests' }), 'rate_limited_429');
  assert.equal(classifyBoardError({ message: 'workday: acquirebpo confirmed dead (maintenance page)' }), 'confirmed_dead');
  assert.equal(classifyBoardError({ name: 'AbortError', message: 'Request timed out' }), 'timeout');

  const cacheFile = join(tmpDir, 'board-avail.json');
  const entries = loadBoardAvailability(cacheFile);
  const baseNow = Date.parse('2026-12-11T02:00:00Z');
  recordBoardUnavailable(entries, 'lever', 'dead-co', { status: 404, message: 'HTTP 404 Not Found' }, baseNow);
  recordBoardUnavailable(entries, 'workday', 'cf-co', { status: 429, message: 'HTTP 429 Too Many Requests' }, baseNow);
  recordBoardAvailable(entries, 'greenhouse', 'good-co', baseNow);
  saveBoardAvailability(cacheFile, entries, baseNow);

  const reloaded = loadBoardAvailability(cacheFile);
  assert.equal(shouldSkipCachedBoard(reloaded, 'lever', 'dead-co', baseNow + 3600_000), true);
  assert.equal(shouldSkipCachedBoard(reloaded, 'workday', 'cf-co', baseNow + 3600_000), true);
  assert.equal(shouldSkipCachedBoard(reloaded, 'workday', 'cf-co', baseNow + 13 * 3600_000), false);
  assert.equal(shouldSkipCachedBoard(reloaded, 'greenhouse', 'good-co', baseNow + 3600_000), false);
  const counts = summarizeBoardAvailability(reloaded);
  assert.equal(counts.obsolete_404, 1);
  assert.equal(counts.rate_limited_429, 1);
  assert.equal(counts.verified, 1);
});
