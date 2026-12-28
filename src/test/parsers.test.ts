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
  "[2026-12-27T08:00:00Z] starting job alpha in /tmp/alpha",
  "[2026-12-27T08:00:01Z] step: fetch",
  "[2026-12-27T08:02:00Z] job alpha DONE",
  "",
].join("\n");

const FAIL_LOG = [
  "[2026-12-27T09:00:00Z] starting job beta in /tmp/beta",
  "[2026-12-27T09:00:01Z] step: fetch",
  "[2026-12-27T09:00:30Z] ERROR: gateway timeout",
  "[2026-12-27T09:00:31Z] job beta FAILED: gateway timeout",
  "",
].join("\n");

function fixture(): { dir: string; logs: string } {
  const dir = mkdtempSync(join(tmpdir(), "lecron-test-"));
  const logs = join(dir, "logs");
  mkdirSync(logs);
  writeFileSync(join(logs, "alpha.log"), LOG);
  writeFileSync(join(logs, "beta.log"), FAIL_LOG);
  return { dir, logs };
}

function testConfig(logs: string) {
  return parseConfig({
    sources: { logs_dir: logs, crontab: false },
    parse: {
      run_start: "^\\[(?P<start_time>[^\\]]+)\\] starting job (?P<name>\\S+)",
      timestamp: "^\\[(?P<time>[^\\]]+)\\]",
      fields: [
        {
          name: "status",
          rules: [
            { match: "\\bDONE\\b", value: "success" },
            { match: "\\bFAILED\\b", value: "failed" },
          ],
        },
        { name: "error", match: "FAILED(?P<value>.*)", trim: ": " },
        { name: "errors", match: "(?P<value>.*\\bERROR\\b.*)", mode: "all" },
      ],
    },
  });
}

test("nextRunTime computes the next UTC match", () => {
  const now = new Date("2026-12-27T08:30:00Z");
  assert.equal(nextRunTime("0 9 * * *", now), "2026-12-27T09:00:00Z");
  assert.equal(nextRunTime("*/15 * * * *", now), "2026-12-27T08:45:00Z");
  assert.equal(nextRunTime("bad", now), null);
});

test("log parser extracts configured fields generically", () => {
  const { logs } = fixture();
  const config = testConfig(logs);

  const rawRuns = parseRawRuns(join(logs, "alpha.log"), config.parse);
  assert.equal(rawRuns.length, 1);
  const run = buildRun(rawRuns[0], 0, "alpha", false, config.parse);
  assert.equal(run.job, "alpha");
  assert.equal(run.status, "success");
  assert.equal(run.start_time, "2026-12-27T08:00:00Z");
  assert.equal(run.end_time, "2026-12-27T08:02:00Z");
  assert.equal(run.duration_seconds, 120);
  assert.equal(run.lines_count, 3);
  assert.equal(run.log_url, "/api/log/alpha/0");
  assert.equal(run.name, "alpha");

  const failed = buildRun(parseRawRuns(join(logs, "beta.log"), config.parse)[0], 0, "beta", false, config.parse);
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, "gateway timeout");
  assert.deepEqual(failed.errors, ["[2026-12-27T09:00:30Z] ERROR: gateway timeout"]);

  const text = getRunLog(logs, "alpha", 0, config.parse);
  assert.ok(text && text.includes("job alpha DONE"));
  assert.equal(getRunLog(logs, "../alpha", 0, config.parse), null);
});

test("parser falls back to running/incomplete status", () => {
  const dir = mkdtempSync(join(tmpdir(), "lecron-test-"));
  const logs = join(dir, "logs");
  mkdirSync(logs);
  writeFileSync(join(logs, "job.log"), "[2026-12-27T08:00:00Z] started\n");
  const config = parseConfig({ sources: { logs_dir: logs, crontab: false } });
  const raw = parseRawRuns(join(logs, "job.log"), config.parse)[0];
  const running = buildRun(raw, 0, "job", true, config.parse);
  const incomplete = buildRun(raw, 0, "job", false, config.parse);
  assert.equal(running.status, "running");
  assert.equal(incomplete.status, "incomplete");
});

test("buildStatus aggregates logs into generic jobs and runs", () => {
  const { logs } = fixture();
  const config = testConfig(logs);
  const status = buildStatus(config, new Date("2026-12-27T10:00:00Z"));
  assert.equal(status.runs.length, 2);
  assert.equal(status.jobs.length, 2);
  assert.deepEqual(status.jobs.map((j) => j.job), ["alpha", "beta"]);
  const alpha = status.jobs.find((j) => j.job === "alpha");
  assert.equal(alpha?.run_count, 1);
  assert.equal(alpha?.last_run?.status, "success");
  const beta = status.jobs.find((j) => j.job === "beta");
  assert.equal(beta?.last_run?.status, "failed");
  // newest first
  assert.equal(status.runs[0].job, "beta");
  assert.equal(status.runs[1].job, "alpha");
});

test("arbitrary log formats work with custom parse rules", () => {
  const dir = mkdtempSync(join(tmpdir(), "lecron-test-"));
  const logs = join(dir, "logs");
  mkdirSync(logs);
  writeFileSync(
    join(logs, "backup.log"),
    [
      "2026-12-27 08:00:00 START backup",
      "2026-12-27 08:00:05 copying files",
      "2026-12-27 08:01:00 END ok",
      "",
    ].join("\n")
  );
  const config = parseConfig({
    sources: { logs_dir: logs, crontab: false },
    parse: {
      run_start: "^(?P<start_time>\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2}) START (?P<task>\\S+)",
      timestamp: "(?P<time>\\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2}:\\d{2})",
      fields: [
        { name: "status", rules: [{ match: "END ok", value: "ok" }, { match: "END fail", value: "fail" }] },
      ],
    },
  });
  const status = buildStatus(config, new Date("2026-12-27T10:00:00Z"));
  assert.equal(status.runs.length, 1);
  const run = status.runs[0];
  assert.equal(run.job, "backup");
  assert.equal(run.task, "backup");
  assert.equal(run.status, "ok");
  assert.equal(run.start_time, "2026-12-27 08:00:00");
  assert.equal(run.end_time, "2026-12-27 08:01:00");
});
