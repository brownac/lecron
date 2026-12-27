# AGENTS.md

Guide for coding agents in this repository.

## Project

`lecron-james` is a small, config-driven cron run dashboard. A YAML file defines
the page as a tree of generic elements; the server renders it with Eta templates
and HTMX for refresh, filters, paging and the log dialog. It ships as an `npx`
CLI. Node 22 or newer is required.

## Commands

```sh
npm install
npm run build        # tsc + copy templates/assets to dist/
npm test             # unit tests (node --test dist/test/*.test.js)
npm run test:e2e     # browser tests (needs: npx playwright install chromium)
node dist/cli.js examples/lecron.yaml
```

Always run `npm run build` before `npm test` or `npm run test:e2e`; tests run
against `dist/`.

## Layout

- `src/cli.ts` — argument parsing (`--init`, `--check`, `--host`, `--port`) and startup.
- `src/config.ts` — config types, element schemas, validation, `INIT_TEMPLATE`.
- `src/data/` — data sources: `logs.ts` (log parsing, run status), `cron.ts`
  (crontab + next run), `proc.ts` (active runs), `usage.ts` (read-only SQLite).
- `src/data/status.ts` — builds the `Status` snapshot from all sources.
- `src/expr.ts` — `{{ expression }}` parser, evaluator and filters. Validation
  runs at startup.
- `src/render.ts` — element rendering, page/partial/log rendering, escaping.
- `src/format.ts` — time, duration, number and status formatters.
- `src/server.ts` — HTTP routes: `/`, `/partial/<id>`, `/element/<id>`,
  `/log/:slug/:index`, `/api/status`, `/api/log/:slug/:index`.
- `src/templates/` — Eta templates. Static files are in `src/assets/`.
- `src/types.ts` — shared data types.
- `src/test/`, `src/e2e/browser.test.ts` — tests.
- `examples/lecron.yaml` — full example config.

## Conventions

- TypeScript strict mode, ESM with NodeNext resolution. Use `.js` extensions in
  imports.
- Keep changes small and match the existing style (double quotes, 2-space indent,
  semicolons).
- Any change to element options must be reflected in both `config.ts`
  (types + validation) and the README element docs.
- Template/expression syntax is validated at startup; unknown keys and element
  types must fail validation, not render silently.
- Escape all rendered data with `esc()` unless it is intentional markup.
- No new runtime dependencies unless necessary; the project uses only `eta`,
  `yaml` and `zod`.
- Do not add a CDN; HTMX is bundled into `dist/assets/`.
- Add or update an e2e test when you change page behavior, HTMX interactions,
  styles or layout elements.

## Checks before you finish

1. `npm run build`
2. `npm test`
3. `npm run test:e2e` (when browser behavior changed)
