import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LecronConfig } from "../config.js";
import type {
  Job,
  LimitInfo,
  ModelStats,
  RecentError,
  Run,
  Status,
  Summary,
} from "../types.js";
import { getCronJobs, nextRunTime } from "./cron.js";
import { SLUG_RE, buildRun, iso, parseRawRuns } from "./logs.js";
import { isRunnerActive } from "./proc.js";
import { loadSessionUsage } from "./usage.js";

const USAGE_KEYS = [
  "tokens_input",
  "tokens_output",
  "tokens_reasoning",
  "tokens_cache_read",
  "tokens_cache_write",
  "tokens_total",
  "cost",
] as const;

const LIMIT_INFO: LimitInfo = {
  free_models: "The model provider does not publish free-model request limits or remaining counts.",
  reset_time: "Free models have a daily limit. The reset time below is estimated at 00:00 UTC.",
  observed:
    "Status comes from usage-limit errors in the cron logs. The gateway retry-after value is not a real reset time.",
};

function emptyModelBucket(name: string): ModelStats {
  return {
    model: name,
    attempts: 0,
    successes: 0,
    usage_limits: 0,
    failures: 0,
    tokens_input: 0,
    tokens_output: 0,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    tokens_total: 0,
    cost: 0,
    last_used: null,
    last_usage_limit_at: null,
    last_success_at: null,
    attempts_today: 0,
    tokens_today: 0,
    limited: false,
    resets_at: null,
    limit_policy: "Daily request limit (number not published)",
    reset_utc: "00:00",
  };
}

export function buildStatus(config: LecronConfig, now: Date = new Date()): Status {
  const jobs: Job[] = [];
  const cronJobs = config.sources.crontab ? getCronJobs(config.sources.runnerNames) : [];
  const knownSlugs = new Set<string>();
  for (const job of cronJobs) {
    if (knownSlugs.has(job.slug)) continue;
    knownSlugs.add(job.slug);
    jobs.push({
      slug: job.slug,
      schedule: job.schedule,
      command: job.command,
      run_count: 0,
      last_run: null,
      has_prompt: false,
      next_run: null,
    });
  }

  let logNames: string[] = [];
  try {
    logNames = readdirSync(config.sources.logsDir)
      .filter((name) => name.endsWith(".log"))
      .filter((name) => {
        try {
          return statSync(join(config.sources.logsDir, name)).isFile();
        } catch {
          return false;
        }
      })
      .sort();
  } catch {
    logNames = [];
  }

  const allRuns: Run[] = [];
  for (const name of logNames) {
    const slug = name.slice(0, -4);
    if (!SLUG_RE.test(slug)) continue;
    if (!knownSlugs.has(slug)) {
      knownSlugs.add(slug);
      jobs.push({
        slug,
        schedule: "(not in crontab)",
        command: "",
        run_count: 0,
        last_run: null,
        has_prompt: false,
        next_run: null,
      });
    }
    const path = join(config.sources.logsDir, name);
    const rawRuns = parseRawRuns(path);
    const active = isRunnerActive(slug, config.sources.runnerNames);
    rawRuns.forEach((raw, index) => {
      allRuns.push(buildRun(raw, index, active));
    });
  }

  allRuns.sort((a, b) => {
    if (a.start_time === b.start_time) return 0;
    return a.start_time < b.start_time ? 1 : -1;
  });

  const sessionUsage = loadSessionUsage(
    config.sources.usageDb,
    config.sources.usageTable,
    allRuns.flatMap((run) => run.sessions.map((session) => session.session_id))
  );

  for (const run of allRuns) {
    if (!run.usage) continue;
    for (const session of run.sessions) {
      const info = sessionUsage[session.session_id];
      if (!info) continue;
      if (info.model) session.model = info.model;
      for (const key of USAGE_KEYS) {
        const value = info[key] ?? 0;
        (session as unknown as Record<string, number>)[key] = value;
        (run.usage as unknown as Record<string, number>)[key] += value;
      }
    }
    if (run.usage.tokens_total === 0) run.usage = null;
  }

  const modelStats = new Map<string, ModelStats>();
  const modelBucket = (name: string): ModelStats => {
    let bucket = modelStats.get(name);
    if (!bucket) {
      bucket = emptyModelBucket(name);
      modelStats.set(name, bucket);
    }
    return bucket;
  };

  for (const run of allRuns) {
    for (const attempted of run.model_attempts) {
      const bucket = modelBucket(attempted);
      bucket.attempts += 1;
      if (run.start_time > (bucket.last_used ?? "")) bucket.last_used = run.start_time;
    }
    for (const session of run.sessions) {
      const name = session.model;
      if (!name) continue;
      const bucket = modelBucket(name);
      for (const key of USAGE_KEYS) {
        (bucket as unknown as Record<string, number>)[key] +=
          (session as unknown as Record<string, number>)[key] ?? 0;
      }
      const info = sessionUsage[session.session_id];
      if (info && info.time_updated) {
        const updatedIso = iso(new Date(info.time_updated));
        if (updatedIso > (bucket.last_used ?? "")) bucket.last_used = updatedIso;
      }
    }
    if (run.status === "success" && run.model) {
      const bucket = modelBucket(run.model);
      bucket.successes += 1;
      const doneAt = run.end_time ?? run.start_time;
      if (doneAt > (bucket.last_success_at ?? "")) bucket.last_success_at = doneAt;
    }
    for (const attempted of run.usage_limit_models) {
      modelBucket(attempted).usage_limits += 1;
    }
    for (const event of run.usage_limit_events) {
      const bucket = modelBucket(event.model);
      if (event.time > (bucket.last_usage_limit_at ?? "")) {
        bucket.last_usage_limit_at = event.time;
      }
    }
    for (const attempted of run.failed_models) {
      modelBucket(attempted).failures += 1;
    }
  }

  const resetBoundary = new Date(now.getTime());
  resetBoundary.setUTCHours(0, 0, 0, 0);
  const resetBoundaryIso = iso(resetBoundary);
  const nextResetIso = iso(new Date(resetBoundary.getTime() + 24 * 60 * 60 * 1000));

  for (const run of allRuns) {
    if (run.start_time < resetBoundaryIso) continue;
    for (const attempted of run.model_attempts) {
      modelBucket(attempted).attempts_today += 1;
    }
    for (const session of run.sessions) {
      const name = session.model;
      if (!name) continue;
      modelBucket(name).tokens_today += session.tokens_total ?? 0;
    }
  }

  for (const item of modelStats.values()) {
    const lastLimit = item.last_usage_limit_at;
    const lastSuccess = item.last_success_at;
    item.limited = Boolean(
      lastLimit &&
        lastLimit >= resetBoundaryIso &&
        (!lastSuccess || lastSuccess <= lastLimit)
    );
    item.resets_at = nextResetIso;
  }

  const models = [...modelStats.values()].sort((a, b) => {
    if (b.tokens_total !== a.tokens_total) return b.tokens_total - a.tokens_total;
    return b.attempts - a.attempts;
  });

  for (const job of jobs) {
    const slugRuns = allRuns.filter((run) => run.automation === job.slug);
    job.run_count = slugRuns.length;
    job.last_run = slugRuns.length > 0 ? slugRuns[0] : null;
    try {
      job.has_prompt = statSync(join(config.sources.promptsDir, `${job.slug}.txt`)).isFile();
    } catch {
      job.has_prompt = false;
    }
    job.next_run = job.schedule === "(not in crontab)" ? null : nextRunTime(job.schedule, now);
  }

  const since = iso(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  const recent = allRuns.filter((run) => run.start_time >= since);
  const failed24h = recent.filter((run) => run.status === "failed").length;
  const errors24h = recent.reduce((sum, run) => sum + run.errors.length, 0);
  const running = allRuns.filter((run) => run.status === "running").length;
  const tokens24h = recent.reduce(
    (sum, run) => sum + (run.usage ? run.usage.tokens_total : 0),
    0
  );
  const attempts24h = recent.reduce((sum, run) => sum + run.model_attempts.length, 0);
  const modelsUsed = new Set(allRuns.flatMap((run) => run.model_attempts)).size;

  const recentErrors: RecentError[] = [];
  outer: for (const run of allRuns) {
    for (const message of run.errors) {
      recentErrors.push({
        automation: run.automation,
        time: run.start_time,
        message,
        log_url: run.log_url,
        run_index: run.run_index,
      });
      if (recentErrors.length >= 15) break outer;
    }
  }

  const summary: Summary = {
    automations: jobs.length,
    runs: allRuns.length,
    failed_24h: failed24h,
    errors_24h: errors24h,
    running,
    models_used: modelsUsed,
    attempts_24h: attempts24h,
    tokens_24h: tokens24h,
  };

  return {
    generated_at: iso(now),
    jobs,
    runs: allRuns,
    models,
    limit_info: LIMIT_INFO,
    recent_errors: recentErrors,
    summary,
  };
}
