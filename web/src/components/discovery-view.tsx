"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  CalendarDays,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileText,
  Mail,
  RefreshCw,
  Rocket,
  Sparkles,
  TrendingUp,
} from "lucide-react";
import { PageFrame } from "@/components/page-frame";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ReportMarkdown } from "@/components/report-markdown";

type JobItem = {
  company: string;
  title: string;
  location: string;
  remote_eligibility: string;
  posting_date: string;
  required_experience: string;
  required_skills?: string[];
  matching_skills?: string[];
  missing_skills?: string[];
  ai_evaluated?: boolean;
  match_score?: number | null;
  funding_or_expansion?: string;
  url: string;
  recruitment_email?: string;
  recruitment_email_source?: string;
  evidence_urls?: string[];
  priority?: string;
  source_channel?: string;
};

type FundedItem = {
  company: string;
  official_website?: string;
  career_portal_url?: string;
  announcement_date?: string;
  discovered_at?: string;
  round?: string;
  amount?: string;
  currency?: string;
  investors?: string[];
  verification_status?: string;
  india_evidence?: string[];
  source_url?: string;
  funding?: { sources?: { url?: string; source?: string; title?: string; observed_date?: string }[] };
};

type ExpandingItem = {
  company: string;
  official_website?: string;
  career_portal_url?: string;
  announcement_date?: string;
  expansion_type: string;
  location: string;
  hiring_confirmed: boolean;
  supporting_evidence: string;
  source_url?: string;
};

type MonitorItem = {
  company: string;
  careers_url?: string;
  category: string;
  workflow_mode: string;
  status: string;
};

type ContactItem = {
  company: string;
  email: string;
  verification_basis: string;
  source_url: string;
};

type RunStateSummary = {
  timezone: string;
  scheduledTimeIst: string;
  status: string;
  lastRunStatus: string | null;
  lastSuccessfulDate: string | null;
  lastSuccessfulRunAt: string | null;
  lastCompletedOrPartialDate: string | null;
  nextScheduledRunAt: string | null;
  pendingCatchUp: boolean;
  missedDays: number;
  retryCount: number;
  maxRetries: number;
  nextRetryAt: string | null;
  retriesExhausted: boolean;
  lastError: string | null;
  recentErrors: { at: string; status: string; code: string; message: string }[];
};

type DiscoveryData = {
  discovery: {
    generated_at?: string;
    generated_iso?: string;
    max_age_days?: number;
    funding_window_days?: number;
    summary?: {
      total_unique_scanned?: number;
      filtering_explanation?: string;
      zero_match_reason?: string;
      channels?: Record<string, number>;
    };
    funded_companies?: FundedItem[];
    expanding_companies?: ExpandingItem[];
    confirmed_72h_jobs?: JobItem[];
    high_priority_matches?: JobItem[];
    stretch_opportunities?: JobItem[];
    unverified_date_jobs?: JobItem[];
    companies_to_monitor?: MonitorItem[];
    verified_recruitment_contacts?: ContactItem[];
    source_diagnostics?: { source: string; status: string; detail: string }[];
  } | null;
  funded: { companies?: FundedItem[]; expansions?: ExpandingItem[] } | null;
  digests: string[];
  activeDigestName: string | null;
  activeDigestContent: string;
  runState?: RunStateSummary;
};

function formatLocalTz(value: string | null | undefined, timeZone = "Asia/Kolkata"): string {
  if (!value) return "Not scheduled";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  try {
    return d.toLocaleString("en-IN", {
      timeZone,
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      timeZoneName: "short",
    });
  } catch {
    return d.toISOString();
  }
}

type TabKey = "jobs" | "funded" | "expanding" | "stretch" | "unverified" | "contacts" | "digest";

export function DiscoveryView({ initial }: { initial: DiscoveryData }) {
  const [data, setData] = useState<DiscoveryData>(initial);
  const [refreshing, setRefreshing] = useState(false);
  const [tab, setTab] = useState<TabKey>("jobs");
  const [channelFilter, setChannelFilter] = useState<string>("all");
  const [query, setQuery] = useState<string>("");
  const [digestName, setDigestName] = useState<string>(initial.activeDigestName ?? "");
  const [digestContent, setDigestContent] = useState<string>(initial.activeDigestContent ?? "");

  const d = data.discovery;
  const runState = data.runState;
  const fundedList = d?.funded_companies?.length ? d.funded_companies : data.funded?.companies ?? [];
  const expandingList = d?.expanding_companies?.length ? d.expanding_companies : data.funded?.expansions ?? [];
  const confirmedJobs = d?.confirmed_72h_jobs ?? [];
  const stretchJobs = d?.stretch_opportunities ?? [];
  const unverifiedJobs = d?.unverified_date_jobs ?? [];
  const contacts = d?.verified_recruitment_contacts ?? [];
  const monitors = d?.companies_to_monitor ?? [];

  const allChannels = useMemo(() => {
    const set = new Set<string>();
    for (const j of [...confirmedJobs, ...stretchJobs, ...unverifiedJobs]) {
      if (j.source_channel) set.add(j.source_channel);
    }
    return [...set];
  }, [confirmedJobs, stretchJobs, unverifiedJobs]);

  const filterJobs = (list: JobItem[]) =>
    list.filter((j) => {
      if (channelFilter !== "all" && j.source_channel !== channelFilter) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        const hay = `${j.company} ${j.title} ${j.location} ${(j.required_skills ?? []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

  const handleRefreshLatest = async () => {
    setRefreshing(true);
    try {
      const res = await fetch(`/api/discovery${digestName ? `?digest=${encodeURIComponent(digestName)}` : ""}`, { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as DiscoveryData;
        setData(json);
        setDigestName(json.activeDigestName ?? "");
        setDigestContent(json.activeDigestContent ?? "");
      }
    } catch {
      /* ignore local fetch failure */
    } finally {
      setRefreshing(false);
    }
  };

  const handleDigestSelect = async (name: string) => {
    setDigestName(name);
    try {
      const res = await fetch(`/api/discovery?digest=${encodeURIComponent(name)}`, { cache: "no-store" });
      if (res.ok) {
        const json = await res.json();
        setDigestContent(json.activeDigestContent ?? "");
      }
    } catch {
      /* ignore network failure on local view */
    }
  };

  return (
    <PageFrame width="wide">
      <header className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.2em] text-brand-text">
            Operations / India Discovery &amp; Digest
          </p>
          <h1 className="mt-2 font-display text-3xl tracking-tight text-landing sm:text-4xl">
            Funding, expansion &amp; 72h vacancy radar
          </h1>
          <p className="mt-2 max-w-2xl text-sm leading-6 text-muted">
            Regional &amp; remote discovery ({d?.max_age_days ?? 3}-day confirmed posting window,{" "}
            {d?.funding_window_days ?? 30}-day funding &amp; expansion window). Localhost only.
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs text-faint">
          <span>
            {d?.generated_at ? `Snapshot: ${d.generated_at}` : "Run node discover-india.mjs to populate"}
          </span>
          <button
            type="button"
            onClick={handleRefreshLatest}
            disabled={refreshing}
            className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface px-3 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-surface-hover disabled:opacity-50"
          >
            <RefreshCw className={`size-3.5 ${refreshing ? "animate-spin text-brand-text" : ""}`} />
            Refresh
          </button>
        </div>
      </header>

      {runState ? (
        <Card className="mt-5">
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-4">
              <span className="inline-flex items-center gap-1.5 text-muted">
                <CheckCircle2 className="size-3.5 text-emerald-400" />
                <strong className="text-foreground">Last successful run:</strong>{" "}
                {runState.lastSuccessfulRunAt
                  ? formatLocalTz(runState.lastSuccessfulRunAt, runState.timezone)
                  : d?.generated_iso
                    ? `${formatLocalTz(d.generated_iso, runState.timezone)} (manual snapshot)`
                    : "None recorded yet"}
              </span>
              <span className="inline-flex items-center gap-1.5 text-muted">
                <Clock className="size-3.5 text-brand-text" />
                <strong className="text-foreground">Next scheduled run:</strong>{" "}
                {formatLocalTz(runState.nextScheduledRunAt, runState.timezone)}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {runState.pendingCatchUp ? (
                <Badge tone="warn">
                  Catch-up pending{runState.missedDays > 1 ? ` (${runState.missedDays} days missed — 1 current scan)` : ""}
                  {runState.nextRetryAt ? ` · retry at ${formatLocalTz(runState.nextRetryAt, runState.timezone)}` : ""}
                  {runState.retriesExhausted ? " · retries exhausted (waiting next eligible run)" : ""}
                </Badge>
              ) : (
                <Badge tone="good">Up to date ({runState.status})</Badge>
              )}
            </div>
          </div>
          {(runState.lastError || (runState.recentErrors?.length ?? 0) > 0) ? (
            <div className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-amber-200">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="size-3.5 text-amber-400" />
                Recent discovery errors
              </div>
              <ul className="mt-1 space-y-0.5 text-[11px] text-muted">
                {(runState.recentErrors?.length ? runState.recentErrors : [{ at: "", status: runState.status, code: "ERROR", message: runState.lastError || "" }]).slice(0, 3).map((err, i) => (
                  <li key={`${err.at}-${i}`}>
                    {err.at ? `${formatLocalTz(err.at, runState.timezone)} · ` : ""}[{err.status}] {err.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Card>
      ) : null}

      <div className="mt-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <SummaryTile icon={<CheckCircle2 className="size-4 text-emerald-400" />} label="Confirmed <=72h" value={confirmedJobs.length} hint="Dated last 3 days" />
        <SummaryTile icon={<Rocket className="size-4 text-brand-text" />} label="Funded Startups" value={fundedList.length} hint="Confirmed (30 days)" />
        <SummaryTile icon={<TrendingUp className="size-4 text-sky-400" />} label="Expanding Companies" value={expandingList.length} hint="GCC / Office / Hiring" />
        <SummaryTile icon={<Mail className="size-4 text-amber-400" />} label="Verified Contacts" value={contacts.length} hint="Corporate recruitment emails" />
      </div>

      {d?.summary?.filtering_explanation ? (
        <Card className="mt-5">
          <div className="flex flex-col gap-1 text-xs text-muted">
            <span className="font-semibold text-foreground">Scan &amp; Filter Summary</span>
            <span>{d.summary.filtering_explanation}</span>
            {d.summary.zero_match_reason ? <span className="text-faint">{d.summary.zero_match_reason}</span> : null}
          </div>
        </Card>
      ) : null}

      <nav aria-label="Discovery views" className="mt-6 -mb-px flex gap-1 overflow-x-auto border-b border-border">
        <TabButton active={tab === "jobs"} onClick={() => setTab("jobs")}>
          Confirmed 72h ({confirmedJobs.length})
        </TabButton>
        <TabButton active={tab === "unverified"} onClick={() => setTab("unverified")}>
          Unverified Dates ({unverifiedJobs.length})
        </TabButton>
        <TabButton active={tab === "stretch"} onClick={() => setTab("stretch")}>
          Stretch &gt;4y ({stretchJobs.length})
        </TabButton>
        <TabButton active={tab === "funded"} onClick={() => setTab("funded")}>
          Funded ({fundedList.length})
        </TabButton>
        <TabButton active={tab === "expanding"} onClick={() => setTab("expanding")}>
          Expanding ({expandingList.length})
        </TabButton>
        <TabButton active={tab === "contacts"} onClick={() => setTab("contacts")}>
          Contacts &amp; Monitors ({contacts.length + monitors.length})
        </TabButton>
        <TabButton active={tab === "digest"} onClick={() => setTab("digest")}>
          Daily Digest ({data.digests.length})
        </TabButton>
      </nav>

      {(tab === "jobs" || tab === "unverified" || tab === "stretch") && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search company, role, skill, or city..."
            className="min-w-[220px] flex-1 rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground placeholder:text-faint focus:border-brand focus:outline-none"
          />
          <select
            value={channelFilter}
            onChange={(e) => setChannelFilter(e.target.value)}
            aria-label="Filter by discovery source"
            className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-foreground focus:border-brand focus:outline-none"
          >
            <option value="all">All discovery sources</option>
            {allChannels.map((ch) => (
              <option key={ch} value={ch}>
                {ch}
              </option>
            ))}
          </select>
        </div>
      )}

      {tab === "jobs" && <JobList items={filterJobs(confirmedJobs)} emptyText="No confirmed jobs posted within the last 72 hours." />}
      {tab === "unverified" && <JobList items={filterJobs(unverifiedJobs)} emptyText="No undated matching jobs recorded in this run." />}
      {tab === "stretch" && <JobList items={filterJobs(stretchJobs)} emptyText="No >4 year stretch roles matched in this run." />}

      {tab === "funded" && (
        <div className="mt-4 space-y-3">
          {fundedList.length === 0 ? (
            <Card className="text-sm text-muted">No confirmed funded Indian startups recorded yet.</Card>
          ) : (
            fundedList.map((c, idx) => (
              <Card key={`${c.company}-${idx}`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-foreground">{c.company}</span>
                      {c.round ? <Badge tone="info">{c.round}</Badge> : null}
                      {c.amount ? <Badge tone="good">{[c.amount, c.currency].filter(Boolean).join(" ")}</Badge> : null}
                      <Badge tone={c.verification_status === "confirmed" ? "good" : "warn"}>
                        {c.verification_status ?? "confirmed"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Announced: {c.announcement_date || c.discovered_at || "Unknown"}
                      {c.investors?.length ? ` · Investors: ${c.investors.join(", ")}` : ""}
                      {c.india_evidence?.length ? ` · India: ${c.india_evidence.join(", ")}` : ""}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 text-xs">
                    {c.career_portal_url ? (
                      <a href={c.career_portal_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-brand-text hover:bg-surface-hover">
                        Careers <ExternalLink className="size-3" />
                      </a>
                    ) : null}
                    {(c.source_url || c.funding?.sources?.[0]?.url) ? (
                      <a href={c.source_url || c.funding?.sources?.[0]?.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-muted hover:text-foreground">
                        Source <ExternalLink className="size-3" />
                      </a>
                    ) : null}
                  </div>
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === "expanding" && (
        <div className="mt-4 space-y-3">
          {expandingList.length === 0 ? (
            <Card className="text-sm text-muted">No recent India engineering/GCC expansion announcements detected in RSS/HN feeds.</Card>
          ) : (
            expandingList.map((e, idx) => (
              <Card key={`${e.company}-${idx}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-foreground">{e.company}</span>
                      <Badge tone="info">{e.expansion_type}</Badge>
                      <Badge tone={e.hiring_confirmed ? "good" : "muted"}>
                        {e.hiring_confirmed ? "Hiring confirmed" : "General expansion"}
                      </Badge>
                    </div>
                    <p className="mt-1 text-xs text-muted">
                      Location: {e.location} · Date: {e.announcement_date || "Unknown"}
                    </p>
                    <p className="mt-1 text-xs text-faint">{e.supporting_evidence}</p>
                  </div>
                  {e.source_url ? (
                    <a href={e.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-md border border-border px-2.5 py-1 text-xs text-muted hover:text-foreground">
                      Evidence <ExternalLink className="size-3" />
                    </a>
                  ) : null}
                </div>
              </Card>
            ))
          )}
        </div>
      )}

      {tab === "contacts" && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <Card>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Mail className="size-4 text-brand-text" /> Verified Public Recruitment Emails
            </h2>
            {contacts.length === 0 ? (
              <p className="mt-2 text-xs text-muted">Not publicly available on the inspected official pages.</p>
            ) : (
              <ul className="mt-3 space-y-2 text-xs">
                {contacts.map((c, idx) => (
                  <li key={`${c.email}-${idx}`} className="border-b border-border/60 pb-2">
                    <div className="font-semibold text-foreground">{c.company}: {c.email}</div>
                    <div className="text-faint">{c.verification_basis}</div>
                    <a href={c.source_url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand-text hover:underline">
                      Source <ExternalLink className="size-3" />
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          <Card>
            <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Building2 className="size-4 text-sky-400" /> Companies to Monitor / Interactive Search
            </h2>
            <ul className="mt-3 space-y-2 text-xs">
              {monitors.map((m, idx) => (
                <li key={`${m.company}-${idx}`} className="border-b border-border/60 pb-2">
                  <div className="flex items-center gap-2 font-semibold text-foreground">
                    <span>{m.company}</span>
                    <Badge tone="muted">{m.category}</Badge>
                  </div>
                  <div className="text-muted">{m.workflow_mode}</div>
                  <div className="text-faint">{m.status}</div>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}

      {tab === "digest" && (
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <FileText className="size-4 text-brand-text" />
            <span className="text-xs font-semibold text-foreground">Daily Digest File:</span>
            {data.digests.length > 0 ? (
              <select
                value={digestName}
                onChange={(e) => handleDigestSelect(e.target.value)}
                className="rounded-lg border border-border bg-surface px-3 py-1.5 text-xs text-foreground"
              >
                {data.digests.map((f) => (
                  <option key={f} value={f}>
                    reports/{f}
                  </option>
                ))}
              </select>
            ) : (
              <span className="text-xs text-muted">No daily digest report generated yet.</span>
            )}
          </div>
          {digestContent ? (
            <Card>
              <ReportMarkdown>{digestContent}</ReportMarkdown>
            </Card>
          ) : null}
        </div>
      )}
    </PageFrame>
  );
}

function SummaryTile({ icon, label, value, hint }: { icon: React.ReactNode; label: string; value: number; hint: string }) {
  return (
    <div className="rounded-2xl border border-border bg-surface/50 p-4">
      <div className="flex items-center gap-2 text-xs text-muted">
        {icon}
        <span>{label}</span>
      </div>
      <div className="mt-2 text-3xl font-semibold tabular-nums text-foreground">{value}</div>
      <div className="mt-1 text-xs text-faint">{hint}</div>
    </div>
  );
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`-mb-px inline-flex min-h-11 shrink-0 items-center gap-2 border-b-2 px-3 text-xs font-semibold transition-colors ${
        active ? "border-brand text-foreground" : "border-transparent text-muted hover:border-border hover:text-foreground"
      }`}
    >
      {children}
    </button>
  );
}

function JobList({ items, emptyText }: { items: JobItem[]; emptyText: string }) {
  if (items.length === 0) {
    return <Card className="mt-4 text-sm text-muted">{emptyText}</Card>;
  }
  return (
    <div className="mt-4 space-y-3">
      {items.map((job, idx) => (
        <Card key={`${job.url}-${idx}`}>
          <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-base font-semibold text-foreground">{job.title}</span>
                <span className="text-sm text-muted">@ {job.company}</span>
                {job.ai_evaluated && typeof job.match_score === "number" ? (
                  <Badge tone={job.match_score >= 4 ? "good" : "warn"}>{job.match_score}/5 AI</Badge>
                ) : (
                  <Badge tone="muted">Not AI-evaluated</Badge>
                )}
                {job.funding_or_expansion ? (
                  <Badge tone="info">
                    <Sparkles className="mr-1 inline size-3" />
                    {job.funding_or_expansion}
                  </Badge>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-muted">
                <span>{job.location}</span>
                <span>· {job.remote_eligibility}</span>
                <span className="inline-flex items-center gap-1">
                  <CalendarDays className="size-3" />
                  {job.posting_date || "Unverified date"}
                </span>
                <span>· Exp: {job.required_experience}</span>
                {job.source_channel ? <span>· {job.source_channel}</span> : null}
              </div>

              {job.matching_skills?.length || job.missing_skills?.length ? (
                <div className="flex flex-wrap gap-1.5 pt-1 text-[11px]">
                  {(job.matching_skills ?? []).map((s) => (
                    <Badge key={s} tone="good">
                      {s}
                    </Badge>
                  ))}
                  {(job.missing_skills ?? []).map((s) => (
                    <Badge key={s} tone="warn">
                      Missing: {s}
                    </Badge>
                  ))}
                </div>
              ) : null}

              <div className="text-xs text-faint">
                Recruitment email:{" "}
                {job.recruitment_email ? (
                  <span className="text-foreground">
                    {job.recruitment_email} ({job.recruitment_email_source})
                  </span>
                ) : (
                  "Not publicly available"
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-end gap-2">
              {job.priority ? <Badge tone="info">{job.priority}</Badge> : null}
              <a
                href={job.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 rounded-lg border border-brand/40 bg-brand-soft px-3 py-1.5 text-xs font-semibold text-brand-text hover:bg-brand/20"
              >
                Apply URL <ExternalLink className="size-3" />
              </a>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}
