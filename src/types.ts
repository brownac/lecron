export type RunStatus = string;

export interface Run extends Record<string, unknown> {
  job: string;
  run_index: number;
  start_time: string | null;
  end_time: string | null;
  duration_seconds: number | null;
  status: RunStatus;
  lines_count: number;
  log_url: string;
}

export interface Job {
  job: string;
  schedule: string;
  command: string;
  run_count: number;
  last_run: Run | null;
  next_run: string | null;
  active: boolean;
}

export interface Status {
  generated_at: string;
  jobs: Job[];
  runs: Run[];
}
