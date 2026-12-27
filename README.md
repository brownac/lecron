# lecron

A small cron run dashboard driven by a YAML file. The server is written in
TypeScript, renders HTML with Eta templates, and uses HTMX for refresh, filters
and the log viewer. It ships as an `npx` command.

## Quick start

```sh
npx lecron --init                 # write an example lecron.yaml
npx lecron --check lecron.yaml    # validate the config
npx lecron lecron.yaml            # start the server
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

Without a path argument, `lecron` reads `./lecron.yaml`, `./lecron.yml`, or
`~/.config/lecron/config.yaml`.

Node 22 or newer is required.

## Config reference

```yaml
server:
  host: 127.0.0.1
  port: 8787
  refresh: 15s       # 15s, 1m, 500ms, a number of seconds, or off

title: Cron Dashboard
subtitle: Cron run history, errors and logs

sources:
  logs_dir: ~/.local/share/lecron/logs
  prompts_dir: ~/.local/share/lecron/prompts
  crontab: true
  runner_names: [automation-runner]
  usage_db: null             # optional SQLite file
  usage_table: session_v2

layout:
  - type: summary
  - type: jobs
  - type: models
  - type: errors
  - type: runs
```

Paths support a leading `~` and `$NAME` or `${NAME}` environment variables.
Unknown keys, widget types and column names fail validation at startup.

### Widgets

Every widget accepts these options:

| Option | Default | Meaning |
|---|---|---|
| `id` | type name | Stable HTMX id (letters, digits, `_`, `-`). Must be unique. |
| `title` | depends on type | Heading text |
| `span` | `12` | Grid width from 1 to 12 |
| `collapsed` | `false` | Start inside a closed `<details>` element |

**`summary`** shows metric cards.

- `metrics`: `automations`, `runs`, `failed_24h`, `errors_24h`, `running`,
  `models_used`, `attempts_24h`, `tokens_24h`
- `tone`: map of metric to `bad` or `plain`. A `bad` metric turns red when its
  value is above zero.

**`jobs`** shows one card per cron job.

- `fields`: `schedule`, `next_run`, `last_run`, `model`, `run_count`, `has_prompt`
- `show_log_button`: `true` or `false`

**`models`** shows a table of model usage.

- `columns`: `model`, `status`, `resets`, `attempts`, `attempts_today`,
  `usage_limits`, `failures`, `tokens_input`, `tokens_output`, `tokens_total`,
  `last_used`
- `show_note`: show the limit note above the table

**`errors`** shows recent error lines.

- `limit`: maximum number of error items (default `15`)

**`runs`** shows runs with filters and paging.

- `columns`: `status`, `automation`, `start_time`, `duration`, `model`,
  `tokens`, `details`
- `filters`: `automation`, `status`, or both
- `page_size`: rows per page (default `25`)
- `sort`: `start_time desc` or `start_time asc`

The log button column always appears on the runs table.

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

The JSON routes `/api/status` and `/api/log/:slug/:index` return the same data
shape as the earlier Python dashboard.

## Page behavior

- The page renders fully on the server. Each widget body refreshes with HTMX
  every `server.refresh` interval.
- Runs filters and paging send HTMX GET requests to `/widget/<id>`.
- Log buttons load `/log/:slug/:index` into a native dialog.
- Widgets collapse with native `<details>`, so state survives refreshes.
- HTMX is bundled with the package. No CDN is used.

## Using existing logs

Example config for the earlier freebuff layout:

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
