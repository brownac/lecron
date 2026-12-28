import { readFileSync } from "node:fs";
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { LecronConfig } from "./config.js";
import { getRunLog } from "./data/logs.js";
import { buildStatus } from "./data/status.js";
import { fmtClock } from "./format.js";
import { renderElementPartial, renderLog, renderPage, renderPartial, renderSectionPage } from "./render.js";
import type { Status } from "./types.js";

const assetsDir = fileURLToPath(new URL("./assets/", import.meta.url));

const ASSET_TYPES: Record<string, string> = {
  "style.css": "text/css; charset=utf-8",
  "htmx.min.js": "text/javascript; charset=utf-8",
  "app.js": "text/javascript; charset=utf-8",
};

function send(
  req: IncomingMessage,
  res: ServerResponse,
  code: number,
  body: string | Buffer,
  contentType: string,
  cacheControl = "no-store"
): void {
  const data = typeof body === "string" ? Buffer.from(body, "utf8") : body;
  res.writeHead(code, {
    "Content-Type": contentType,
    "Content-Length": String(data.length),
    "Cache-Control": cacheControl,
    "X-Content-Type-Options": "nosniff",
  });
  if (req.method === "HEAD") res.end();
  else res.end(data);
}

function sendHtml(req: IncomingMessage, res: ServerResponse, html: string): void {
  send(req, res, 200, html, "text/html; charset=utf-8");
}

function sendText(req: IncomingMessage, res: ServerResponse, code: number, text: string): void {
  send(req, res, code, text, "text/plain; charset=utf-8");
}

function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function createLecronServer(config: LecronConfig) {
  let cache: { at: number; status: Status } | null = null;
  const getStatus = (): Status => {
    const now = Date.now();
    if (cache && now - cache.at < 1000) return cache.status;
    const status = buildStatus(config);
    cache = { at: now, status };
    return status;
  };

  const handle = (req: IncomingMessage, res: ServerResponse): void => {
    if (req.method !== "GET" && req.method !== "HEAD") {
      sendText(req, res, 405, "Method not allowed");
      return;
    }
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;

    if (path === "/" || path === "/index.html") {
      const now = new Date();
      sendHtml(req, res, renderPage(config, getStatus(), now));
      return;
    }

    if (path === "/partial/updated") {
      sendHtml(req, res, `Updated ${fmtClock(new Date())}`);
      return;
    }

    const sectionMatch = /^\/section\/([^/]+)$/.exec(path);
    if (sectionMatch) {
      const id = decodeSegment(sectionMatch[1]);
      if (id === null) {
        sendText(req, res, 400, "Bad section id");
        return;
      }
      const html = renderSectionPage(config, getStatus(), id, new Date());
      if (html === null) {
        sendText(req, res, 404, "Section not found");
        return;
      }
      sendHtml(req, res, html);
      return;
    }

    const partialMatch = /^\/partial\/([^/]+)$/.exec(path);
    if (partialMatch) {
      const id = decodeSegment(partialMatch[1]);
      if (id === null) {
        sendText(req, res, 400, "Bad element id");
        return;
      }
      const html = renderPartial(config, getStatus(), id, url.searchParams, new Date());
      if (html === null) {
        sendText(req, res, 404, "Element not found");
        return;
      }
      sendHtml(req, res, html);
      return;
    }

    const elementMatch = /^\/element\/([^/]+)$/.exec(path);
    if (elementMatch) {
      const id = decodeSegment(elementMatch[1]);
      if (id === null) {
        sendText(req, res, 400, "Bad element id");
        return;
      }
      const html = renderElementPartial(config, getStatus(), id, url.searchParams, new Date());
      if (html === null) {
        sendText(req, res, 404, "Element not found");
        return;
      }
      sendHtml(req, res, html);
      return;
    }

    const logMatch = /^\/log\/([^/]+)\/(\d+)$/.exec(path);
    if (logMatch) {
      const job = decodeSegment(logMatch[1]);
      if (job === null) {
        sendText(req, res, 400, "Bad log path");
        return;
      }
      const index = Number.parseInt(logMatch[2], 10);
      const text = getRunLog(config.sources.logsDir, job, index, config.parse);
      if (text === null) {
        sendText(req, res, 404, "Log not found");
        return;
      }
      sendHtml(req, res, renderLog(`${job} run #${index}`, text));
      return;
    }

    if (path === "/api/status") {
      const payload = JSON.stringify(getStatus());
      send(req, res, 200, payload, "application/json; charset=utf-8");
      return;
    }

    const apiLogMatch = /^\/api\/log\/([^/]+)\/(\d+)$/.exec(path);
    if (apiLogMatch) {
      const job = decodeSegment(apiLogMatch[1]);
      if (job === null) {
        sendText(req, res, 400, "Bad log path");
        return;
      }
      const index = Number.parseInt(apiLogMatch[2], 10);
      const text = getRunLog(config.sources.logsDir, job, index, config.parse);
      if (text === null) {
        sendText(req, res, 404, "Log not found");
        return;
      }
      sendText(req, res, 200, text);
      return;
    }

    if (path.startsWith("/assets/")) {
      const name = path.slice("/assets/".length);
      const type = ASSET_TYPES[name];
      if (!type) {
        sendText(req, res, 404, "Asset not found");
        return;
      }
      try {
        const data = readFileSync(join(assetsDir, name));
        send(req, res, 200, data, type, "public, max-age=3600");
      } catch {
        sendText(req, res, 404, "Asset not found");
      }
      return;
    }

    sendText(req, res, 404, "Not found");
  };

  return createHttpServer((req, res) => {
    try {
      handle(req, res);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!res.headersSent) sendText(req, res, 500, `Server error: ${message}`);
      else res.end();
    }
  });
}
