// @ts-check
/**
 * Consolidated daily markdown digest generator (Phase 5F).
 * Pure formatter: takes structured discovery output and renders
 * `reports/daily-digest-YYYY-MM-DD.md` with all 10 required sections.
 * Never fabricates jobs; clearly distinguishes AI-evaluated scores from
 * rule-based skill matches and unknown posting dates from <=72h confirmed dates.
 */

function mdCell(value) {
  return String(value ?? '')
    .replace(/\\/g, '\\\\')
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function safeUrl(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href.replace(/[<>\s]/g, encodeURIComponent);
  } catch {
    return '';
  }
}

function renderJobCard(job, lines) {
  const url = safeUrl(job.url);
  const evidenceUrls = (job.evidence_urls || (url ? [url] : [])).map(safeUrl).filter(Boolean);
  const scoreDisplay = job.ai_evaluated && typeof job.match_score === 'number'
    ? `${job.match_score}/5 (AI-evaluated)`
    : 'Not AI-evaluated (rule-based skill match only)';
  const fundingDisplay = job.funding_or_expansion || 'None detected in last 30 days';
  const emailDisplay = job.recruitment_email
    ? `${mdCell(job.recruitment_email)} (source: ${safeUrl(job.recruitment_email_source) || 'official page'})`
    : 'Not publicly available';

  lines.push(`### ${mdCell(job.company)} — ${mdCell(job.title)}`);
  lines.push('');
  lines.push(`- **Company name:** ${mdCell(job.company)}`);
  lines.push(`- **Job title:** ${mdCell(job.title)}`);
  lines.push(`- **Location:** ${mdCell(job.location || 'Not stated')}`);
  lines.push(`- **Remote eligibility:** ${mdCell(job.remote_eligibility || 'Not explicitly remote')}`);
  lines.push(`- **Posting date:** ${mdCell(job.posting_date || 'Unknown (unverified posting date)')}`);
  lines.push(`- **Required experience:** ${mdCell(job.required_experience || 'Not explicitly stated')}`);
  lines.push(`- **Required skills:** ${job.required_skills?.length ? job.required_skills.map(mdCell).join(', ') : 'None extracted from listing'}`);
  lines.push(`- **Matching skills:** ${job.matching_skills?.length ? job.matching_skills.map(mdCell).join(', ') : 'None extracted from listing'}`);
  lines.push(`- **Missing skills:** ${job.missing_skills?.length ? job.missing_skills.map(mdCell).join(', ') : 'None flagged'}`);
  lines.push(`- **Resume match score out of 5:** ${scoreDisplay}`);
  lines.push(`- **Funding or expansion information:** ${mdCell(fundingDisplay)}`);
  lines.push(`- **Direct application URL:** ${url || 'Not available'}`);
  lines.push(`- **Verified recruitment email:** ${emailDisplay}`);
  lines.push(`- **Evidence source URLs:** ${evidenceUrls.length ? evidenceUrls.join(', ') : 'None'}`);
  lines.push(`- **Application priority:** ${mdCell(job.priority || 'Review')}`);
  if (job.source_channel) lines.push(`- **Discovery channel:** ${mdCell(job.source_channel)}`);
  lines.push('');
}

/**
 * Render all 10 required sections of `reports/daily-digest-YYYY-MM-DD.md`.
 * @param {any} data
 * @returns {string}
 */
export function renderDailyDigest(data) {
  const lines = [];
  const date = mdCell(data.generated_at || '');
  const summary = data.summary || {};
  const funded = Array.isArray(data.funded_companies) ? data.funded_companies : [];
  const expanding = Array.isArray(data.expanding_companies) ? data.expanding_companies : [];
  const confirmedJobs = Array.isArray(data.confirmed_72h_jobs) ? data.confirmed_72h_jobs : [];
  const highPriority = Array.isArray(data.high_priority_matches) ? data.high_priority_matches : [];
  const stretchJobs = Array.isArray(data.stretch_opportunities) ? data.stretch_opportunities : [];
  const unverifiedJobs = Array.isArray(data.unverified_date_jobs) ? data.unverified_date_jobs : [];
  const monitorCompanies = Array.isArray(data.companies_to_monitor) ? data.companies_to_monitor : [];
  const contacts = Array.isArray(data.verified_recruitment_contacts) ? data.verified_recruitment_contacts : [];
  const diagnostics = Array.isArray(data.source_diagnostics) ? data.source_diagnostics : [];

  const prefLine = mdCell(
    data.preferences_summary ||
      'Bengaluru / Bangalore & India-eligible remote | Full-time | 1–4 yrs target experience (stretch >4 yrs labeled separately)',
  );
  lines.push(`# Daily Job Discovery Digest — ${date}`);
  lines.push('');
  lines.push(`> Preferences: ${prefLine} | Posting window: ${data.max_age_days ?? 3} days (72h) | Funding/expansion window: ${data.funding_window_days ?? 30} days | Salary exclusion: disabled`);
  lines.push('');

  // 1. Executive summary
  lines.push('## 1. Executive Summary');
  lines.push('');
  lines.push(`- **Confirmed jobs posted within 72 hours:** ${confirmedJobs.length}`);
  lines.push(`- **High-priority resume matches:** ${highPriority.length}`);
  lines.push(`- **Stretch opportunities (>4 yrs experience):** ${stretchJobs.length}`);
  lines.push(`- **Jobs with unverified posting dates (separate review):** ${unverifiedJobs.length}`);
  lines.push(`- **Recently funded companies (30d, confirmed):** ${funded.length}`);
  lines.push(`- **Recently expanding companies (30d):** ${expanding.length}`);
  lines.push(`- **Verified public recruitment emails found:** ${contacts.length}`);
  if (summary.filtering_explanation) {
    lines.push(`- **Filtering summary:** ${mdCell(summary.filtering_explanation)}`);
  }
  lines.push('');

  // 2. Recently funded companies
  lines.push('## 2. Recently Funded Companies');
  lines.push('');
  if (funded.length === 0) {
    lines.push('No confirmed recently funded Indian companies matched within the 30-day window.');
  } else {
    lines.push('| # | Company | Announcement Date | Round | Amount | Investors | Verification | Official Website | Career Portal | Source URL |');
    lines.push('|---|---------|-------------------|-------|--------|-----------|--------------|------------------|---------------|------------|');
    funded.forEach((c, idx) => {
      lines.push(`| ${idx + 1} | ${mdCell(c.company)} | ${mdCell(c.announcement_date || c.discovered_at || 'Unknown')} | ${mdCell(c.round || '—')} | ${mdCell([c.amount, c.currency].filter(Boolean).join(' ') || 'Undisclosed')} | ${mdCell(c.investors?.join(', ') || 'Undisclosed')} | ${mdCell(c.verification_status || 'confirmed')} | ${safeUrl(c.official_website) || 'Not verified'} | ${safeUrl(c.career_portal_url) || 'Not resolved'} | ${safeUrl(c.source_url || c.funding?.sources?.[0]?.url) || '—'} |`);
    });
  }
  lines.push('');

  // 3. Recently expanding companies
  lines.push('## 3. Recently Expanding Companies');
  lines.push('');
  if (expanding.length === 0) {
    lines.push('No confirmed Indian engineering office, GCC, hub, or hiring drive announcements matched in public RSS/HN feeds within the 30-day window.');
  } else {
    lines.push('| # | Company | Announcement Date | Expansion Type | Location | Hiring Confirmed | Supporting Evidence | Career Portal | Source URL |');
    lines.push('|---|---------|-------------------|----------------|----------|------------------|---------------------|---------------|------------|');
    expanding.forEach((e, idx) => {
      lines.push(`| ${idx + 1} | ${mdCell(e.company)} | ${mdCell(e.announcement_date || 'Unknown')} | ${mdCell(e.expansion_type)} | ${mdCell(e.location)} | ${e.hiring_confirmed ? 'Yes (Hiring announced)' : 'No (General business expansion)'} | ${mdCell(e.supporting_evidence)} | ${safeUrl(e.career_portal_url) || 'Not resolved'} | ${safeUrl(e.source_url) || '—'} |`);
    });
  }
  lines.push('');

  // 4. Confirmed jobs posted within 72 hours
  lines.push('## 4. Confirmed Jobs Posted Within 72 Hours');
  lines.push('');
  if (confirmedJobs.length === 0) {
    lines.push(`No confirmed jobs with explicit posting dates within the last 72 hours passed all title, India location/remote eligibility, and deduplication checks. ${mdCell(summary.zero_match_reason || '')}`.trim());
    lines.push('');
  } else {
    for (const job of confirmedJobs) renderJobCard(job, lines);
  }

  // 5. High-priority resume matches
  lines.push('## 5. High-Priority Resume Matches');
  lines.push('');
  if (highPriority.length === 0) {
    lines.push('No evaluated or rule-matched high-priority jobs currently meet the active 72-hour confirmation criteria.');
    lines.push('');
  } else {
    for (const job of highPriority) renderJobCard(job, lines);
  }

  // 6. Stretch opportunities
  lines.push('## 6. Stretch Opportunities');
  lines.push('');
  if (stretchJobs.length === 0) {
    lines.push('No stretch opportunities (>4 years experience) surfaced in this run.');
    lines.push('');
  } else {
    for (const job of stretchJobs) renderJobCard(job, lines);
  }

  // 7. Jobs with unverified posting dates
  lines.push('## 7. Jobs With Unverified Posting Dates');
  lines.push('');
  lines.push('*These matching postings lack a verified publication timestamp from their source and are separated from confirmed 72-hour jobs (discovery date is never substituted for posting date).*');
  lines.push('');
  if (unverifiedJobs.length === 0) {
    lines.push('None surfaced in this run.');
    lines.push('');
  } else {
    for (const job of unverifiedJobs) renderJobCard(job, lines);
  }

  // 8. Companies to monitor
  lines.push('## 8. Companies to Monitor');
  lines.push('');
  if (monitorCompanies.length === 0) {
    lines.push('No additional companies queued for monitoring.');
  } else {
    lines.push('| # | Company | Category | Career Portal / Target URL | Workflow Mode | Status / Notes |');
    lines.push('|---|---------|----------|----------------------------|---------------|----------------|');
    monitorCompanies.forEach((m, idx) => {
      lines.push(`| ${idx + 1} | ${mdCell(m.company)} | ${mdCell(m.category)} | ${safeUrl(m.careers_url) || 'Unresolved'} | ${mdCell(m.workflow_mode)} | ${mdCell(m.status)} |`);
    });
  }
  lines.push('');

  // 9. Verified public recruitment contacts
  lines.push('## 9. Verified Public Recruitment Contacts');
  lines.push('');
  if (contacts.length === 0) {
    lines.push('Not publicly available on the inspected official company career/contact pages or job descriptions.');
  } else {
    lines.push('| # | Company | Recruitment Email | Verification Basis | Exact Source URL |');
    lines.push('|---|---------|-------------------|--------------------|------------------|');
    contacts.forEach((c, idx) => {
      lines.push(`| ${idx + 1} | ${mdCell(c.company)} | ${mdCell(c.email)} | ${mdCell(c.verification_basis)} | ${safeUrl(c.source_url) || '—'} |`);
    });
  }
  lines.push('');

  // 10. Failed sources and scan diagnostics
  lines.push('## 10. Failed Sources and Scan Diagnostics');
  lines.push('');
  if (diagnostics.length === 0) {
    lines.push('No channel failures or diagnostic warnings recorded.');
  } else {
    lines.push('| Channel / Source | Status | Details |');
    lines.push('|------------------|--------|---------|');
    for (const d of diagnostics) {
      lines.push(`| ${mdCell(d.source)} | ${mdCell(d.status)} | ${mdCell(d.detail)} |`);
    }
  }
  lines.push('');

  return `${lines.join('\n')}\n`;
}
