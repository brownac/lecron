import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { parseConfig } from "../config.js";
import { createLecronServer } from "../server.js";

const LOG = [
  "[2026-12-27T08:00:00Z] starting automation alpha in /tmp/alpha",
  "[2026-12-27T08:00:01Z] step one",
  "[2026-12-27T08:02:00Z] automation alpha DONE",
  "",
].join("\n");

const FAIL_LOG = [
  "[2026-12-27T09:00:00Z] starting automation beta in /tmp/beta",
  "[2026-12-27T09:00:01Z] step one",
  "[2026-12-27T09:00:30Z] automation beta FAILED: gateway timeout",
  "",
].join("\n");

let dir: string;
let server: ReturnType<typeof createLecronServer>;
let browser: Browser;
let page: Page;
let baseUrl: string;

async function waitForHtmxSettle(p: Page, action: () => Promise<unknown>): Promise<void> {
  await p.evaluate(() => {
    const w = window as Window & { __htmxSettled?: boolean };
    w.__htmxSettled = false;
    document.body.addEventListener(
      "htmx:afterSettle",
      () => {
        w.__htmxSettled = true;
      },
      { once: true }
    );
  });
  await action();
  await p.waitForFunction(() => (window as Window & { __htmxSettled?: boolean }).__htmxSettled === true);
}

const parse = {
  run_start: "^\\[(?P<start_time>[^\\]]+)\\] starting automation",
  timestamp: "^\\[(?P<time>[^\\]]+)\\]",
  fields: [
    {
      name: "status",
      rules: [
        { match: "\\bDONE\\b", value: "success" },
        { match: "\\bFAILED\\b", value: "failed" },
      ],
    },
  ],
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "lecron-e2e-"));
  const logs = join(dir, "logs");
  mkdirSync(logs);
  writeFileSync(join(logs, "alpha.log"), LOG);
  writeFileSync(join(logs, "beta.log"), FAIL_LOG);

  const config = parseConfig({
    server: { refresh: "off" },
    title: "E2E Dashboard",
    sources: { logs_dir: logs, crontab: false },
    parse,
    layout: [
      {
        type: "row",
        class: "dir-row-reverse",
        direction: "row-reverse",
        items: [
          { type: "text", value: "First" },
          { type: "text", value: "Second" },
        ],
      },
      {
        type: "row",
        class: "dir-column",
        direction: "column",
        items: [
          { type: "text", value: "Top" },
          { type: "text", value: "Bottom" },
        ],
      },
      {
        type: "stack",
        class: "dir-stack-row",
        direction: "row",
        items: [
          { type: "text", value: "Left" },
          { type: "text", value: "Right" },
        ],
      },
      {
        type: "row",
        class: "dir-default",
        items: [
          { type: "text", value: "A" },
          { type: "text", value: "B" },
        ],
      },
      {
        type: "table",
        id: "runs-table",
        rows: "{{ runs }}",
        page_size: 1,
        filters: [
          { field: "status", options: ["success", "failed"] },
          { field: "job" },
        ],
        columns: [
          { header: "Job", cell: "{{ row.job }}" },
          { header: "Status", cell: { type: "pill", value: "{{ row.status }}" } },
          {
            header: "",
            cell: {
              type: "button",
              label: "View log",
              action: "log",
              slug: "{{ row.job }}",
              index: "{{ row.run_index }}",
            },
          },
        ],
      },
      {
        type: "metrics",
        class: "tone-metrics",
        items: [
          { label: "Runs", value: "{{ runs | count }}" },
          {
            label: "Failed",
            value: "{{ runs | where('status', 'failed') | count }}",
            tone: "{{ (runs | where('status', 'failed') | count) > 0 ? 'bad' : '' }}",
          },
        ],
      },
      {
        type: "section",
        id: "jobs-live",
        title: "Jobs",
        items: [
          {
            type: "each",
            over: "{{ jobs }}",
            as: "job",
            empty: "No jobs",
            items: [
              {
                type: "card",
                class: "job-card",
                title: "{{ job.job }}",
                items: [{ type: "text", value: "{{ job.run_count > 0 ? 'Has runs' : 'No runs' }}" }],
              },
            ],
          },
        ],
      },
      {
        type: "if",
        when: "{{ runs | where('status', 'failed') | count > 0 }}",
        items: [{ type: "text", class: "has-failures", value: "Failures present" }],
        otherwise: [{ type: "text", class: "has-failures", value: "No failures" }],
      },
      {
        type: "expand",
        class: "details-expand",
        summary: "Show details",
        value: "Full details here",
      },
    ],
  });

  server = createLecronServer(config);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Server has no address");
  baseUrl = `http://127.0.0.1:${address.port}`;

  browser = await chromium.launch();
  page = await browser.newPage();
});

after(async () => {
  await browser?.close();
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("page renders and flex direction is applied in the browser", async () => {
  await page.goto(baseUrl);
  assert.equal(await page.title(), "E2E Dashboard");

  const direction = (selector: string) =>
    page.locator(selector).evaluate((el) => getComputedStyle(el).flexDirection);

  assert.equal(await direction(".dir-row-reverse"), "row-reverse");
  assert.equal(await direction(".dir-column"), "column");
  assert.equal(await direction(".dir-stack-row"), "row");
  assert.equal(await direction(".dir-default"), "row");

  const reverseItem = page.locator(".dir-row-reverse > .el-text");
  const first = await reverseItem.nth(0).boundingBox();
  const second = await reverseItem.nth(1).boundingBox();
  assert.ok(first && second && first.x > second.x);

  const columnItem = page.locator(".dir-column > .el-text");
  const top = await columnItem.nth(0).boundingBox();
  const bottom = await columnItem.nth(1).boundingBox();
  assert.ok(top && bottom && top.y < bottom.y);
});

test("metrics, loops and conditions render their content", async () => {
  await page.goto(baseUrl);

  const failedCard = page.locator(".tone-metrics .summary-card.bad");
  await failedCard.getByText("Failed").waitFor();
  const color = await failedCard
    .locator(".value")
    .evaluate((el) => getComputedStyle(el).color);
  assert.equal(color, "rgb(166, 27, 27)");

  await page.locator(".has-failures").getByText("Failures present").waitFor();

  const sectionLink = page.locator('a.section-link[href="/section/jobs-live"]');
  await sectionLink.getByText("Jobs").waitFor();
  await sectionLink.locator("svg.section-link-arrow").waitFor();
  await sectionLink.click();
  await page.waitForURL("**/section/jobs-live");

  const cards = page.locator(".job-card");
  assert.equal(await cards.count(), 2);
  await cards.getByText("alpha").waitFor();
  assert.equal(await cards.getByText("Has runs").count(), 2);
});

test("expand details open and close on click", async () => {
  await page.goto(baseUrl);
  const details = page.locator("details.details-expand");
  const summary = details.locator("summary");
  assert.equal(await details.evaluate((el) => (el as HTMLDetailsElement).open), false);

  await summary.click();
  assert.equal(await details.evaluate((el) => (el as HTMLDetailsElement).open), true);
  await details.getByText("Full details here").waitFor();

  await summary.click();
  assert.equal(await details.evaluate((el) => (el as HTMLDetailsElement).open), false);
});

test("table paging and filters work through HTMX", async () => {
  await page.goto(baseUrl);
  const pager = page.locator(".pager");
  const rows = page.locator(".el-table tbody");
  const status = page.locator('select[name$=".status"]');
  const job = page.locator('select[name$=".job"]');

  assert.ok((await pager.textContent())?.includes("Page 1 of 2"));
  assert.equal(await page.getByRole("button", { name: "Previous" }).isDisabled(), true);
  await waitForHtmxSettle(page, () => page.getByRole("button", { name: "Next" }).click());
  await pager.getByText("Page 2 of 2").waitFor();
  assert.equal(await page.getByRole("button", { name: "Next" }).isDisabled(), true);

  await waitForHtmxSettle(page, () => status.selectOption("failed"));
  await pager.getByText("Showing 1–1 of 1 · Page 1 of 1").waitFor();
  await rows.getByText("beta").waitFor();
  assert.equal(await rows.getByText("alpha").count(), 0);

  await waitForHtmxSettle(page, () => job.selectOption("alpha"));
  await pager.getByText("No rows to show").waitFor();
  await rows.getByText("No rows to show.").waitFor();

  await waitForHtmxSettle(page, () => status.selectOption(""));
  await pager.getByText("Showing 1–1 of 1 · Page 1 of 1").waitFor();
  await rows.getByText("alpha").waitFor();
  assert.equal(await rows.getByText("beta").count(), 0);
});

test("log button opens and closes the dialog with the run log", async () => {
  await page.goto(baseUrl);
  await waitForHtmxSettle(page, () => page.locator('select[name$=".status"]').selectOption("failed"));
  await page.locator(".el-table tbody").getByText("beta").waitFor();

  await page.getByRole("button", { name: "View log" }).click();
  const dialog = page.locator("#log-dialog[open]");
  await dialog.waitFor();
  const log = page.locator("#log-dialog-body pre");
  await log.getByText("starting automation beta").waitFor();
  assert.ok((await log.textContent())?.includes("gateway timeout"));

  await dialog.getByRole("button", { name: "Close" }).click();
  await page.waitForFunction(() => !(document.getElementById("log-dialog") as HTMLDialogElement).open);
});

test("section links route to section pages and section content refreshes", async () => {
  const refreshConfig = parseConfig({
    server: { refresh: "100ms" },
    sources: { logs_dir: join(dir, "logs"), crontab: false },
    parse,
    layout: [
      {
        type: "section",
        id: "live-section",
        title: "Live",
        items: [{ type: "text", class: "live-runs", value: "{{ runs | count }}" }],
      },
      {
        type: "row",
        id: "live-row",
        items: [{ type: "text", class: "live-row-value", value: "{{ jobs | count }}" }],
      },
    ],
  });
  const refreshServer = createLecronServer(refreshConfig);
  await new Promise<void>((resolve) => refreshServer.listen(0, "127.0.0.1", resolve));
  const address = refreshServer.address();
  if (!address || typeof address === "string") throw new Error("Server has no address");
  const refreshPage = await browser.newPage();
  try {
    await refreshPage.goto(`http://127.0.0.1:${address.port}`);
    const link = refreshPage.locator('a.section-link[href="/section/live-section"]');
    await link.getByText("Live").waitFor();
    const dir = await link.evaluate((el) => getComputedStyle(el).flexDirection);
    assert.equal(dir, "row");
    const arrow = link.locator("svg.section-link-arrow");
    await arrow.waitFor();
    const box = await link.boundingBox();
    const titleBox = await link.locator(".section-link-title").boundingBox();
    const arrowBox = await arrow.boundingBox();
    assert.ok(box && titleBox && arrowBox);
    assert.ok(titleBox!.x < arrowBox!.x);
    await refreshPage.locator(".live-row-value").getByText("2").waitFor();

    const sectionUpdate = refreshPage.waitForRequest((req) =>
      req.url().includes("/partial/live-section")
    );
    await link.click();
    await refreshPage.waitForURL("**/section/live-section");
    await sectionUpdate;
    await refreshPage.locator(".live-runs").getByText("2").waitFor();
    await refreshPage.locator(".section-page-title").getByText("Live").waitFor();
    await refreshPage.getByRole("link", { name: "← Back" }).waitFor();
  } finally {
    await refreshPage.close();
    await new Promise<void>((resolve) => refreshServer.close(() => resolve()));
  }
});
