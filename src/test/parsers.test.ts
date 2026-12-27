import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../config.js";
import { nextRunTime } from "../data/cron.js";
import { buildRun, getRunLog, parseRawRuns } from "../data/logs.js";
import { buildStatus } from "../data/status.js";

const LOG = [
  "[2026-12-27T08:00:00Z] starting automation alpha in /tmp/alpha",
  "[2026-12-27T08:00:01Z] model attempt 1/2: provider/model-a",
  "[2026-12-27T08:00:02Z] session created: ses_abc123",
  "[2026-12-27T08:01:00Z] usage limit on provider/model-a; switching to next model",
  "[2026-12-27T08:01:01Z] model attempt 2/2: provider/model-b",
  "[2026-12-27T08:01:02Z] session created: ses_def456",
  "[2026-12-27T08:02:00Z] automation alpha DONE with provider/model-b",
  "",
].join("\n");

const FAIL_LOG = [
  "[2026-12-27T09:00:00Z] starting automation beta in /tmp/beta",
  "[2026-12-27T09:00:01Z] model attempt 1/1: provider/model-a",
  "[2026-12-27T09:00:30Z] automation beta FAILED on provider/model-a: gateway timeout",
  "",
].join("\n");

function fixture(): { dir: string; logs: string; prompts: string } {
  const dir = mkdtempSync(join(tmpdir(), "lecron-test-"));
  const logs = join(dir, "logs");
  const prompts = join(dir, "prompts");
  mkdirSync(logs);
  mkdirSync(prompts);
  writeFileSync(join(logs, "alpha.log"), LOG);
  writeFileSync(join(logs, "beta.log"), FAIL_LOG);
  writeFileSync(join(prompts, "alpha.txt"), "prompt");
  return { dir, logs, prompts };
}

test("nextRunTime computes the next UTC match", () => {
  const now = new Date("2026-12-27T08:30:00Z");
  assert.equal(nextRunTime("0 9 * * *", now), "2026-12-27T09:00:00Z");
  assert.equal(nextRunTime("*/15 * * * *", now), "2026-12-27T08:45:00Z");
  assert.equal(nextRunTime("bad", now), null);
});

test("log parser builds run status, model attempts and errors", () => {
  const { logs } = fixture();
  const rawRuns = parseRawRuns(join(logs, "alpha.log"));
  assert.equal(rawRuns.length, 1);
  const run = buildRun(rawRuns[0], 0, false);
  assert.equal(run.status, "success");
  assert.equal(run.model, "provider/model-b");
  assert.deepEqual(run.model_attempts, ["provider/model-a", "provider/model-b"]);
  assert.deepEqual(run.usage_limit_models, ["provider/model-a"]);
  assert.equal(run.sessions.length, 2);
  assert.equal(run.duration_seconds, 120);
  assert.equal(run.errors.length, 1);
  assert.equal(run.log_url, "/api/log/alpha/0");

  const failedRun = buildRun(parseRawRuns(join(logs, "beta.log"))[0], 0, false);
  assert.equal(failedRun.status, "failed");
  assert.equal(failedRun.error_summary, "on provider/model-a: gateway timeout");
  assert.deepEqual(failedRun.failed_models, ["provider/model-a"]);

  const text = getRunLog(logs, "alpha", 0);
  assert.ok(text && text.includes("automation alpha DONE"));
  assert.equal(getRunLog(logs, "../alpha", 0), null);
});

test("buildStatus aggregates logs, jobs and model stats", () => {
  const { logs, prompts } = fixture();
  const config = parseConfig({
    sources: {
      logs_dir: logs,
      prompts_dir: prompts,
      crontab: false,
      runner_names: [],
    },
  });
  const now = new Date("2026-12-27T10:00:00Z");
  const status = buildStatus(config, now);
  assert.equal(status.runs.length, 2);
  assert.equal(status.jobs.length, 2);
  assert.equal(status.summary.automations, 2);
  assert.equal(status.summary.runs, 2);
  assert.equal(status.summary.failed_24h, 1);
  assert.equal(status.summary.errors_24h, 1);
  assert.equal(status.summary.models_used, 2);
  assert.equal(status.summary.attempts_24h, 3);
  assert.equal(status.recent_errors.length, 1);
  const alpha = status.jobs.find((job) => job.slug === "alpha");
  assert.equal(alpha?.has_prompt, true);
  assert.equal(alpha?.run_count, 1);
  const modelA = status.models.find((model) => model.model === "provider/model-a");
  assert.equal(modelA?.usage_limits, 1);
  assert.equal(modelA?.limited, true);
  assert.equal(modelA?.attempts, 2);
});
