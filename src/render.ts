import { Eta } from "eta";
import { fileURLToPath } from "node:url";

const templatesDir = fileURLToPath(new URL("./templates/", import.meta.url));

const eta = new Eta({
  views: templatesDir,
  autoEscape: true,
  autoTrim: false,
  cache: true,
  defaultExtension: ".eta",
});

export function renderPage(vm: unknown): string {
  return eta.render("page", vm as object);
}

export function renderWidget(vm: { type: string }): string {
  return eta.render(`widgets/${vm.type}`, vm as object);
}

export function renderLog(vm: unknown): string {
  return eta.render("partials/log", vm as object);
}
