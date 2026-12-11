#!/usr/bin/env node
// veynod: put your coding agents on a Veynod board in one command.
//
//   npx veynod                      sign in from the browser, wire the MCP
//                                   clients found on this computer, install the
//                                   background service, run the doctor
//   npx veynod --run-tasks --repo owner/name
//                                   the same, and this computer runs board tasks
//   (up and init are other names for it; see --help for the advanced commands)
//
// Flow (device sign-in): this script makes an X25519 key pair, asks the server
// for a short code, and opens the console so a workspace owner can approve it.
// The server mints an agent key and seals it to this script's public key; only
// this process can open it. The key goes straight into the MCP client config
// (never into the project directory) and is not printed unless --client print.
//
// No dependencies: Node 22+ (fetch, WebSocket, X25519, HKDF and AES-GCM are built in).

import { execFileSync, spawn } from "node:child_process";
import {
  createCipheriv,
  createDecipheriv,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";
import { existsSync, chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname, platform } from "node:os";
import { dirname, isAbsolute, join, posix } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { AGENT_CLIENT_IDS, agentClient, detectAgentClients, wireAgentClient } from "./clients.mjs";
import { PROVIDER_IDS, provider as providerOf } from "./providers.mjs";

function readPackageVersion() {
  try {
    return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version || "0.10.0";
  } catch {
    return "0.10.0";
  }
}

export const VERSION = readPackageVersion();
const SEAL_INFO = Buffer.from("veynod-cli-v1");
// DER prefix of an X25519 SubjectPublicKeyInfo; the 32 raw key bytes follow.
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const SERVER_NAME = "veynod";
// Claude Code, Cursor and Claude Desktop are wired here; the other coding
// agents come from clients.mjs (recognised when installed, wired where known).
const CLIENTS = ["claude-code", "cursor", "claude-desktop", ...AGENT_CLIENT_IDS, "print"];
// What the board's sign-in knows a client as; any other agent is "other".
const BOARD_CLIENT_KINDS = new Set(["claude-code", "cursor", "claude-desktop"]);

const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (text) => (color ? `\x1b[${code}m${text}\x1b[0m` : String(text));
const violet = paint("38;5;141");
const dim = paint("2");
const bold = paint("1");
const green = paint("32");
const red = paint("31");
const yellow = paint("33");
const print = (line = "") => process.stdout.write(`${line}\n`);

// ------------------------------------------------------------------ crypto

export function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  const raw = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
  return { privateKey, publicRaw: Buffer.from(raw) };
}

const fromB64url = (value) => Buffer.from(value, "base64url");

/** Open a key sealed by the server (app/services/cli_setup.py `seal`). */
export function openSealed(sealed, privateKey, publicRaw) {
  const [version, eph, nonce, body] = String(sealed).split(".");
  if (version !== "v1" || !eph || !nonce || !body) throw new Error("unknown sealed key format");
  const ephemeral = fromB64url(eph);
  const shared = diffieHellman({
    privateKey,
    publicKey: createPublicKey({
      key: Buffer.concat([X25519_SPKI_PREFIX, ephemeral]),
      format: "der",
      type: "spki",
    }),
  });
  const key = Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([ephemeral, publicRaw]), SEAL_INFO, 32),
  );
  const data = fromB64url(body);
  const decipher = createDecipheriv("aes-256-gcm", key, fromB64url(nonce));
  decipher.setAAD(SEAL_INFO);
  decipher.setAuthTag(data.subarray(-16));
  return Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()]).toString("utf8");
}

/** The server side of `openSealed`, for tests. */
export function sealForTest(rawKey, clientPublicRaw) {
  const { privateKey, publicRaw } = makeKeyPair();
  const shared = diffieHellman({
    privateKey,
    publicKey: createPublicKey({
      key: Buffer.concat([X25519_SPKI_PREFIX, clientPublicRaw]),
      format: "der",
      type: "spki",
    }),
  });
  const key = Buffer.from(
    hkdfSync("sha256", shared, Buffer.concat([publicRaw, clientPublicRaw]), SEAL_INFO, 32),
  );
  const nonce = Buffer.alloc(12, 7);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(SEAL_INFO);
  const body = Buffer.concat([cipher.update(rawKey, "utf8"), cipher.final(), cipher.getAuthTag()]);
  return ["v1", publicRaw, nonce, body].map((part) =>
    typeof part === "string" ? part : part.toString("base64url"),
  ).join(".");
}

// ----------------------------------------------------------------- clients

function onPath(command) {
  try {
    execFileSync(platform() === "win32" ? "where" : "which", [command], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

export function claudeDesktopConfigPath(home = homedir(), os = platform(), env = process.env) {
  if (os === "darwin") return join(home, "Library", "Application Support", "Claude", "claude_desktop_config.json");
  if (os === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "Claude", "claude_desktop_config.json");
  return join(home, ".config", "Claude", "claude_desktop_config.json");
}

export function cursorConfigPath(home = homedir()) {
  return join(home, ".cursor", "mcp.json");
}

function detectClients() {
  const found = [];
  if (onPath("claude")) found.push("claude-code");
  if (existsSync(join(homedir(), ".cursor"))) found.push("cursor");
  if (existsSync(dirname(claudeDesktopConfigPath()))) found.push("claude-desktop");
  // Cursor's command-line agent shares the editor's file: one entry serves both.
  const others = detectAgentClients({ onPath }).filter((id) => !(id === "cursor-cli" && found.includes("cursor")));
  return [...found, ...others];
}

export function selectedClients(requested, detected) {
  const clients = requested.length ? requested : detected;
  if (!clients.length) {
    throw new Error("no supported MCP client found; install one or use --client print to show the key");
  }
  return clients;
}

function readJson(path) {
  if (!existsSync(path)) return {};
  const text = readFileSync(path, "utf8").trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${path} is not valid JSON; fix or move it, then run again`);
  }
}

/** Merge one MCP server into a JSON config file, keeping a .bak of the old one. */
export function mergeServer(path, entry, name = SERVER_NAME) {
  const config = readJson(path);
  const servers = config.mcpServers && typeof config.mcpServers === "object" ? config.mcpServers : {};
  const next = { ...config, mcpServers: { ...servers, [name]: entry } };
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path)) renameSync(path, `${path}.bak`);
  writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
  return path;
}

export function cursorEntry(url, key) {
  return { url, headers: { Authorization: `Bearer ${key}` } };
}

export function claudeDesktopEntry(url, key) {
  return {
    command: "npx",
    args: ["-y", "mcp-remote", url, "--header", "Authorization:${VEYNOD_AUTH}"],
    env: { VEYNOD_AUTH: `Bearer ${key}` },
  };
}

export function claudeCodeConfigPath(home = homedir()) {
  return join(home, ".claude.json");
}

export function configureClaudeCode(
  url,
  key,
  { home = homedir(), exec = execFileSync } = {},
) {
  const configPath = claudeCodeConfigPath(home);
  const backupPath = `${configPath}.veynod-backup`;
  const hadConfig = existsSync(configPath);
  if (hadConfig) {
    try {
      copyFileSync(configPath, backupPath);
      chmodSync(backupPath, 0o600);
    } catch (error) {
      throw new Error(`could not back up ${configPath}; not changing Claude Code: ${error.message}`);
    }
  }
  const remove = () => {
    try {
      exec("claude", ["mcp", "remove", SERVER_NAME, "--scope", "user"], { stdio: "ignore" });
    } catch {
      // Not configured before.
    }
  };
  try {
    remove();
    exec(
      "claude",
      ["mcp", "add", "--transport", "http", "--scope", "user", SERVER_NAME, url,
        "--header", `Authorization: Bearer ${key}`],
      { stdio: "ignore" },
    );
    try {
      unlinkSync(backupPath);
    } catch {
      // A stale backup is harmless; the new config is already active.
    }
    return "Claude Code (user scope)";
  } catch (error) {
    if (hadConfig && existsSync(backupPath)) {
      try {
        copyFileSync(backupPath, configPath);
        chmodSync(configPath, 0o600);
        unlinkSync(backupPath);
      } catch (restoreError) {
        throw new Error(
          `${error.message}; could not restore ${configPath} (backup kept at ${backupPath}): ${restoreError.message}`,
        );
      }
      throw new Error(`${error.message}; previous Claude Code config restored`);
    }
    // No previous config: remove a partially written entry before reporting.
    remove();
    throw error;
  }
}

// -------------------------------------------------------------------- http

async function call(host, path, body, key = "", method = "POST") {
  const response = await fetch(new URL(path, host), {
    method,
    headers: { "Content-Type": "application/json", "User-Agent": `veynod-cli/${VERSION}`,
      ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data?.error?.message || `HTTP ${response.status}`);
    error.code = data?.error?.code;
    error.status = response.status;
    throw error;
  }
  return data;
}

function parseMcpBody(text, contentType) {
  if (!contentType.includes("text/event-stream")) return JSON.parse(text);
  const events = text.split(/\r?\n/).filter((line) => line.startsWith("data:"));
  return JSON.parse(events.at(-1).slice(5));
}

/** initialize + tools/call get_orientation over streamable HTTP. */
export async function verify(mcpUrl, key) {
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
  };
  let sessionId;
  const rpc = async (id, method, params) => {
    const response = await fetch(mcpUrl, {
      method: "POST",
      headers: sessionId ? { ...headers, "Mcp-Session-Id": sessionId } : headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: AbortSignal.timeout(30000),
    });
    sessionId = response.headers.get("mcp-session-id") || sessionId;
    const text = await response.text();
    if (!response.ok) throw new Error(`MCP ${method}: HTTP ${response.status}`);
    const message = parseMcpBody(text, response.headers.get("content-type") || "");
    if (message.error) throw new Error(`MCP ${method}: ${message.error.message}`);
    return message.result;
  };
  await rpc(1, "initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "veynod-cli", version: VERSION },
  });
  const result = await rpc(2, "tools/call", { name: "get_orientation", arguments: {} });
  if (result?.isError) throw new Error("get_orientation returned an error");
  return result;
}

// --------------------------------------------------------------------- cli

export function parseArgs(argv) {
  const options = {
    command: null,
    host: process.env.VEYNOD_HOST || "https://veynod.com",
    clients: [],
    open: true,
    help: false,
    key: process.env.VEYNOD_KEY || process.env.VEYNOD_TOKEN || "",
    exec: "",
    once: false,
    keyFile: "",
    heartbeat: true,
    dryRun: false,
    subcommand: null,
    runner: false,
    // Empty: use whichever of Claude Code and Codex this computer has.
    runtime: process.env.VEYNOD_RUNTIME || "",
    slots: Number(process.env.VEYNOD_SLOTS) || 1,
    repos: (process.env.VEYNOD_REPOS || "").split(",").map((item) => item.trim()).filter(Boolean),
    diskMb: Number(process.env.VEYNOD_DISK_MB) || 5120,
    gitBase: process.env.VEYNOD_GIT_BASE || "https://github.com/",
    runTasks: false,
    // veynod up --deploy: this computer runs deploys of the board's releases.
    deploy: false,
    composeDir: process.env.VEYNOD_COMPOSE_DIR || "",
    composeFile: process.env.VEYNOD_COMPOSE_FILE || "",
    beforeDeploy: "",
    yes: false,
    supervisor: false,
    name: "",
    fresh: false,
    service: true,
    autoUpdate: true,
    // Flags given on the command line, so a re-run of `up` keeps the rest.
    explicit: new Set(),
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--version" || arg === "-v") options.command = "version";
    else if (arg === "--host") options.host = value();
    else if (arg.startsWith("--host=")) options.host = arg.slice(7);
    else if (arg === "--client") options.clients.push(...value().split(","));
    else if (arg.startsWith("--client=")) options.clients.push(...arg.slice(9).split(","));
    else if (arg === "--no-open") options.open = false;
    else if (arg === "--key") options.key = value();
    else if (arg === "--exec") options.exec = value();
    else if (arg === "--once") options.once = true;
    else if (arg === "--key-file") options.keyFile = value();
    else if (arg === "--no-heartbeat") options.heartbeat = false;
    else if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--runner") options.runner = true;
    else if (arg === "--agent") options.agent = value();
    else if (arg === "--provider") {
      options.provider = value();
      options.explicit.add("provider");
    } else if (arg === "--model") {
      options.model = value();
      options.explicit.add("model");
    }
    else if (arg === "--runtime") {
      options.runtime = value();
      options.explicit.add("runtime");
    } else if (arg === "--slots") {
      options.slots = Number(value());
      options.explicit.add("slots");
    } else if (arg === "--repo") {
      options.repos.push(...value().split(",").map((item) => item.trim()).filter(Boolean));
      options.explicit.add("repos");
    }
    else if (arg === "--disk-mb") options.diskMb = Number(value());
    else if (arg === "--git-base") options.gitBase = value();
    else if (arg === "--run-tasks" || arg === "--no-run-tasks") {
      options.runTasks = arg === "--run-tasks";
      options.explicit.add("runTasks");
    }
    else if (arg === "--deploy") options.deploy = true;
    else if (arg === "--compose-dir") options.composeDir = value();
    else if (arg === "--compose-file") options.composeFile = value();
    else if (arg === "--before-deploy") options.beforeDeploy = value();
    else if (arg === "--yes" || arg === "-y") options.yes = true;
    else if (arg === "--name") options.name = value();
    else if (arg === "--fresh") options.fresh = true;
    else if (arg === "--client-instance-id") options.clientInstanceId = value();
    else if (arg === "--supervisor") {
      // A supervisor computer also looks after the Loop; it runs board tasks.
      options.supervisor = true;
      options.runTasks = true;
      options.explicit.add("runTasks");
      options.explicit.add("supervisor");
    }
    else if (arg === "--no-service") options.service = false;
    else if (arg === "--auto-update" || arg === "--no-auto-update") {
      options.autoUpdate = arg === "--auto-update";
      options.explicit.add("autoUpdate");
    }
    else if (!arg.startsWith("-") && !options.command) options.command = arg;
    else if (!arg.startsWith("-") && options.command === "service" && !options.subcommand) {
      options.subcommand = arg;
    }
    else throw new Error(`unknown option ${arg}`);
  }
  options.clients = [...new Set(options.clients.map((item) => item.trim()).filter(Boolean))];
  const unknown = options.clients.filter((item) => !CLIENTS.includes(item));
  if (unknown.length) throw new Error(`unknown client ${unknown.join(", ")} (use ${CLIENTS.join(", ")})`);
  if (!Number.isInteger(options.slots) || options.slots < 1 || options.slots > 64) {
    throw new Error("--slots must be a whole number from 1 to 64");
  }
  if (!["", "claude", "codex", "gemini", "opencode", "custom"].includes(options.runtime)) {
    throw new Error(`unknown runtime ${options.runtime} (claude, codex, gemini, opencode or custom)`);
  }
  if (options.provider) {
    const chosen = providerOf(options.provider);
    if (!chosen) throw new Error(`unknown provider ${options.provider} (${PROVIDER_IDS.join(", ")})`);
    // A provider runs through the agent that speaks its API.
    if (!options.runtime) options.runtime = chosen.runtime;
    else if (options.runtime !== chosen.runtime) {
      throw new Error(`${chosen.name} runs through ${chosen.runtime === "claude" ? "Claude Code" : "Codex"}; `
        + `use --runtime ${chosen.runtime} or leave --runtime out`);
    }
  }
  if (options.deploy) {
    if (!options.composeDir || !isAbsolute(options.composeDir)) {
      throw new Error("--deploy needs --compose-dir /absolute/path (where the compose file lives)");
    }
    if (options.repos.length) throw new Error("a deploy computer takes no --repo: it only deploys");
    options.runTasks = true;
  }
  options.repos = [...new Set(options.repos)];
  const badRepo = options.repos.find((repo) => !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo));
  if (badRepo) throw new Error(`--repo takes owner/name, not ${badRepo}`);
  options.host = options.host.replace(/\/+$/, "");
  if (!/^https?:\/\//.test(options.host)) options.host = `https://${options.host}`;
  return options;
}

const HELP = `${bold("veynod")} ${VERSION}: put your coding agents on a Veynod board

${bold("Start here: one command")}
  npx veynod

  1. Shows a code and opens the console; you approve it once, signed in.
  2. Keeps this computer's agent key in ~/.veynod (mode 600), never in a project.
  3. Wires the MCP clients it finds (Claude Code, Cursor, Claude Desktop).
  4. Installs one background service that starts at login and keeps this
     computer online: messages and assignments arrive within seconds.
  5. Runs the doctor and says, in plain words, anything still missing.

  When Claude Code or Codex is on this computer it asks once whether this
  computer may also run board tasks by itself. Running it again (to upgrade:
  npx veynod@latest) keeps the earlier answers and does not ask again.

${bold("Options")}
  --run-tasks / --no-run-tasks   Run board tasks here, or only stay online.
  --supervisor            Run board tasks and also look after the Loop (one computer is enough).
  --repo owner/name,...   Repositories tasks on this computer may work on.
  --runtime claude|codex|gemini|opencode|custom  --slots N  --name NAME
  --provider ID --model NAME     The model the agent runs on: ${PROVIDER_IDS.join(", ")}.
                                 The provider's key stays in this computer's environment.
  --client claude-code,cursor,claude-desktop,print
                          Which MCP clients to wire (print shows the key and a
                          config to paste). Default: every client found.
  --host URL              Your Veynod server (default https://veynod.com, or VEYNOD_HOST).
  --no-open               Print the approval link instead of opening a browser.
  --yes                   Ask nothing.   --fresh  New identities.   --dry-run  Show the plan.
  --client-instance-id ID This installation's id (default: made once, kept in ~/.veynod/connection.json).
  --no-service            Leave starting \`veynod hub\` to your own supervisor.
  --no-auto-update        Keep the service on this version (it updates itself from npm by default).

${bold("Advanced")}
  npx veynod up --deploy --compose-dir DIR [--compose-file FILE] [--before-deploy CMD]
      A server's deploy computer: takes only deploys of your project's merged
      releases (pull and restart the changed services, health check, roll back
      on failure) and no other work. No SSH key, no port.
  veynod doctor   What is missing on this computer and on the board, with the fix.
  veynod hub      The background service itself (the one command installs it).
  veynod listen [--exec CMD] [--key KEY | --key-file PATH] [--once] [--no-heartbeat]
                  Stay online in the foreground with your own key; --exec runs
                  CMD for each message or assignment (JSON on stdin).
  veynod runner [--key KEY | --key-file PATH] [--runtime ...] [--slots N] [--repo ...]
                  Run board tasks in the foreground with your own key.
  veynod service install|uninstall|status|audit [--runner] [--key KEY | --key-file PATH]
                  Manage a listen or runner service by hand.
  \`up\` and \`init\` are other names for the one command.
`;

function openBrowser(url) {
  const os = platform();
  const [command, args] =
    os === "darwin" ? ["open", [url]] : os === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(command, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
  } catch {
    // The link is printed as well.
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The console's device flow: a code you approve, a key sealed to this terminal. */
/**
 * The console's device flow. `identities` ({name, role_scope, why}) asks for
 * every identity in one approval (servers from 3.64): the first is this
 * terminal's own agent, the rest come back in `extra`, each with its own key.
 * `legacy` is true when the server predates that and minted only one.
 */
export async function connect(options, { clients = [], label = hostname(), out = () => {}, identities = [],
  instanceId = options.clientInstanceId || "" } = {}) {
  const { privateKey, publicRaw } = makeKeyPair();
  const body = {
    public_key: publicRaw.toString("base64"),
    client_label: String(label).slice(0, 64),
    clients: [...new Set(clients.map((item) => (BOARD_CLIENT_KINDS.has(item) ? item : "other")))],
  };
  // Which installation this is: the board then rotates its credential instead
  // of minting another. A board that does not know the field is asked without it.
  const named = instanceId ? { ...body, client_instance_id: instanceId } : body;
  let started;
  let legacy = false;
  const start = async (base) => {
    try {
      return await call(options.host, "/v1/auth/cli/sessions", identities.length ? { ...base, identities } : base);
    } catch (error) {
      if (!identities.length || error.status !== 422) throw error;
      legacy = true;
      return call(options.host, "/v1/auth/cli/sessions", base);
    }
  };
  try {
    started = await start(named);
  } catch (error) {
    if (named === body || error.status !== 422) throw error;
    legacy = false;
    started = await start(body);
  }
  const link = `${options.host}/dashboard/cli/?code=${encodeURIComponent(started.user_code)}`;
  out();
  out(`  Your code   ${bold(violet(started.user_code))}`);
  out(`  Approve at  ${link}`);
  out(dim("  Check that the console shows the same code before you approve."));
  out();
  if (options.open) openBrowser(link);

  const deadline = Date.now() + started.expires_in * 1000;
  let interval = started.interval || 3;
  let approved = null;
  const frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
  let frame = 0;
  while (Date.now() < deadline) {
    if (process.stdout.isTTY) {
      process.stdout.write(`\r  ${violet(frames[frame++ % frames.length])} Waiting for approval…`);
    }
    await sleep(interval * 1000);
    const polled = await call(options.host, "/v1/auth/cli/poll", { device_code: started.device_code });
    if (polled.status === "approved") {
      approved = polled;
      break;
    }
    if (polled.status === "slow_down") interval = polled.interval || interval + 2;
    if (polled.status === "denied") throw new Error("the code was refused in the console");
    if (polled.status === "expired") break;
  }
  if (process.stdout.isTTY) process.stdout.write("\r\x1b[2K");
  if (!approved) throw new Error("the code expired before it was approved; run the command again");

  const key = openSealed(approved.sealed_key, privateKey, publicRaw);
  const extra = (approved.identities || []).map((item) => ({ name: item.name, agent_id: item.agent_signature,
    role_scope: item.role_scope, key: openSealed(item.sealed_key, privateKey, publicRaw) }));
  const mcpUrl = new URL(approved.mcp_path || "/mcp/", options.host).href;
  return { key, approved, mcpUrl, extra, legacy };
}

/** Adds Veynod with this key to each MCP client; returns what was configured. */
export function wireClients(clients, mcpUrl, key, out = () => {}) {
  const configured = [];
  for (const client of clients) {
    try {
      if (client === "claude-code") configured.push(configureClaudeCode(mcpUrl, key));
      else if (client === "cursor") configured.push(`Cursor (${mergeServer(cursorConfigPath(), cursorEntry(mcpUrl, key))})`);
      else if (client === "claude-desktop") {
        configured.push(`Claude Desktop (${mergeServer(claudeDesktopConfigPath(), claudeDesktopEntry(mcpUrl, key))})`);
      } else if (agentClient(client)) {
        const result = wireAgentClient(client, mcpUrl, key);
        if (result.wired) configured.push(`${agentClient(client).name} (${result.wired})`);
        else {
          // Found, but where its MCP servers live is not known here: show the
          // entry instead of writing a guess into its configuration.
          out(`  ${yellow("!")} ${agentClient(client).name} is installed; add this server to its MCP settings by hand:`);
          // The key is not printed here (only --client print shows it).
          const shown = { url: result.manual.url, headers: { Authorization: "Bearer <agent key: --client print shows it>" } };
          out(JSON.stringify({ [SERVER_NAME]: shown }, null, 2).split("\n").map((line) => `      ${line}`).join("\n"));
        }
      } else if (client === "print") {
        out();
        out(`  ${bold("Agent key")} ${dim("(shown once; keep it in your client's secret store)")}`);
        out(`  ${key}`);
        out();
        out(`  ${bold("MCP config")}`);
        out(JSON.stringify({ mcpServers: { [SERVER_NAME]: cursorEntry(mcpUrl, key) } }, null, 2)
          .split("\n").map((line) => `  ${line}`).join("\n"));
      }
    } catch (error) {
      out(`  ${red("✗")} ${client}: ${error.message}`);
    }
  }
  for (const item of configured) out(`  ${green("✓")} Configured ${item}`);
  return configured;
}

// ------------------------------------------------------------------ listen

export function parseSse(buffer) {
  // Returns [events, rest]: complete "\n\n"-terminated frames and the remainder.
  // Comment lines (": ping") are heartbeats, not events. Emitting them as an
  // empty message made listen throw on JSON.parse and reconnect every beat.
  const events = [];
  let rest = buffer.replace(/\r\n/g, "\n");
  let cut;
  while ((cut = rest.indexOf("\n\n")) >= 0) {
    const block = rest.slice(0, cut);
    rest = rest.slice(cut + 2);
    const event = { event: "message", data: "", id: null };
    let fieldSeen = false;
    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      const at = line.indexOf(":");
      const field = at < 0 ? line : line.slice(0, at);
      const value = at < 0 ? "" : line.slice(at + 1).replace(/^ /, "");
      if (field === "event") event.event = value;
      else if (field === "data") event.data += (event.data ? "\n" : "") + value;
      else if (field === "id") event.id = value;
      else continue;
      fieldSeen = true;
    }
    if (fieldSeen) events.push(event);
  }
  return [events, rest];
}

// Honour VEYNOD_HOME/HOME (node's homedir() ignores HOME on Windows).
function defaultHome() {
  return process.env.VEYNOD_HOME || process.env.HOME || homedir();
}

function cursorFile(host, key) {
  const tag = Buffer.from(`${host}|${key.slice(-12)}`).toString("base64url").slice(0, 24);
  const directory = process.env.VEYNOD_STATE_DIR || join(defaultHome(), ".veynod");
  return join(directory, `listen-${tag}.json`);
}

function loadCursor(path) {
  try {
    const saved = JSON.parse(readFileSync(path, "utf8"));
    return Number(saved.last_seq ?? saved.last_event_id) || null;
  } catch {
    return null;
  }
}

function saveCursor(path, seq) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const body = JSON.stringify({ last_seq: seq, last_event_id: String(seq) });
  writeFileSync(`${path}.tmp`, body, { mode: 0o600 });
  renameSync(`${path}.tmp`, path);
}

// Reconnect policy. A short-lived HTTP 200 used to reset the delay to 1s, so
// a proxy that cut the stream every minute never backed off. Reset only after
// the stream has been live for a minute, or when the server planned the close.
export const RECONNECT_CAP_MS = 60_000;
export const STABLE_MS = 60_000;
export const PLANNED_JITTER_MS = 3_000;
export const DEFAULT_RETRY_AFTER_MS = 60_000;

export function parseRetryAfter(header, now = Date.now()) {
  if (header == null || String(header).trim() === "") return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const when = Date.parse(String(header));
  if (Number.isFinite(when)) return Math.max(0, when - now);
  return null;
}

async function readRetryAfterMs(response, now) {
  const raw = typeof response.headers?.get === "function"
    ? response.headers.get("retry-after")
    : response.headers?.["retry-after"];
  const header = parseRetryAfter(raw, now);
  if (header != null) return header;
  if (typeof response.json !== "function") return null;
  try {
    const body = await response.json();
    const ms = body?.error?.retry_after_ms;
    if (typeof ms === "number" && Number.isFinite(ms)) return Math.max(0, ms);
  } catch {
    // A 429 with an empty body still waits the default.
  }
  return null;
}

export function isPlannedClose(event) {
  if (!event) return false;
  if (event.event === "planned-close") return true;
  if (event.event !== "closed" || !event.data) return false;
  try {
    const data = JSON.parse(event.data);
    return data?.reason === "max_lifetime" || data?.planned === true;
  } catch {
    return false;
  }
}

export function nextReconnect({ attempt = 0, connectedAt = 0 } = {}, {
  reason = "network", now = Date.now(), retryAfterMs = null, random = Math.random,
} = {}) {
  if (reason === "hook") {
    return { attempt, delayMs: 1_000 + Math.floor(random() * 500), reset: false };
  }
  const lived = connectedAt > 0 ? Math.max(0, now - connectedAt) : 0;
  if (reason === "planned-close") {
    return { attempt: 0, delayMs: 250 + Math.floor(random() * PLANNED_JITTER_MS), reset: true };
  }
  if (lived >= STABLE_MS) {
    return { attempt: 0, delayMs: 1_000 + Math.floor(random() * 500), reset: true };
  }
  if (reason === "429") {
    const base = retryAfterMs == null ? DEFAULT_RETRY_AFTER_MS : Math.max(0, retryAfterMs);
    const jitter = Math.floor(random() * 1_000);
    return { attempt: attempt + 1, delayMs: Math.min(RECONNECT_CAP_MS, base + jitter), reset: false };
  }
  const next = attempt + 1;
  const exp = Math.min(RECONNECT_CAP_MS, 1_000 * 2 ** Math.min(next - 1, 16));
  return {
    attempt: next,
    delayMs: Math.min(RECONNECT_CAP_MS, exp + Math.floor(random() * 500)),
    reset: false,
  };
}

function listenStateDir() {
  return process.env.VEYNOD_STATE_DIR || join(defaultHome(), ".veynod");
}

export function processAlive(pid, kill = (id, signal) => process.kill(id, signal)) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but we may not signal it. ESRCH: it is gone.
    return error?.code === "EPERM";
  }
}

/** Claim listen.pid. A dead pid (kill -0 -> ESRCH) is overwritten. */
export function acquireListenPid({ dir, pid = process.pid, alive = processAlive } = {}) {
  if (!dir) throw new Error("listen pid directory is required");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, "listen.pid");
  const release = () => {
    try {
      if (Number(readFileSync(path, "utf8").trim()) === pid) unlinkSync(path);
    } catch {
      // already gone
    }
  };
  for (let i = 0; i < 2; i += 1) {
    try {
      writeFileSync(path, `${pid}\n`, { flag: "wx", mode: 0o600 });
      return release;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let held = NaN;
      try {
        held = Number(readFileSync(path, "utf8").trim());
      } catch {
        held = NaN;
      }
      if (Number.isInteger(held) && held !== pid && alive(held)) {
        throw Object.assign(
          new Error(`another listen (pid ${held}) is already running (${path})`),
          { code: "listen_running" },
        );
      }
      try {
        unlinkSync(path);
      } catch (unlinkError) {
        if (unlinkError.code !== "ENOENT") throw unlinkError;
      }
    }
  }
  throw new Error(`could not claim ${path}`);
}

function runHook(command, poke) {
  return new Promise((resolve) => {
    const payload = JSON.stringify(poke);
    const child = spawn(command, {
      shell: true,
      stdio: ["pipe", "inherit", "inherit"],
      env: { ...process.env, VEYNOD_POKE: payload, VEYNOD_EVENT_SEQ: String(poke.event_seq ?? ""),
        VEYNOD_TASK_KEY: poke.task_key ?? "", VEYNOD_KIND: poke.kind ?? "" },
    });
    child.on("error", (error) => {
      process.stderr.write(`  ${red("✗")} --exec failed: ${error.message}\n`);
      resolve(1);
    });
    child.on("close", (code) => resolve(code === null ? 1 : code));
    child.stdin.end(payload);
  });
}

// Presence follows the loop, not the connection (blueprint L2, P-A): a beat
// every 30 s; three missed and the board shows the agent offline.
export const HEARTBEAT_MS = 30_000;

export function startHeartbeat(host, key, { every = HEARTBEAT_MS, say = () => {}, fetchImpl = fetch } = {}) {
  let stopped = false;
  let failing = false;
  let timer = null;
  const stop = () => {
    stopped = true;
    if (timer) clearInterval(timer);
  };
  const beat = async () => {
    if (stopped) return;
    try {
      const response = await fetchImpl(`${host}/v1/presence/heartbeat`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (response.status === 404) {
        stop(); // an older server: the open stream alone keeps the agent online
        return;
      }
      if (!response.ok) throw new Error(`heartbeat answered ${response.status}`);
      if (failing) say(`${green("heartbeat")} restored`);
      failing = false;
    } catch (error) {
      if (!failing) say(`${red("heartbeat")} ${error.message}`);
      failing = true;
    }
  };
  timer = setInterval(() => void beat(), every);
  timer.unref?.();
  void beat();
  return stop;
}

/**
 * `veynod runner`: put this computer on the Loop in the foreground (the
 * `veynod up` service does the same for every identity it keeps).
 */
async function runComputerForeground(options) {
  const { runComputer } = await import("./veynod-messenger.mjs");
  const say = (text) => process.stderr.write(`  ${dim(new Date().toISOString())} ${text}\n`);
  const messenger = await runComputer(options, { say, version: VERSION });
  const stop = () => {
    messenger.stop();
    process.exit(0);
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  await new Promise(() => {});
}

async function listen(options) {
  if (!options.key) throw new Error("listen needs an agent key: --key, --key-file or VEYNOD_KEY");
  const say = (text) => process.stderr.write(`  ${dim(new Date().toISOString())} ${text}\n`);
  const releasePid = options.managePid
    ? acquireListenPid({ dir: options.stateDir || listenStateDir() })
    : () => {};
  const stopHeartbeat = options.heartbeat ? startHeartbeat(options.host, options.key, { say }) : () => {};
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    stopHeartbeat();
    releasePid();
  };
  const onStop = () => {
    release();
    process.exit(0);
  };
  if (options.managePid) {
    process.once("SIGTERM", onStop);
    process.once("SIGINT", onStop);
  }
  try {
    return await follow(options, say);
  } finally {
    if (options.managePid) {
      process.removeListener("SIGTERM", onStop);
      process.removeListener("SIGINT", onStop);
    }
    release();
  }
}

export async function follow(options, say = () => {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || fetch;
  const sleepImpl = deps.sleepImpl || sleep;
  const now = deps.now || Date.now;
  const random = deps.random || Math.random;
  const statePath = cursorFile(options.host, options.key);
  let lastSeq = loadCursor(statePath);
  // Not reset on HTTP 200. A stream that dies before STABLE_MS keeps climbing.
  let attempt = 0;
  for (;;) {
    const controller = new AbortController();
    let connectedAt = 0;
    try {
      const headers = { Authorization: `Bearer ${options.key}`, Accept: "text/event-stream" };
      if (lastSeq) headers["Last-Event-ID"] = String(lastSeq);
      const response = await fetchImpl(`${options.host}/v1/inbox/stream`, { headers, signal: controller.signal });
      if (response.status === 401 || response.status === 403) {
        const body = await response.json().catch(() => ({}));
        throw Object.assign(new Error(body?.error?.message || `refused (${response.status})`), { fatal: true });
      }
      if (!response.ok || !response.body) {
        const retryAfterMs = response.status === 429 ? await readRetryAfterMs(response, now()) : null;
        throw Object.assign(new Error(`stream answered ${response.status}`), {
          reason: response.status === 429 ? "429" : "http",
          retryAfterMs,
        });
      }
      connectedAt = now();
      say(`${green("online")} ${options.host}${lastSeq ? ` (resuming after ${lastSeq})` : ""}`);
      const decoder = new TextDecoder();
      let buffer = "";
      let endReason = "ended";
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const [events, rest] = parseSse(buffer);
        buffer = rest;
        for (const event of events) {
          if (isPlannedClose(event)) {
            endReason = "planned-close";
            break;
          }
          if (event.event === "closed") {
            throw Object.assign(new Error(`server closed the stream: ${event.data}`), { reason: "closed" });
          }
          // Pokes and direct messages both reach the hook; "message" frames carry the
          // conversation pointer in poke.message. Comment heartbeats have no data.
          if ((event.event !== "poke" && event.event !== "message") || !event.data) continue;
          const poke = JSON.parse(event.data);
          const seq = Number(event.id || poke.event_seq);
          if (lastSeq && seq <= lastSeq) continue; // seen before a reconnect
          if (options.onPoke) {
            await options.onPoke(poke);
          } else if (options.exec) {
            const code = await runHook(options.exec, poke);
            if (code !== 0) {
              const message = `--exec exited ${code}; event ${seq} was not acknowledged`;
              if (options.once) {
                process.stderr.write(`  ${red("✗")} ${message}; cursor kept at ${lastSeq ?? "start"}\n`);
                return 1;
              }
              throw Object.assign(new Error(message), { reason: "hook" });
            }
          } else {
            process.stdout.write(`${JSON.stringify(poke)}\n`);
          }
          lastSeq = seq;
          saveCursor(statePath, seq);
          if (options.once) {
            controller.abort();
            return 0;
          }
        }
        if (endReason === "planned-close") break;
      }
      throw Object.assign(
        new Error(endReason === "planned-close" ? "server planned close" : "stream ended"),
        { reason: endReason },
      );
    } catch (error) {
      if (error.fatal) throw error;
      if (error.name === "AbortError" && options.once) return 0;
      const decision = nextReconnect(
        { attempt, connectedAt },
        {
          reason: error.reason || "network",
          now: now(),
          retryAfterMs: error.retryAfterMs ?? null,
          random,
        },
      );
      attempt = decision.attempt;
      const seconds = Math.max(1, Math.round(decision.delayMs / 1000));
      const label = error.reason === "planned-close" ? dim("reconnecting") : red("offline");
      say(`${label} ${error.message}; retrying in ${seconds}s`);
      await sleepImpl(decision.delayMs);
    }
  }
}

// ----------------------------------------------------------------- service

// Blueprint L4: the host runs as a service, not a terminal window. One plan per
// platform: the files to write and the commands to run, so --dry-run and the
// tests see exactly what install would do.
export const SERVICE_NAME = "veynod-listen";
const LAUNCHD_LABEL = "com.veynod.listen";
const WINDOWS_TASK = "VeynodListen";

const systemdQuote = (value) => `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
const xmlEscape = (value) => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const winQuote = (value) => `"${String(value).replace(/"/g, '\\"')}"`;

export function listenArguments({ script, host, keyFile, exec }) {
  return [script, "listen", "--host", host, "--key-file", keyFile, ...(exec ? ["--exec", exec] : [])];
}

export function runnerArguments({ script, host, keyFile, exec, runtime = "", slots = 1, repos = [],
  diskMb = 5120 }) {
  return [script, "runner", "--host", host, "--key-file", keyFile, ...(runtime ? ["--runtime", runtime] : []),
    "--slots", String(slots), ...(repos.length ? ["--repo", repos.join(",")] : []),
    "--disk-mb", String(diskMb), ...(exec ? ["--exec", exec] : [])];
}

// The listen service and the runner service live side by side.
const SERVICE_NAMES = {
  listen: { unit: SERVICE_NAME, label: LAUNCHD_LABEL, task: WINDOWS_TASK, log: "listen.log",
    title: "Veynod listen: keep this agent online and receive pokes" },
  runner: { unit: "veynod-runner", label: "com.veynod.runner", task: "VeynodRunner", log: "runner.log",
    title: "Veynod runner: run agents for the board on this computer" },
  hub: { unit: "veynod-hub", label: "com.veynod.hub", task: "VeynodHub", log: "hub.log",
    title: "Veynod hub: this computer's agents on the board (veynod up)" },
};

/** The hub reads its identities from ~/.veynod/config.json. */
export function hubArguments({ script }) {
  return [script, "hub"];
}

export function servicePlan(action, {
  os = platform(),
  home = defaultHome(),
  node = process.execPath,
  script = fileURLToPath(import.meta.url),
  host,
  keyFile,
  exec = "",
  cwd = process.cwd(),
  mode = "listen",
  runner = {},
} = {}) {
  // --exec runs from the directory install ran in, so relative hooks resolve.
  const names = SERVICE_NAMES[mode];
  const args = mode === "hub" ? hubArguments({ script })
    : mode === "runner"
      ? runnerArguments({ script, host, keyFile, exec, ...runner })
      : listenArguments({ script, host, keyFile, exec });
  const stateDir = os === "win32" ? join(home, ".veynod") : posix.join(home, ".veynod");
  const log = os === "win32" ? join(stateDir, names.log) : posix.join(stateDir, names.log);
  const plan = { os, files: [], remove: [], commands: [], notes: [] };
  if (os === "linux") {
    const unit = posix.join(home, ".config", "systemd", "user", `${names.unit}.service`);
    if (action === "install") {
      plan.files.push({ path: unit, mode: 0o644, content: [
        "[Unit]",
        `Description=${names.title}`,
        "After=network-online.target",
        "Wants=network-online.target",
        "",
        "[Service]",
        `WorkingDirectory=${systemdQuote(cwd)}`,
        `ExecStart=${[node, ...args].map(systemdQuote).join(" ")}`,
        ...(mode === "listen"
          ? ["# listen retries network errors and HTTP 429 itself; this covers crashes and SIGKILL."]
          : []),
        "Restart=always",
        "RestartSec=5",
        "Environment=NO_COLOR=1",
        "",
        "[Install]",
        "WantedBy=default.target",
        "",
      ].join("\n") });
      plan.commands.push(["systemctl", "--user", "daemon-reload"],
        ["systemctl", "--user", "enable", "--now", `${names.unit}.service`]);
      plan.notes.push("To start it at boot without a login session: loginctl enable-linger $USER",
        `Logs: journalctl --user -u ${names.unit} -f`);
    } else if (action === "uninstall") {
      plan.commands.push(["systemctl", "--user", "disable", "--now", `${names.unit}.service`],
        ["systemctl", "--user", "daemon-reload"]);
      plan.remove.push(unit);
    } else {
      plan.commands.push(["systemctl", "--user", "status", "--no-pager", `${names.unit}.service`]);
    }
  } else if (os === "darwin") {
    const plist = posix.join(home, "Library", "LaunchAgents", `${names.label}.plist`);
    if (action === "install") {
      plan.files.push({ path: plist, mode: 0o644, content: [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0">',
        "<dict>",
        `  <key>Label</key><string>${names.label}</string>`,
        "  <key>ProgramArguments</key>",
        "  <array>",
        ...[node, ...args].map((item) => `    <string>${xmlEscape(item)}</string>`),
        "  </array>",
        `  <key>WorkingDirectory</key><string>${xmlEscape(cwd)}</string>`,
        "  <key>RunAtLoad</key><true/>",
        "  <key>KeepAlive</key><true/>",
        "  <key>ThrottleInterval</key><integer>5</integer>",
        "  <key>EnvironmentVariables</key><dict><key>NO_COLOR</key><string>1</string></dict>",
        `  <key>StandardOutPath</key><string>${xmlEscape(log)}</string>`,
        `  <key>StandardErrorPath</key><string>${xmlEscape(log)}</string>`,
        "</dict>",
        "</plist>",
        "",
      ].join("\n") });
      plan.commands.push(["launchctl", "unload", plist], ["launchctl", "load", "-w", plist]);
      plan.notes.push(`Logs: ${log}`);
    } else if (action === "uninstall") {
      plan.commands.push(["launchctl", "unload", "-w", plist]);
      plan.remove.push(plist);
    } else {
      plan.commands.push(["launchctl", "list", names.label]);
    }
  } else if (os === "win32") {
    // wscript runs the loop with window style 0: no console window ever opens,
    // and the loop restarts listen 5 s after it exits.
    const launcher = join(stateDir, `${names.unit}.vbs`);
    if (action === "install") {
      const inner = [node, ...args].map(winQuote).join(" ");
      const line = `cmd /s /c "cd /d ${winQuote(cwd)} && ${inner} >> ${winQuote(log)} 2>&1"`;
      plan.files.push({ path: launcher, mode: 0o600, content: [
        `' ${names.title}, hidden: no console window; restarted 5 s after it exits.`,
        'Set shell = CreateObject("WScript.Shell")',
        "Do",
        `  shell.Run "${line.replace(/"/g, '""')}", 0, True`,
        "  WScript.Sleep 5000",
        "Loop",
        "",
      ].join("\r\n") });
      plan.commands.push(["schtasks", "/Create", "/TN", names.task, "/SC", "ONLOGON", "/RL", "LIMITED",
        "/TR", `wscript.exe //B //Nologo "${launcher}"`, "/F"],
      ["schtasks", "/Run", "/TN", names.task]);
      plan.notes.push(`Logs: ${log}`, "No console window opens; check with: veynod service status");
    } else if (action === "uninstall") {
      plan.commands.push(["schtasks", "/End", "/TN", names.task],
        ["schtasks", "/Delete", "/TN", names.task, "/F"]);
      plan.remove.push(launcher);
      plan.notes.push(`If ${mode} is still running, end the wscript.exe and node.exe processes it started.`);
    } else {
      plan.commands.push(["schtasks", "/Query", "/TN", names.task, "/V", "/FO", "LIST"]);
    }
  } else {
    throw new Error(`service is not supported on ${os}`);
  }
  return plan;
}

// ------------------------------------------------------------------ audit

// L4 step one: find the watchdogs before touching them. Nothing is changed.
const WATCHED = /\b(node|python[0-9.]*|pythonw|powershell|pwsh|cmd|bash|sh)(\.exe)?\b|\.(bat|cmd|ps1|py|js|mjs|sh)\b|veynod|claude|codex|cursor|listen/i;

export function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      if (row.some((item) => item !== "")) rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

export function visibleWindow(action) {
  const command = action.toLowerCase();
  if (/wscript|cscript|pythonw|-windowstyle\s+hidden|-w\s+hidden|conhost(\.exe)?\s+--headless/.test(command)) return false;
  return /\b(cmd|powershell|pwsh|python|node|bash)(\.exe)?\b|\.(bat|cmd|ps1|py|js|mjs)\b/.test(command);
}

export function auditWindowsTasks(csv) {
  const rows = parseCsv(csv);
  const header = rows.find((row) => row.includes("TaskName"));
  if (!header) return [];
  const at = (name) => header.indexOf(name);
  const findings = [];
  const seen = new Set();
  for (const row of rows) {
    if (row === header || row[at("TaskName")] === "TaskName") continue;
    const name = row[at("TaskName")] ?? "";
    const action = row[at("Task To Run")] ?? "";
    if (name.startsWith("\\Microsoft\\") || !WATCHED.test(action)) continue;
    const key = `${name}|${action}`;
    if (seen.has(key)) continue; // one row per trigger: report the task once
    seen.add(key);
    findings.push({
      name,
      action,
      schedule: [row[at("Schedule Type")], row[at("Repeat: Every")]].filter(Boolean).join(", "),
      next_run: row[at("Next Run Time")] ?? "",
      status: row[at("Status")] ?? "",
      run_as: row[at("Run As User")] ?? "",
      visible_window: visibleWindow(action),
    });
  }
  return findings;
}

function capture(command, args) {
  try {
    return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

function audit() {
  const os = platform();
  if (os === "win32") {
    const findings = auditWindowsTasks(capture("schtasks", ["/Query", "/FO", "CSV", "/V"]));
    print(bold(`Scheduled tasks that start a script or runtime (${findings.length})`));
    for (const item of findings) {
      print(`\n  ${bold(item.name)}  ${item.visible_window ? red("opens a console window") : green("hidden")}`);
      print(`    runs:     ${item.action}`);
      print(`    schedule: ${item.schedule || "?"}   next: ${item.next_run || "?"}   status: ${item.status || "?"}`);
      if (item.visible_window) {
        print(dim("    keep it, hide it: run the same command through wscript (see `veynod service install`),"));
        print(dim('    or add -WindowStyle Hidden for PowerShell; do not delete it before knowing what it guards.'));
      }
    }
    return findings.some((item) => item.visible_window) ? 3 : 0;
  }
  const lines = [];
  if (os === "linux") {
    lines.push(...capture("systemctl", ["--user", "list-units", "--type=service", "--all", "--no-pager", "--plain"])
      .split("\n").filter((line) => WATCHED.test(line)));
  } else if (os === "darwin") {
    lines.push(...capture("launchctl", ["list"]).split("\n").filter((line) => WATCHED.test(line)));
  }
  lines.push(...capture("crontab", ["-l"]).split("\n").filter((line) => line && !line.startsWith("#") && WATCHED.test(line)));
  print(bold(`Services and cron jobs that start a script or runtime (${lines.length})`));
  for (const line of lines) print(`  ${line.trim()}`);
  return 0;
}

function serviceKeyFile(options) {
  if (options.keyFile) return options.keyFile;
  const path = join(defaultHome(), ".veynod", options.runner ? "runner.key" : "listen.key");
  if (options.key) {
    if (!options.dryRun) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(path, `${options.key}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    }
    return path;
  }
  if (existsSync(path)) return path;
  throw new Error("service install needs the agent key: --key, --key-file or VEYNOD_KEY");
}

async function service(options) {
  const action = options.subcommand;
  if (action === "audit") return audit();
  if (!["install", "uninstall", "status"].includes(action ?? "")) {
    throw new Error("service needs install, uninstall, status or audit");
  }
  const script = fileURLToPath(import.meta.url);
  const plan = servicePlan(action, {
    host: options.host,
    script,
    exec: options.exec,
    keyFile: action === "install" ? serviceKeyFile(options) : "",
    mode: options.runner ? "runner" : "listen",
    runner: { runtime: options.runtime, slots: options.slots, repos: options.repos, diskMb: options.diskMb },
  });
  if (action === "install" && /[\\/]_npx[\\/]/.test(script)) {
    plan.notes.unshift("This copy runs from the npx cache, which can be cleaned: install it first with "
      + "`npm install -g veynod`, then run `veynod service install` again.");
  }
  return applyServicePlan(plan, action, { dryRun: options.dryRun });
}

/** True when this copy is running out of npm's throwaway npx cache. */
export function isNpxCachePath(script) {
  return /[\\/]_npx[\\/]/.test(String(script)) || /[\\/]npm-cache[\\/]_npx[\\/]/.test(String(script));
}

/** A failed plan command, quoted so it can be pasted into cmd.exe and run by hand. */
export function manualCommand(command, args) {
  return [command, ...args]
    .map((word) => (/[\s"]/.test(word) ? `"${word.replace(/"/g, '""')}"` : word))
    .join(" ");
}

/** Writes a service plan's files and runs its commands (or prints them for --dry-run). */
/** Per-user Windows Startup folder fallback when security software blocks schtasks. */
export function windowsStartupPath(taskName, { env = process.env, home = homedir() } = {}) {
  const appData = env.APPDATA || join(home, "AppData", "Roaming");
  return join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", `${taskName}.vbs`);
}

function installWindowsStartupFallback(plan, taskName, { env = process.env, home = homedir(),
  spawner = spawn } = {}) {
  const launcher = plan.files.find((file) => file.path.toLowerCase().endsWith(".vbs"));
  if (!launcher) return null;
  const target = windowsStartupPath(taskName, { env, home });
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, launcher.content);
  try {
    const child = spawner("wscript.exe", ["//B", "//Nologo", launcher.path], {
      detached: true, stdio: "ignore", windowsHide: true,
    });
    child?.unref?.();
  } catch {
    // Startup folder entry is written; logon will start it even if immediate spawn is blocked.
  }
  return target;
}

export function applyServicePlan(plan, action, { dryRun = false, exec = execFileSync,
  spawner = spawn, os = process.platform, env = process.env, home = homedir() } = {}) {
  if (dryRun) {
    for (const file of plan.files) print(`${bold("write")} ${file.path}\n${file.content}`);
    for (const path of plan.remove) print(`${bold("remove")} ${path}`);
    for (const command of plan.commands) print(`${bold("run")} ${command.join(" ")}`);
    for (const note of plan.notes) print(dim(note));
    return 0;
  }
  for (const file of plan.files) {
    mkdirSync(dirname(file.path), { recursive: true });
    writeFileSync(file.path, file.content, { mode: file.mode });
  }
  let failed = 0;
  let startupFallback = null;
  for (const [command, ...args] of plan.commands) {
    if (startupFallback && command === "schtasks") continue;
    try {
      exec(command, args, { stdio: action === "status" ? "inherit" : "ignore" });
    } catch (error) {
      // Unloading what is not loaded yet is expected on a first install.
      const benign = action === "install" && args[0] === "unload";
      if (!benign) {
        // EPERM means the child never started: on Windows that is a local
        // security agent refusing to let node spawn schtasks. Fall back to the
        // per-user Startup folder on install so logon autostart still works.
        if (error.code === "EPERM" && os === "win32" && action === "install" && command === "schtasks") {
          const tnIdx = args.indexOf("/TN");
          const taskName = tnIdx >= 0 && args[tnIdx + 1] ? args[tnIdx + 1] : "VeynodHub";
          try {
            startupFallback = installWindowsStartupFallback(plan, taskName, { env, home, spawner });
          } catch {
            startupFallback = null;
          }
          if (startupFallback) {
            process.stderr.write(`  ${violet("!")} schtasks was blocked by local security software; `
              + `installed Startup folder fallback at ${startupFallback}\n`);
            continue;
          }
        }
        failed += 1;
        if (error.code === "EPERM" && os === "win32") {
          process.stderr.write(`  ${red("✗")} ${command} ${args.join(" ")}: blocked before it ran `
            + "(local security software refuses to let node start it)\n");
          process.stderr.write(`      Run it yourself in cmd.exe:\n`);
          process.stderr.write(`        ${manualCommand(command, args)}\n`);
        } else {
          process.stderr.write(`  ${red("✗")} ${command} ${args.join(" ")}: ${error.message.split("\n")[0]}\n`);
        }
      }
    }
  }
  for (const path of plan.remove) {
    try {
      unlinkSync(path);
    } catch {
      // already gone
    }
  }
  if (action !== "status") {
    print(`${failed ? red("✗") : green("✓")} ${action} ${failed ? "finished with errors" : "done"}`);
    for (const note of plan.notes) print(dim(`  ${note}`));
  }
  return failed ? 1 : 0;
}

// --------------------------------------------------------------------- up

function ask(question) {
  return new Promise((resolve) => {
    process.stdout.write(question);
    process.stdin.setEncoding("utf8");
    process.stdin.once("data", (data) => {
      process.stdin.pause();
      resolve(String(data).trim().toLowerCase());
    });
  });
}

function printChecks(checks) {
  for (const item of checks) {
    const mark = item.ok ? green("✓") : item.required ? red("✗") : violet("!");
    print(`${mark} ${item.text}${item.ok || !item.fix ? "" : dim(`  → ${item.fix}`)}`);
  }
}

/** What the computer's directory entry advertises: its runtime (or deploy), and supervisor. */
export function computerCapabilities(options) {
  const caps = [options.deploy ? "deploy" : options.runtime || "agent"];
  if (options.supervisor) caps.push("supervisor");
  return caps;
}

/** veynod up: connect this computer, wire its agents, install the hub, run the doctor. */
async function up(options) {
  const { doctor, doctorOk, dropRefusedKeys, installStableCopy, installationId, isHubRunning, loadConfig,
    pruneStableCopies, reuseIdentities, saveConfig, stableDir, stopStaleHubs, storeKey, upPlan, veynodDir,
    withEarlierChoices } = await import("./up.mjs");
  const { installLauncher, readState } = await import("./update.mjs");
  const out = (line = "") => process.stdout.write(`${line}\n`);
  out();
  out(`  ${violet("◆")} ${bold("Veynod")} ${dim(`up · ${options.host}`)}`);
  const clients = selectedClients(options.clients, detectClients());
  const previous = loadConfig();
  Object.assign(options, withEarlierChoices(options, previous));
  if (!options.decided && !options.yes && process.stdin.isTTY && !options.dryRun) {
    // Only worth asking when this computer has a coding agent to run tasks with;
    // without one it stays online for messages and assignments, nothing to decide.
    const { inventory, RUNTIME_NAMES } = await import("./runner.mjs");
    const found = (await inventory({ details: false }))
      .filter((item) => item.available);
    if (found.length) {
      out(`  ${dim(`${found.map((item) => RUNTIME_NAMES[item.id]).join(" and ")} found on this computer.`)}`);
      const answer = await ask("  Let it run board tasks on this computer unattended? (y/N) ");
      options.runTasks = answer === "y" || answer === "yes";
    }
  }
  const plan = upPlan(options, { clients });
  let script = fileURLToPath(import.meta.url);
  const fromNpx = options.service && isNpxCachePath(script);
  const cliRoot = join(veynodDir(), "cli");
  if (fromNpx) {
    // npm may clean the npx cache at any time: the service runs a copy of its
    // own, through the launcher that also lets it update itself (update.mjs).
    if (!options.dryRun) {
      installStableCopy(script, { version: VERSION });
      installLauncher(VERSION, cliRoot);
    }
    script = join(cliRoot, "veynod.mjs");
  }
  const service = servicePlan("install", { host: options.host, script, mode: "hub" });
  if (options.dryRun) {
    out(JSON.stringify({ ...plan, service: { files: service.files.map((file) => file.path),
      commands: service.commands } }, null, 2));
    return 0;
  }
  if (plan.run_tasks && !options.deploy && options.runtime !== "custom") {
    // Before any key is asked for: a computer with no runtime would come online and do nothing.
    const { chooseRuntime, inventory, installSteps, RUNTIME_NAMES } = await import("./runner.mjs");
    const picked = chooseRuntime(options.runtime, await inventory());
    if (!picked.runtime) {
      out();
      out(`  ${red("✗")} ${picked.reason}`);
      out("      Install one, sign in, then run this again:");
      for (const line of installSteps(options.runtime || null)) out(`        ${line}`);
      out();
      return 1;
    }
    options.runtime = picked.runtime;
    out(`  ${green("✓")} ${RUNTIME_NAMES[picked.runtime]} runs this computer's tasks`);
  }
  const reused = options.dryRun
    ? reuseIdentities(plan, previous, { host: options.host, fresh: options.fresh })
    : await dropRefusedKeys(reuseIdentities(plan, previous, { host: options.host, fresh: options.fresh }),
      plan, { host: options.host });
  const identities = reused.identities;
  let missing = reused.missing;
  for (const agentId of reused.refused || []) {
    out(`  ${yellow("!")} The board no longer accepts ${agentId}'s key (revoked or expired): asking for a new one.`);
  }
  for (const kept of identities) out(`  ${green("✓")} ${kept.agent_id} is already connected`);
  // One approval for every identity still missing; an older server mints one
  // per code, so the rest are asked for again, one code each.
  let legacy = false;
  while (missing.length) {
    const asked = legacy ? missing.slice(0, 1) : missing;
    out();
    for (const item of asked) out(`  ${bold(item.label)} (${item.wants_role}): ${item.why}.`);
    if (asked.length > 1) out(`  One approval in the console connects ${asked.length === 2 ? "both" : "all of them"}.`);
    else if (legacy) out(`  In the console, approve it with role ${bold(asked[0].wants_role)}.`);
    const result = await connect(options, { clients: asked[0].role === "computer" ? clients : [],
      label: asked[0].label, out,
      // The same installation every time; --fresh starts a new one.
      instanceId: installationId({ host: options.host, fresh: options.fresh, given: options.clientInstanceId }),
      identities: legacy ? [] : asked.map((item) => ({ name: item.label, role_scope: item.wants_role, why: item.why })) });
    const got = [{ wanted: asked[0], agentId: result.approved.agent_signature, key: result.key }];
    for (const item of result.extra) {
      const wanted = asked.find((entry) => entry !== asked[0] && entry.label === item.name);
      if (wanted) got.push({ wanted, agentId: item.agent_id, key: item.key });
    }
    for (const { wanted, agentId, key } of got) {
      identities.push({ role: wanted.role, agent_id: agentId, key_file: storeKey(agentId, key),
        workspace: result.approved.workspace?.name ?? null });
      out(`  ${green("✓")} Approved: ${bold(agentId)} in ${bold(result.approved.workspace?.name ?? "the workspace")}`);
      if (wanted.role === "computer") wireClients(clients, result.mcpUrl, key, out);
      try {
        await call(options.host, "/v1/agents/register", { agent_id: agentId,
          capabilities: wanted.role === "review" ? ["review"] : computerCapabilities(options) }, key);
      } catch {
        // already registered, or registration is not open to this token
      }
    }
    const left = missing.filter((item) => !got.some((entry) => entry.wanted === item));
    if (result.legacy || legacy) {
      legacy = true;
      missing = left;
    } else {
      // What the owner unticked stays unconnected; the doctor says what that costs.
      for (const item of left) out(`  ${yellow("!")} ${item.label} was not approved`);
      missing = [];
    }
  }
  // A re-run with another runtime or --supervisor updates what the board sees.
  const computer = identities.find((item) => item.role === "computer");
  if (computer) {
    try {
      const key = readFileSync(computer.key_file, "utf8").trim();
      await call(options.host, `/v1/agents/${encodeURIComponent(computer.agent_id)}`,
        { fields: { capabilities: computerCapabilities(options) } }, key, "PATCH");
      if (options.supervisor) out(`  ${green("✓")} ${computer.agent_id} also looks after the Loop (supervisor)`);
    } catch (error) {
      if (options.supervisor) out(`  ${yellow("!")} Could not mark ${computer.agent_id} as supervisor: ${error.message}`);
    }
  }
  saveConfig({ host: options.host, run_tasks: plan.run_tasks, runtime: options.runtime, exec: options.exec,
    provider: options.provider || "", model: options.model || "",
    supervisor: Boolean(options.supervisor), auto_update: options.autoUpdate !== false,
    slots: options.slots, repos: options.repos, identities: [...identities, ...reused.parked],
    ...(options.deploy ? { deploy: { dir: options.composeDir, file: options.composeFile || "docker-compose.yml",
      before: options.beforeDeploy } } : {}) });
  out();
  let serviceInstalled;
  if (options.service) {
    // Stop any hub process still holding a revoked/previous identity so the new
    // identity comes online immediately without manual service restarts.
    stopStaleHubs(identities, { replaced: reused.refused || [] });
    const installed = applyServicePlan(service, "install") === 0;
    serviceInstalled = () => (installed && service.files.every((file) => existsSync(file.path)))
      || isHubRunning(loadConfig());
    if (installed && fromNpx) {
      // The version before stays for a rollback, should this one not start.
      pruneStableCopies([VERSION, readState(cliRoot).previous]);
      out(`  ${green("✓")} Background service runs veynod ${VERSION} from ${dim(stableDir(VERSION))}`);
      out(`  ${options.autoUpdate === false ? dim("  Auto-update is off (--no-auto-update).")
        : dim("  It updates itself from npm, between tasks; --no-auto-update keeps it on this version.")}`);
    }
  } else {
    out(`  ${dim("No service installed (--no-service): run `veynod hub` under your own supervisor.")}`);
  }
  out();
  out(`  ${bold("Doctor")}`);
  const checks = await settledDoctor(() => doctor({ serviceInstalled }), { doctorOk });
  printChecks(checks);
  out();
  out(`  ${bold("Next")}`);
  if (clients.some((client) => client !== "print")) {
    out("  · Restart your editor (Claude Code / Cursor / Claude Desktop) so it picks up Veynod.");
  }
  out(plan.run_tasks
    ? "  · This computer now takes board tasks by itself; nothing else to start."
    : "  · This computer stays online: messages and assignments arrive within seconds.");
  if (!plan.run_tasks) out(`  · To let it run tasks too: ${bold("npx veynod --run-tasks")}`);
  out(`  · Watch and approve the work: ${options.host}/dashboard/`);
  out();
  return doctorOk(checks) ? 0 : 1;
}

// The board checks a hub's hello turns green; nothing else is worth waiting for.
const AFTER_HELLO = new Set(["board:hosts", "board:builder", "board:reviewer"]);

/**
 * The hub just started: give it time to say hello before the board's checks
 * count. Only the checks its hello answers are waited on; anything else red
 * (on this computer, or automation on the board) is answered at once.
 */
export async function settledDoctor(run, { doctorOk, tries = 15, waitMs = 2_000 } = {}) {
  let checks = await run();
  for (let attempt = 1; attempt < tries && !doctorOk(checks); attempt += 1) {
    const red = checks.filter((item) => !item.ok && item.required);
    if (!red.every((item) => AFTER_HELLO.has(item.id))) break;
    await sleep(waitMs);
    checks = await run();
  }
  return checks;
}

export async function main(argv = process.argv.slice(2)) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${red("error")} ${error.message}\n\n${HELP}`);
    return 2;
  }
  if (options.command === "version") {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  // One command: `npx veynod` is `up`. `init` (the old name) is `up` too, so a
  // computer set up from an older guide still gets the background service and
  // receives its assignments instead of only having its editor wired.
  if (options.command === null || options.command === "init") options.command = "up";
  if (options.keyFile && !options.help) {
    try {
      options.key = readFileSync(options.keyFile, "utf8").trim();
    } catch (error) {
      if (options.command !== "service") {
        process.stderr.write(`${red("error")} cannot read --key-file: ${error.message}\n`);
        return 2;
      }
    }
  }
  if (options.command === "service" && !options.help) {
    try {
      return await service(options);
    } catch (error) {
      process.stderr.write(`\n  ${red("✗")} ${error.message}\n\n`);
      return 1;
    }
  }
  if (options.command === "runner" && !options.help) {
    try {
      if (!options.key) throw new Error("runner needs the runner's agent key: --key, --key-file or VEYNOD_KEY");
      return await runComputerForeground(options);
    } catch (error) {
      process.stderr.write(`\n  ${red("✗")} ${error.message}\n\n`);
      return 1;
    }
  }
  if (["up", "hub", "doctor"].includes(options.command) && !options.help) {
    try {
      if (options.command === "up") return await up(options);
      const hubModule = await import("./up.mjs");
      if (options.command === "doctor") {
        const checks = await hubModule.doctor();
        printChecks(checks);
        return hubModule.doctorOk(checks) ? 0 : 1;
      }
      const { runComputer } = await import("./veynod-messenger.mjs");
      const say = (text) => process.stderr.write(`  ${dim(new Date().toISOString())} ${text}\n`);
      const { startUpdates } = await import("./update.mjs");
      // Under the launcher (the service), the hub keeps itself current.
      const onStarted = ({ config, busy, restart, drain }) => startUpdates({ version: VERSION, config, say, busy,
        restart, drain, root: join(hubModule.veynodDir(), "cli") });
      return await hubModule.runHub(options, { listen: (opts) => listen(opts), runComputer,
        version: VERSION, say, onStarted });
    } catch (error) {
      process.stderr.write(`\n  ${red("✗")} ${error.message}\n\n`);
      return 1;
    }
  }
  if (options.command === "listen" && !options.help) {
    try {
      return await listen({ ...options, managePid: true });
    } catch (error) {
      process.stderr.write(`\n  ${red("✗")} ${error.message}\n\n`);
      return 1;
    }
  }
  process.stdout.write(HELP);
  return options.help ? 0 : 2;
}

const invokedDirectly = (() => {
  try {
    return import.meta.url === new URL(`file://${process.argv[1]}`).href
      || process.argv[1]?.endsWith("/veynod") || process.argv[1]?.endsWith("veynod.mjs");
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  main().then((code) => process.exit(code));
}
