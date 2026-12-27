export type RunStatus = "success" | "failed" | "running" | "incomplete" | "unknown";

export interface RunUsage {
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  tokens_total: number;
  cost: number;
}

export interface RunSession {
  session_id: string;
  model: string | null;
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  tokens_total: number;
  cost: number;
}

export interface UsageLimitEvent {
  model: string;
  time: string;
}

export interface Run {
  automation: string;
  run_index: number;
  start_time: string;
  end_time: string | null;
  duration_seconds: number | null;
  status: RunStatus;
  model: string | null;
  models_tried: string[];
  model_attempts: string[];
  sessions: RunSession[];
  usage_limit_models: string[];
  usage_limit_events: UsageLimitEvent[];
  failed_models: string[];
  usage: RunUsage | null;
  errors: string[];
  error_summary: string;
  lines_count: number;
  log_url: string;
}

export interface Job {
  slug: string;
  schedule: string;
  command: string;
  run_count: number;
  last_run: Run | null;
  has_prompt: boolean;
  next_run: string | null;
}

export interface ModelStats {
  model: string;
  attempts: number;
  successes: number;
  usage_limits: number;
  failures: number;
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  tokens_total: number;
  cost: number;
  last_used: string | null;
  last_usage_limit_at: string | null;
  last_success_at: string | null;
  attempts_today: number;
  tokens_today: number;
  limited: boolean;
  resets_at: string | null;
  limit_policy: string;
  reset_utc: string;
}

export interface RecentError {
  automation: string;
  time: string;
  message: string;
  log_url: string;
  run_index: number;
}

export interface LimitInfo {
  free_models: string;
  reset_time: string;
  observed: string;
}

export interface Summary {
  automations: number;
  runs: number;
  failed_24h: number;
  errors_24h: number;
  running: number;
  models_used: number;
  attempts_24h: number;
  tokens_24h: number;
}

export interface Status {
  generated_at: string;
  jobs: Job[];
  runs: Run[];
  models: ModelStats[];
  limit_info: LimitInfo;
  recent_errors: RecentError[];
  summary: Summary;
}

export interface SessionUsageInfo extends RunUsage {
  model: string | null;
  time_updated: number | null;
}
