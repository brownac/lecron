# lecron-james

[![CI](https://github.com/brownac/lecron/actions/workflows/ci.yml/badge.svg)](https://github.com/brownac/lecron/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/lecron-james)](https://www.npmjs.com/package/lecron-james)

A small cron run dashboard driven by a YAML file. The server is written in
TypeScript and uses HTMX for refresh, table filters, paging and the log viewer.
It ships as an `npx` command.

The page is fully composable: `layout` is a tree of generic elements, and the
data is read with `{{ expressions }}`. Log parsing is configured in YAML too, so
you can display whatever your cron logs contain.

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
subtitle: Cron run history and logs
css: |               # optional extra CSS
  .error-message { color: #a61b1b; }

sources:
  logs_dir: ~/.local/share/lecron/logs
  crontab: true
  cron_match: "(?P<job>[A-Za-z0-9_.-]+)\\s*$"   # optional: capture job name from crontab command
  active_match: ["my-runner"]                     # optional: /proc cmdline match for active jobs

parse:
  run_start: "^\\[(?P<start_time>[^\\]]+)\\]"    # regex that starts a new run; named captures become fields
  timestamp: "^\\[(?P<time>[^\\]]+)\\]"          # regex used to find end_time
  running_status: running
  fallback_status: incomplete
  fields:
    - name: status
      rules:
        - match: "\\bDONE\\b"
          value: success
        - match: "\\bFAILED\\b"
          value: failed
    - name: message
      match: "FAILED(?P<value>.*)"
      trim: ": "

layout:
  - type: metrics
    items:
      - label: Runs
        value: "{{ runs | count }}"
```

Paths support a leading `~` and `$NAME` or `${NAME}` environment variables.
Unknown keys and element types fail validation at startup. Template syntax,
filter names and parse regexes are also checked at startup.

## Data

Expressions can use these fields:

- `jobs`: one per discovered log file / cron job. Each has `job`, `schedule`,
  `command`, `run_count`, `last_run`, `next_run`, `active`.
- `runs`: parsed run records, newest first. Each always has `job`, `run_index`,
  `start_time`, `end_time`, `duration_seconds`, `status`, `lines_count`,
  `log_url`, plus any fields extracted by `parse.fields` / named captures from
  `parse.run_start`.
- `generated_at`: timestamp of the snapshot.

There are no built-in model/token/error fields. Anything you want to show comes
from your `parse` rules and your `layout` expressions. For example:

```yaml
- label: Failed (24h)
  value: "{{ runs | recent('start_time', 24) | where('status', 'failed') | count }}"
```

Loop elements bind a variable (default `item`, table cells bind `row`).
`each` also binds `loop` with `index`, `number`, `first` and `last`.

## Parsing logs

`parse.run_start` is a regex that marks the beginning of a run inside a log file.
When it matches, a new run starts; named captures (for example
`(?P<start_time>...)`) are added to the run record. If no lines match, the whole
file is treated as one run.

`parse.timestamp` finds timestamps in lines (named capture `time`) and is used to
set `end_time` when no explicit `end_time` field was extracted.

`parse.fields` extracts fields from run lines. Each field has a `name` and either
`match` or `rules`:

```yaml
parse:
  fields:
    - name: status
      rules:
        - match: "\\bDONE\\b"
          value: success
        - match: "\\bFAILED\\b"
          value: failed
    - name: duration_ms
      match: "took (?P<value>\\d+)ms"
    - name: errors
      match: "(?P<value>.*ERROR.*)"
      mode: all
      limit: 20
```

Rule options:

| Option | Meaning |
|---|---|
| `match` | Regex to test against each line (required per rule) |
| `value` | Literal value to store when matched (useful for status mapping) |
| `group` | Capture group to extract when `value` is not set (`value` name, then group 1, then whole match) |
| `mode` | `last` (default), `first`, `all`, or `count` |
| `trim` | `true` to trim extracted text |
| `limit` | Max items for `mode: all` |
| `default` | Value when nothing matched |

Status defaults: if no `status` field is extracted, a run is `running` when the
job is active (`running_status`) and `incomplete` otherwise (`fallback_status`).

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
- **`section`** — titled link to a separate page for that section's data.
  Options: `title`, `items`. A section with `id` and `title` links to
  `/section/<id>`; the section page renders its `items`.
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

- Paths: `jobs.0.job`, `runs.0.status`, `row.duration_seconds`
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
  every `server.refresh` interval.
- Sections are links to dedicated pages (`/section/<id>`) that show the
  section's data and refresh on the same interval.
- Tables send HTMX GET requests to `/element/<id>` for filters and paging.
  Top-level elements refresh through `/partial/<id>`.
- Log buttons load `/log/:job/:index` into a native dialog.
- HTMX is bundled with the package. No CDN is used.
- The JSON routes `/api/status` and `/api/log/:job/:index` return the same data
  the dashboard renders.

## Data sources

- **Logs**: each `logs_dir/<job>.log` file is parsed into runs using `parse`.
  The job name comes from the filename.
- **Crontab**: when `crontab: true` and `cron_match` is set, `crontab -l` is
  read. The `job` named capture (or capture group 1) selects the job name for a
  matching command line.
- **Active runs**: when `active_match` is set, `/proc/*/cmdline` is scanned for
  a process whose args contain the job name and one of the `active_match`
  strings.

## Development

```sh
npm install
npm run build
npm test
node dist/cli.js examples/lecron.yaml
```
