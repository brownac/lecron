import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";

export const SUMMARY_METRICS = [
  "automations",
  "runs",
  "failed_24h",
  "errors_24h",
  "running",
  "models_used",
  "attempts_24h",
  "tokens_24h",
] as const;

export const JOB_FIELDS = [
  "schedule",
  "next_run",
  "last_run",
  "model",
  "run_count",
  "has_prompt",
] as const;

export const MODEL_COLUMNS = [
  "model",
  "status",
  "resets",
  "attempts",
  "attempts_today",
  "usage_limits",
  "failures",
  "tokens_input",
  "tokens_output",
  "tokens_total",
  "last_used",
] as const;

export const RUN_COLUMNS = [
  "status",
  "automation",
  "start_time",
  "duration",
  "model",
  "tokens",
  "details",
] as const;

export const RUN_FILTERS = ["automation", "status"] as const;

export type SummaryMetric = (typeof SUMMARY_METRICS)[number];
export type JobField = (typeof JOB_FIELDS)[number];
export type ModelColumn = (typeof MODEL_COLUMNS)[number];
export type RunColumn = (typeof RUN_COLUMNS)[number];
export type RunFilter = (typeof RUN_FILTERS)[number];
export type Tone = "bad" | "plain";

export const SUMMARY_LABELS: Record<string, string> = {
  automations: "Automations",
  runs: "Total runs",
  failed_24h: "Failed (24h)",
  errors_24h: "Error lines (24h)",
  running: "Running now",
  models_used: "Models used",
  attempts_24h: "Model attempts (24h)",
  tokens_24h: "Tokens (24h)",
};

export const JOB_LABELS: Record<string, string> = {
  schedule: "Schedule",
  next_run: "Next run",
  last_run: "Last run",
  model: "Model",
  run_count: "Runs",
  has_prompt: "Prompt",
};

export const MODEL_LABELS: Record<string, string> = {
  model: "Model",
  status: "Status",
  resets: "Limit resets",
  attempts: "Attempts",
  attempts_today: "Attempts today",
  usage_limits: "Usage limits",
  failures: "Failures",
  tokens_input: "Tokens in",
  tokens_output: "Tokens out",
  tokens_total: "Total tokens",
  last_used: "Last used",
};

export const RUN_LABELS: Record<string, string> = {
  status: "Status",
  automation: "Automation",
  start_time: "Started",
  duration: "Duration",
  model: "Model",
  tokens: "Tokens",
  details: "Details",
};

export interface ServerConfig {
  host: string;
  port: number;
  refreshMs: number;
}

export interface SourcesConfig {
  logsDir: string;
  promptsDir: string;
  crontab: boolean;
  runnerNames: string[];
  usageDb: string | null;
  usageTable: string;
}

interface WidgetBase {
  id: string;
  title: string;
  span: number;
  collapsed: boolean;
}

export interface SummaryWidget extends WidgetBase {
  type: "summary";
  metrics: SummaryMetric[];
  tone: Record<string, Tone>;
}

export interface JobsWidget extends WidgetBase {
  type: "jobs";
  fields: JobField[];
  showLogButton: boolean;
}

export interface ModelsWidget extends WidgetBase {
  type: "models";
  columns: ModelColumn[];
  showNote: boolean;
}

export interface ErrorsWidget extends WidgetBase {
  type: "errors";
  limit: number;
}

export interface RunsWidget extends WidgetBase {
  type: "runs";
  columns: RunColumn[];
  filters: RunFilter[];
  pageSize: number;
  sort: "start_time desc" | "start_time asc";
}

export type WidgetConfig =
  | SummaryWidget
  | JobsWidget
  | ModelsWidget
  | ErrorsWidget
  | RunsWidget;

export interface LecronConfig {
  server: ServerConfig;
  title: string;
  subtitle: string;
  sources: SourcesConfig;
  layout: WidgetConfig[];
}

export class ConfigError extends Error {}

const defaultMetrics: SummaryMetric[] = [...SUMMARY_METRICS];
const defaultJobFields: JobField[] = ["schedule", "next_run", "last_run", "model"];
const defaultModelColumns: ModelColumn[] = [...MODEL_COLUMNS];
const defaultRunColumns: RunColumn[] = [...RUN_COLUMNS];

const baseWidgetFields = {
  id: z.string().regex(/^[A-Za-z0-9_-]+$/, "id must use letters, digits, _ or -").optional(),
  title: z.string().optional(),
  span: z.number().int().min(1).max(12).optional(),
  collapsed: z.boolean().optional(),
};

const SummaryWidgetSchema = z
  .object({
    ...baseWidgetFields,
    type: z.literal("summary"),
    title: z.string().default(""),
    span: z.number().int().min(1).max(12).default(12),
    collapsed: z.boolean().default(false),
    metrics: z.array(z.enum(SUMMARY_METRICS)).default(defaultMetrics),
    tone: z.record(z.string(), z.enum(["bad", "plain"])).default({}),
  })
  .strict();

const JobsWidgetSchema = z
  .object({
    ...baseWidgetFields,
    type: z.literal("jobs"),
    title: z.string().default("Automations"),
    span: z.number().int().min(1).max(12).default(12),
    collapsed: z.boolean().default(false),
    fields: z.array(z.enum(JOB_FIELDS)).default(defaultJobFields),
    show_log_button: z.boolean().default(true),
  })
  .strict();

const ModelsWidgetSchema = z
  .object({
    ...baseWidgetFields,
    type: z.literal("models"),
    title: z.string().default("Model usage and limits"),
    span: z.number().int().min(1).max(12).default(12),
    collapsed: z.boolean().default(false),
    columns: z.array(z.enum(MODEL_COLUMNS)).default(defaultModelColumns),
    show_note: z.boolean().default(true),
  })
  .strict();

const ErrorsWidgetSchema = z
  .object({
    ...baseWidgetFields,
    type: z.literal("errors"),
    title: z.string().default("Recent errors"),
    span: z.number().int().min(1).max(12).default(12),
    collapsed: z.boolean().default(false),
    limit: z.number().int().min(1).max(500).default(15),
  })
  .strict();

const RunsWidgetSchema = z
  .object({
    ...baseWidgetFields,
    type: z.literal("runs"),
    title: z.string().default("Runs"),
    span: z.number().int().min(1).max(12).default(12),
    collapsed: z.boolean().default(false),
    columns: z.array(z.enum(RUN_COLUMNS)).default(defaultRunColumns),
    filters: z.array(z.enum(RUN_FILTERS)).default(["automation", "status"]),
    page_size: z.number().int().min(1).max(500).default(25),
    sort: z.enum(["start_time desc", "start_time asc"]).default("start_time desc"),
  })
  .strict();

const WidgetSchema = z.discriminatedUnion("type", [
  SummaryWidgetSchema,
  JobsWidgetSchema,
  ModelsWidgetSchema,
  ErrorsWidgetSchema,
  RunsWidgetSchema,
]);

const defaultLayoutRaw: Record<string, unknown>[] = [
  { type: "summary" },
  { type: "jobs", collapsed: true },
  { type: "models", collapsed: true },
  { type: "errors", collapsed: true },
  { type: "runs", collapsed: true },
];

const ConfigSchema = z
  .object({
    server: z
      .object({
        host: z.string().min(1).default("127.0.0.1"),
        port: z.number().int().min(1).max(65535).default(8787),
        refresh: z.union([z.number(), z.string()]).default("15s"),
      })
      .strict(),
    title: z.string().default("Cron Dashboard"),
    subtitle: z.string().default("Cron run history, errors and logs"),
    sources: z
      .object({
        logs_dir: z.string().min(1).default("~/.local/share/lecron/logs"),
        prompts_dir: z.string().min(1).default("~/.local/share/lecron/prompts"),
        crontab: z.boolean().default(true),
        runner_names: z.array(z.string().min(1)).default(["automation-runner"]),
        usage_db: z.string().nullable().default(null),
        usage_table: z
          .string()
          .regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "usage_table must be a plain identifier")
          .default("session_v2"),
      })
      .strict(),
    layout: z.array(WidgetSchema).min(1),
  })
  .strict();

export function parseRefreshMs(value: number | string): number {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      throw new ConfigError("server.refresh must be 0 or more");
    }
    return Math.round(value * 1000);
  }
  const text = value.trim().toLowerCase();
  if (text === "off" || text === "0" || text === "") return 0;
  const match = /^(\d+)\s*(ms|s|m)$/.exec(text);
  if (!match) {
    throw new ConfigError(
      `server.refresh "${value}" is invalid. Use a value like 15s, 1m, 500ms or off.`
    );
  }
  const amount = Number(match[1]);
  const unit = match[2];
  if (unit === "ms") return amount;
  if (unit === "m") return amount * 60_000;
  return amount * 1000;
}

export function expandPath(value: string): string {
  let out = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_, a, b) => {
    const name = a ?? b;
    return process.env[name] ?? "";
  });
  if (out === "~") out = homedir();
  else if (out.startsWith("~/")) out = join(homedir(), out.slice(2));
  return out;
}

function assignIds(widgets: WidgetConfig[], sourcePath: string): void {
  const used = new Set<string>();
  for (let index = 0; index < widgets.length; index++) {
    const widget = widgets[index];
    const explicit = widget.id;
    if (explicit) {
      if (used.has(explicit)) {
        throw new ConfigError(`${sourcePath}: layout has more than one widget with id "${explicit}"`);
      }
      used.add(explicit);
      continue;
    }
    let candidate: string = widget.type;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${widget.type}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    widget.id = candidate;
  }
}

function validateWidgets(widgets: WidgetConfig[], sourcePath: string): void {
  for (const widget of widgets) {
    if (widget.type === "summary") {
      for (const key of Object.keys(widget.tone)) {
        if (!widget.metrics.includes(key as SummaryMetric)) {
          throw new ConfigError(
            `${sourcePath}: summary widget "${widget.id}" has tone for "${key}", but "${key}" is not in its metrics`
          );
        }
      }
    }
  }
}

export function parseConfig(raw: unknown, sourcePath = "config"): LecronConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(`${sourcePath}: config must be a YAML mapping`);
  }
  const input = raw as Record<string, unknown>;
  const merged = {
    ...input,
    server: { ...((input.server as Record<string, unknown> | undefined) ?? {}) },
    sources: { ...((input.sources as Record<string, unknown> | undefined) ?? {}) },
    layout: input.layout ?? defaultLayoutRaw,
  };

  let parsed;
  try {
    parsed = ConfigSchema.parse(merged);
  } catch (error) {
    if (error instanceof z.ZodError) {
      const lines = error.issues.map((issue) => {
        const where = issue.path.length ? issue.path.join(".") : "config";
        return `${where}: ${issue.message}`;
      });
      throw new ConfigError(`${sourcePath}: ${lines.join("; ")}`);
    }
    throw error;
  }

  const widgets: WidgetConfig[] = parsed.layout.map((item) => {
    if (item.type === "jobs") {
      return {
        type: "jobs",
        id: item.id ?? "",
        title: item.title,
        span: item.span,
        collapsed: item.collapsed,
        fields: item.fields,
        showLogButton: item.show_log_button,
      };
    }
    if (item.type === "models") {
      return {
        type: "models",
        id: item.id ?? "",
        title: item.title,
        span: item.span,
        collapsed: item.collapsed,
        columns: item.columns,
        showNote: item.show_note,
      };
    }
    if (item.type === "runs") {
      return {
        type: "runs",
        id: item.id ?? "",
        title: item.title,
        span: item.span,
        collapsed: item.collapsed,
        columns: item.columns,
        filters: item.filters,
        pageSize: item.page_size,
        sort: item.sort,
      };
    }
    if (item.type === "summary") {
      return {
        type: "summary",
        id: item.id ?? "",
        title: item.title,
        span: item.span,
        collapsed: item.collapsed,
        metrics: item.metrics,
        tone: item.tone,
      };
    }
    return {
      type: "errors",
      id: item.id ?? "",
      title: item.title,
      span: item.span,
      collapsed: item.collapsed,
      limit: item.limit,
    };
  });

  assignIds(widgets, sourcePath);
  validateWidgets(widgets, sourcePath);

  return {
    server: {
      host: parsed.server.host,
      port: parsed.server.port,
      refreshMs: parseRefreshMs(parsed.server.refresh),
    },
    title: parsed.title,
    subtitle: parsed.subtitle,
    sources: {
      logsDir: expandPath(parsed.sources.logs_dir),
      promptsDir: expandPath(parsed.sources.prompts_dir),
      crontab: parsed.sources.crontab,
      runnerNames: parsed.sources.runner_names,
      usageDb: parsed.sources.usage_db ? expandPath(parsed.sources.usage_db) : null,
      usageTable: parsed.sources.usage_table,
    },
    layout: widgets,
  };
}

export function loadConfigFile(path: string, sourcePath = path): LecronConfig {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") throw new ConfigError(`Config file not found: ${sourcePath}`);
    throw new ConfigError(`Cannot read config file ${sourcePath}: ${(error as Error).message}`);
  }
  let data: unknown;
  try {
    data = YAML.parse(text);
  } catch (error) {
    throw new ConfigError(`Cannot parse YAML in ${sourcePath}: ${(error as Error).message}`);
  }
  return parseConfig(data, sourcePath);
}

export function discoverConfigPath(cwd = process.cwd()): string | null {
  const candidates = [
    join(cwd, "lecron.yaml"),
    join(cwd, "lecron.yml"),
    join(homedir(), ".config", "lecron", "config.yaml"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function defaultConfig(): LecronConfig {
  return parseConfig({}, "default config");
}

export const INIT_TEMPLATE = `# lecron dashboard configuration

server:
  host: 127.0.0.1
  port: 8787
  # Widget refresh time: 15s, 1m, 500ms or off
  refresh: 15s

title: Cron Dashboard
subtitle: Cron run history, errors and logs

sources:
  # Directory with one <job>.log file per cron job
  logs_dir: ~/.local/share/lecron/logs
  # Optional directory with <job>.txt prompt files
  prompts_dir: ~/.local/share/lecron/prompts
  crontab: true
  # Scanned in /proc to mark a run as active. Use your runner command name.
  runner_names:
    - automation-runner
  # Optional SQLite file with session token usage. Leave commented to disable.
  # usage_db: ~/.local/share/lecron/usage.db
  usage_table: session_v2

# Widgets render in this order. Each widget supports title, span (1-12) and
# collapsed (true/false).
layout:
  - type: summary
    span: 12
    metrics:
      - automations
      - runs
      - failed_24h
      - errors_24h
      - running
      - models_used
      - attempts_24h
      - tokens_24h
    tone:
      failed_24h: bad
      errors_24h: bad
  - type: jobs
    title: Automations
    collapsed: true
    fields: [schedule, next_run, last_run, model]
    show_log_button: true
  - type: models
    title: Model usage and limits
    collapsed: true
    show_note: true
    columns: [model, status, resets, attempts, attempts_today, usage_limits, failures, tokens_input, tokens_output, tokens_total, last_used]
  - type: errors
    title: Recent errors
    collapsed: true
    limit: 15
  - type: runs
    title: Runs
    collapsed: true
    columns: [status, automation, start_time, duration, model, tokens, details]
    filters: [automation, status]
    page_size: 25
    sort: start_time desc
`;

export function resolveConfigPath(inputPath?: string): string {
  if (inputPath) return resolve(inputPath);
  const found = discoverConfigPath();
  if (found) return found;
  throw new ConfigError(
    "No config file found. Pass a YAML file path, or run `lecron --init` to create lecron.yaml."
  );
}
