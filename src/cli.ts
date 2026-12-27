#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  ConfigError,
  INIT_TEMPLATE,
  loadConfigFile,
  resolveConfigPath,
} from "./config.js";
import { createLecronServer } from "./server.js";

interface CliArgs {
  configPath?: string;
  host?: string;
  port?: number;
  check: boolean;
  init: boolean;
  help: boolean;
  version: boolean;
}

class CliError extends Error {}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    check: false,
    init: false,
    help: false,
    version: false,
  };
  const takeValue = (index: number, flag: string): [string, number] => {
    const value = argv[index + 1];
    if (value === undefined || value === "") throw new CliError(`Missing value for ${flag}`);
    return [value, index + 1];
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--check") {
      args.check = true;
    } else if (arg === "--init") {
      args.init = true;
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else if (arg === "--version" || arg === "-v") {
      args.version = true;
    } else if (arg === "--host") {
      const [value, next] = takeValue(i, "--host");
      args.host = value;
      i = next;
    } else if (arg.startsWith("--host=")) {
      args.host = arg.slice("--host=".length);
      if (!args.host) throw new CliError("Missing value for --host");
    } else if (arg === "--port") {
      const [value, next] = takeValue(i, "--port");
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CliError(`Invalid port: ${value}`);
      }
      args.port = port;
      i = next;
    } else if (arg.startsWith("--port=")) {
      const value = arg.slice("--port=".length);
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new CliError(`Invalid port: ${value}`);
      }
      args.port = port;
    } else if (arg.startsWith("-")) {
      throw new CliError(`Unknown option: ${arg}`);
    } else if (args.configPath === undefined) {
      args.configPath = arg;
    } else {
      throw new CliError(`Unexpected extra argument: ${arg}`);
    }
  }
  return args;
}

function usage(): string {
  return `lecron-james - config-driven cron run dashboard

Usage:
  lecron-james [config.yaml] [options]

Options:
  --init          Write an example lecron.yaml and exit
  --check         Validate the config file and exit
  --host <host>   Override server.host from the config
  --port <port>   Override server.port from the config
  -h, --help      Show this help
  -v, --version   Show the version

Without a config path, lecron-james reads ./lecron.yaml, ./lecron.yml, or
~/.config/lecron/config.yaml.`;
}

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const data = JSON.parse(raw) as { version?: string };
    return data.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

function run(): void {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(usage());
    return;
  }
  if (args.version) {
    console.log(readVersion());
    return;
  }
  if (args.init) {
    if (args.check) throw new CliError("Use --init or --check, not both");
    const target = resolve(args.configPath ?? "lecron.yaml");
    if (existsSync(target)) throw new CliError(`${target} already exists`);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, INIT_TEMPLATE, "utf8");
    console.log(`Wrote ${target}`);
    return;
  }

  const configPath = resolveConfigPath(args.configPath);
  const config = loadConfigFile(configPath);
  if (args.host) config.server.host = args.host;
  if (args.port) config.server.port = args.port;

  if (args.check) {
    console.log(`Config OK: ${configPath} (${config.layout.length} top-level elements)`);
    return;
  }

  const server = createLecronServer(config);
  server.on("error", (error) => {
    console.error(`lecron-james: ${error.message}`);
    process.exit(1);
  });
  server.listen(config.server.port, config.server.host, () => {
    console.log(`lecron-james listening on http://${config.server.host}:${config.server.port}`);
    console.log(`config: ${configPath}`);
  });

  const stop = () => {
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 1000).unref();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}

try {
  run();
} catch (error) {
  if (error instanceof ConfigError || error instanceof CliError) {
    console.error(`lecron-james: ${error.message}`);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
}
