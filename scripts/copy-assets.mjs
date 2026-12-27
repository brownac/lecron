import { cpSync, copyFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const dist = join(root, "dist");

cpSync(join(root, "src", "templates"), join(dist, "templates"), {
  recursive: true,
  force: true,
});

mkdirSync(join(dist, "assets"), { recursive: true });
copyFileSync(join(root, "src", "assets", "style.css"), join(dist, "assets", "style.css"));
copyFileSync(join(root, "src", "assets", "app.js"), join(dist, "assets", "app.js"));
copyFileSync(
  join(root, "node_modules", "htmx.org", "dist", "htmx.min.js"),
  join(dist, "assets", "htmx.min.js")
);
