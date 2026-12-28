import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseConfig } from "../config.js";
import { buildStatus } from "../data/status.js";
import { renderElementPartial, renderPage, renderSectionPage } from "../render.js";

const LOG = [
  "[2026-12-27T08:00:00Z] starting job alpha in /tmp/alpha",
  "[2026-12-27T08:02:00Z] job alpha DONE",
  "",
].join("\n");

const FAIL_LOG = [
  "[2026-12-27T09:00:00Z] starting job beta in /tmp/beta",
  "[2026-12-27T09:00:30Z] job beta FAILED: gateway timeout",
  "",
].join("\n");

function fixture(): { logs: string } {
  const dir = mkdtempSync(join(tmpdir(), "lecron-test-"));
  const logs = join(dir, "logs");
  mkdirSync(logs);
  writeFileSync(join(logs, "alpha.log"), LOG);
  writeFileSync(join(logs, "beta.log"), FAIL_LOG);
  return { logs };
}

function testConfig(logs: string) {
  return parseConfig({
    sources: { logs_dir: logs, crontab: false },
    parse: {
      run_start: "^\\[(?P<start_time>[^\\]]+)\\] starting job",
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
      ],
    },
  });
}

test("renderPage renders composed elements and expressions", () => {
  const { logs } = fixture();
  const config = parseConfig({
    sources: { logs_dir: logs, crontab: false },
    parse: {
      run_start: "^\\[(?P<start_time>[^\\]]+)\\] starting job",
      timestamp: "^\\[(?P<time>[^\\]]+)\\]",
      fields: [
        { name: "status", rules: [{ match: "\\bDONE\\b", value: "success" }, { match: "\\bFAILED\\b", value: "failed" }] },
      ],
    },
    layout: [
      {
        type: "metrics",
        id: "stats",
        items: [
          { label: "Runs", value: "{{ runs | count }}" },
          { label: "Failed", value: "{{ runs | where('status', 'failed') | count }}" },
        ],
      },
      {
        type: "section",
        id: "custom",
        title: "Custom",
        items: [
          {
            type: "table",
            id: "run-table",
            rows: "{{ runs }}",
            filters: [{ field: "status", options: ["success", "failed"] }],
            page_size: 1,
            columns: [
              { header: "Job", cell: "{{ row.job | upper }}" },
              { header: "Status", cell: { type: "pill", value: "{{ row.status }}" } },
              {
                header: "",
                cell: { type: "button", label: "Log", action: "log", slug: "{{ row.job }}", index: "{{ row.run_index }}" },
              },
            ],
          },
        ],
      },
    ],
  });
  const status = buildStatus(config, new Date("2026-12-27T10:00:00Z"));
  const html = renderPage(config, status, new Date("2026-12-27T10:00:00Z"));
  assert.ok(html.includes('<div class="summary-card"><div class="label">Runs</div><div class="value">2</div></div>'));
  assert.ok(html.includes('<div class="value">1</div>'));
  assert.ok(html.includes('href="/section/custom"'));
  assert.ok(html.includes("Custom"));
  assert.ok(!html.includes("BETA"));
  assert.ok(!html.includes("Showing 1–1 of 2"));

  const sectionHtml = renderSectionPage(config, status, "custom", new Date("2026-12-27T10:00:00Z"));
  assert.ok(sectionHtml);
  assert.ok(sectionHtml.includes("BETA"));
  assert.ok(sectionHtml.includes('class="pill status-failed"'));
  assert.ok(sectionHtml.includes("hx-get=\"/log/beta/0\""));
  assert.ok(sectionHtml.includes("Showing 1–1 of 2 · Page 1 of 2"));
  assert.ok(sectionHtml.includes('href="/"'));

  const tableSearch = new URLSearchParams();
  tableSearch.set("_path", "1.0");
  const failedHtml = renderElementPartial(config, status, "run-table", tableSearch, new Date("2026-12-27T10:00:00Z"));
  assert.ok(failedHtml && failedHtml.includes("BETA"));
  assert.ok(!failedHtml?.includes("ALPHA"));
});

test("tables inside each loops resolve their element context", () => {
  const { logs } = fixture();
  const config = parseConfig({
    sources: { logs_dir: logs, crontab: false },
    parse: {
      run_start: "^\\[(?P<start_time>[^\\]]+)\\] starting job",
      timestamp: "^\\[(?P<time>[^\\]]+)\\]",
      fields: [
        { name: "status", rules: [{ match: "\\bDONE\\b", value: "success" }, { match: "\\bFAILED\\b", value: "failed" }] },
      ],
    },
    layout: [
      {
        type: "each",
        over: "{{ jobs }}",
        as: "job",
        items: [
          {
            type: "table",
            id: "job-runs",
            rows: "{{ runs | where('job', job.job) }}",
            columns: [{ header: "Job", cell: "{{ row.job }}" }],
          },
        ],
      },
    ],
  });
  const status = buildStatus(config, new Date("2026-12-27T10:00:00Z"));
  const html = renderPage(config, status, new Date("2026-12-27T10:00:00Z"));
  assert.ok(html.includes("alpha"));
  assert.ok(html.includes("beta"));

  const search = new URLSearchParams();
  search.set("_path", "0.0");
  search.set("_loop", "1");
  const partial = renderElementPartial(config, status, "job-runs", search, new Date("2026-12-27T10:00:00Z"));
  assert.ok(partial);
  assert.ok(partial.includes("beta"));
  assert.ok(!partial.includes("alpha"));
});
