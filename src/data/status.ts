import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import type { LecronConfig } from "../config.js";
import type { Job, Run, Status } from "../types.js";
import { getCronJobs, nextRunTime } from "./cron.js";
import { SLUG_RE, buildRun, iso, parseRawRuns } from "./logs.js";
import { isJobActive } from "./proc.js";

export function buildStatus(config: LecronConfig, now: Date = new Date()): Status {
  const jobsByName = new Map<string, Job>();

  const cronJobs = config.sources.crontab ? getCronJobs(config.sources.cronMatch) : [];
  for (const cron of cronJobs) {
    if (jobsByName.has(cron.job)) continue;
    jobsByName.set(cron.job, {
      job: cron.job,
      schedule: cron.schedule,
      command: cron.command,
      run_count: 0,
      last_run: null,
      next_run: null,
      active: false,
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
    const jobName = name.slice(0, -4);
    if (!SLUG_RE.test(jobName)) continue;
    if (!jobsByName.has(jobName)) {
      jobsByName.set(jobName, {
        job: jobName,
        schedule: "(not in crontab)",
        command: "",
        run_count: 0,
        last_run: null,
        next_run: null,
        active: false,
      });
    }
    const path = join(config.sources.logsDir, name);
    const rawRuns = parseRawRuns(path, config.parse);
    const active = isJobActive(jobName, config.sources.activeMatch);
    rawRuns.forEach((raw, index) => {
      allRuns.push(buildRun(raw, index, jobName, active, config.parse));
    });
  }

  allRuns.sort((a, b) => {
    const at = a.start_time ?? "";
    const bt = b.start_time ?? "";
    if (at === bt) return b.run_index - a.run_index;
    return at < bt ? 1 : -1;
  });

  for (const job of jobsByName.values()) {
    const runs = allRuns.filter((run) => run.job === job.job);
    job.run_count = runs.length;
    job.last_run = runs.length > 0 ? runs[0] : null;
    job.active = isJobActive(job.job, config.sources.activeMatch);
    job.next_run =
      job.schedule === "(not in crontab)" ? null : nextRunTime(job.schedule, now);
  }

  const jobs = [...jobsByName.values()].sort((a, b) => a.job.localeCompare(b.job));

  return {
    generated_at: iso(now),
    jobs,
    runs: allRuns,
  };
}
