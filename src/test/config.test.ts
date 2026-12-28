import { test } from "node:test";
import assert from "node:assert/strict";
import { ConfigError, defaultConfig, parseConfig, parseRefreshMs } from "../config.js";

test("default config is generic", () => {
  const config = defaultConfig();
  assert.equal(config.server.port, 8787);
  assert.equal(config.sources.logsDir.endsWith("/.local/share/lecron/logs"), true);
  assert.equal(config.sources.crontab, true);
  assert.equal(config.sources.cronMatch, null);
  assert.deepEqual(config.sources.activeMatch, []);
  assert.deepEqual(config.layout.map((w) => w.id), ["summary", "jobs", "runs"]);
  assert.equal(config.layout[0].span, 12);
  assert.equal(config.parse.runStart, null);
  assert.equal(config.parse.fallbackStatus, "incomplete");
});

test("parse config accepts field rules and validates regexes", () => {
  const config = parseConfig({
    parse: {
      run_start: "^\\[(?P<start_time>[^\\]]+)\\] START (?P<name>\\S+)",
      fields: [
        {
          name: "status",
          rules: [
            { match: "\\bDONE\\b", value: "success" },
            { match: "\\bFAILED\\b", value: "failed" },
          ],
        },
        { name: "message", match: "FAILED(?P<value>.*)", trim: true },
      ],
    },
  });
  assert.equal(config.parse.fields.length, 2);
  assert.equal(config.parse.fields[0].name, "status");
  assert.equal(config.parse.fields[0].rules.length, 2);
  assert.equal(config.parse.fields[1].rules[0].group, undefined);
});

test("layout composes nested elements, tables, filters and components", () => {
  const config = parseConfig({
    title: "My page",
    css: ".x { color: red; }",
    components: {
      "run-pill": { type: "pill", value: "{{ run.status }}" },
    },
    layout: [
      {
        type: "section",
        id: "custom",
        title: "Custom",
        items: [
          {
            type: "row",
            items: [
              { type: "component", name: "run-pill", vars: { run: "{{ jobs.0.last_run }}" } },
              { type: "text", value: "{{ runs | where('status', 'failed') | count }}" },
            ],
          },
          {
            type: "table",
            id: "my-table",
            rows: "{{ runs }}",
            sort: { field: "start_time", dir: "desc" },
            page_size: 5,
            filters: [{ field: "status", options: ["success", "failed"] }],
            columns: [
              { header: "Status", cell: { type: "pill", value: "{{ row.status }}" } },
              { header: "Name", cell: "{{ row.job }}" },
            ],
          },
        ],
      },
    ],
  });
  assert.equal(config.title, "My page");
  assert.equal(config.css, ".x { color: red; }");
  assert.deepEqual(config.layout.map((w) => w.id), ["custom"]);
  const section = config.layout[0];
  assert.equal(section.type, "section");
  if (section.type !== "section") return;
  const table = section.items[1];
  assert.equal(table.type, "table");
  if (table.type !== "table") return;
  assert.equal(table.id, "my-table");
  assert.equal(table.pageSize, 5);
  assert.equal(table.filters.length, 1);
  assert.equal(table.sort?.dir, "desc");
  assert.equal(table.columns.length, 2);
  assert.ok(config.components["run-pill"]);
});

test("each and if elements keep nested layout", () => {
  const config = parseConfig({
    layout: [
      {
        type: "each",
        over: "{{ jobs }}",
        as: "job",
        items: [
          {
            type: "if",
            when: "{{ job.last_run }}",
            items: [{ type: "text", value: "{{ job.job }}" }],
            otherwise: [{ type: "text", value: "none" }],
          },
        ],
      },
    ],
  });
  const each = config.layout[0];
  assert.equal(each.type, "each");
  if (each.type !== "each") return;
  assert.equal(each.as, "job");
  assert.equal(each.items[0].type, "if");
});

test("invalid config values fail with a clear error", () => {
  assert.throws(() => parseConfig({ layout: [{ type: "unknown" }] }), ConfigError);
  assert.throws(
    () => parseConfig({ layout: [{ type: "table", rows: "{{ runs }}", columns: [{ header: "x", cell: "y", nope: 1 }] }] }),
    ConfigError
  );
  assert.throws(() => parseConfig({ layout: [{ type: "section", surprise: true }] }), ConfigError);
  assert.throws(
    () =>
      parseConfig({
        layout: [
          { type: "section", id: "same" },
          { type: "stack", id: "same" },
        ],
      }),
    ConfigError
  );
  assert.throws(
    () =>
      parseConfig({
        layout: [{ type: "text", value: "{{ runs | nope }}" }],
      }),
    ConfigError
  );
  assert.throws(
    () => parseConfig({ parse: { run_start: "(" } }),
    /invalid regex/
  );
  assert.throws(
    () => parseConfig({ parse: { fields: [{ name: "x" }] } }),
    /needs a "match"/
  );
  assert.throws(
    () => parseConfig({ parse: { fields: [{ name: "x", match: "a" }, { name: "x", match: "b" }] } }),
    /duplicate field name/
  );
  assert.throws(() => parseConfig({ sources: { logs_dir: "/tmp/logs", unknown: true } }), ConfigError);
});

test("refresh parsing accepts duration strings and numbers", () => {
  assert.equal(parseRefreshMs("15s"), 15000);
  assert.equal(parseRefreshMs("1m"), 60000);
  assert.equal(parseRefreshMs("500ms"), 500);
  assert.equal(parseRefreshMs("off"), 0);
  assert.equal(parseRefreshMs(2), 2000);
  assert.throws(() => parseRefreshMs("banana"), /refresh/);
});
