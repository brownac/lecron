# lecron-james

[![CI](https://github.com/brownac/lecron/actions/workflows/ci.yml/badge.svg)](https://github.com/brownac/lecron/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/lecron-james)](https://www.npmjs.com/package/lecron-james)

A small cron run dashboard driven by a YAML file. The server is written in
TypeScript and uses HTMX for refresh, table filters, paging and the log viewer.
It ships as an `npx` command.

The page is fully composable: `layout` is a tree of generic elements, and the
data is read with `{{ expressions }}`. There are no fixed widget types.

## Quick start

```sh
npx lecron-james --init                 # write an example lecron.yaml
npx lecron-james --check lecron.yaml    # validate the config
npx lecron-james lecron.yaml            # start the server
```

Options:

| Option | Meaning |
|---|---|
| `--init [path]` | Write an example config and exit |
| `--check` | Validate the config and exit |
| `--host <host>` | Override `server.host` |
| `--port <port>` | Override `server.port` |
| `--help`, `-h` | Show help |
| `--version`, `-v` | Show the version |

Without a path argument, `lecron-james` reads `./lecron.yaml`, `./lecron.yml`, or
`~/.config/lecron/config.yaml`.

Node 22 or newer is required.

## Config shape

```yaml
server:
  host: 127.0.0.1
  port: 8787
  refresh: 15s       # 15s, 1m, 500ms, a number of seconds, or off

title: Cron Dashboard
subtitle: Cron run history, errors and logs
css: |               # optional extra CSS
  .error-message { color: #a61b1b; }

sources:
  logs_dir: ~/.local/share/lecron/logs
  prompts_dir: ~/.local/share/lecron/prompts
  crontab: true
  runner_names: [automation-runner]
  usage_db: null             # optional SQLite file
  usage_table: session_v2

components:                  # optional reusable elements
  job-card:
    type: card
    title: "{{ job.slug }}"
    items:
      - type: text
        value: "{{ job.schedule }}"

layout:
  - type: component
    name: job-card
```

Paths support a leading `~` and `$NAME` or `${NAME}` environment variables.
Unknown keys and element types fail validation at startup. Template syntax
and filter names are also checked at startup.

## Data

Expressions can use these fields from the data sources:

- `summary`: `automations`, `runs`, `failed_24h`, `errors_24h`, `running`,
  `models_used`, `attempts_24h`, `tokens_24h`
- `jobs`: each has `slug`, `schedule`, `command`, `run_count`, `last_run`,
  `has_prompt`, `next_run`
- `runs`: each has `automation`, `run_index`, `start_time`, `end_time`,
  `duration_seconds`, `status`, `model`, `models_tried`, `model_attempts`,
  `sessions`, `usage_limit_models`, `usage_limit_events`, `failed_models`,
  `usage`, `errors`, `error_summary`, `lines_count`, `log_url`
- `models`: each has `model`, `attempts`, `successes`, `usage_limits`,
  `failures`, `tokens_input`, `tokens_output`, `tokens_reasoning`,
  `tokens_cache_read`, `tokens_cache_write`, `tokens_total`, `cost`,
  `last_used`, `last_usage_limit_at`, `last_success_at`, `attempts_today`,
  `tokens_today`, `limited`, `resets_at`, `limit_policy`, `reset_utc`
- `recent_errors`: each has `automation`, `time`, `message`, `log_url`,
  `run_index`
- `limit_info`: `free_models`, `reset_time`, `observed`
- `generated_at`: timestamp of the snapshot

Loop elements bind a variable (default `item`, table cells bind `row`).
`each` also binds `loop` with `index`, `number`, `first` and `last`.

## Elements

Common options for every element:

| Option | Meaning |
|---|---|
| `type` | Element type (required) |
| `id` | Stable HTMX id (letters, digits, `_`, `-`). Unique. |
| `when` | Show the element only when this expression is true |
| `span` | Grid width from 1 to 12 (top-level and inside `grid`) |
| `class` | Extra CSS class name |

### Containers

- **`grid`** — CSS grid of children. Options: `columns` (1–12, default 12),
  `gap` (px), `items`. Each child uses `span`.
- **`row`** — flex row. Options: `gap`, `direction` (`row`, `row-reverse`,
  `column`, `column-reverse`, default `row`), `align` (`start`, `center`,
  `end`, `stretch`), `justify` (`start`, `center`, `end`, `between`), `items`.
- **`stack`** — flex column. Options: `gap`, `direction` (`row`, `row-reverse`,
  `column`, `column-reverse`, default `column`), `items`.
- **`card`** — card surface. Options: `title`, `items`.
- **`section`** — titled group; shows a native `<details>` when `title` is set.
  Options: `title`, `collapsed` (requires `title`), `items`.
- **`each`** — repeat `items` for each value in `over`. Options: `over`
  (required), `as` (variable name, default `item`), `empty` (text when the list
  is empty), `items`.
- **`if`** — condition. Options: `when` (required), `items` (then branch),
  `otherwise` (else branch).
- **`component`** — insert a named piece from `components`. Options: `name`
  (required), `vars` (map of variable name to expression, bound in the
  component).

### Content

- **`metrics`** — grid of stat cards. `items` is a list of
  `{ label, value, tone, when, class }`. `value` is required. `tone` adds a
  class such as `bad` (for example `tone: "{{ failed > 0 ? 'bad' : '' }}"`).
- **`table`** — data table with optional filters, sorting and paging.
  - `rows` (required): expression returning a list
  - `row_as`: cell variable name (default `row`)
  - `columns` (required): list of `{ header, cell, when, class, title }`
  - `filters`: list of `{ field, label, options }`; choices come from the
    distinct values of `field` unless `options` is given
  - `sort`: `"field asc"`, `"field desc"` or `{ field, dir }`
  - `page_size`: rows per page (default 25, `0` disables paging)
  - `empty`: text when there are no rows
  - A `cell` is a template string or any element (or list of elements) rendered
    with the row variable bound.
- **`text`** — text from `value`. Options: `tag` (`span`, `div`, `p`, `code`,
  `pre`, `strong`, `em`, `b`, `i`, `h2`, `h3`, `small`), `class`.
- **`pill`** — status pill. Options: `value` (required), `label`, `class`.
  Known statuses (`success`, `failed`, `running`, `incomplete`, `unknown`) get
  a label and `status-*` class automatically.
- **`button`** — opens a log (`action: log` with `slug` and `index`) or links
  to a URL (`href`). Option: `label` (required).
- **`expand`** — expandable table cell. Options: `summary` (required),
  `value` (full text, defaults to `summary`).

## Expressions

Any string value can contain `{{ expression }}`. A single expression returns
the raw value (list, object, number); text interpolates as a string.

- Paths: `summary.runs`, `runs.0.model`, `row.usage.tokens_total`
- Operators: `!`, `-`, `+`, `-`, `*`, `/`, `%`, `==`, `!=`, `<`, `>`, `<=`,
  `>=`, `&&`, `||`, `?:` (ternary), `(...)`
- Filters after `|`: `{{ runs | where('status', 'failed') | count }}`

Available filters:

| Filter | Result |
|---|---|
| `default(value)` | Fallback for null, undefined or empty string |
| `time` | Formatted local date and time |
| `clock` | Formatted time only |
| `duration` | Seconds as `1m 5s` |
| `compact` | Number as `1.2k`, `3.40M` |
| `relative` | Time until a timestamp, e.g. `in 2h 5m` |
| `status` | Status label |
| `statusClass` | `status-<value>` |
| `yesno` | `Yes` or `No` |
| `lower`, `upper`, `trim`, `string`, `json` | Text helpers |
| `join(sep)` | Join a list |
| `count` | List, string or object length |
| `sum(field?)` | Sum numbers or a field on each item |
| `where(field, value?)` | Filter a list by field equality or truthiness |
| `sort(field?, dir?)` | Copy of list sorted by field |
| `limit(n)` | First `n` items |
| `pluck(field)` | Field values from a list |
| `uniq` | Unique items |
| `recent(field, hours)` | Items whose date field is within the last hours |
| `first`, `last`, `at(i)` | Item access |
| `entries`, `keys` | Object conversion for loops |

## Page behavior

- The page renders fully on the server. Top-level elements refresh with HTMX
  every `server.refresh` interval; section bodies refresh without losing their
  open state.
- Tables send HTMX GET requests to `/element/<id>` for filters and paging.
  Top-level elements refresh through `/partial/<id>`.
- Log buttons load `/log/:slug/:index` into a native dialog.
- HTMX is bundled with the package. No CDN is used.
- The JSON routes `/api/status` and `/api/log/:slug/:index` return the same data
  shape as the earlier Python dashboard.

## Data sources

- **Logs**: each `logs_dir/<job>.log` file holds one or more runs. A run starts
  with `[YYYY-MM-DDTHH:MM:SSZ] starting automation <job> in <cwd>`. Lines with
  model attempts, sessions, usage limits, `DONE`, `FAILED` and error hints fill
  the run status.
- **Crontab**: when `crontab: true`, `crontab -l` is read. A line counts as a
  job when its command matches one of `runner_names` followed by a job name.
- **Prompts**: `<prompts_dir>/<job>.txt` marks `has_prompt`.
- **Active runs**: `/proc/*/cmdline` is checked for a matching job name and
  runner name.
- **Usage**: when `usage_db` is set, session token and cost data is read
  read-only from the table `usage_table`. It expects the columns `id`, `model`,
  `tokens_input`, `tokens_output`, `tokens_reasoning`, `tokens_cache_read`,
  `tokens_cache_write`, `cost`, and `time_updated`. Missing files or tables are
  ignored.

## Using existing logs

Example sources for the earlier freebuff layout:

```yaml
sources:
  logs_dir: ~/.local/share/freebuff-automations/logs
  prompts_dir: ~/.local/share/freebuff-automations/prompts
  crontab: true
  runner_names: [opencode-automation-runner, freebuff-automation-runner]
  usage_db: ~/.local/share/opencode/opencode.db
  usage_table: session_v2
```

## Development

```sh
npm install
npm run build
npm test
node dist/cli.js examples/lecron.yaml
```
