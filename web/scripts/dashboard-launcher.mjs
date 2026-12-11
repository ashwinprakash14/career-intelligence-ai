#!/usr/bin/env node
/**
 * dashboard-launcher.mjs — Single-instance localhost dashboard launcher.
 *
 * - Never rebuilds `web/.next`.
 * - Binds exclusively to 127.0.0.1:3000 via web/server.mjs start.
 * - Uses a directory lock + health probe to prevent duplicate server processes.
 * - With `--open`, waits until 127.0.0.1:3000 responds and opens /discovery
 *   in the system default browser. Without `--open`, starts silently only.
 */

import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { withResourceLock } from "../src/lib/scheduled-jobs-store.mjs";
import { getCareerOpsRoot } from "../../path-resolver.mjs";
import { isMainModule } from "../../lib/is-main-module.mjs";

const SCRIPTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.resolve(SCRIPTS_DIR, "..");
const SERVER_SCRIPT = path.join(WEB_ROOT, "server.mjs");
const BUILD_ID_FILE = path.join(WEB_ROOT, ".next", "BUILD_ID");

export const DASHBOARD_ORIGIN = "http://127.0.0.1:3000";
export const DASHBOARD_DISCOVERY_URL = `${DASHBOARD_ORIGIN}/discovery`;
export const DASHBOARD_HEALTH_URL = `${DASHBOARD_ORIGIN}/api/status`;
const MAX_DASHBOARD_LOG_BYTES = 2 * 1024 * 1024;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function isDashboardUp(url = DASHBOARD_HEALTH_URL, timeoutMs = 1500, fetchFn = globalThis.fetch) {
  try {
    const res = await fetchFn(url, { signal: AbortSignal.timeout(timeoutMs) });
    return Boolean(res && res.status >= 200 && res.status < 500);
  } catch {
    return false;
  }
}

function rotateDashboardLogIfLarge(logPath) {
  try {
    if (!fs.existsSync(logPath)) return;
    const st = fs.statSync(logPath);
    if (st.size > MAX_DASHBOARD_LOG_BYTES) {
      const content = fs.readFileSync(logPath, "utf8");
      const tail = content.slice(-Math.floor(MAX_DASHBOARD_LOG_BYTES / 2));
      const nl = tail.indexOf("\n");
      fs.writeFileSync(logPath, nl >= 0 ? tail.slice(nl + 1) : tail, "utf8");
    }
  } catch {
    // best-effort log trim
  }
}

export function openDefaultBrowser(url = DASHBOARD_DISCOVERY_URL) {
  if (process.platform === "win32") {
    const child = spawn("cmd.exe", ["/c", "start", "", url], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.unref();
    return;
  }
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(opener, [url], { detached: true, stdio: "ignore" });
  child.unref();
}

export async function ensureDashboardRunning(options = {}) {
  const {
    dataRoot = getCareerOpsRoot(),
    openBrowser = false,
    healthUrl = DASHBOARD_HEALTH_URL,
    discoveryUrl = DASHBOARD_DISCOVERY_URL,
    waitTimeoutMs = 20_000,
    fetchFn = globalThis.fetch,
    spawnFn = spawn,
    openFn = openDefaultBrowser,
  } = options;

  if (await isDashboardUp(healthUrl, 1500, fetchFn)) {
    if (openBrowser) openFn(discoveryUrl);
    return { status: "already_running", url: discoveryUrl };
  }

  if (!fs.existsSync(BUILD_ID_FILE)) {
    throw new Error(`Production build missing at ${BUILD_ID_FILE}. Run "cd web && npm run build" once first.`);
  }
  if (!fs.existsSync(SERVER_SCRIPT)) {
    throw new Error(`Dashboard server script missing at ${SERVER_SCRIPT}`);
  }

  const lockResource = path.join(dataRoot, "data", "dashboard-server");
  const result = await withResourceLock(
    lockResource,
    async () => {
      if (await isDashboardUp(healthUrl, 1500, fetchFn)) {
        return { status: "already_running", url: discoveryUrl };
      }

      const logDir = path.join(dataRoot, "data", "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const logPath = path.join(logDir, "dashboard.log");
      rotateDashboardLogIfLarge(logPath);

      const logFd = fs.openSync(logPath, "a");
      let child;
      try {
        fs.writeSync(logFd, `[${new Date().toISOString()}] Starting Career-Ops localhost dashboard on 127.0.0.1:3000\n`);
        child = spawnFn(process.execPath, [SERVER_SCRIPT, "start"], {
          cwd: WEB_ROOT,
          env: {
            ...process.env,
            PORT: "3000",
            HOSTNAME: "127.0.0.1",
          },
          detached: true,
          stdio: ["ignore", logFd, logFd],
          windowsHide: true,
        });
        child.unref();
      } finally {
        fs.closeSync(logFd);
      }

      const deadline = Date.now() + waitTimeoutMs;
      while (Date.now() < deadline) {
        if (await isDashboardUp(healthUrl, 1200, fetchFn)) {
          return { status: "started", pid: child?.pid ?? null, url: discoveryUrl };
        }
        await sleep(300);
      }
      throw new Error(`Dashboard server did not respond at ${healthUrl} within ${waitTimeoutMs}ms. Check ${logPath}.`);
    },
    { timeoutMs: 25_000, staleMs: 30_000 },
  );

  if (openBrowser) openFn(discoveryUrl);
  return result;
}

if (isMainModule(import.meta.url)) {
  const openBrowser = process.argv.includes("--open");
  ensureDashboardRunning({ openBrowser })
    .then((res) => {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    })
    .catch((err) => {
      process.stderr.write(`dashboard-launcher: ${err instanceof Error ? err.message : String(err)}\n`);
      process.exitCode = 1;
    });
}
