import {
  fmtCompact,
  fmtClock,
  fmtDuration,
  fmtRelative,
  fmtTime,
  statusClass,
  statusLabel,
} from "./format.js";

export class ExpressionError extends Error {}

export interface EvalContext {
  bindings: Record<string, unknown>;
  now: Date;
}

interface Token {
  kind: "number" | "string" | "ident" | "op" | "eof";
  value: string;
  pos: number;
}

type Node =
  | { type: "literal"; value: unknown }
  | { type: "ident"; name: string }
  | { type: "member"; object: Node; key: Node }
  | { type: "unary"; op: string; arg: Node }
  | { type: "binary"; op: string; left: Node; right: Node }
  | { type: "ternary"; cond: Node; then: Node; else: Node }
  | { type: "filter"; input: Node; name: string; args: Node[] };

const OPS = [
  "||",
  "&&",
  "==",
  "!=",
  "<=",
  ">=",
  "<",
  ">",
  "+",
  "-",
  "*",
  "/",
  "%",
  "!",
  "?",
  ":",
  ".",
  ",",
  "(",
  ")",
  "[",
  "]",
  "|",
];

const BLOCKED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function tokenize(source: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      let out = "";
      let closed = false;
      while (j < source.length) {
        const c = source[j];
        if (c === "\\") {
          const next = source[j + 1];
          if (next === undefined) break;
          if (next === "n") out += "\n";
          else if (next === "t") out += "\t";
          else out += next;
          j += 2;
          continue;
        }
        if (c === quote) {
          closed = true;
          j++;
          break;
        }
        out += c;
        j++;
      }
      if (!closed) throw new ExpressionError(`Unclosed string literal at position ${i}`);
      tokens.push({ kind: "string", value: out, pos: i });
      i = j;
      continue;
    }
    if (/[0-9]/.test(ch)) {
      let j = i;
      while (j < source.length && /[0-9]/.test(source[j])) j++;
      if (source[j] === "." && /[0-9]/.test(source[j + 1] ?? "")) {
        j++;
        while (j < source.length && /[0-9]/.test(source[j])) j++;
      }
      tokens.push({ kind: "number", value: source.slice(i, j), pos: i });
      i = j;
      continue;
    }
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i;
      while (j < source.length && /[A-Za-z0-9_$]/.test(source[j])) j++;
      tokens.push({ kind: "ident", value: source.slice(i, j), pos: i });
      i = j;
      continue;
    }
    const op = OPS.find((candidate) => source.startsWith(candidate, i));
    if (!op) throw new ExpressionError(`Unexpected character "${ch}" at position ${i}`);
    tokens.push({ kind: "op", value: op, pos: i });
    i += op.length;
  }
  tokens.push({ kind: "eof", value: "", pos: source.length });
  return tokens;
}

class Parser {
  private tokens: Token[];
  private index = 0;

  constructor(source: string) {
    this.tokens = tokenize(source);
  }

  private peek(): Token {
    return this.tokens[this.index];
  }

  private next(): Token {
    return this.tokens[this.index++];
  }

  private matchOp(op: string): boolean {
    const token = this.peek();
    if (token.kind === "op" && token.value === op) {
      this.index++;
      return true;
    }
    return false;
  }

  private expectOp(op: string): void {
    if (!this.matchOp(op)) {
      throw new ExpressionError(`Expected "${op}" at position ${this.peek().pos}`);
    }
  }

  parse(): Node {
    const node = this.parseExpression();
    if (this.peek().kind !== "eof") {
      throw new ExpressionError(`Unexpected "${this.peek().value}" at position ${this.peek().pos}`);
    }
    return node;
  }

  private parseExpression(): Node {
    return this.parseTernary();
  }

  private parseTernary(): Node {
    const cond = this.parseOr();
    if (this.matchOp("?")) {
      const then = this.parseExpression();
      this.expectOp(":");
      const otherwise = this.parseTernary();
      return { type: "ternary", cond, then, else: otherwise };
    }
    return cond;
  }

  private parseOr(): Node {
    let left = this.parseAnd();
    while (this.matchOp("||")) {
      left = { type: "binary", op: "||", left, right: this.parseAnd() };
    }
    return left;
  }

  private parseAnd(): Node {
    let left = this.parseEquality();
    while (this.matchOp("&&")) {
      left = { type: "binary", op: "&&", left, right: this.parseEquality() };
    }
    return left;
  }

  private parseEquality(): Node {
    let left = this.parseComparison();
    while (true) {
      const token = this.peek();
      if (token.kind === "op" && (token.value === "==" || token.value === "!=")) {
        this.next();
        left = { type: "binary", op: token.value, left, right: this.parseComparison() };
      } else break;
    }
    return left;
  }

  private parseComparison(): Node {
    let left = this.parseAdditive();
    while (true) {
      const token = this.peek();
      if (
        token.kind === "op" &&
        ["<", ">", "<=", ">="].includes(token.value)
      ) {
        this.next();
        left = { type: "binary", op: token.value, left, right: this.parseAdditive() };
      } else break;
    }
    return left;
  }

  private parseAdditive(): Node {
    let left = this.parseMultiplicative();
    while (true) {
      const token = this.peek();
      if (token.kind === "op" && (token.value === "+" || token.value === "-")) {
        this.next();
        left = { type: "binary", op: token.value, left, right: this.parseMultiplicative() };
      } else break;
    }
    return left;
  }

  private parseMultiplicative(): Node {
    let left = this.parseUnary();
    while (true) {
      const token = this.peek();
      if (token.kind === "op" && (token.value === "*" || token.value === "/" || token.value === "%")) {
        this.next();
        left = { type: "binary", op: token.value, left, right: this.parseUnary() };
      } else break;
    }
    return left;
  }

  private parseUnary(): Node {
    if (this.matchOp("!") || this.matchOp("-")) {
      const op = this.tokens[this.index - 1].value;
      return { type: "unary", op, arg: this.parseUnary() };
    }
    return this.parsePipe();
  }

  private parsePipe(): Node {
    let node = this.parsePrimary();
    while (this.matchOp("|")) {
      const token = this.next();
      if (token.kind !== "ident") {
        throw new ExpressionError(`Expected filter name at position ${token.pos}`);
      }
      const name = token.value;
      if (!(name in FILTERS)) {
        throw new ExpressionError(`Unknown filter "${name}"`);
      }
      const args: Node[] = [];
      if (this.matchOp("(")) {
        if (!this.matchOp(")")) {
          do {
            args.push(this.parseExpression());
          } while (this.matchOp(","));
          this.expectOp(")");
        }
      }
      node = { type: "filter", input: node, name, args };
    }
    return node;
  }

  private parsePrimary(): Node {
    const token = this.next();
    if (token.kind === "number") {
      return { type: "literal", value: Number(token.value) };
    }
    if (token.kind === "string") {
      return { type: "literal", value: token.value };
    }
    if (token.kind === "ident") {
      if (token.value === "true") return { type: "literal", value: true };
      if (token.value === "false") return { type: "literal", value: false };
      if (token.value === "null") return { type: "literal", value: null };
      let node: Node = { type: "ident", name: token.value };
      while (true) {
        if (this.matchOp(".")) {
          const key = this.next();
          if (key.kind === "ident") {
            node = { type: "member", object: node, key: { type: "literal", value: key.value } };
          } else if (key.kind === "number" && /^\d+$/.test(key.value)) {
            node = { type: "member", object: node, key: { type: "literal", value: Number(key.value) } };
          } else {
            throw new ExpressionError(`Expected property name at position ${key.pos}`);
          }
        } else if (this.matchOp("[")) {
          const key = this.parseExpression();
          this.expectOp("]");
          node = { type: "member", object: node, key };
        } else break;
      }
      return node;
    }
    if (token.kind === "op" && token.value === "(") {
      const node = this.parseExpression();
      this.expectOp(")");
      return node;
    }
    throw new ExpressionError(`Unexpected token "${token.value || "end of expression"}" at position ${token.pos}`);
  }
}

export function parseExpression(source: string): Node {
  if (!source.trim()) throw new ExpressionError("Empty expression");
  return new Parser(source).parse();
}

function getMember(value: unknown, key: unknown): unknown {
  if (value === null || value === undefined) return undefined;
  const name = typeof key === "number" ? key : String(key);
  if (typeof name === "string" && BLOCKED_KEYS.has(name)) return undefined;
  if (Array.isArray(value)) {
    if (name === "length") return value.length;
    const index = typeof name === "number" ? name : Number(name);
    if (Number.isInteger(index)) return value[index];
    return undefined;
  }
  if (typeof value === "string") {
    if (name === "length") return value.length;
    return undefined;
  }
  if (typeof value === "object") {
    if (!Object.prototype.hasOwnProperty.call(value, name)) return undefined;
    return (value as Record<string, unknown>)[name];
  }
  return undefined;
}

export function getPath(value: unknown, path: string): unknown {
  if (!path) return value;
  let current = value;
  for (const key of path.split(".")) {
    current = getMember(current, key);
  }
  return current;
}

export function truthy(value: unknown): boolean {
  if (value === null || value === undefined || value === false) return false;
  if (typeof value === "number") return value !== 0 && !Number.isNaN(value);
  if (typeof value === "string") return value !== "" && value !== "false" && value !== "0";
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value as object).length > 0;
  return Boolean(value);
}

function toText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function looseEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === "object" || typeof b === "object") return false;
  return String(a) === String(b);
}

type FilterImpl = (value: unknown, args: unknown[], ctx: EvalContext) => unknown;

function toArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const FILTERS: Record<string, FilterImpl> = {
  default: (v, args) => (v === null || v === undefined || v === "" ? args[0] : v),
  time: (v) => fmtTime(v),
  clock: (v) => {
    if (v instanceof Date) return fmtClock(v);
    if (typeof v === "string" && v) {
      const date = new Date(v);
      if (!Number.isNaN(date.getTime())) return fmtClock(date);
    }
    return "—";
  },
  duration: (v) => fmtDuration(v),
  compact: (v) => fmtCompact(v),
  relative: (v, _args, ctx) => fmtRelative(v, ctx.now),
  status: (v) => statusLabel(v),
  statusClass: (v) => statusClass(v),
  yesno: (v) => (truthy(v) ? "Yes" : "No"),
  lower: (v) => toText(v).toLowerCase(),
  upper: (v) => toText(v).toUpperCase(),
  trim: (v) => toText(v).trim(),
  string: (v) => toText(v),
  json: (v) => JSON.stringify(v ?? null),
  join: (v, args) => toArray(v).map(toText).join(toText(args[0] ?? ", ")),
  count: (v) => {
    if (Array.isArray(v) || typeof v === "string") return v.length;
    if (v && typeof v === "object") return Object.keys(v as object).length;
    return v === null || v === undefined ? 0 : 1;
  },
  sum: (v, args) =>
    toArray(v).reduce<number>((total, item) => {
      const raw = args.length > 0 ? getPath(item, toText(args[0])) : item;
      const num = Number(raw);
      return total + (Number.isFinite(num) ? num : 0);
    }, 0),
  where: (v, args) => {
    const field = toText(args[0]);
    const hasValue = args.length > 1;
    return toArray(v).filter((item) => {
      const fieldValue = getPath(item, field);
      return hasValue ? looseEqual(fieldValue, args[1]) : truthy(fieldValue);
    });
  },
  sort: (v, args) => {
    const list = [...toArray(v)];
    const field = args.length > 0 && args[0] !== null && args[0] !== undefined ? toText(args[0]) : null;
    const dir = toText(args[1] ?? "asc").toLowerCase() === "desc" ? "desc" : "asc";
    list.sort((a, b) => {
      const av = field ? getPath(a, field) : a;
      const bv = field ? getPath(b, field) : b;
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      let cmp: number;
      if (typeof av === "number" && typeof bv === "number") cmp = av - bv;
      else cmp = String(av) < String(bv) ? -1 : String(av) > String(bv) ? 1 : 0;
      return dir === "desc" ? -cmp : cmp;
    });
    return list;
  },
  limit: (v, args) => {
    const n = Number(args[0]);
    return toArray(v).slice(0, Number.isFinite(n) && n >= 0 ? n : 0);
  },
  pluck: (v, args) => toArray(v).map((item) => getPath(item, toText(args[0]))),
  uniq: (v) => {
    const seen = new Set<string>();
    const out: unknown[] = [];
    for (const item of toArray(v)) {
      const key = typeof item === "object" ? JSON.stringify(item) : String(item);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(item);
    }
    return out;
  },
  recent: (v, args, ctx) => {
    const field = toText(args[0]);
    const hours = Number(args[1]);
    if (!Number.isFinite(hours)) return toArray(v);
    const cutoff = ctx.now.getTime() - hours * 3600_000;
    return toArray(v).filter((item) => {
      const raw = getPath(item, field);
      if (typeof raw !== "string") return false;
      const date = new Date(raw);
      return !Number.isNaN(date.getTime()) && date.getTime() >= cutoff;
    });
  },
  first: (v) => toArray(v)[0],
  last: (v) => {
    const list = toArray(v);
    return list[list.length - 1];
  },
  at: (v, args) => toArray(v)[Number(args[0])],
  entries: (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [];
    return Object.entries(v as Record<string, unknown>).map(([key, value]) => ({ key, value }));
  },
  keys: (v) => {
    if (!v || typeof v !== "object" || Array.isArray(v)) return [];
    return Object.keys(v as object);
  },
};

function evaluate(node: Node, ctx: EvalContext): unknown {
  switch (node.type) {
    case "literal":
      return node.value;
    case "ident":
      if (BLOCKED_KEYS.has(node.name)) return undefined;
      return Object.prototype.hasOwnProperty.call(ctx.bindings, node.name)
        ? ctx.bindings[node.name]
        : undefined;
    case "member":
      return getMember(evaluate(node.object, ctx), evaluate(node.key, ctx));
    case "unary": {
      const value = evaluate(node.arg, ctx);
      if (node.op === "!") return !truthy(value);
      return -Number(value);
    }
    case "ternary":
      return truthy(evaluate(node.cond, ctx))
        ? evaluate(node.then, ctx)
        : evaluate(node.else, ctx);
    case "binary": {
      if (node.op === "&&") {
        const left = evaluate(node.left, ctx);
        return truthy(left) ? evaluate(node.right, ctx) : left;
      }
      if (node.op === "||") {
        const left = evaluate(node.left, ctx);
        return truthy(left) ? left : evaluate(node.right, ctx);
      }
      const left = evaluate(node.left, ctx);
      const right = evaluate(node.right, ctx);
      switch (node.op) {
        case "+":
          if (typeof left === "string" || typeof right === "string") {
            return toText(left) + toText(right);
          }
          return Number(left) + Number(right);
        case "-":
          return Number(left) - Number(right);
        case "*":
          return Number(left) * Number(right);
        case "/":
          return Number(left) / Number(right);
        case "%":
          return Number(left) % Number(right);
        case "==":
          return looseEqual(left, right);
        case "!=":
          return !looseEqual(left, right);
        case "<":
          return (left as never) < (right as never);
        case ">":
          return (left as never) > (right as never);
        case "<=":
          return (left as never) <= (right as never);
        case ">=":
          return (left as never) >= (right as never);
        default:
          return undefined;
      }
    }
    case "filter": {
      const input = evaluate(node.input, ctx);
      const args = node.args.map((arg) => evaluate(arg, ctx));
      const impl = FILTERS[node.name];
      if (!impl) throw new ExpressionError(`Unknown filter "${node.name}"`);
      return impl(input, args, ctx);
    }
  }
}

const TEMPLATE_RE = /\{\{([\s\S]*?)\}\}/g;
const SINGLE_TEMPLATE_RE = /^\s*\{\{([\s\S]*?)\}\}\s*$/;

export function validateTemplate(text: string): void {
  let found = false;
  const stripped = text.replace(TEMPLATE_RE, (_, inner: string) => {
    found = true;
    parseExpression(inner);
    return "";
  });
  if (!found) {
    if (text.includes("{{") || text.includes("}}")) {
      throw new ExpressionError("Unclosed template expression");
    }
    return;
  }
  if (stripped.includes("{{") || stripped.includes("}}")) {
    throw new ExpressionError("Unclosed template expression");
  }
}

export function evaluateExpression(source: string, ctx: EvalContext): unknown {
  try {
    return evaluate(parseExpression(source), ctx);
  } catch (error) {
    if (error instanceof ExpressionError) throw error;
    throw new ExpressionError(error instanceof Error ? error.message : String(error));
  }
}

export function renderText(spec: unknown, ctx: EvalContext): string {
  if (spec === null || spec === undefined) return "";
  if (typeof spec === "string") {
    if (!spec.includes("{{")) return spec;
    return spec.replace(TEMPLATE_RE, (_, inner: string) => {
      try {
        return toText(evaluateExpression(inner, ctx));
      } catch (error) {
        throw new ExpressionError(
          `Expression "${inner.trim()}" failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    });
  }
  if (typeof spec === "object") return JSON.stringify(spec);
  return String(spec);
}

export function readValue(spec: unknown, ctx: EvalContext): unknown {
  if (typeof spec === "string") {
    const single = SINGLE_TEMPLATE_RE.exec(spec);
    if (single) {
      try {
        return evaluateExpression(single[1], ctx);
      } catch (error) {
        throw new ExpressionError(
          `Expression "${single[1].trim()}" failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    return renderText(spec, ctx);
  }
  return spec;
}

export function readBool(spec: unknown, ctx: EvalContext): boolean {
  if (typeof spec === "boolean") return spec;
  if (spec === null || spec === undefined) return false;
  if (typeof spec === "string") {
    const single = SINGLE_TEMPLATE_RE.exec(spec);
    if (single) {
      try {
        return truthy(evaluateExpression(single[1], ctx));
      } catch (error) {
        throw new ExpressionError(
          `Expression "${single[1].trim()}" failed: ${error instanceof Error ? error.message : String(error)}`
        );
      }
    }
    return truthy(renderText(spec, ctx).trim());
  }
  return truthy(spec);
}

export function readArray(spec: unknown, ctx: EvalContext): unknown[] {
  const value = readValue(spec, ctx);
  return Array.isArray(value) ? value : [];
}
