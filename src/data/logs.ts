import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { ParseConfig, ParseField, ParseRule } from "../config.js";
import type { Run } from "../types.js";

export interface RawRun {
  startMatch: RegExpMatchArray | null;
  startLine: string;
  lines: string[];
}

export const SLUG_RE = /^[A-Za-z0-9_.-]+$/;

export function parseTs(value: string): Date | null {
  if (typeof value !== "string") return null;
  // ISO with Z
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value)) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  // ISO-like or space-separated datetime (assume UTC when no timezone)
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/.test(value)) {
    const normalized = value.includes("T") ? value : value.replace(" ", "T");
    const hasTz = /(?:Z|[+-]\d{2}:?\d{2})$/.test(normalized);
    const d = new Date(hasTz ? normalized : normalized + "Z");
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

export function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function normalizeRegexSource(source: string): string {
  return source.replace(/\(\?P<([A-Za-z_][A-Za-z0-9_]*)>/g, "(?<$1>");
}

function normalizeLine(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

function readLogLines(path: string): string[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const rawLines = text.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  return rawLines.map(normalizeLine);
}

export function parseRawRuns(path: string, parse: ParseConfig): RawRun[] {
  const lines = readLogLines(path);
  if (lines.length === 0) return [];

  if (!parse.runStart) {
    return [{ startMatch: null, startLine: lines[0], lines }];
  }

  const startRe = new RegExp(normalizeRegexSource(parse.runStart));
  const runs: RawRun[] = [];
  let current: RawRun | null = null;

  for (const line of lines) {
    const match = startRe.exec(line);
    if (match) {
      if (current !== null) runs.push(current);
      current = { startMatch: match, startLine: line, lines: [line] };
    } else if (current !== null) {
      current.lines.push(line);
    } else {
      // Lines before the first run start are ignored.
    }
  }

  if (current !== null) runs.push(current);

  // If nothing matched but the file has content, treat the whole file as a single run.
  if (runs.length === 0 && lines.length > 0) {
    runs.push({ startMatch: null, startLine: lines[0], lines });
  }

  return runs;
}

function getCapture(match: RegExpMatchArray, group: string | undefined): string {
  if (group) {
    const groups = match.groups as Record<string, string> | undefined;
    if (groups && group in groups) return groups[group] ?? "";
    const index = Number(group);
    if (Number.isInteger(index) && index >= 0) return match[index] ?? "";
    return "";
  }
  const groups = match.groups as Record<string, string> | undefined;
  if (groups && "value" in groups) return groups.value ?? "";
  if (match[1] !== undefined) return match[1];
  return match[0] ?? "";
}

function applyTrim(value: string, trim: string | boolean | undefined): string {
  if (!trim) return value;
  if (trim === true || trim === "both") return value.trim();
  if (trim === "start" || trim === "left") return value.trimStart();
  if (trim === "end" || trim === "right") return value.trimEnd();
  if (typeof trim === "string") {
    let out = value.trim();
    const chars = trim;
    while (out.length > 0 && chars.includes(out[0])) out = out.slice(1);
    while (out.length > 0 && chars.includes(out[out.length - 1])) out = out.slice(0, -1);
    return out;
  }
  return value.trim();
}

function extractRuleValue(match: RegExpMatchArray, rule: ParseRule): unknown {
  if (rule.value !== undefined) return rule.value;
  return applyTrim(getCapture(match, rule.group), rule.trim);
}

function extractField(lines: string[], field: ParseField): unknown {
  let sawMatch = false;
  let last: unknown = undefined;
  let first: unknown = undefined;
  const all: unknown[] = [];
  let count = 0;

  for (const line of lines) {
    for (const rule of field.rules) {
      const re = new RegExp(normalizeRegexSource(rule.match));
      const match = re.exec(line);
      if (!match) continue;
      sawMatch = true;
      count += 1;
      const value = extractRuleValue(match, rule);
      if (first === undefined) first = value;
      last = value;
      if ((rule.mode ?? "last") === "all" || field.rules.some((r) => (r.mode ?? "last") === "all")) {
        // handled below
      }
      // For "all" mode we collect per-rule; determine mode from rule.
      if (rule.mode === "all") {
        all.push(value);
      }
    }
  }

  // Determine effective mode: if any rule says "all"/"count"/"first", honor it; else last.
  // Simple case: single rule.
  if (field.rules.length === 1) {
    const mode = field.rules[0].mode ?? "last";
    if (mode === "count") return count;
    if (mode === "all") {
      const limit = field.rules[0].limit;
      return typeof limit === "number" ? all.slice(0, limit) : all;
    }
    if (mode === "first") return sawMatch ? first : field.default;
    return sawMatch ? last : field.default;
  }

  // Multiple rules: treat as "first matching rule wins per line, last winning value overall" (status mapping).
  // Re-scan in order to get correct last-match-wins across rules.
  sawMatch = false;
  last = undefined;
  count = 0;
  const collected: unknown[] = [];
  for (const line of lines) {
    for (const rule of field.rules) {
      const re = new RegExp(normalizeRegexSource(rule.match));
      const match = re.exec(line);
      if (!match) continue;
      sawMatch = true;
      count += 1;
      const value = extractRuleValue(match, rule);
      const mode = rule.mode ?? "last";
      if (mode === "all") collected.push(value);
      else if (mode === "count") {
        // count handled below
      } else if (mode === "first") {
        if (last === undefined) last = value;
      } else {
        last = value;
      }
      // For status-mapping style rules, first rule match on this line wins? No - keep scanning.
    }
  }
  // If any rule requested count and that's the only mode signal, return count.
  const modes = field.rules.map((r) => r.mode ?? "last");
  if (modes.every((m) => m === "count")) return count;
  if (modes.every((m) => m === "all")) {
    const limit = field.rules.find((r) => typeof r.limit === "number")?.limit;
    return typeof limit === "number" ? collected.slice(0, limit) : collected;
  }
  return sawMatch ? last : field.default;
}

function findFirstTimestamp(lines: string[], timestampRe: RegExp): string | null {
  for (const line of lines) {
    const match = timestampRe.exec(line);
    if (!match) continue;
    const groups = match.groups as Record<string, string> | undefined;
    const value = groups?.time ?? groups?.start_time ?? match[1] ?? match[0];
    if (value && parseTs(value)) return value;
  }
  return null;
}

function findLastTimestamp(lines: string[], timestampRe: RegExp): string | null {
  let found: string | null = null;
  for (const line of lines) {
    const match = timestampRe.exec(line);
    if (!match) continue;
    const groups = match.groups as Record<string, string> | undefined;
    const value = groups?.time ?? groups?.start_time ?? match[1] ?? match[0];
    if (value && parseTs(value)) found = value;
  }
  return found;
}

export function buildRun(
  raw: RawRun,
  index: number,
  job: string,
  active: boolean,
  parse: ParseConfig
): Run {
  const lines = raw.lines;
  const timestampRe = new RegExp(normalizeRegexSource(parse.timestamp));

  const extracted: Record<string, unknown> = {};

  // Named captures from run_start become fields.
  const groups = (raw.startMatch?.groups ?? {}) as Record<string, string>;
  for (const [key, value] of Object.entries(groups)) {
    if (value !== undefined) extracted[key] = value;
  }

  // Configured field extraction.
  for (const field of parse.fields) {
    const value = extractField(lines, field);
    if (value !== undefined) extracted[field.name] = value;
  }

  let startTime: string | null = null;
  if (typeof extracted.start_time === "string" && extracted.start_time) {
    startTime = extracted.start_time;
  } else {
    startTime = findFirstTimestamp(lines, timestampRe);
  }

  let endTime: string | null = null;
  if (typeof extracted.end_time === "string" && extracted.end_time) {
    endTime = extracted.end_time;
  } else {
    endTime = findLastTimestamp(lines, timestampRe);
  }
  // Don't report end_time before/eq start when it's the only timestamp.
  if (startTime && endTime && endTime === startTime && lines.length <= 1) {
    endTime = null;
  }

  let durationSeconds: number | null = null;
  const startDt = startTime ? parseTs(startTime) : null;
  const endDt = endTime ? parseTs(endTime) : null;
  if (startDt && endDt) {
    durationSeconds = Math.max(0, Math.floor((endDt.getTime() - startDt.getTime()) / 1000));
  }

  let status = parse.fallbackStatus;
  if (typeof extracted.status === "string" && extracted.status) {
    status = extracted.status;
  } else if (active) {
    status = parse.runningStatus;
  }

  const run: Run = {
    ...extracted,
    job,
    run_index: index,
    start_time: startTime,
    end_time: endTime,
    duration_seconds: durationSeconds,
    status,
    lines_count: lines.length,
    log_url: `/api/log/${encodeURIComponent(job)}/${index}`,
  };

  return run;
}

export function getRunLog(
  logsDir: string,
  job: string,
  index: number,
  parse: ParseConfig
): string | null {
  if (!SLUG_RE.test(job)) return null;
  if (!Number.isInteger(index) || index < 0) return null;
  const path = join(logsDir, `${job}.log`);
  try {
    if (!statSync(path).isFile()) return null;
  } catch {
    return null;
  }
  const rawRuns = parseRawRuns(path, parse);
  if (index >= rawRuns.length) return null;
  return rawRuns[index].lines.join("\n").replace(/\n+$/, "") + "\n";
}
