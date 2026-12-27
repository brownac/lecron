import {
  JOB_LABELS,
  MODEL_LABELS,
  RUN_COLUMNS,
  RUN_LABELS,
  SUMMARY_LABELS,
  type ErrorsWidget,
  type JobField,
  type JobsWidget,
  type LecronConfig,
  type ModelsWidget,
  type ModelColumn,
  type RunsWidget,
  type RunColumn,
  type SummaryWidget,
  type WidgetConfig,
} from "./config.js";
import type { Job, Run, RunStatus, Status } from "./types.js";

const timeFormatter = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const clockFormatter = new Intl.DateTimeFormat("en-US", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

const STATUS_LABELS: Record<string, string> = {
  success: "Success",
  failed: "Failed",
  running: "Running",
  incomplete: "No result",
  unknown: "Unknown",
};

export function fmtTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return timeFormatter.format(date);
}

export function fmtClock(date: Date): string {
  return clockFormatter.format(date);
}

export function fmtDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (minutes < 60) return `${minutes}m ${secs}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

export function fmtCompact(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const n = Number(value);
  if (!Number.isFinite(n)) return String(value);
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(n);
}

export function fmtRelative(value: string | null, now: Date): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const diff = Math.round((date.getTime() - now.getTime()) / 1000);
  if (diff <= 0) return "now";
  const hours = Math.floor(diff / 3600);
  const minutes = Math.floor((diff % 3600) / 60);
  if (hours >= 24) return `in ${Math.floor(hours / 24)}d ${hours % 24}h`;
  if (hours > 0) return `in ${hours}h ${minutes}m`;
  return `in ${minutes}m`;
}

export function statusPill(status: string): { cls: string; label: string } {
  return {
    cls: `status-${status}`,
    label: STATUS_LABELS[status] ?? status ?? "Unknown",
  };
}

function detailsText(run: Run): string {
  if (run.status === "failed") return run.error_summary || "Failed";
  if (run.status === "running") return "In progress";
  if (run.status === "incomplete") return "No final status line in log";
  if (run.models_tried && run.models_tried.length > 1) {
    let text = `Switched models: ${run.models_tried.join(", ")}`;
    if (run.sessions && run.sessions.length > 0) {
      text +=
        " (" +
        run.sessions
          .map(
            (session) =>
              `${session.model || "unknown"}: ${fmtCompact(session.tokens_total || 0)}`
          )
          .join(", ") +
        ")";
    }
    return text;
  }
  return "";
}

function widgetBase(widget: WidgetConfig, refreshMs: number) {
  return {
    id: widget.id,
    type: widget.type,
    title: widget.title,
    span: widget.span,
    collapsed: widget.collapsed,
    refreshMs,
    includeSelector: widget.type === "runs" ? `#${widget.id}-filters` : null,
  };
}

export function buildSummaryVM(widget: SummaryWidget, status: Status, refreshMs: number) {
  const cells = widget.metrics.map((metric) => {
    const raw = status.summary[metric];
    const value = metric === "tokens_24h" ? fmtCompact(raw) : raw;
    const tone = widget.tone[metric];
    return {
      label: SUMMARY_LABELS[metric] ?? metric,
      value: value ?? "—",
      cls: tone === "bad" && Number(raw) > 0 ? "bad" : "",
    };
  });
  return {
    ...widgetBase(widget, refreshMs),
    cells,
  };
}

export function buildJobsVM(widget: JobsWidget, status: Status, refreshMs: number) {
  const cards = status.jobs.map((job: Job) => {
    const last = job.last_run;
    return {
      slug: job.slug,
      schedule: job.schedule,
      nextRun: job.next_run ? fmtTime(job.next_run) : "—",
      lastRun: last
        ? {
            pill: statusPill(last.status),
            time: fmtTime(last.start_time),
          }
        : null,
      model: last && last.model ? last.model : "—",
      runCount: job.run_count,
      hasPrompt: job.has_prompt,
      logHtmxUrl: last
        ? `/log/${encodeURIComponent(job.slug)}/${last.run_index}`
        : null,
      logTitle: last ? `${job.slug} run #${last.run_index}` : "",
    };
  });
  return {
    ...widgetBase(widget, refreshMs),
    fields: widget.fields.map((field: JobField) => ({
      key: field,
      label: JOB_LABELS[field] ?? field,
    })),
    showLogButton: widget.showLogButton,
    cards,
  };
}

export function buildModelsVM(
  widget: ModelsWidget,
  status: Status,
  refreshMs: number,
  now: Date
) {
  const rows = status.models.map((model) => {
    const statusInfo = model.limited
      ? { cls: "status-failed", label: "Limited" }
      : { cls: "status-success", label: "Available" };
    const statusTitle = model.last_usage_limit_at
      ? `Last usage limit hit: ${fmtTime(model.last_usage_limit_at)}`
      : "No usage limit seen in the cron logs";
    const resetsText = model.limited
      ? `${fmtRelative(model.resets_at, now)} (${fmtTime(model.resets_at)})`
      : "Daily 00:00 UTC";
    const resetsTitle = model.limited
      ? "Estimated next reset at 00:00 UTC"
      : `Policy: ${model.limit_policy || ""}. Next reset: ${fmtTime(model.resets_at)}`;
    return {
      model: model.model,
      statusPill: { cls: statusInfo.cls, label: statusInfo.label },
      statusTitle,
      resetsText,
      resetsTitle,
      attempts: model.attempts,
      attemptsToday: model.attempts_today,
      usageLimits: model.usage_limits,
      failures: model.failures,
      tokensInput: {
        short: fmtCompact(model.tokens_input),
        full: String(model.tokens_input),
      },
      tokensOutput: {
        short: fmtCompact(model.tokens_output),
        full: String(model.tokens_output),
      },
      tokensTotal: {
        short: fmtCompact(model.tokens_total),
        full: String(model.tokens_total),
      },
      lastUsed: fmtTime(model.last_used),
    };
  });
  return {
    ...widgetBase(widget, refreshMs),
    showNote: widget.showNote,
    note: [status.limit_info.free_models, status.limit_info.reset_time, status.limit_info.observed]
      .filter(Boolean)
      .join(" "),
    columns: widget.columns.map((column: ModelColumn) => ({
      key: column,
      label: MODEL_LABELS[column] ?? column,
    })),
    rows,
  };
}

export function buildErrorsVM(
  widget: ErrorsWidget,
  status: Status,
  refreshMs: number
) {
  const items = status.recent_errors.slice(0, widget.limit).map((item) => ({
    time: fmtTime(item.time),
    automation: item.automation,
    runIndex: item.run_index,
    message: item.message,
    logHtmxUrl: `/log/${encodeURIComponent(item.automation)}/${item.run_index}`,
    logTitle: `${item.automation} run #${item.run_index}`,
  }));
  return {
    ...widgetBase(widget, refreshMs),
    items,
  };
}

export interface RunsQuery {
  automation?: string | null;
  status?: string | null;
  page?: string | null;
}

export function buildRunsVM(
  widget: RunsWidget,
  status: Status,
  refreshMs: number,
  query: RunsQuery
) {
  const showAutomationFilter = widget.filters.includes("automation");
  const showStatusFilter = widget.filters.includes("status");

  const automationNames = new Set<string>();
  for (const job of status.jobs) automationNames.add(job.slug);
  for (const run of status.runs) automationNames.add(run.automation);
  const automationOptions = [...automationNames].sort();

  const selectedAutomation =
    showAutomationFilter &&
    query.automation &&
    automationOptions.includes(query.automation)
      ? query.automation
      : "";
  const statusOptions = ["success", "failed", "running", "incomplete"];
  const selectedStatus =
    showStatusFilter && query.status && statusOptions.includes(query.status)
      ? query.status
      : "";

  let runs = status.runs.filter((run) => {
    if (selectedAutomation && run.automation !== selectedAutomation) return false;
    if (selectedStatus && run.status !== selectedStatus) return false;
    return true;
  });
  if (widget.sort === "start_time asc") {
    runs = [...runs].sort((a, b) => {
      if (a.start_time === b.start_time) return 0;
      return a.start_time < b.start_time ? -1 : 1;
    });
  }

  const pageSize = widget.pageSize;
  const totalPages = Math.max(1, Math.ceil(runs.length / pageSize));
  const requested = Number.parseInt(query.page ?? "1", 10);
  let page = Number.isFinite(requested) && requested >= 1 ? requested : 1;
  if (page > totalPages) page = totalPages;
  if (page < 1) page = 1;
  const start = (page - 1) * pageSize;
  const pageRuns = runs.slice(start, start + pageSize);

  const rows = pageRuns.map((run) => {
    const tokenTitle = run.usage
      ? `Input ${run.usage.tokens_input}, output ${run.usage.tokens_output}, ` +
        `reasoning ${run.usage.tokens_reasoning}, cache read ${run.usage.tokens_cache_read}, ` +
        `cache write ${run.usage.tokens_cache_write}`
      : "";
    const text = detailsText(run);
    return {
      statusPill: statusPill(run.status),
      automation: run.automation,
      runIndex: run.run_index,
      startTime: fmtTime(run.start_time),
      duration: fmtDuration(run.duration_seconds),
      model: run.model ?? "—",
      tokens: {
        short: run.usage ? fmtCompact(run.usage.tokens_total) : "—",
        title: tokenTitle,
      },
      details: text || "—",
      logHtmxUrl: `/log/${encodeURIComponent(run.automation)}/${run.run_index}`,
      logTitle: `${run.automation} run #${run.run_index}`,
    };
  });

  const info =
    runs.length === 0
      ? "No runs to show"
      : `Showing ${start + 1}–${start + pageRuns.length} of ${runs.length} · Page ${page} of ${totalPages}`;

  return {
    ...widgetBase(widget, refreshMs),
    includeSelector: `#${widget.id}-filters`,
    formId: `${widget.id}-filters`,
    columns: widget.columns.map((column: RunColumn) => ({
      key: column,
      label: RUN_LABELS[column] ?? column,
    })),
    showAutomationFilter,
    showStatusFilter,
    automationOptions,
    selectedAutomation,
    selectedStatus,
    statusOptions,
    rows,
    page: {
      info,
      value: page,
      prevDisabled: page <= 1,
      nextDisabled: page >= totalPages,
      prevPage: Math.max(1, page - 1),
      nextPage: Math.min(totalPages, page + 1),
    },
  };
}

export function buildWidgetVM(
  widget: WidgetConfig,
  status: Status,
  config: LecronConfig,
  query: RunsQuery = {},
  now: Date = new Date()
) {
  const refreshMs = config.server.refreshMs;
  switch (widget.type) {
    case "summary":
      return buildSummaryVM(widget, status, refreshMs);
    case "jobs":
      return buildJobsVM(widget, status, refreshMs);
    case "models":
      return buildModelsVM(widget, status, refreshMs, now);
    case "errors":
      return buildErrorsVM(widget, status, refreshMs);
    case "runs":
      return buildRunsVM(widget, status, refreshMs, query);
  }
}

export function buildPageVM(config: LecronConfig, status: Status, now: Date = new Date()) {
  return {
    title: config.title,
    subtitle: config.subtitle,
    refreshMs: config.server.refreshMs,
    updatedText: `Updated ${fmtClock(now)}`,
    widgets: config.layout.map((widget) => buildWidgetVM(widget, status, config, {}, now)),
  };
}

const LOG_ERROR_RE = /(ERROR|FAILED|stderr|usage limit|Forbidden|Traceback|\[failed\]|panic)/i;
const LOG_DONE_RE = /automation .* DONE\b/;

export function buildLogVM(title: string, logText: string) {
  const lines = logText.split("\n").map((line) => {
    let cls = "";
    if (LOG_ERROR_RE.test(line)) cls = "log-error";
    else if (LOG_DONE_RE.test(line)) cls = "log-done";
    return { text: line, cls };
  });
  return {
    title,
    meta: `${lines.length} lines`,
    lines,
  };
}

export function runStatusLabel(status: RunStatus): string {
  return STATUS_LABELS[status] ?? status;
}

export const DEFAULT_RUN_COLUMNS = RUN_COLUMNS;
