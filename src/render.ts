import { Eta } from "eta";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ButtonElement,
  ColumnSpec,
  EachElement,
  ExpandElement,
  FilterSpec,
  IfElement,
  LecronConfig,
  MetricsElement,
  PillElement,
  SectionElement,
  SortSpec,
  TableElement,
  TextElement,
  UiElement,
} from "./config.js";
import { readArray, readBool, readValue, renderText, truthy, type EvalContext } from "./expr.js";
import {
  STATUS_LABELS,
  fmtClock,
  fmtRelative,
  statusClass,
  statusLabel,
} from "./format.js";
import type { Status } from "./types.js";

const templatesDir = fileURLToPath(new URL("./templates/", import.meta.url));
const assetsDir = fileURLToPath(new URL("./assets/", import.meta.url));

function assetVersion(): string {
  try {
    const hash = createHash("sha1");
    hash.update(readFileSync(join(assetsDir, "style.css")));
    hash.update(readFileSync(join(assetsDir, "app.js")));
    return hash.digest("hex").slice(0, 10);
  } catch {
    return "0";
  }
}

const ASSET_VERSION = assetVersion();

const eta = new Eta({
  views: templatesDir,
  autoEscape: true,
  autoTrim: false,
  cache: true,
  defaultExtension: ".eta",
});

export function esc(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function str(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

export function rootBindings(status: Status): Record<string, unknown> {
  return { ...status, status };
}

interface RenderState {
  config: LecronConfig;
  status: Status;
  now: Date;
  search: URLSearchParams;
  formIds: string[];
}

interface RefreshInfo {
  id: string;
  refreshMs: number;
}

function classAttr(className: unknown, ctx: EvalContext, base: string): string {
  const extra = className !== undefined && className !== null ? renderText(className, ctx).trim() : "";
  return ` class="${esc(extra ? `${base} ${extra}` : base)}"`;
}

function resolveComponents(
  el: UiElement,
  bindings: Record<string, unknown>,
  config: LecronConfig,
  now: Date,
  depth = 0
): { element: UiElement; bindings: Record<string, unknown> } {
  if (el.type !== "component") return { element: el, bindings };
  if (depth > 32) throw new Error(`Component "${el.name}" recursion is too deep`);
  const def = config.components[el.name];
  if (!def) throw new Error(`Component "${el.name}" is not defined`);
  const nextBindings: Record<string, unknown> = { ...bindings };
  for (const [key, value] of Object.entries(el.vars)) {
    nextBindings[key] = readValue(value, { bindings, now });
  }
  return resolveComponents(def, nextBindings, config, now, depth + 1);
}

function refreshAttrs(
  id: string,
  nodePath: number[],
  formIds: string[],
  refreshMs: number
): string {
  const include = formIds.length
    ? ` hx-include="${esc(formIds.map((formId) => `#${formId}`).join(", "))}"`
    : "";
  return (
    ` hx-get="/partial/${encodeURIComponent(id)}?_path=${encodeURIComponent(nodePath.join("."))}"` +
    ` hx-trigger="every ${refreshMs}ms" hx-swap="innerHTML"${include}`
  );
}

function wrapTopBody(
  inner: string,
  id: string,
  nodePath: number[],
  formIds: string[],
  refreshMs: number
): string {
  if (refreshMs <= 0) return inner;
  return `<div class="cell-body" id="body-${esc(id)}"${refreshAttrs(id, nodePath, formIds, refreshMs)}>${inner}</div>`;
}

function renderChildren(
  items: UiElement[],
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState,
  offset = 0
): string {
  return items
    .map((child, index) =>
      renderElement(child, bindings, [...nodePath, offset + index], loopPath, st, null)
    )
    .join("");
}

const SECTION_ARROW_SVG = `<svg class="section-link-arrow" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function renderSection(
  el: SectionElement,
  bindings: Record<string, unknown>,
  _nodePath: number[],
  _loopPath: number[],
  st: RenderState,
  _refresh: RefreshInfo | null
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  if (el.when !== undefined && !readBool(el.when, ctx)) return "";
  const title = el.title !== undefined ? renderText(el.title, ctx) : "";
  const cls = classAttr(el.className, ctx, "section-link");
  if (title && el.id) {
    return `<a${cls} href="/section/${encodeURIComponent(el.id)}"><span class="section-link-title">${esc(title)}</span>${SECTION_ARROW_SVG}</a>`;
  }
  if (title) return `<div${cls}><span class="section-link-title">${esc(title)}</span></div>`;
  return "";
}

export function renderSectionPage(
  config: LecronConfig,
  status: Status,
  id: string,
  now: Date = new Date()
): string | null {
  const index = config.layout.findIndex((el) => el.id === id);
  if (index < 0) return null;
  const top = config.layout[index];
  const resolvedTop = resolveComponents(top, rootBindings(status), config, now);
  if (resolvedTop.element.type !== "section") return null;
  const el = resolvedTop.element as SectionElement;
  const bindings = resolvedTop.bindings;
  const ctx: EvalContext = { bindings, now };
  if (el.when !== undefined && !readBool(el.when, ctx)) return null;

  const st: RenderState = { config, status, now, search: new URLSearchParams(), formIds: [] };
  const nodePath = [index];
  const children = renderChildren(el.items, bindings, nodePath, [], st);
  let body = `<div class="section-body">${children}</div>`;
  if (config.server.refreshMs > 0) {
    const attrs = refreshAttrs(id, nodePath, st.formIds, config.server.refreshMs);
    body = `<div class="section-body" id="body-${esc(id)}"${attrs}>${children}</div>`;
  } else {
    body = `<div class="section-body" id="body-${esc(id)}">${children}</div>`;
  }
  const title = el.title !== undefined ? renderText(el.title, ctx) : id;
  return eta.render("page", {
    title: config.title,
    subtitle: title,
    refreshMs: config.server.refreshMs,
    updatedText: `Updated ${fmtClock(now)}`,
    css: config.css,
    assetVersion: ASSET_VERSION,
    layoutHtml: `<div class="cell span-12"><div class="section-page-head"><a class="button" href="/">&larr; Back</a><h2 class="section-page-title">${esc(title)}</h2></div>${body}</div>`,
  });
}

function flexStyle(gap?: number, direction?: string, align?: string, justify?: string): string {
  const parts: string[] = [];
  if (direction) parts.push(`flex-direction: ${direction}`);
  if (gap !== undefined) parts.push(`gap: ${gap}px`);
  if (align) {
    parts.push(
      `align-items: ${align === "start" ? "flex-start" : align === "end" ? "flex-end" : align}`
    );
  }
  if (justify) {
    parts.push(
      `justify-content: ${justify === "start" ? "flex-start" : justify === "end" ? "flex-end" : justify === "between" ? "space-between" : "center"}`
    );
  }
  return parts.length ? ` style="${parts.join("; ")}"` : "";
}

function renderGrid(
  el: Extract<UiElement, { type: "grid" }>,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const style = [`grid-template-columns: repeat(${el.columns}, minmax(0, 1fr))`];
  if (el.gap !== undefined) style.push(`gap: ${el.gap}px`);
  const children = el.items
    .map((child, index) => {
      const span = child.span ?? 12;
      return `<div class="cell span-${span}">${renderElement(
        child,
        bindings,
        [...nodePath, index],
        loopPath,
        st,
        null
      )}</div>`;
    })
    .join("");
  return `<div${classAttr(el.className, ctx, "el-grid")} style="${style.join("; ")}">${children}</div>`;
}

function renderRow(
  el: Extract<UiElement, { type: "row" }>,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  return `<div${classAttr(el.className, ctx, "el-row")}${flexStyle(
    el.gap,
    el.direction,
    el.align,
    el.justify
  )}>${renderChildren(el.items, bindings, nodePath, loopPath, st)}</div>`;
}

function renderStack(
  el: Extract<UiElement, { type: "stack" }>,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const style = flexStyle(el.gap, el.direction);
  return `<div${classAttr(el.className, ctx, "el-stack")}${style}>${renderChildren(
    el.items,
    bindings,
    nodePath,
    loopPath,
    st
  )}</div>`;
}

function renderCard(
  el: Extract<UiElement, { type: "card" }>,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const title = el.title !== undefined ? renderText(el.title, ctx) : "";
  const head = title ? `<h3>${esc(title)}</h3>` : "";
  return `<div${classAttr(el.className, ctx, "el-card")}>${head}${renderChildren(
    el.items,
    bindings,
    nodePath,
    loopPath,
    st
  )}</div>`;
}

function renderEach(
  el: EachElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const list = readArray(el.over, ctx);
  if (list.length === 0) {
    if (el.empty === undefined || el.empty === null) return "";
    return `<div class="empty">${esc(renderText(el.empty, ctx))}</div>`;
  }
  return list
    .map((item, index) => {
      const itemBindings: Record<string, unknown> = {
        ...bindings,
        [el.as]: item,
        loop: {
          index,
          number: index + 1,
          first: index === 0,
          last: index === list.length - 1,
        },
      };
      return renderChildren(el.items, itemBindings, nodePath, [...loopPath, index], st);
    })
    .join("");
}

function renderIf(
  el: IfElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const cond = readBool(el.when, ctx);
  if (cond) return renderChildren(el.items, bindings, nodePath, loopPath, st, 0);
  return renderChildren(el.otherwise, bindings, nodePath, loopPath, st, el.items.length);
}

function renderMetrics(
  el: MetricsElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const cards = el.items
    .filter((metric) => metric.when === undefined || readBool(metric.when, ctx))
    .map((metric) => {
      const valueText = renderText(metric.value, ctx) || "—";
      const labelText = renderText(metric.label, ctx);
      const toneText = renderText(metric.tone, ctx).trim();
      const classes = ["summary-card"];
      if (metric.className !== undefined) {
        const extra = renderText(metric.className, ctx).trim();
        if (extra) classes.push(extra);
      }
      if (toneText) classes.push(toneText);
      return `<div class="${esc(classes.join(" "))}"><div class="label">${esc(
        labelText
      )}</div><div class="value">${esc(valueText)}</div></div>`;
    })
    .join("");
  return `<div${classAttr(el.className, ctx, "summary-grid el-metrics")}>${cards}</div>`;
}

function renderTextElement(
  el: TextElement,
  bindings: Record<string, unknown>,
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const tag = el.tag;
  return `<${tag}${classAttr(el.className, ctx, "el-text")}>${esc(
    renderText(el.value, ctx)
  )}</${tag}>`;
}

function renderPill(el: PillElement, bindings: Record<string, unknown>, st: RenderState): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const raw = readValue(el.value, ctx);
  let labelText: string;
  if (el.label !== undefined) labelText = renderText(el.label, ctx);
  else labelText = statusLabel(raw);
  let cls = "";
  if (el.classNameSpec !== undefined) cls = renderText(el.classNameSpec, ctx).trim();
  else if (el.className !== undefined) cls = renderText(el.className, ctx).trim();
  else if (typeof raw === "string" && raw) cls = statusClass(raw);
  return `<span class="pill${cls ? ` ${esc(cls)}` : ""}">${esc(labelText)}</span>`;
}

function renderButton(el: ButtonElement, bindings: Record<string, unknown>, st: RenderState): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const label = esc(renderText(el.label, ctx));
  const cls = el.className !== undefined ? renderText(el.className, ctx).trim() : "";
  if (el.action === "log") {
    const slug = renderText(el.slug, ctx);
    const index = renderText(el.index, ctx);
    const url = `/log/${encodeURIComponent(slug)}/${encodeURIComponent(index)}`;
    return `<button type="button" class="${esc(cls ? `button-el ${cls}` : "button-el")}" hx-get="${esc(
      url
    )}" hx-target="#log-dialog-body" hx-swap="innerHTML">${label}</button>`;
  }
  const href = renderText(el.href, ctx);
  return `<a class="${esc(cls ? `button ${cls}` : "button")}" href="${esc(href)}">${label}</a>`;
}

function renderExpand(el: ExpandElement, bindings: Record<string, unknown>, st: RenderState): string {
  const ctx: EvalContext = { bindings, now: st.now };
  const summaryRaw = renderText(el.summary, ctx);
  const bodyRaw = el.value !== undefined ? renderText(el.value, ctx) : summaryRaw;
  const summary = summaryRaw || "—";
  const body = bodyRaw || "—";
  const cls = el.className !== undefined ? ` ${renderText(el.className, ctx).trim()}` : "";
  return `<details class="el-expand${esc(cls)}"><summary>${esc(summary)}</summary><div class="el-expand-body">${esc(
    body
  )}</div></details>`;
}

function tableNamespace(el: TableElement, nodePath: number[], loopPath: number[]): string {
  return `${el.id}-${[...nodePath, ...loopPath].join("-")}`;
}

function tableEndpoint(el: TableElement, nodePath: number[], loopPath: number[]): string {
  const loop = loopPath.length ? `&_loop=${encodeURIComponent(loopPath.join("."))}` : "";
  return `/element/${encodeURIComponent(el.id)}?_path=${encodeURIComponent(nodePath.join("."))}${loop}`;
}

function compareValues(a: unknown, b: unknown, dir: "asc" | "desc"): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  let cmp: number;
  if (typeof a === "number" && typeof b === "number") cmp = a - b;
  else cmp = String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0;
  return dir === "desc" ? -cmp : cmp;
}

function getField(row: unknown, field: string): unknown {
  let current = row;
  for (const key of field.split(".")) {
    if (current === null || current === undefined) return undefined;
    if (typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

interface FilterState {
  filter: FilterSpec;
  options: string[];
  selected: string;
}

function renderTableContent(
  el: TableElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const baseCtx: EvalContext = { bindings, now: st.now };
  if (el.when !== undefined && !readBool(el.when, baseCtx)) return "";
  const ns = tableNamespace(el, nodePath, loopPath);
  const endpoint = tableEndpoint(el, nodePath, loopPath);
  const allRows = readArray(el.rows, baseCtx);

  const filterStates: FilterState[] = el.filters.map((filter) => {
    let options: string[];
    if (filter.options !== undefined) {
      const value = readValue(filter.options, baseCtx);
      options = Array.isArray(value) ? value.map(str) : typeof value === "string" ? value.split(",").map((part) => part.trim()).filter(Boolean) : [];
    } else {
      const seen = new Set<string>();
      for (const row of allRows) {
        const value = getField(row, filter.field);
        const text = str(value);
        if (text !== "") seen.add(text);
      }
      options = [...seen].sort();
    }
    let selected = st.search.get(`${ns}.${filter.field}`) ?? "";
    if (selected && !options.includes(selected)) selected = "";
    return { filter, options, selected };
  });

  let rows = allRows.filter((row) =>
    filterStates.every(
      (state) => !state.selected || str(getField(row, state.filter.field)) === state.selected
    )
  );

  if (el.sort) {
    const spec: SortSpec = el.sort;
    rows = [...rows].sort((a, b) =>
      compareValues(getField(a, spec.field), getField(b, spec.field), spec.dir)
    );
  }

  const pageSize = el.pageSize;
  let page = 1;
  let totalPages = 1;
  let start = 0;
  let pageRows: unknown[];
  if (pageSize > 0) {
    totalPages = Math.max(1, Math.ceil(rows.length / pageSize));
    const requested = Number.parseInt(st.search.get(`${ns}.page`) ?? "1", 10);
    page = Number.isFinite(requested) && requested >= 1 ? requested : 1;
    if (page > totalPages) page = totalPages;
    if (page < 1) page = 1;
    start = (page - 1) * pageSize;
    pageRows = rows.slice(start, start + pageSize);
  } else {
    pageRows = rows;
  }

  // Column element paths must match directChildren(table) offsets for all columns.
  const offsets: number[] = [];
  let elementOffset = 0;
  for (const col of el.columns) {
    offsets.push(elementOffset);
    if (col.cell.kind === "elements") elementOffset += col.cell.elements.length;
  }

  const visibleColumns: { col: ColumnSpec; index: number }[] = [];
  el.columns.forEach((col, index) => {
    if (col.when === undefined || readBool(col.when, baseCtx)) {
      visibleColumns.push({ col, index });
    }
  });

  let html = "";
  const hasFilters = el.filters.length > 0;
  const formId = `form-${ns}`;
  if (hasFilters) {
    st.formIds.push(formId);
    const selects = filterStates
      .map((state) => {
        const label =
          state.filter.label !== undefined
            ? renderText(state.filter.label, baseCtx)
            : `All ${state.filter.field}`;
        const optionsHtml = state.options
          .map(
            (option) =>
              `<option value="${esc(option)}"${
                option === state.selected ? " selected" : ""
              }>${esc(option)}</option>`
          )
          .join("");
        return `<select name="${esc(`${ns}.${state.filter.field}`)}" data-filter><option value="">${esc(
          label
        )}</option>${optionsHtml}</select>`;
      })
      .join("");
    html +=
      `<form id="${esc(formId)}" class="runs-form" hx-get="${esc(endpoint)}"` +
      ` hx-target="#${esc(`el-${ns}`)}" hx-swap="innerHTML" hx-trigger="change">` +
      `<div class="filters">${selects}</div>` +
      `<input type="hidden" name="${esc(`${ns}.page`)}" value="${page}" data-page-input>` +
      `</form>`;
  }

  const headers = visibleColumns
    .map(({ col }) => {
      const headerText = renderText(col.header, baseCtx);
      const cls = col.className !== undefined ? renderText(col.className, baseCtx).trim() : "";
      return `<th${cls ? ` class="${esc(cls)}"` : ""}>${esc(headerText)}</th>`;
    })
    .join("");

  let bodyHtml = "";
  if (pageRows.length === 0) {
    const emptyText = renderText(el.empty ?? "No rows to show.", baseCtx);
    bodyHtml = `<tr><td colspan="${Math.max(1, visibleColumns.length)}" class="empty">${esc(
      emptyText
    )}</td></tr>`;
  } else {
    bodyHtml = pageRows
      .map((row) => {
        const rowBindings: Record<string, unknown> = { ...bindings, [el.rowAs]: row };
        const rowCtx: EvalContext = { bindings: rowBindings, now: st.now };
        const cells = visibleColumns
          .map(({ col, index }) => {
            const colClass =
              col.className !== undefined ? renderText(col.className, rowCtx).trim() : "";
            let titleAttr = "";
            if (col.title !== undefined) {
              const titleText = renderText(col.title, rowCtx);
              if (titleText) titleAttr = ` title="${esc(titleText)}"`;
            }
            let content: string;
            if (col.cell.kind === "template") {
              content = esc(renderText(col.cell.value, rowCtx));
            } else {
              content = col.cell.elements
                .map((child, k) =>
                  renderElement(
                    child,
                    rowBindings,
                    [...nodePath, offsets[index] + k],
                    loopPath,
                    st,
                    null
                  )
                )
                .join("");
            }
            return `<td${colClass ? ` class="${esc(colClass)}"` : ""}${titleAttr}>${content}</td>`;
          })
          .join("");
        return `<tr>${cells}</tr>`;
      })
      .join("");
  }

  html += `<div class="table-wrap"><table><thead><tr>${headers}</tr></thead><tbody>${bodyHtml}</tbody></table></div>`;

  if (pageSize > 0) {
    const info =
      rows.length === 0
        ? "No rows to show"
        : `Showing ${start + 1}–${start + pageRows.length} of ${rows.length} · Page ${page} of ${totalPages}`;
    const prevPage = Math.max(1, page - 1);
    const nextPage = Math.min(totalPages, page + 1);
    const pageUrl = (target: number) =>
      `${endpoint}&${encodeURIComponent(`${ns}.page`)}=${target}`;
    const pagerButton = (label: string, target: number, disabled: boolean) => {
      const disabledAttr = disabled ? " disabled" : "";
      if (hasFilters) {
        return (
          `<button type="button" data-page="${target}" data-form="${esc(formId)}"` +
          ` hx-get="${esc(endpoint)}" hx-include="#${esc(formId)}"` +
          ` hx-target="#${esc(`el-${ns}`)}" hx-swap="innerHTML"${disabledAttr}>${label}</button>`
        );
      }
      return (
        `<button type="button" hx-get="${esc(pageUrl(target))}"` +
        ` hx-target="#${esc(`el-${ns}`)}" hx-swap="innerHTML"${disabledAttr}>${label}</button>`
      );
    };
    html +=
      `<div class="pager"><span>${esc(info)}</span><div class="pager-buttons">` +
      pagerButton("Previous", prevPage, page <= 1) +
      pagerButton("Next", nextPage, page >= totalPages) +
      `</div></div>`;
  }

  return html;
}

function renderTable(
  el: TableElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  if (el.when !== undefined && !readBool(el.when, ctx)) return "";
  const ns = tableNamespace(el, nodePath, loopPath);
  return `<div${classAttr(el.className, ctx, "el-table")} id="el-${esc(ns)}">${renderTableContent(
    el,
    bindings,
    nodePath,
    loopPath,
    st
  )}</div>`;
}

function renderElement(
  el: UiElement,
  bindings: Record<string, unknown>,
  nodePath: number[],
  loopPath: number[],
  st: RenderState,
  refresh: RefreshInfo | null
): string {
  const ctx: EvalContext = { bindings, now: st.now };
  if (el.type !== "section" && el.type !== "if" && el.when !== undefined) {
    if (!readBool(el.when, ctx)) return "";
  }
  switch (el.type) {
    case "component": {
      const resolved = resolveComponents(el, bindings, st.config, st.now);
      return renderElement(resolved.element, resolved.bindings, nodePath, loopPath, st, refresh);
    }
    case "section":
      return renderSection(el, bindings, nodePath, loopPath, st, refresh);
    case "grid":
      return renderGrid(el, bindings, nodePath, loopPath, st);
    case "row":
      return renderRow(el, bindings, nodePath, loopPath, st);
    case "stack":
      return renderStack(el, bindings, nodePath, loopPath, st);
    case "card":
      return renderCard(el, bindings, nodePath, loopPath, st);
    case "each":
      return renderEach(el, bindings, nodePath, loopPath, st);
    case "if":
      return renderIf(el, bindings, nodePath, loopPath, st);
    case "metrics":
      return renderMetrics(el, bindings, nodePath, loopPath, st);
    case "table":
      return renderTable(el, bindings, nodePath, loopPath, st);
    case "text":
      return renderTextElement(el, bindings, st);
    case "pill":
      return renderPill(el, bindings, st);
    case "button":
      return renderButton(el, bindings, st);
    case "expand":
      return renderExpand(el, bindings, st);
  }
}

export function renderPage(config: LecronConfig, status: Status, now: Date = new Date()): string {
  const bindings = rootBindings(status);
  const st: RenderState = {
    config,
    status,
    now,
    search: new URLSearchParams(),
    formIds: [],
  };
  const cells: string[] = [];
  config.layout.forEach((top, index) => {
    const ctx: EvalContext = { bindings, now };
    if (top.when !== undefined && !readBool(top.when, ctx)) return;
    st.formIds = [];
    const nodePath = [index];
    const resolved = resolveComponents(top, bindings, config, now);
    const span = top.span ?? resolved.element.span ?? 12;
    const id = top.id ?? "";
    let html: string;
    if (resolved.element.type === "section") {
      html = renderElement(resolved.element, resolved.bindings, nodePath, [], st, {
        id,
        refreshMs: config.server.refreshMs,
      });
    } else {
      html = renderElement(resolved.element, resolved.bindings, nodePath, [], st, null);
      html = wrapTopBody(html, id, nodePath, st.formIds, config.server.refreshMs);
    }
    cells.push(`<div class="cell span-${span}">${html}</div>`);
  });
  return eta.render("page", {
    title: config.title,
    subtitle: config.subtitle,
    refreshMs: config.server.refreshMs,
    updatedText: `Updated ${fmtClock(now)}`,
    css: config.css,
    assetVersion: ASSET_VERSION,
    layoutHtml: cells.join(""),
  });
}

export function renderPartial(
  config: LecronConfig,
  status: Status,
  id: string,
  search: URLSearchParams,
  now: Date = new Date()
): string | null {
  const index = config.layout.findIndex((el) => el.id === id);
  if (index < 0) return null;
  const bindings = rootBindings(status);
  const top = config.layout[index];
  const ctx: EvalContext = { bindings, now };
  if (top.when !== undefined && !readBool(top.when, ctx)) return "";
  const resolved = resolveComponents(top, bindings, config, now);
  if (
    resolved.element.when !== undefined &&
    resolved.element.type !== "if" &&
    !readBool(resolved.element.when, { bindings: resolved.bindings, now })
  ) {
    return "";
  }
  const st: RenderState = { config, status, now, search, formIds: [] };
  if (resolved.element.type === "section") {
    return resolved.element.items
      .map((child, j) =>
        renderElement(child, resolved.bindings, [index, j], [], st, null)
      )
      .join("");
  }
  return renderElement(resolved.element, resolved.bindings, [index], [], st, null);
}

function parseIndexList(value: string | null): number[] {
  if (!value) return [];
  const parts = value.split(".");
  const out: number[] = [];
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return [];
    out.push(Number.parseInt(part, 10));
  }
  return out;
}

function directChildren(el: UiElement): UiElement[] {
  switch (el.type) {
    case "section":
    case "grid":
    case "row":
    case "stack":
    case "card":
    case "each":
      return el.items;
    case "if":
      return [...el.items, ...el.otherwise];
    case "table":
      return el.columns.flatMap((col) => (col.cell.kind === "elements" ? col.cell.elements : []));
    default:
      return [];
  }
}

function resolveByPath(
  config: LecronConfig,
  status: Status,
  nodePath: number[],
  loopPath: number[],
  now: Date
): { element: UiElement; bindings: Record<string, unknown>; nodePath: number[]; loopPath: number[] } | null {
  if (nodePath.length === 0) return null;
  const topIndex = nodePath[0];
  const top = config.layout[topIndex];
  if (!top) return null;
  let bindings = rootBindings(status);
  let el: UiElement = top;
  let pathIndex = 1;
  let loopCursor = 0;
  for (let guard = 0; guard < 1000; guard++) {
    if (el.when !== undefined && el.type !== "section" && el.type !== "if") {
      if (!readBool(el.when, { bindings, now })) return null;
    }
    if (el.type === "component") {
      const resolved = resolveComponents(el, bindings, config, now);
      el = resolved.element;
      bindings = resolved.bindings;
      continue;
    }
    if (pathIndex >= nodePath.length) {
      return { element: el, bindings, nodePath, loopPath };
    }
    if (el.type === "each") {
      const iterIndex = loopPath[loopCursor] ?? 0;
      loopCursor += 1;
      const list = readArray(el.over, { bindings, now });
      const item = list[iterIndex];
      bindings = {
        ...bindings,
        [el.as]: item,
        loop: {
          index: iterIndex,
          number: iterIndex + 1,
          first: iterIndex === 0,
          last: iterIndex === list.length - 1,
        },
      };
    }
    const children = directChildren(el);
    const child = children[nodePath[pathIndex]];
    if (!child) return null;
    el = child;
    pathIndex += 1;
  }
  return null;
}

export function renderElementPartial(
  config: LecronConfig,
  status: Status,
  id: string,
  search: URLSearchParams,
  now: Date = new Date()
): string | null {
  const nodePath = parseIndexList(search.get("_path"));
  const loopPath = parseIndexList(search.get("_loop"));
  if (nodePath.length === 0) return null;
  const resolved = resolveByPath(config, status, nodePath, loopPath, now);
  if (!resolved) return null;
  const { element, bindings } = resolved;
  if (element.id !== id) return null;
  const st: RenderState = { config, status, now, search, formIds: [] };
  if (element.type === "table") {
    return renderTableContent(element, bindings, nodePath, loopPath, st);
  }
  return renderElement(element, bindings, nodePath, loopPath, st, null);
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

export function renderLog(title: string, logText: string): string {
  return eta.render("partials/log", buildLogVM(title, logText));
}

export const __testables = { directChildren, resolveByPath, truthy, STATUS_LABELS, fmtRelative };
