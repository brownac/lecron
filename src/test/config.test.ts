import { test } from "node:test";
import assert from "node:assert/strict";
import {
  ConfigError,
  defaultConfig,
  parseConfig,
  parseRefreshMs,
} from "../config.js";

test("default config is generic and has the five default widgets", () => {
  const config = defaultConfig();
  assert.equal(config.server.port, 8787);
  assert.equal(config.sources.logsDir.endsWith("/.local/share/lecron/logs"), true);
  assert.equal(config.sources.usageDb, null);
  assert.deepEqual(
    config.layout.map((w) => w.id),
    ["summary", "jobs", "models", "errors", "runs"]
  );
  assert.equal(config.layout[0].span, 12);
});

test("layout order, columns and widget options follow the YAML config", () => {
  const config = parseConfig({
    title: "My page",
    layout: [
      {
        type: "runs",
        columns: ["automation", "status"],
        filters: ["status"],
        page_size: 5,
        collapsed: false,
      },
      { type: "errors", limit: 3 },
      { type: "runs", id: "second-runs" },
    ],
  });
  assert.equal(config.title, "My page");
  assert.deepEqual(
    config.layout.map((w) => w.id),
    ["runs", "errors", "second-runs"]
  );
  const runs = config.layout[0];
  assert.equal(runs.type, "runs");
  if (runs.type === "runs") {
    assert.deepEqual(runs.columns, ["automation", "status"]);
    assert.deepEqual(runs.filters, ["status"]);
    assert.equal(runs.pageSize, 5);
  }
});

test("invalid config values fail with a clear error", () => {
  assert.throws(() => parseConfig({ layout: [{ type: "unknown" }] }), ConfigError);
  assert.throws(
    () => parseConfig({ layout: [{ type: "runs", columns: ["nope"] }] }),
    ConfigError
  );
  assert.throws(
    () => parseConfig({ layout: [{ type: "jobs", surprise: true }] }),
    ConfigError
  );
  assert.throws(
    () =>
      parseConfig({
        layout: [
          { type: "jobs", id: "same" },
          { type: "errors", id: "same" },
        ],
      }),
    ConfigError
  );
  assert.throws(
    () =>
      parseConfig({
        layout: [
          {
            type: "summary",
            metrics: ["runs"],
            tone: { failed_24h: "bad" },
          },
        ],
      }),
    ConfigError
  );
});

test("refresh values parse to milliseconds", () => {
  assert.equal(parseRefreshMs("15s"), 15_000);
  assert.equal(parseRefreshMs("1m"), 60_000);
  assert.equal(parseRefreshMs("500ms"), 500);
  assert.equal(parseRefreshMs(10), 10_000);
  assert.equal(parseRefreshMs("off"), 0);
  assert.throws(() => parseRefreshMs("soon"), ConfigError);
});
