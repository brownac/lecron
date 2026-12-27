import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import YAML from "yaml";
import { z } from "zod";
import { ExpressionError, validateTemplate } from "./expr.js";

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

export interface ElementBase {
  type: string;
  id?: string;
  when?: unknown;
  span?: number;
  className?: string;
}

export interface SectionElement extends ElementBase {
  type: "section";
  title?: unknown;
  collapsed: boolean;
  items: UiElement[];
}

export interface GridElement extends ElementBase {
  type: "grid";
  columns: number;
  gap?: number;
  items: UiElement[];
}

export type FlexDirection = "row" | "row-reverse" | "column" | "column-reverse";

export interface RowElement extends ElementBase {
  type: "row";
  gap?: number;
  direction?: FlexDirection;
  align?: "start" | "center" | "end" | "stretch";
  justify?: "start" | "center" | "end" | "between";
  items: UiElement[];
}

export interface StackElement extends ElementBase {
  type: "stack";
  gap?: number;
  direction?: FlexDirection;
  items: UiElement[];
}

export interface CardElement extends ElementBase {
  type: "card";
  title?: unknown;
  items: UiElement[];
}

export interface EachElement extends ElementBase {
  type: "each";
  over: unknown;
  as: string;
  items: UiElement[];
  empty?: unknown;
}

export interface IfElement extends ElementBase {
  type: "if";
  when: unknown;
  items: UiElement[];
  otherwise: UiElement[];
}

export interface ComponentElement extends ElementBase {
  type: "component";
  name: string;
  vars: Record<string, unknown>;
}

export interface MetricSpec {
  label?: unknown;
  value: unknown;
  tone?: unknown;
  when?: unknown;
  className?: string;
}

export interface MetricsElement extends ElementBase {
  type: "metrics";
  items: MetricSpec[];
}

export interface ColumnSpec {
  header?: unknown;
  cell: CellSpec;
  when?: unknown;
  className?: string;
  title?: unknown;
}

export type CellSpec =
  | { kind: "template"; value: unknown }
  | { kind: "elements"; elements: UiElement[] };

export interface FilterSpec {
  field: string;
  label?: unknown;
  options?: unknown;
}

export interface SortSpec {
  field: string;
  dir: "asc" | "desc";
}

export interface TableElement extends ElementBase {
  type: "table";
  id: string;
  rows: unknown;
  rowAs: string;
  columns: ColumnSpec[];
  filters: FilterSpec[];
  pageSize: number;
  sort?: SortSpec;
  empty?: unknown;
}

export interface TextElement extends ElementBase {
  type: "text";
  value: unknown;
  tag: string;
}

export interface PillElement extends ElementBase {
  type: "pill";
  value: unknown;
  label?: unknown;
  classNameSpec?: unknown;
}

export interface ButtonElement extends ElementBase {
  type: "button";
  label: unknown;
  href?: unknown;
  action?: "log";
  slug?: unknown;
  index?: unknown;
}

export interface ExpandElement extends ElementBase {
  type: "expand";
  summary: unknown;
  value?: unknown;
}

export type UiElement =
  | SectionElement
  | GridElement
  | RowElement
  | StackElement
  | CardElement
  | EachElement
  | IfElement
  | ComponentElement
  | MetricsElement
  | TableElement
  | TextElement
  | PillElement
  | ButtonElement
  | ExpandElement;

export interface LecronConfig {
  server: ServerConfig;
  title: string;
  subtitle: string;
  css: string;
  sources: SourcesConfig;
  components: Record<string, UiElement>;
  layout: UiElement[];
}

export class ConfigError extends Error {}

const ELEMENT_TYPES = [
  "section",
  "grid",
  "row",
  "stack",
  "card",
  "each",
  "if",
  "component",
  "metrics",
  "table",
  "text",
  "pill",
  "button",
  "expand",
] as const;

const TEXT_TAGS = ["span", "div", "p", "code", "pre", "strong", "em", "b", "i", "h2", "h3", "small"];
const FLEX_DIRECTIONS = ["row", "row-reverse", "column", "column-reverse"] as const;
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const ID_RE = /^[A-Za-z0-9_-]+$/;
const NAME_RE = /^[A-Za-z0-9_-]+$/;
const FIELD_RE = /^[A-Za-z0-9_$.-]+$/;

interface ParsedLayout {
  layout: UiElement[];
  components: Record<string, UiElement>;
}

function parseServerRefresh(value: number | string): number {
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

export function parseRefreshMs(value: number | string): number {
  return parseServerRefresh(value);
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

function childElements(el: UiElement): UiElement[] {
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

function walkElements(list: UiElement[], fn: (el: UiElement) => void): void {
  for (const el of list) {
    fn(el);
    walkElements(childElements(el), fn);
  }
}

function elementRefs(el: UiElement): string[] {
  const names: string[] = [];
  walkElements([el], (item) => {
    if (item.type === "component") names.push(item.name);
  });
  return names;
}

const COMMON_KEYS = ["type", "id", "when", "span", "class"];

function parseLayout(
  rawLayout: unknown,
  rawComponents: unknown,
  sourcePath: string
): ParsedLayout {
  const fail = (message: string): never => {
    throw new ConfigError(`${sourcePath}: ${message}`);
  };

  const validateTpl = (text: string, where: string): string => {
    try {
      validateTemplate(text);
    } catch (error) {
      const message = error instanceof ExpressionError ? error.message : String(error);
      fail(`${where}: ${message}`);
    }
    return text;
  };

  const parseSpec = (value: unknown, where: string): unknown => {
    if (typeof value === "string") validateTpl(value, where);
    return value;
  };

  const parseTextSpec = (value: unknown, where: string, name: string): unknown => {
    if (value === undefined || value === null) return value;
    return parseSpec(value, where);
  };

  const parseWhen = (value: unknown, where: string): unknown => {
    if (typeof value === "boolean") return value;
    if (typeof value === "string") return validateTpl(value, where);
    if (value === undefined || value === null) return value;
    return fail(`${where}: condition must be a string or boolean`);
  };

  const parseClass = (value: unknown, where: string): string | undefined => {
    if (value === undefined || value === null) return undefined;
    if (typeof value !== "string") return fail(`${where}: "class" must be a string`);
    return validateTpl(value, where);
  };

  const parseArray = (value: unknown, where: string, name: string): unknown[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return fail(`${where}: "${name}" must be a list`);
    return value;
  };

  const parseItems = (value: unknown, where: string): UiElement[] => {
    const list = parseArray(value, where, "items");
    return list.map((item, index) => parseElement(item, `${where}.${"items"}[${index}]`));
  };

  const checkKeys = (
    obj: Record<string, unknown>,
    allowed: string[],
    where: string,
    typeName: string
  ): void => {
    for (const key of Object.keys(obj)) {
      if (!allowed.includes(key)) {
        fail(`${where}: unknown option "${key}" for "${typeName}" element`);
      }
    }
  };

  const parseBase = (raw: Record<string, unknown>, where: string): ElementBase => {
    let id: string | undefined;
    if (raw.id !== undefined) {
      if (typeof raw.id !== "string" || !ID_RE.test(raw.id)) {
        fail(`${where}: id must use letters, digits, _ or -`);
      }
      id = raw.id as string;
    }
    let span: number | undefined;
    if (raw.span !== undefined) {
      if (typeof raw.span !== "number" || !Number.isInteger(raw.span) || raw.span < 1 || raw.span > 12) {
        fail(`${where}: span must be an integer from 1 to 12`);
      }
      span = raw.span as number;
    }
    const base: ElementBase = {
      type: raw.type as string,
      id,
      when: parseWhen(raw.when, `${where}.when`),
      span,
      className: parseClass(raw.class, `${where}.class`),
    };
    return base;
  };

  const parseMetric = (raw: unknown, where: string): MetricSpec => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(`${where}: metric must be a mapping`);
    }
    const obj = raw as Record<string, unknown>;
    checkKeys(obj, ["label", "value", "tone", "when", "class"], where, "metric");
    if (obj.value === undefined) fail(`${where}: metric needs a "value"`);
    return {
      label: parseTextSpec(obj.label, `${where}.label`, "label"),
      value: parseSpec(obj.value, `${where}.value`),
      tone: parseTextSpec(obj.tone, `${where}.tone`, "tone"),
      when: parseWhen(obj.when, `${where}.when`),
      className: parseClass(obj.class, `${where}.class`),
    };
  };

  const parseCell = (raw: unknown, where: string): CellSpec => {
    if (raw === null || typeof raw !== "object") {
      return { kind: "template", value: parseSpec(raw, where) };
    }
    if (Array.isArray(raw)) {
      if (raw.length === 0) fail(`${where}: cell list must not be empty`);
      return {
        kind: "elements",
        elements: raw.map((item, index) => {
          if (item === null || typeof item !== "object" || Array.isArray(item) || typeof (item as Record<string, unknown>).type !== "string") {
            fail(`${where}[${index}]: cell list items must be elements with a "type"`);
          }
          return parseElement(item, `${where}[${index}]`);
        }),
      };
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.type !== "string") {
      fail(`${where}: cell must be a template string or an element with a "type"`);
    }
    return { kind: "elements", elements: [parseElement(raw, where)] };
  };

  const parseColumn = (raw: unknown, where: string): ColumnSpec => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(`${where}: column must be a mapping`);
    }
    const obj = raw as Record<string, unknown>;
    checkKeys(obj, ["header", "cell", "when", "class", "title"], where, "column");
    if (obj.cell === undefined) fail(`${where}: column needs a "cell"`);
    return {
      header: parseTextSpec(obj.header, `${where}.header`, "header"),
      cell: parseCell(obj.cell, `${where}.cell`),
      when: parseWhen(obj.when, `${where}.when`),
      className: parseClass(obj.class, `${where}.class`),
      title: parseTextSpec(obj.title, `${where}.title`, "title"),
    };
  };

  const parseFilter = (raw: unknown, where: string): FilterSpec => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return fail(`${where}: filter must be a mapping`);
    }
    const obj = raw as Record<string, unknown>;
    checkKeys(obj, ["field", "label", "options"], where, "filter");
    if (typeof obj.field !== "string" || !FIELD_RE.test(obj.field)) {
      fail(`${where}: filter field must be a field name`);
    }
    let options: unknown;
    if (obj.options !== undefined) {
      if (typeof obj.options === "string") {
        validateTpl(obj.options, `${where}.options`);
        options = obj.options;
      } else if (Array.isArray(obj.options)) {
        options = obj.options;
      } else {
        fail(`${where}.options: must be a list or a template string`);
      }
    }
    return {
      field: obj.field as string,
      label: parseTextSpec(obj.label, `${where}.label`, "label"),
      options,
    };
  };

  const parseSort = (raw: unknown, where: string): SortSpec => {
    if (typeof raw === "string") {
      const parts = raw.trim().split(/\s+/);
      if (parts.length === 1) return { field: parts[0], dir: "asc" };
      if (parts.length === 2 && (parts[1] === "asc" || parts[1] === "desc")) {
        return { field: parts[0], dir: parts[1] };
      }
      return fail(`${where}: sort must look like "field asc" or "field desc"`);
    }
    if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
      const obj = raw as Record<string, unknown>;
      checkKeys(obj, ["field", "dir"], where, "sort");
      if (typeof obj.field !== "string" || !obj.field) {
        fail(`${where}: sort needs a "field"`);
      }
      const dir = obj.dir === undefined ? "asc" : obj.dir;
      if (dir !== "asc" && dir !== "desc") {
        fail(`${where}: sort dir must be "asc" or "desc"`);
      }
      return { field: obj.field as string, dir: dir as "asc" | "desc" };
    }
    return fail(`${where}: sort must be a string or a mapping with field and dir`);
  };

  const parseElement = (raw: unknown, where: string): UiElement => {
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      fail(`${where}: element must be a mapping with a "type"`);
    }
    const obj = raw as Record<string, unknown>;
    if (typeof obj.type !== "string") fail(`${where}: element needs a "type"`);
    const type = obj.type as string;
    if (!(ELEMENT_TYPES as readonly string[]).includes(type)) {
      fail(`${where}: unknown element type "${type}". Use one of: ${ELEMENT_TYPES.join(", ")}`);
    }
    const base = parseBase(obj, where);

    switch (type) {
      case "section": {
        checkKeys(obj, [...COMMON_KEYS, "title", "collapsed", "items"], where, type);
        const collapsed = obj.collapsed === undefined ? false : obj.collapsed;
        if (typeof collapsed !== "boolean") fail(`${where}.collapsed: must be true or false`);
        if (collapsed && obj.title === undefined) {
          fail(`${where}: a collapsed section needs a "title"`);
        }
        return {
          ...base,
          type: "section",
          title: parseTextSpec(obj.title, `${where}.title`, "title"),
          collapsed: collapsed as boolean,
          items: parseItems(obj.items, where),
        };
      }
      case "grid": {
        checkKeys(obj, [...COMMON_KEYS, "columns", "gap", "items"], where, type);
        const columns = obj.columns === undefined ? 12 : obj.columns;
        if (typeof columns !== "number" || !Number.isInteger(columns) || columns < 1 || columns > 12) {
          fail(`${where}.columns: must be an integer from 1 to 12`);
        }
        let gap: number | undefined;
        if (obj.gap !== undefined) {
          if (typeof obj.gap !== "number" || !Number.isInteger(obj.gap) || obj.gap < 0 || obj.gap > 200) {
            fail(`${where}.gap: must be an integer from 0 to 200`);
          }
          gap = obj.gap as number;
        }
        return { ...base, type: "grid", columns: columns as number, gap, items: parseItems(obj.items, where) };
      }
      case "row": {
        checkKeys(obj, [...COMMON_KEYS, "gap", "direction", "align", "justify", "items"], where, type);
        let gap: number | undefined;
        if (obj.gap !== undefined) {
          if (typeof obj.gap !== "number" || !Number.isInteger(obj.gap) || obj.gap < 0 || obj.gap > 200) {
            fail(`${where}.gap: must be an integer from 0 to 200`);
          }
          gap = obj.gap as number;
        }
        const aligns = ["start", "center", "end", "stretch"];
        const justifies = ["start", "center", "end", "between"];
        if (obj.align !== undefined && !aligns.includes(obj.align as string)) {
          fail(`${where}.align: must be one of ${aligns.join(", ")}`);
        }
        if (obj.justify !== undefined && !justifies.includes(obj.justify as string)) {
          fail(`${where}.justify: must be one of ${justifies.join(", ")}`);
        }
        if (obj.direction !== undefined && !FLEX_DIRECTIONS.includes(obj.direction as FlexDirection)) {
          fail(`${where}.direction: must be one of ${FLEX_DIRECTIONS.join(", ")}`);
        }
        return {
          ...base,
          type: "row",
          gap,
          direction: obj.direction as RowElement["direction"],
          align: obj.align as RowElement["align"],
          justify: obj.justify as RowElement["justify"],
          items: parseItems(obj.items, where),
        };
      }
      case "stack": {
        checkKeys(obj, [...COMMON_KEYS, "gap", "direction", "items"], where, type);
        let gap: number | undefined;
        if (obj.gap !== undefined) {
          if (typeof obj.gap !== "number" || !Number.isInteger(obj.gap) || obj.gap < 0 || obj.gap > 200) {
            fail(`${where}.gap: must be an integer from 0 to 200`);
          }
          gap = obj.gap as number;
        }
        if (obj.direction !== undefined && !FLEX_DIRECTIONS.includes(obj.direction as FlexDirection)) {
          fail(`${where}.direction: must be one of ${FLEX_DIRECTIONS.join(", ")}`);
        }
        return {
          ...base,
          type: "stack",
          gap,
          direction: obj.direction as StackElement["direction"],
          items: parseItems(obj.items, where),
        };
      }
      case "card": {
        checkKeys(obj, [...COMMON_KEYS, "title", "items"], where, type);
        return {
          ...base,
          type: "card",
          title: parseTextSpec(obj.title, `${where}.title`, "title"),
          items: parseItems(obj.items, where),
        };
      }
      case "each": {
        checkKeys(obj, [...COMMON_KEYS, "over", "as", "items", "empty"], where, type);
        if (obj.over === undefined) fail(`${where}: "each" needs an "over" list`);
        parseSpec(obj.over, `${where}.over`);
        const as = obj.as === undefined ? "item" : obj.as;
        if (typeof as !== "string" || !IDENT_RE.test(as) || as === "__proto__") {
          fail(`${where}.as: must be a variable name using letters, digits or _`);
        }
        return {
          ...base,
          type: "each",
          over: obj.over,
          as: as as string,
          items: parseItems(obj.items, where),
          empty: parseTextSpec(obj.empty, `${where}.empty`, "empty"),
        };
      }
      case "if": {
        checkKeys(obj, [...COMMON_KEYS, "when", "items", "otherwise"], where, type);
        if (obj.when === undefined) fail(`${where}: "if" needs a "when" condition`);
        return {
          ...base,
          type: "if",
          when: parseWhen(obj.when, `${where}.when`),
          items: parseItems(obj.items, where),
          otherwise: parseItems(obj.otherwise, where),
        };
      }
      case "component": {
        checkKeys(obj, [...COMMON_KEYS, "name", "vars"], where, type);
        if (typeof obj.name !== "string" || !NAME_RE.test(obj.name)) {
          fail(`${where}.name: must use letters, digits, _ or -`);
        }
        const vars: Record<string, unknown> = {};
        if (obj.vars !== undefined) {
          if (obj.vars === null || typeof obj.vars !== "object" || Array.isArray(obj.vars)) {
            fail(`${where}.vars: must be a mapping`);
          }
          for (const [key, value] of Object.entries(obj.vars as Record<string, unknown>)) {
            if (!IDENT_RE.test(key) || key === "__proto__") {
              fail(`${where}.vars: "${key}" must be a variable name`);
            }
            vars[key] = parseSpec(value, `${where}.vars.${key}`);
          }
        }
        return { ...base, type: "component", name: obj.name as string, vars };
      }
      case "metrics": {
        checkKeys(obj, [...COMMON_KEYS, "items"], where, type);
        const list = parseArray(obj.items, where, "items");
        return {
          ...base,
          type: "metrics",
          items: list.map((item, index) => parseMetric(item, `${where}.items[${index}]`)),
        };
      }
      case "table": {
        checkKeys(
          obj,
          [...COMMON_KEYS, "rows", "row_as", "columns", "filters", "page_size", "sort", "empty"],
          where,
          type
        );
        if (obj.rows === undefined) fail(`${where}: "table" needs a "rows" list`);
        parseSpec(obj.rows, `${where}.rows`);
        const rowAs = obj.row_as === undefined ? "row" : obj.row_as;
        if (typeof rowAs !== "string" || !IDENT_RE.test(rowAs) || rowAs === "__proto__") {
          fail(`${where}.row_as: must be a variable name using letters, digits or _`);
        }
        const rawColumns = parseArray(obj.columns, where, "columns");
        if (rawColumns.length === 0) fail(`${where}: "columns" must have at least one column`);
        const columns = rawColumns.map((item, index) => parseColumn(item, `${where}.columns[${index}]`));
        const filters = parseArray(obj.filters, where, "filters").map((item, index) =>
          parseFilter(item, `${where}.filters[${index}]`)
        );
        const pageSize = obj.page_size === undefined ? 25 : obj.page_size;
        if (typeof pageSize !== "number" || !Number.isInteger(pageSize) || pageSize < 0 || pageSize > 5000) {
          fail(`${where}.page_size: must be an integer from 0 to 5000`);
        }
        return {
          ...base,
          type: "table",
          id: base.id ?? "",
          rows: obj.rows,
          rowAs: rowAs as string,
          columns,
          filters,
          pageSize: pageSize as number,
          sort: obj.sort === undefined ? undefined : parseSort(obj.sort, `${where}.sort`),
          empty: parseTextSpec(obj.empty, `${where}.empty`, "empty"),
        };
      }
      case "text": {
        checkKeys(obj, [...COMMON_KEYS, "value", "tag"], where, type);
        if (obj.value === undefined) fail(`${where}: "text" needs a "value"`);
        parseSpec(obj.value, `${where}.value`);
        const tag = obj.tag === undefined ? "span" : obj.tag;
        if (typeof tag !== "string" || !TEXT_TAGS.includes(tag)) {
          fail(`${where}.tag: must be one of ${TEXT_TAGS.join(", ")}`);
        }
        return { ...base, type: "text", value: obj.value, tag: tag as string };
      }
      case "pill": {
        checkKeys(obj, [...COMMON_KEYS, "value", "label", "class"], where, type);
        if (obj.value === undefined) fail(`${where}: "pill" needs a "value"`);
        parseSpec(obj.value, `${where}.value`);
        return {
          ...base,
          type: "pill",
          value: obj.value,
          label: parseTextSpec(obj.label, `${where}.label`, "label"),
          classNameSpec: parseTextSpec(obj.class, `${where}.class`, "class"),
        };
      }
      case "button": {
        checkKeys(obj, [...COMMON_KEYS, "label", "href", "action", "slug", "index"], where, type);
        if (obj.label === undefined) fail(`${where}: "button" needs a "label"`);
        parseSpec(obj.label, `${where}.label`);
        const action = obj.action;
        if (action !== undefined && action !== "log") {
          fail(`${where}.action: the only action is "log"`);
        }
        if (action === "log") {
          if (obj.slug === undefined || obj.index === undefined) {
            fail(`${where}: a "log" button needs "slug" and "index"`);
          }
          parseSpec(obj.slug, `${where}.slug`);
          parseSpec(obj.index, `${where}.index`);
          if (obj.href !== undefined) fail(`${where}: use "href" or "action", not both`);
        } else if (obj.href === undefined) {
          fail(`${where}: "button" needs an "href" or action: log`);
        }
        if (obj.href !== undefined) parseSpec(obj.href, `${where}.href`);
        return {
          ...base,
          type: "button",
          label: obj.label,
          href: obj.href,
          action: action as "log" | undefined,
          slug: obj.slug,
          index: obj.index,
        };
      }
      case "expand": {
        checkKeys(obj, [...COMMON_KEYS, "summary", "value"], where, type);
        if (obj.summary === undefined) fail(`${where}: "expand" needs a "summary"`);
        parseSpec(obj.summary, `${where}.summary`);
        return {
          ...base,
          type: "expand",
          summary: obj.summary,
          value: parseTextSpec(obj.value, `${where}.value`, "value"),
        };
      }
    }
    return fail(`${where}: unsupported element type "${type}"`);
  };

  // Parse components first, then layout.
  const components: Record<string, UiElement> = {};
  if (rawComponents !== undefined && rawComponents !== null) {
    if (typeof rawComponents !== "object" || Array.isArray(rawComponents)) {
      fail("components: must be a mapping");
    }
    for (const [name, definition] of Object.entries(rawComponents as Record<string, unknown>)) {
      if (!NAME_RE.test(name)) {
        fail(`components.${name}: component names must use letters, digits, _ or -`);
      }
      components[name] = parseElement(definition, `components.${name}`);
    }
  }

  if (!Array.isArray(rawLayout)) fail("layout: must be a list of elements");
  if ((rawLayout as unknown[]).length === 0) fail("layout: must have at least one element");
  const layout = (rawLayout as unknown[]).map((item, index) => parseElement(item, `layout[${index}]`));

  // Validate component references and cycles.
  const referenced = new Set<string>();
  for (const el of layout) for (const name of elementRefs(el)) referenced.add(name);
  for (const [name, def] of Object.entries(components)) {
    for (const ref of elementRefs(def)) {
      if (ref === name) fail(`components.${name}: a component cannot use itself`);
      referenced.add(ref);
    }
  }
  for (const name of referenced) {
    if (!(name in components)) {
      fail(`component "${name}" is not defined in "components"`);
    }
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const visit = (name: string): void => {
    if (visited.has(name)) return;
    if (visiting.has(name)) fail(`components.${name}: component cycle detected`);
    visiting.add(name);
    const def = components[name];
    for (const ref of elementRefs(def)) {
      if (ref in components) visit(ref);
    }
    visiting.delete(name);
    visited.add(name);
  };
  for (const name of Object.keys(components)) visit(name);

  // Validate and assign ids.
  const used = new Set<string>();
  const registerId = (el: UiElement, where: string): void => {
    if (el.type === "table" && !el.id) return;
  };
  void registerId;

  const explicitIds = new Set<string>();
  const checkExplicit = (el: UiElement): void => {
    if (el.id) {
      if (explicitIds.has(el.id)) {
        fail(`duplicate element id "${el.id}"`);
      }
      explicitIds.add(el.id);
      used.add(el.id);
    }
  };
  walkElements(layout, checkExplicit);
  for (const def of Object.values(components)) walkElements([def], checkExplicit);

  const assignAutoId = (el: UiElement, base: string): void => {
    if (el.id) return;
    let candidate = base;
    let suffix = 2;
    while (used.has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    used.add(candidate);
    el.id = candidate;
  };
  walkElements(layout, (el) => {
    const base = el.type === "component" ? `component-${el.name}` : el.type;
    assignAutoId(el, base);
  });
  for (const def of Object.values(components)) {
    walkElements([def], (el) => {
      const base = el.type === "component" ? `component-${el.name}` : el.type;
      assignAutoId(el, base);
    });
  }

  return { layout, components };
}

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
    css: z.string().default(""),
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
    components: z.record(z.string(), z.unknown()).default({}),
    layout: z.array(z.unknown()).optional(),
  })
  .strict();

export const DEFAULT_LAYOUT: unknown[] = [
  {
    type: "metrics",
    id: "summary",
    span: 12,
    items: [
      { label: "Automations", value: "{{ summary.automations }}" },
      { label: "Total runs", value: "{{ summary.runs }}" },
      {
        label: "Failed (24h)",
        value: "{{ summary.failed_24h }}",
        tone: "{{ summary.failed_24h > 0 ? 'bad' : '' }}",
      },
      {
        label: "Error lines (24h)",
        value: "{{ summary.errors_24h }}",
        tone: "{{ summary.errors_24h > 0 ? 'bad' : '' }}",
      },
      { label: "Running now", value: "{{ summary.running }}" },
      { label: "Models used", value: "{{ summary.models_used }}" },
      { label: "Model attempts (24h)", value: "{{ summary.attempts_24h }}" },
      { label: "Tokens (24h)", value: "{{ summary.tokens_24h | compact }}" },
    ],
  },
  {
    type: "section",
    id: "jobs",
    title: "Automations",
    span: 6,
    collapsed: true,
    items: [
      {
        type: "each",
        over: "{{ jobs }}",
        as: "job",
        empty: "No cron jobs found.",
        items: [
          {
            type: "card",
            title: "{{ job.slug }}",
            items: [
              {
                type: "row",
                items: [
                  { type: "text", value: "Schedule", class: "muted" },
                  { type: "text", value: "{{ job.schedule }}", tag: "code" },
                ],
              },
              {
                type: "row",
                items: [
                  { type: "text", value: "Next run", class: "muted" },
                  { type: "text", value: "{{ job.next_run | time }}" },
                ],
              },
              {
                type: "row",
                items: [
                  { type: "text", value: "Last run", class: "muted" },
                  {
                    type: "if",
                    when: "{{ job.last_run }}",
                    items: [
                      { type: "pill", value: "{{ job.last_run.status }}" },
                      { type: "text", value: "{{ job.last_run.start_time | time }}" },
                    ],
                    otherwise: [{ type: "text", value: "No runs yet", class: "muted" }],
                  },
                ],
              },
              {
                type: "row",
                items: [
                  { type: "text", value: "Model", class: "muted" },
                  { type: "text", value: "{{ job.last_run.model | default('—') }}" },
                ],
              },
              {
                type: "if",
                when: "{{ job.last_run }}",
                items: [
                  {
                    type: "button",
                    label: "View latest log",
                    action: "log",
                    slug: "{{ job.slug }}",
                    index: "{{ job.last_run.run_index }}",
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    type: "section",
    id: "models",
    title: "Model usage and limits",
    collapsed: true,
    items: [
      {
        type: "text",
        tag: "p",
        class: "sub note",
        value: "{{ limit_info.free_models }} {{ limit_info.reset_time }} {{ limit_info.observed }}",
      },
      {
        type: "table",
        id: "models-table",
        rows: "{{ models }}",
        page_size: 100,
        empty: "No model usage recorded yet.",
        columns: [
          { header: "Model", cell: { type: "text", value: "{{ row.model }}", tag: "code" } },
          {
            header: "Status",
            cell: {
              type: "pill",
              value: "{{ row.limited ? 'limited' : 'available' }}",
              label: "{{ row.limited ? 'Limited' : 'Available' }}",
              class: "{{ row.limited ? 'status-failed' : 'status-success' }}",
            },
          },
          {
            header: "Limit resets",
            cell: "{{ row.limited ? row.resets_at | relative : 'Daily 00:00 UTC' }}",
          },
          { header: "Attempts", cell: "{{ row.attempts }}" },
          { header: "Attempts today", cell: "{{ row.attempts_today }}" },
          { header: "Usage limits", cell: "{{ row.usage_limits }}" },
          { header: "Failures", cell: "{{ row.failures }}" },
          { header: "Tokens in", cell: "{{ row.tokens_input | compact }}" },
          { header: "Tokens out", cell: "{{ row.tokens_output | compact }}" },
          { header: "Total tokens", cell: "{{ row.tokens_total | compact }}" },
          { header: "Last used", cell: "{{ row.last_used | time }}" },
        ],
      },
    ],
  },
  {
    type: "section",
    id: "errors",
    title: "Recent errors",
    collapsed: true,
    items: [
      {
        type: "each",
        over: "{{ recent_errors | limit(15) }}",
        as: "error",
        empty: "No errors recorded.",
        items: [
          {
            type: "card",
            items: [
              {
                type: "row",
                items: [
                  { type: "text", value: "{{ error.time | time }}", class: "muted" },
                  {
                    type: "stack",
                    items: [
                      { type: "text", value: "{{ error.automation }} run #{{ error.run_index }}", tag: "strong" },
                      { type: "text", value: "{{ error.message }}", class: "error-message" },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
  {
    type: "section",
    id: "runs",
    title: "Runs",
    collapsed: true,
    items: [
      {
        type: "table",
        id: "runs-table",
        rows: "{{ runs }}",
        sort: "start_time desc",
        page_size: 25,
        filters: [
          { field: "automation", label: "All automations" },
          { field: "status", label: "All statuses", options: ["success", "failed", "running", "incomplete"] },
        ],
        columns: [
          {
            header: "Status",
            cell: { type: "pill", value: "{{ row.status }}" },
          },
          {
            header: "Automation",
            cell: {
              type: "row",
              items: [
                { type: "text", value: "{{ row.automation }}" },
                { type: "text", value: "#{{ row.run_index }}", class: "muted" },
              ],
            },
          },
          { header: "Started", cell: "{{ row.start_time | time }}" },
          { header: "Duration", cell: "{{ row.duration_seconds | duration }}" },
          { header: "Model", cell: "{{ row.model | default('—') }}" },
          {
            header: "Tokens",
            title: "{{ row.usage ? row.usage.tokens_total : '' }}",
            cell: "{{ row.usage ? row.usage.tokens_total | compact : '—' }}",
          },
          {
            header: "Details",
            cell: {
              type: "expand",
              summary:
                "{{ row.status == 'failed' ? row.error_summary | default('Failed') : row.status == 'running' ? 'In progress' : row.status == 'incomplete' ? 'No final status line in log' : row.models_tried | count > 1 ? 'Switched models: ' + (row.models_tried | join(', ')) : '' }}",
            },
          },
          {
            header: "",
            cell: {
              type: "button",
              label: "View log",
              action: "log",
              slug: "{{ row.automation }}",
              index: "{{ row.run_index }}",
            },
          },
        ],
      },
    ],
  },
];

export function parseConfig(raw: unknown, sourcePath = "config"): LecronConfig {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConfigError(`${sourcePath}: config must be a YAML mapping`);
  }
  const input = raw as Record<string, unknown>;
  const merged = {
    ...input,
    server: { ...((input.server as Record<string, unknown> | undefined) ?? {}) },
    sources: { ...((input.sources as Record<string, unknown> | undefined) ?? {}) },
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

  const rawLayout = parsed.layout ?? DEFAULT_LAYOUT;
  const { layout, components } = parseLayout(rawLayout, parsed.components, sourcePath);

  return {
    server: {
      host: parsed.server.host,
      port: parsed.server.port,
      refreshMs: parseServerRefresh(parsed.server.refresh),
    },
    title: parsed.title,
    subtitle: parsed.subtitle,
    css: parsed.css,
    sources: {
      logsDir: expandPath(parsed.sources.logs_dir),
      promptsDir: expandPath(parsed.sources.prompts_dir),
      crontab: parsed.sources.crontab,
      runnerNames: parsed.sources.runner_names,
      usageDb: parsed.sources.usage_db ? expandPath(parsed.sources.usage_db) : null,
      usageTable: parsed.sources.usage_table,
    },
    components,
    layout,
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
# Everything below "layout" is composed from plain elements:
#   containers: grid, row, stack, card, section, each, if, component
#   content:    metrics, table, text, pill, button, expand
# Strings support {{ expressions }} with data fields and filters,
# for example: {{ summary.runs }}, {{ runs | where('status', 'failed') | count }},
# {{ row.start_time | time }}, {{ value | default('—') }}.

server:
  host: 127.0.0.1
  port: 8787
  # Widget refresh time: 15s, 1m, 500ms or off
  refresh: 15s

title: Cron Dashboard
subtitle: Cron run history, errors and logs

# Optional extra CSS for the page.
# css: |
#   .error-message { color: #a61b1b; }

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

# Optional reusable components. Use them with { type: component, name: ... }.
# components:
#   job-card:
#     type: card
#     title: "{{ job.slug }}"
#     items:
#       - type: text
#         value: "{{ job.schedule }}"

# Data available to expressions: summary, jobs, runs, models,
# recent_errors, limit_info, generated_at. Loop variables come from
# "each" (as: name) and table cells ("row" by default).
layout:
  - type: metrics
    id: summary
    span: 12
    items:
      - label: Automations
        value: "{{ summary.automations }}"
      - label: Total runs
        value: "{{ summary.runs }}"
      - label: Failed (24h)
        value: "{{ summary.failed_24h }}"
        tone: "{{ summary.failed_24h > 0 ? 'bad' : '' }}"
      - label: Error lines (24h)
        value: "{{ summary.errors_24h }}"
        tone: "{{ summary.errors_24h > 0 ? 'bad' : '' }}"
      - label: Running now
        value: "{{ summary.running }}"
      - label: Models used
        value: "{{ summary.models_used }}"
      - label: Model attempts (24h)
        value: "{{ summary.attempts_24h }}"
      - label: Tokens (24h)
        value: "{{ summary.tokens_24h | compact }}"

  - type: section
    id: jobs
    title: Automations
    span: 6
    collapsed: true
    items:
      - type: each
        over: "{{ jobs }}"
        as: job
        empty: No cron jobs found.
        items:
          - type: card
            title: "{{ job.slug }}"
            items:
              - type: row
                items:
                  - type: text
                    value: Schedule
                    class: muted
                  - type: text
                    value: "{{ job.schedule }}"
                    tag: code
              - type: row
                items:
                  - type: text
                    value: Next run
                    class: muted
                  - type: text
                    value: "{{ job.next_run | time }}"
              - type: row
                items:
                  - type: text
                    value: Last run
                    class: muted
                  - type: if
                    when: "{{ job.last_run }}"
                    items:
                      - type: pill
                        value: "{{ job.last_run.status }}"
                      - type: text
                        value: "{{ job.last_run.start_time | time }}"
                    otherwise:
                      - type: text
                        value: No runs yet
                        class: muted
              - type: row
                items:
                  - type: text
                    value: Model
                    class: muted
                  - type: text
                    value: "{{ job.last_run.model | default('—') }}"

  - type: section
    id: errors
    title: Recent errors
    span: 6
    collapsed: true
    items:
      - type: each
        over: "{{ recent_errors | limit(10) }}"
        as: error
        empty: No errors recorded.
        items:
          - type: card
            items:
              - type: text
                value: "{{ error.automation }} run #{{ error.run_index }}"
                tag: strong
              - type: text
                value: "{{ error.time | time }}"
                class: muted
              - type: text
                value: "{{ error.message }}"
                class: error-message

  - type: section
    id: models
    title: Model usage and limits
    collapsed: true
    items:
      - type: text
        tag: p
        class: sub note
        value: "{{ limit_info.free_models }} {{ limit_info.reset_time }} {{ limit_info.observed }}"
      - type: table
        id: models-table
        rows: "{{ models }}"
        page_size: 100
        empty: No model usage recorded yet.
        columns:
          - header: Model
            cell:
              type: text
              value: "{{ row.model }}"
              tag: code
          - header: Status
            cell:
              type: pill
              value: "{{ row.limited ? 'limited' : 'available' }}"
              label: "{{ row.limited ? 'Limited' : 'Available' }}"
              class: "{{ row.limited ? 'status-failed' : 'status-success' }}"
          - header: Limit resets
            cell: "{{ row.limited ? row.resets_at | relative : 'Daily 00:00 UTC' }}"
          - header: Attempts
            cell: "{{ row.attempts }}"
          - header: Attempts today
            cell: "{{ row.attempts_today }}"
          - header: Usage limits
            cell: "{{ row.usage_limits }}"
          - header: Failures
            cell: "{{ row.failures }}"
          - header: Tokens in
            cell: "{{ row.tokens_input | compact }}"
          - header: Tokens out
            cell: "{{ row.tokens_output | compact }}"
          - header: Total tokens
            cell: "{{ row.tokens_total | compact }}"
          - header: Last used
            cell: "{{ row.last_used | time }}"

  - type: section
    id: runs
    title: Runs
    collapsed: true
    items:
      - type: table
        id: runs-table
        rows: "{{ runs }}"
        sort: start_time desc
        page_size: 25
        filters:
          - field: automation
            label: All automations
          - field: status
            label: All statuses
            options: [success, failed, running, incomplete]
        columns:
          - header: Status
            cell:
              type: pill
              value: "{{ row.status }}"
          - header: Automation
            cell: "{{ row.automation }} #{{ row.run_index }}"
          - header: Started
            cell: "{{ row.start_time | time }}"
          - header: Duration
            cell: "{{ row.duration_seconds | duration }}"
          - header: Model
            cell: "{{ row.model | default('—') }}"
          - header: Tokens
            cell: "{{ row.usage ? row.usage.tokens_total | compact : '—' }}"
          - header: Details
            cell:
              type: expand
              summary: "{{ row.status == 'failed' ? row.error_summary | default('Failed') : row.status == 'running' ? 'In progress' : row.status == 'incomplete' ? 'No final status line in log' : '' }}"
          - header: ""
            cell:
              type: button
              label: View log
              action: log
              slug: "{{ row.automation }}"
              index: "{{ row.run_index }}"
`;

export function resolveConfigPath(inputPath?: string): string {
  if (inputPath) return resolve(inputPath);
  const found = discoverConfigPath();
  if (found) return found;
  throw new ConfigError(
    "No config file found. Pass a YAML file path, or run `lecron-james --init` to create lecron.yaml."
  );
}
