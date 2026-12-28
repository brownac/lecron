import { readFileSync, readdirSync } from "node:fs";

export function isJobActive(job: string, activeMatch: string[]): boolean {
  if (activeMatch.length === 0) return false;
  let entries: string[];
  try {
    entries = readdirSync("/proc");
  } catch {
    return false;
  }
  const needles = activeMatch.map((name) => name.trim()).filter(Boolean);
  if (needles.length === 0) return false;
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
    if (args.length === 0 || !args.includes(job)) continue;
    if (needles.some((name) => args.some((part) => part.includes(name)))) return true;
  }
  return false;
}
