import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { Run, RunSession, RunStatus, RunUsage } from "../types.js";

export interface RawRun {
  start_ts: string;
  slug: string;
  cwd: string;
  lines: string[];
}

const START_RE =
  /^\[(?<ts>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\]\s+starting automation (?<slug>\S+) in (?<cwd>.+)$/;
const TS_RE = /^\[(?<ts>\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)\]\s?(?<msg>.*)$/;
const DONE_RE = /\]\s+automation (?<slug>\S+) DONE(?: with (?<model>\S+))?$/;
const FAILED_RE = /\]\s+automation (?<slug>\S+) FAILED(?<rest>.*)$/;
const MODEL_ATTEMPT_RE = /\]\s+model attempt \d+\/\d+: (?<model>\S+)/;
const SESSION_CREATED_RE = /\]\s+session created: (?<session>ses_[A-Za-z0-9]+)/;
const USAGE_LIMIT_RE = /\]\s+usage limit on (?<model>\S+);/;
const FAILED_MODEL_RE = /\]\s+automation \S+ FAILED on (?<model>\S+):/;
const ERROR_HINT_RE =
  /\bERROR\b|opencode stderr:|\[failed\]|Traceback|panic|Forbidden|\busage limit on\b|\bWARN\b/i;

export const SLUG_RE = /^[A-Za-z0-9_.-]+$/;

export function parseTs(value: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export function iso(date: Date): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function parseModelName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return raw;
  }
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const obj = data as Record<string, unknown>;
    const modelId = obj.id ?? obj.modelID;
    const provider = obj.providerID ?? obj.provider;
    if (modelId && provider) return `${provider}/${modelId}`;
    if (modelId) return String(modelId);
  }
  return raw;
}

export function parseRawRuns(path: string): RawRun[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  const rawLines = text.split("\n");
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === "") rawLines.pop();
  const rawRuns: RawRun[] = [];
  let current: RawRun | null = null;
  for (const rawLine of rawLines) {
    const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
    const match = START_RE.exec(line);
    if (match?.groups) {
      if (current !== null) rawRuns.push(current);
      current = {
        start_ts: match.groups.ts,
        slug: match.groups.slug,
        cwd: match.groups.cwd,
        lines: [line],
      };
    } else if (current !== null) {
      current.lines.push(line);
    }
  }
  if (current !== null) rawRuns.push(current);
  return rawRuns;
}

function emptyUsage(): RunUsage {
  return {
    tokens_input: 0,
    tokens_output: 0,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    tokens_total: 0,
    cost: 0,
  };
}

export function buildRun(raw: RawRun, index: number, active: boolean): Run {
  const lines = raw.lines;
  const startDt = parseTs(raw.start_ts);
  let status: RunStatus = "unknown";
  let endDt: Date | null = null;
  let model: string | null = null;
  const modelsTried: string[] = [];
  const modelAttempts: string[] = [];
  const sessions: RunSession[] = [];
  const usageLimitModels: string[] = [];
  const usageLimitEvents: { model: string; time: string }[] = [];
  const failedModels: string[] = [];
  const errors: string[] = [];
  let errorSummary = "";
  let currentAttemptModel: string | null = null;

  for (const line of lines) {
    const tsMatch = TS_RE.exec(line);
    const msg = tsMatch?.groups ? tsMatch.groups.msg : line;

    const attemptMatch = MODEL_ATTEMPT_RE.exec(line);
    if (attemptMatch?.groups) {
      const attempted = attemptMatch.groups.model;
      currentAttemptModel = attempted;
      modelAttempts.push(attempted);
      if (!modelsTried.includes(attempted)) modelsTried.push(attempted);
    }

    const sessionMatch = SESSION_CREATED_RE.exec(line);
    if (sessionMatch?.groups) {
      const sessionId = sessionMatch.groups.session;
      if (!sessions.some((item) => item.session_id === sessionId)) {
        sessions.push({
          session_id: sessionId,
          model: currentAttemptModel,
          ...emptyUsage(),
        });
      }
    }

    const usageMatch = USAGE_LIMIT_RE.exec(line);
    if (usageMatch?.groups) {
      const limitedModel = usageMatch.groups.model;
      usageLimitModels.push(limitedModel);
      if (tsMatch?.groups) {
        usageLimitEvents.push({ model: limitedModel, time: tsMatch.groups.ts });
      }
    }

    const failedModelMatch = FAILED_MODEL_RE.exec(line);
    if (failedModelMatch?.groups) {
      failedModels.push(failedModelMatch.groups.model);
    }

    const doneMatch = DONE_RE.exec(line);
    if (doneMatch?.groups) {
      status = "success";
      if (tsMatch?.groups) endDt = parseTs(tsMatch.groups.ts);
      if (doneMatch.groups.model) model = doneMatch.groups.model;
    }

    const failedMatch = FAILED_RE.exec(line);
    if (failedMatch?.groups) {
      status = "failed";
      if (tsMatch?.groups) endDt = parseTs(tsMatch.groups.ts);
      const rest = failedMatch.groups.rest.trim();
      if (rest) errorSummary = rest.replace(/^:/, "").trim();
    }

    if (tsMatch && ERROR_HINT_RE.test(msg)) {
      const cleaned = msg.trim();
      if (cleaned && !errors.includes(cleaned)) errors.push(cleaned);
    }
  }

  if (status === "unknown") status = active ? "running" : "incomplete";
  if (model === null && modelsTried.length > 0) model = modelsTried[modelsTried.length - 1];
  if (status === "failed" && !errorSummary) {
    errorSummary = errors.length > 0 ? errors[0] : "Automation failed (see log)";
  }

  let duration: number | null = null;
  if (startDt && endDt) {
    duration = Math.max(0, Math.floor((endDt.getTime() - startDt.getTime()) / 1000));
  }

  return {
    automation: raw.slug,
    run_index: index,
    start_time: raw.start_ts,
    end_time: endDt ? iso(endDt) : null,
    duration_seconds: duration,
    status,
    model,
    models_tried: modelsTried,
    model_attempts: modelAttempts,
    sessions,
    usage_limit_models: usageLimitModels,
    usage_limit_events: usageLimitEvents,
    failed_models: failedModels,
    usage: emptyUsage(),
    errors: errors.slice(0, 30),
    error_summary: errorSummary,
    lines_count: lines.length,
    log_url: `/api/log/${raw.slug}/${index}`,
  };
}

export function getRunLog(logsDir: string, slug: string, index: number): string | null {
  if (!SLUG_RE.test(slug)) return null;
  const path = join(logsDir, `${slug}.log`);
  try {
    if (!statSync(path).isFile()) return null;
  } catch {
    return null;
  }
  const rawRuns = parseRawRuns(path);
  if (index < 0 || index >= rawRuns.length) return null;
  return rawRuns[index].lines.join("\n").replace(/\n+$/, "") + "\n";
}
