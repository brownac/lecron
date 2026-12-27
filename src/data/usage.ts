import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { SessionUsageInfo } from "../types.js";
import { parseModelName } from "./logs.js";

interface SessionRow {
  id: string;
  model: string | null;
  tokens_input: number | null;
  tokens_output: number | null;
  tokens_reasoning: number | null;
  tokens_cache_read: number | null;
  tokens_cache_write: number | null;
  cost: number | null;
  time_updated: number | null;
}

export function loadSessionUsage(
  dbPath: string | null,
  table: string,
  sessionIds: string[]
): Record<string, SessionUsageInfo> {
  const usage: Record<string, SessionUsageInfo> = {};
  if (!dbPath || !existsSync(dbPath) || sessionIds.length === 0) return usage;
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) return usage;

  const ids = [...new Set(sessionIds)].sort();
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    for (let start = 0; start < ids.length; start += 500) {
      const chunk = ids.slice(start, start + 500);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = db
        .prepare(
          `select id, model, tokens_input, tokens_output, tokens_reasoning, ` +
            `tokens_cache_read, tokens_cache_write, cost, time_updated ` +
            `from ${table} where id in (${placeholders})`
        )
        .all(...chunk) as unknown as SessionRow[];
      for (const row of rows) {
        const tokensInput = row.tokens_input ?? 0;
        const tokensOutput = row.tokens_output ?? 0;
        const tokensReasoning = row.tokens_reasoning ?? 0;
        const cacheRead = row.tokens_cache_read ?? 0;
        const cacheWrite = row.tokens_cache_write ?? 0;
        usage[row.id] = {
          model: parseModelName(row.model),
          tokens_input: tokensInput,
          tokens_output: tokensOutput,
          tokens_reasoning: tokensReasoning,
          tokens_cache_read: cacheRead,
          tokens_cache_write: cacheWrite,
          tokens_total: tokensInput + tokensOutput + tokensReasoning + cacheRead + cacheWrite,
          cost: Number(row.cost ?? 0),
          time_updated: row.time_updated ?? null,
        };
      }
    }
  } catch {
    return usage;
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
  return usage;
}
