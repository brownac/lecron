import { execFileSync } from "node:child_process";
import { iso } from "./logs.js";

export interface CronJob {
  slug: string;
  schedule: string;
  command: string;
}

const CRON_LINE_RE = /^(?<schedule>(?:\S+\s+){5})(?<command>.+)$/;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function cronValues(field: string, low: number, high: number): Set<number> {
  const values = new Set<number>();
  for (let part of field.split(",")) {
    part = part.trim();
    if (!part) continue;
    let step = 1;
    let base = part;
    if (part.includes("/")) {
      const [left, right] = part.split("/", 2);
      base = left;
      const parsed = Number.parseInt(right, 10);
      step = Number.isFinite(parsed) && parsed > 1 ? parsed : 1;
    }
    let start: number;
    let end: number;
    if (base === "*") {
      start = low;
      end = high;
    } else if (base.includes("-")) {
      const [left, right] = base.split("-", 2);
      const a = Number.parseInt(left, 10);
      const b = Number.parseInt(right, 10);
      if (!Number.isFinite(a) || !Number.isFinite(b)) continue;
      start = a;
      end = b;
    } else {
      const value = Number.parseInt(base, 10);
      if (!Number.isFinite(value)) continue;
      start = value;
      end = value;
    }
    for (let value = start; value <= end; value += step) {
      if (value >= low && value <= high) values.add(value);
    }
  }
  return values;
}

export function nextRunTime(schedule: string, now: Date): string | null {
  const fields = schedule.trim().split(/\s+/);
  if (fields.length !== 5) return null;
  const minutes = cronValues(fields[0], 0, 59);
  const hours = cronValues(fields[1], 0, 23);
  const days = cronValues(fields[2], 1, 31);
  const months = cronValues(fields[3], 1, 12);
  const weekdays = cronValues(fields[4], 0, 7);
  if (minutes.size === 0 || hours.size === 0) return null;

  const start = new Date(now.getTime());
  start.setUTCSeconds(0, 0);
  let moment = new Date(start.getTime() + 60_000);
  const limit = 60 * 24 * 8;
  for (let i = 0; i < limit; i++) {
    let dayOk = true;
    if (fields[2] !== "*") dayOk = dayOk && days.has(moment.getUTCDate());
    if (fields[3] !== "*") dayOk = dayOk && months.has(moment.getUTCMonth() + 1);
    if (fields[4] !== "*") {
      const cronDow = moment.getUTCDay();
      dayOk = dayOk && (weekdays.has(cronDow) || (cronDow === 0 && weekdays.has(7)));
    }
    if (dayOk && minutes.has(moment.getUTCMinutes()) && hours.has(moment.getUTCHours())) {
      return iso(moment);
    }
    moment = new Date(moment.getTime() + 60_000);
  }
  return null;
}

export function getCronJobs(runnerNames: string[]): CronJob[] {
  const jobs: CronJob[] = [];
  let lines: string[] = [];
  try {
    const stdout = execFileSync("crontab", ["-l"], {
      encoding: "utf8",
      timeout: 10_000,
      env: { ...process.env, PATH: process.env.PATH ?? "/usr/bin:/bin" },
    });
    lines = stdout.split("\n");
  } catch {
    lines = [];
  }

  const cleanNames = runnerNames.map((name) => name.trim()).filter(Boolean);
  if (cleanNames.length === 0) return jobs;
  const runnerRe = new RegExp(`(?:${cleanNames.map(escapeRegex).join("|")})\\s+([A-Za-z0-9_.-]+)`);

  const seen = new Set<string>();
  for (const line of lines) {
    const stripped = line.trim();
    if (!stripped || stripped.startsWith("#")) continue;
    const match = CRON_LINE_RE.exec(line);
    if (!match?.groups) continue;
    const runnerMatch = runnerRe.exec(match.groups.command);
    if (!runnerMatch) continue;
    const slug = runnerMatch[1];
    if (seen.has(slug)) continue;
    seen.add(slug);
    const schedule = match.groups.schedule.trim().split(/\s+/).join(" ");
    jobs.push({
      slug,
      schedule,
      command: match.groups.command.trim(),
    });
  }
  return jobs;
}
