import { readFileSync, readdirSync } from "node:fs";

export function isRunnerActive(slug: string, runnerNames: string[]): boolean {
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return false;
  }
  const names = runnerNames.map((name) => name.trim()).filter(Boolean);
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    let raw: Buffer;
    try {
      raw = readFileSync(`/proc/${entry}/cmdline`);
    } catch {
      continue;
    }
    if (raw.length === 0) continue;
    const args = raw
      .toString("utf8")
      .split("\0")
      .filter((part) => part.length > 0);
    if (args.length === 0 || !args.includes(slug)) continue;
    if (names.length === 0) {
      if (args.some((part) => part.includes("automation-runner"))) return true;
      continue;
    }
    if (names.some((name) => args.some((part) => part.includes(name)))) return true;
  }
  return false;
}
