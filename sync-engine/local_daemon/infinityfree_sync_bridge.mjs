/**
 * Nearby Café Bidirectional Sync Bridge
 * ----------------------------------------------------------------------------
 * Autonomous headless browser daemon synchronizing Local MariaDB <-> Cloud API
 * in both directions using natural keys, outbox/inbox deduplication, and
 * periodic two-way snapshot reconciliation.
 */

import { spawnSync } from "child_process";
import fs from "fs";
import { createRequire } from "module";
import path from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function loadChromium() {
  const candidates = [
    path.resolve(__dirname, "../../rebuild/node_modules/@playwright/test/index.js"),
    path.resolve(__dirname, "../../node_modules/@playwright/test/index.js"),
    path.resolve(__dirname, "../../rebuild/node_modules/playwright/index.mjs"),
    path.resolve(__dirname, "../../node_modules/playwright/index.mjs"),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      const mod = await import(pathToFileURL(candidate).href);
      const pw = mod?.default || mod;
      if (pw?.chromium) {
        return pw.chromium;
      }
    }
  }
  const req = createRequire(import.meta.url);
  for (const pkgName of ["@playwright/test", "playwright", "playwright-core"]) {
    try {
      const pw = req(pkgName);
      if (pw?.chromium) {
        return pw.chromium;
      }
    } catch {}
  }
  throw new Error(
    "Playwright is not installed. Run 'npm --prefix rebuild ci' (or One-Click-Setup) on this device first.",
  );
}

const WORKER_SCRIPT = path.resolve(__dirname, "sync_local_worker.php");
const DEFAULT_PID_FILE = path.resolve(__dirname, "../../rebuild/storage/launcher/sync_bridge.pid");
const DEFAULT_LOG_FILE = path.resolve(__dirname, "../../rebuild/storage/launcher/sync_bridge.log");
const DEFAULT_STATUS_FILE = path.resolve(__dirname, "../../rebuild/storage/launcher/sync_status.json");
const DEFAULT_TRIGGER_FILE = path.resolve(__dirname, "../../rebuild/storage/launcher/sync_now.trigger");
const CLOUD_CONFIG_PATH = process.env.VV_SYNC_CLOUD_CONFIG || path.resolve(__dirname, "../../rebuild/config/cloud.local.json");
const PID_FILE = process.env.VV_SYNC_PID_FILE || DEFAULT_PID_FILE;
const LOG_FILE = process.env.VV_SYNC_LOG_FILE || DEFAULT_LOG_FILE;
const STATUS_FILE = process.env.VV_SYNC_STATUS_FILE || DEFAULT_STATUS_FILE;
const TRIGGER_FILE = process.env.VV_SYNC_TRIGGER_FILE || DEFAULT_TRIGGER_FILE;

function appendLog(line) {
  try {
    fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 1024 * 1024) {
      const backup = `${LOG_FILE}.1`;
      if (fs.existsSync(backup)) fs.unlinkSync(backup);
      fs.renameSync(LOG_FILE, backup);
    }
    fs.appendFileSync(LOG_FILE, line + "\n", "utf8");
  } catch {}
}

function logInfo(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  console.log(line);
  appendLog(line);
}

function logErr(msg) {
  const line = `[${new Date().toISOString()}] [ERROR] ${msg}`;
  console.error(line);
  appendLog(line);
}

function acquireInstanceLock() {
  if (fs.existsSync(PID_FILE)) {
    try {
      const existingPid = parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
      if (existingPid && existingPid !== process.pid) {
        try {
          process.kill(existingPid, 0);
          logInfo(`[SYNC BRIDGE] Daemon already running (PID: ${existingPid}). Exiting duplicate.`);
          process.exit(0);
        } catch {
          // Stale PID file
        }
      }
    } catch {}
  }
  try {
    fs.mkdirSync(path.dirname(PID_FILE), { recursive: true });
    fs.writeFileSync(PID_FILE, String(process.pid), "utf8");
  } catch {}
}

let activeBrowser = null;

function releaseInstanceLock() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const savedPid = parseInt(fs.readFileSync(PID_FILE, "utf8").trim(), 10);
      if (savedPid === process.pid) {
        fs.unlinkSync(PID_FILE);
      }
    }
  } catch {}
}

async function cleanShutdown() {
  releaseInstanceLock();
  if (activeBrowser) {
    try { await activeBrowser.close(); } catch {}
  }
  process.exit(0);
}

process.on("exit", releaseInstanceLock);
process.on("SIGINT", cleanShutdown);
process.on("SIGTERM", cleanShutdown);

function resolvePhpBin() {
  if (process.env.VV_SYNC_PHP_BIN && fs.existsSync(process.env.VV_SYNC_PHP_BIN)) {
    return process.env.VV_SYNC_PHP_BIN;
  }
  const launcherCfgPath = path.resolve(__dirname, "../../rebuild/config/launcher.local.json");
  if (fs.existsSync(launcherCfgPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(launcherCfgPath, "utf8"));
      if (parsed?.Php && fs.existsSync(String(parsed.Php))) {
        return String(parsed.Php);
      }
    } catch {}
  }
  const candidates = [
    "C:\\xampp\\php\\php.exe",
    "D:\\xampp\\php\\php.exe",
    "C:\\Program Files\\xampp\\php\\php.exe",
  ];
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return process.env.VV_SYNC_PHP_BIN || "php";
}

function getCloudConfigMtime() {
  try {
    return fs.existsSync(CLOUD_CONFIG_PATH) ? fs.statSync(CLOUD_CONFIG_PATH).mtimeMs : 0;
  } catch {
    return 0;
  }
}

function loadConfig() {
  const cfg = {
    shop_id: "nearbycafe_intramuros_01",
    shop_name: "Nearby Café",
    cloud_url: "https://nearbycafe.infinityfreeapp.com",
    cloud_user: "",
    cloud_pass: "",
    batch_size: 25,
    poll_interval_seconds: 15,
    reconcile_every_cycles: 20,
    php_bin: resolvePhpBin(),
  };

  if (fs.existsSync(CLOUD_CONFIG_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(CLOUD_CONFIG_PATH, "utf8"));
      if (parsed.cloud_url) cfg.cloud_url = String(parsed.cloud_url).trim().replace(/\/+$/, "");
      if (parsed.cloud_user) cfg.cloud_user = String(parsed.cloud_user).trim();
      if (parsed.cloud_pass) cfg.cloud_pass = String(parsed.cloud_pass).trim();
      if (parsed.shop_id) cfg.shop_id = String(parsed.shop_id).trim();
      if (parsed.shop_name) cfg.shop_name = String(parsed.shop_name).trim();
    } catch (err) {
      logErr(`Could not parse cloud.local.json: ${err.message}`);
    }
  }

  if (process.env.VV_SYNC_CLOUD_URL) cfg.cloud_url = process.env.VV_SYNC_CLOUD_URL.trim().replace(/\/+$/, "");
  if (process.env.VV_SYNC_CLOUD_USER) cfg.cloud_user = process.env.VV_SYNC_CLOUD_USER.trim();
  if (process.env.VV_SYNC_CLOUD_PASS) cfg.cloud_pass = process.env.VV_SYNC_CLOUD_PASS.trim();
  if (process.env.VV_SYNC_SHOP_ID) cfg.shop_id = process.env.VV_SYNC_SHOP_ID.trim();

  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--cloud-url=")) cfg.cloud_url = arg.slice(12).trim().replace(/\/+$/, "");
    if (arg.startsWith("--interval=")) {
      const n = parseInt(arg.slice(11), 10);
      if (Number.isFinite(n) && n >= 2) cfg.poll_interval_seconds = n;
    }
  }
  return cfg;
}

let config = loadConfig();
let lastConfigMtimeMs = getCloudConfigMtime();

class BridgeError extends Error {
  constructor(state, message) {
    super(message);
    this.state = state;
  }
}

function writeSyncStatus(statusObj) {
  try {
    fs.mkdirSync(path.dirname(STATUS_FILE), { recursive: true });
    const body = JSON.stringify({
      pid: process.pid,
      cloud_url: config.cloud_url,
      cloud_user: config.cloud_user,
      shop_id: config.shop_id,
      updated_at: new Date().toISOString(),
      ...statusObj,
    }, null, 2);
    const tmp = `${STATUS_FILE}.tmp.${process.pid}`;
    try {
      fs.writeFileSync(tmp, body, "utf8");
      fs.renameSync(tmp, STATUS_FILE);
    } catch {
      try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      fs.writeFileSync(STATUS_FILE, body, "utf8");
    }
  } catch {}
}

function runWorker(command, inputObj = {}, extraArgs = []) {
  const res = spawnSync(
    config.php_bin,
    [WORKER_SCRIPT, command, ...extraArgs],
    {
      input: JSON.stringify(inputObj),
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
      env: process.env,
    },
  );
  if (res.error) {
    throw res.error;
  }
  if (res.status !== 0) {
    const errText = (res.stderr || res.stdout || `Worker exited with ${res.status}`).trim();
    throw new Error(`Worker '${command}' failed: ${errText}`);
  }
  const out = (res.stdout || "").trim();
  if (!out) {
    throw new Error(`Worker '${command}' returned empty output.`);
  }
  return JSON.parse(out);
}

function findBrowserExecutable() {
  const localApp = process.env.LOCALAPPDATA || "";
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    localApp ? path.join(localApp, "Microsoft\\Edge\\Application\\msedge.exe") : "",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    localApp ? path.join(localApp, "Google\\Chrome\\Application\\chrome.exe") : "",
  ].filter(Boolean);
  for (const exe of candidates) {
    if (fs.existsSync(exe)) return exe;
  }
  return undefined;
}

function formatSqlDate(dt = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
}

async function main() {
  const args = process.argv.slice(2);
  const isOnce = args.includes("--once");
  const forceReconcile = args.includes("--reconcile");
  const forcePullCloud = args.includes("--pull-cloud");
  if (!isOnce) {
    acquireInstanceLock();
  }

  logInfo(`Starting bidirectional sync bridge -> ${config.cloud_url} (shop: ${config.shop_id})`);

  const chromium = await loadChromium();
  const exePath = findBrowserExecutable();
  const launchOpts = { headless: true };
  if (exePath) launchOpts.executablePath = exePath;

  let activeContext = null;
  let activePage = null;
  let pageReady = false;
  let sessionToken = null;
  let lastOnlineState = null;
  let cycleCount = 0;
  let consecutiveFailures = 0;
  let authBackoffUntil = 0;
  let authBackoffState = null;
  let authBackoffMsg = "";
  let lastSuccessfulSyncAt = null;
  let lastReconcileSummary = "";

  async function closeActiveBrowser() {
    pageReady = false;
    sessionToken = null;
    activePage = null;
    activeContext = null;
    if (activeBrowser) {
      const b = activeBrowser;
      activeBrowser = null;
      try { await b.close(); } catch {}
    }
  }

  async function ensureBrowser() {
    if (activeBrowser && activeBrowser.isConnected() && activePage && !activePage.isClosed()) {
      return activePage;
    }
    await closeActiveBrowser();
    const browser = await chromium.launch(launchOpts);
    activeBrowser = browser;
    activeContext = await browser.newContext();
    activePage = await activeContext.newPage();
    return activePage;
  }

  function reloadConfigIfChanged() {
    const mtime = getCloudConfigMtime();
    if (mtime !== lastConfigMtimeMs) {
      lastConfigMtimeMs = mtime;
      config = loadConfig();
      pageReady = false;
      sessionToken = null;
      authBackoffUntil = 0;
      authBackoffState = null;
      authBackoffMsg = "";
      consecutiveFailures = 0;
      logInfo(`[CONFIG] Reloaded cloud sync config -> ${config.cloud_url} (user: ${config.cloud_user || "(none)"})`);
      return true;
    }
    return false;
  }

  function consumeTriggerFile() {
    if (!fs.existsSync(TRIGGER_FILE)) return null;
    try {
      const raw = fs.readFileSync(TRIGGER_FILE, "utf8");
      try { fs.unlinkSync(TRIGGER_FILE); } catch {}
      const parsed = raw && raw.trim() ? JSON.parse(raw) : {};
      const mode = parsed?.mode === "mirror" || parsed?.mode === "pull_cloud" ? parsed.mode : "normal";
      return {
        mode,
        requeueFailed: Boolean(parsed?.requeue_failed),
      };
    } catch {
      try { fs.unlinkSync(TRIGGER_FILE); } catch {}
      return { mode: "normal", requeueFailed: false };
    }
  }

  async function ensurePageLoaded(forceReload = false) {
    const page = await ensureBrowser();
    if (!forceReload && pageReady && page.url().startsWith(config.cloud_url)) {
      return page;
    }
    const resp = await page.goto(config.cloud_url + "/", { waitUntil: "domcontentloaded", timeout: 25000 });
    if (!resp) {
      throw new Error("No HTTP response from cloud target.");
    }
    await page.waitForTimeout(300);
    pageReady = page.url().startsWith(config.cloud_url);
    return page;
  }

  async function fetchApiJson(route, method = "GET", bodyObj = null) {
    const page = await ensureBrowser();
    return await page.evaluate(
      async ({ route, method, bodyObj, token }) => {
        const headers = {};
        if (method === "POST") headers["Content-Type"] = "application/json";
        if (token) {
          headers["Authorization"] = `Bearer ${token}`;
          headers["X-Session-Token"] = token;
        }
        const opts = { method, headers, credentials: "same-origin" };
        if (method === "POST") opts.body = JSON.stringify(bodyObj ?? {});
        const res = await fetch(`api/index.php?route=${route}`, opts);
        const text = await res.text();
        try {
          return { status: res.status, json: JSON.parse(text), isHtml: false };
        } catch {
          return { status: res.status, json: null, isHtml: text.includes("<html") || text.includes("/aes.js"), raw: text.slice(0, 200) };
        }
      },
      { route, method, bodyObj, token: sessionToken },
    );
  }

  async function authenticate() {
    if (!config.cloud_user || !config.cloud_pass) {
      throw new BridgeError(
        "NOT_CONFIGURED",
        "Cloud sync is not linked yet. Open Management -> Backup & restore to save your Cloud URL, username, and password.",
      );
    }
    await ensurePageLoaded();
    let res = await fetchApiJson("login", "POST", {
      username: config.cloud_user,
      password: config.cloud_pass,
    });
    if (res.isHtml) {
      await ensurePageLoaded(true);
      res = await fetchApiJson("login", "POST", {
        username: config.cloud_user,
        password: config.cloud_pass,
      });
    }
    const token = res?.json?.data?.token;
    if (!res?.json?.ok || typeof token !== "string" || token.length < 32) {
      const msg = res?.json?.error?.message || res?.raw || `HTTP ${res?.status}`;
      if (res?.status === 429 || /too many|15 minutes/i.test(msg)) {
        throw new BridgeError("RATE_LIMITED", `Cloud sign-in cooldown active: ${msg}`);
      }
      if (res?.status === 401 || res?.status === 403 || /incorrect|invalid/i.test(msg)) {
        throw new BridgeError("AUTH_ERROR", `Cloud login failed: ${msg}`);
      }
      throw new BridgeError("OFFLINE", `Cloud login failed: ${msg}`);
    }
    sessionToken = token;
    const page = await ensureBrowser();
    await page.evaluate((t) => {
      try { sessionStorage.setItem("venuevue.rebuild.session", t); } catch {}
    }, token);
    logInfo(`Authenticated cloud session as ${config.cloud_user} (role: ${res.json.data.user?.role || "?"}).`);
  }

  async function ensureAuthenticated() {
    if (!sessionToken) {
      await authenticate();
      return;
    }
    const check = await fetchApiJson("session", "GET");
    if (check.isHtml) {
      await ensurePageLoaded(true);
      sessionToken = null;
      await authenticate();
      return;
    }
    if (check.status === 401 || !check?.json?.ok || check?.json?.data?.user?.role !== "OWNER") {
      sessionToken = null;
      await authenticate();
    }
  }

  async function callCloudApi(route, { method = "GET", body = null, retry = true } = {}) {
    await ensurePageLoaded();
    let res = await fetchApiJson(route, method, body);
    if (res.isHtml && retry) {
      logInfo("Cloud anti-bot challenge refreshed; reloading session...");
      await ensurePageLoaded(true);
      sessionToken = null;
      await authenticate();
      res = await fetchApiJson(route, method, body);
    }
    if ((res.status === 401 || res.status === 403) && retry) {
      sessionToken = null;
      await authenticate();
      res = await fetchApiJson(route, method, body);
    }
    if (!res?.json?.ok) {
      const msg = res?.json?.error?.message || res?.raw || `HTTP ${res?.status}`;
      throw new Error(`Cloud API '${route}' failed (${res?.status}): ${msg}`);
    }
    return res.json;
  }

  async function downloadProductImage(filename) {
    const page = await ensureBrowser();
    const res = await page.evaluate(async (file) => {
      const r = await fetch(`api/index.php?route=product/image&file=${encodeURIComponent(file)}`, {
        credentials: "same-origin",
      });
      if (!r.ok) return { ok: false, status: r.status };
      const buf = await r.arrayBuffer();
      const bytes = new Uint8Array(buf);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 8192) {
        bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
      }
      return { ok: true, base64: btoa(bin) };
    }, filename);
    if (res.ok && res.base64) {
      runWorker("save-image", { filename, base64: res.base64 });
      return true;
    }
    return false;
  }

  async function pushLocalOutbox() {
    let pushedCount = 0;
    let failedCount = 0;
    for (let batchIdx = 0; batchIdx < 5; batchIdx++) {
      const pending = runWorker("pending", {}, [`--limit=${config.batch_size}`]);
      const events = pending.events || [];
      if (events.length === 0) break;

      const eventIdByKey = new Map();
      for (const ev of events) {
        eventIdByKey.set(ev.transaction_key, ev.id);
      }

      const pushRes = await callCloudApi("sync/push", {
        method: "POST",
        body: { shop_id: config.shop_id, events },
      });
      const results = pushRes.data?.results || [];
      const syncedIds = [];
      const failures = [];
      for (const item of results) {
        const outboxId = eventIdByKey.get(item.transaction_key);
        if (!outboxId) continue;
        if (item.ok) {
          syncedIds.push(outboxId);
        } else {
          failures.push({ id: outboxId, error: item.error || "Unknown push failure" });
        }
      }
      if (syncedIds.length > 0) {
        runWorker("mark-synced", { ids: syncedIds });
        pushedCount += syncedIds.length;
      }
      if (failures.length > 0) {
        runWorker("mark-failed", { failures });
        failedCount += failures.length;
        logErr(`Push failures: ${JSON.stringify(failures)}`);
      }
      if (syncedIds.length === 0) break;
    }
    return { pushedCount, failedCount };
  }

  async function pullCloudOutbox() {
    let appliedCount = 0;
    let skippedCount = 0;
    let failedCount = 0;
    for (let batchIdx = 0; batchIdx < 5; batchIdx++) {
      const pullRes = await callCloudApi(`sync/pull&limit=${config.batch_size}`);
      const events = pullRes.data?.events || [];
      if (events.length === 0) break;

      const applyRes = runWorker("apply-events", { shop_id: "cloud-main", events });
      const ackIds = applyRes.acked_ids || [];
      const failed = applyRes.failed || [];

      if (ackIds.length > 0 || failed.length > 0) {
        await callCloudApi("sync/ack", {
          method: "POST",
          body: { acked_ids: ackIds, failed },
        });
      }
      appliedCount += applyRes.applied || 0;
      skippedCount += applyRes.skipped || 0;
      failedCount += failed.length;
      if (failed.length > 0) {
        logErr(`Pull apply failures: ${JSON.stringify(failed)}`);
      }
      if (ackIds.length === 0) break;
    }
    return { appliedCount, skippedCount, failedCount };
  }

  async function runReconcile({ mirrorMode = false, pullCloudMode = false } = {}) {
    let totalPulledMeta = 0;
    let totalPushed = 0;
    let totalPulledSales = 0;
    let totalImages = 0;

    for (let pass = 0; pass < 4; pass++) {
      const snapRes = await callCloudApi("sync/reconcile");
      const diff = runWorker("diff-reconcile", {
        cloud: snapRes.data,
        mirror_local_to_cloud: Boolean(mirrorMode),
        pull_cloud_to_local: Boolean(pullCloudMode),
      });
      totalPulledMeta += diff.applied_locally || 0;

      if (diff.errors && diff.errors.length > 0) {
        logErr(`Reconcile local warnings: ${JSON.stringify(diff.errors)}`);
      }

      const pushEvents = diff.push_events || [];
      for (let i = 0; i < pushEvents.length; i += 10) {
        const chunk = pushEvents.slice(i, i + 10);
        const res = await callCloudApi("sync/push", {
          method: "POST",
          body: { shop_id: config.shop_id, events: chunk },
        });
        for (const r of res.data?.results || []) {
          if (r.ok) {
            totalPushed++;
          } else {
            logErr(`Reconcile push error (${r.transaction_key}): ${r.error}`);
          }
        }
      }

      const pullKeys = diff.pull_sale_keys || [];
      if (pullKeys.length > 0) {
        const expRes = await callCloudApi("sync/export-sales", {
          method: "POST",
          body: { transaction_keys: pullKeys },
        });
        const saleEvents = expRes.data?.events || [];
        if (saleEvents.length > 0) {
          const applyRes = runWorker("apply-events", { shop_id: "cloud-reconcile", events: saleEvents });
          totalPulledSales += applyRes.applied || 0;
          if (applyRes.failed && applyRes.failed.length > 0) {
            logErr(`Reconcile sale pull failures: ${JSON.stringify(applyRes.failed)}`);
          }
        }
      }

      for (const fname of diff.download_images || []) {
        try {
          if (await downloadProductImage(fname)) totalImages++;
        } catch (err) {
          logErr(`Image download failed (${fname}): ${err.message}`);
        }
      }

      if ((diff.remaining_pull_sales || 0) === 0 && (diff.remaining_push_sales || 0) === 0) {
        break;
      }
    }

    const summary = `Pulled updates=${totalPulledMeta}, Pushed=${totalPushed}, Cloud sales=${totalPulledSales}, Images=${totalImages}`;
    if (mirrorMode || pullCloudMode || totalPulledMeta + totalPushed + totalPulledSales + totalImages > 0) {
      lastReconcileSummary = summary;
      logInfo(`[RECONCILE${pullCloudMode ? " CLOUD->LOCAL" : ""}] ${summary}`);
    }
    return { totalPulledMeta, totalPushed, totalPulledSales, totalImages, summary };
  }

  async function syncCycle({ mirrorMode = false, pullCloudMode = false, forceReconcileNow = false } = {}) {
    reloadConfigIfChanged();
    cycleCount++;
    const nowSql = formatSqlDate();

    if (Date.now() < authBackoffUntil && authBackoffState) {
      try {
        const status = runWorker("status-meta", {
          updates: {
            sync_status: authBackoffState,
            last_sync_attempt_at: nowSql,
            sync_last_error: authBackoffMsg,
          },
        });
        writeSyncStatus({
          state: authBackoffState,
          pending: status.pending,
          failed: status.failed,
          last_sync_at: lastSuccessfulSyncAt,
          last_attempt_at: nowSql,
          last_error: authBackoffMsg,
          last_reconcile_summary: lastReconcileSummary,
        });
      } catch {}
      return { ok: false, error: authBackoffMsg, state: authBackoffState };
    }

    try {
      if (!config.cloud_user || !config.cloud_pass) {
        throw new BridgeError(
          "NOT_CONFIGURED",
          "Cloud sync is not linked yet. Open Management -> Backup & restore to save your Cloud URL, username, and password.",
        );
      }

      await ensurePageLoaded();
      const health = await fetchApiJson("health", "GET");
      if (health.isHtml) {
        await ensurePageLoaded(true);
      }
      const h = health.isHtml ? await fetchApiJson("health", "GET") : health;
      if (!h?.json?.ok) {
        throw new Error(h?.raw || `Health HTTP ${h?.status || "?"}`);
      }

      await ensureAuthenticated();

      const push = pullCloudMode ? { pushedCount: 0, failedCount: 0 } : await pushLocalOutbox();
      const pull = await pullCloudOutbox();

      let rec = null;
      if (
        forceReconcile ||
        forceReconcileNow ||
        mirrorMode ||
        pullCloudMode ||
        cycleCount === 1 ||
        cycleCount % config.reconcile_every_cycles === 0
      ) {
        rec = await runReconcile({ mirrorMode, pullCloudMode });
      }

      authBackoffUntil = 0;
      authBackoffState = null;
      authBackoffMsg = "";

      const hasError = push.failedCount > 0 || pull.failedCount > 0;
      const metaUpdates = {
        sync_status: "ONLINE",
        last_sync_attempt_at: nowSql,
        sync_last_error: hasError ? "Some sync events deferred; inspect sync_bridge.log." : "",
      };
      if (lastReconcileSummary) {
        metaUpdates.last_reconcile_summary = lastReconcileSummary;
      }
      if (!hasError) {
        consecutiveFailures = 0;
        lastSuccessfulSyncAt = nowSql;
        metaUpdates.last_sync_at = nowSql;
        metaUpdates.last_successful_sync_at = nowSql;
        metaUpdates.consecutive_failures = "0";
      }
      const status = runWorker("status-meta", { updates: metaUpdates });
      writeSyncStatus({
        state: "ONLINE",
        pending: status.pending,
        failed: status.failed,
        last_sync_at: lastSuccessfulSyncAt,
        last_attempt_at: nowSql,
        last_error: metaUpdates.sync_last_error,
        last_reconcile_summary: lastReconcileSummary,
      });

      if (lastOnlineState !== true || push.pushedCount > 0 || pull.appliedCount > 0 || mirrorMode || pullCloudMode || hasError) {
        logInfo(
          `[ONLINE] Pushed=${push.pushedCount} Pulled=${pull.appliedCount} (Skipped=${pull.skippedCount}) Pending=${status.pending} Failed=${status.failed}`,
        );
      }
      lastOnlineState = true;
      return { ok: true, push, pull, rec, status };
    } catch (err) {
      pageReady = false;
      consecutiveFailures++;
      const errMsg = String(err.message || err).slice(0, 500);
      const errState = err instanceof BridgeError ? err.state : "OFFLINE";

      if (errState === "NOT_CONFIGURED") {
        authBackoffUntil = Date.now() + 60 * 1000;
        authBackoffState = "NOT_CONFIGURED";
        authBackoffMsg = errMsg;
      } else if (errState === "AUTH_ERROR") {
        authBackoffUntil = Date.now() + 10 * 60 * 1000;
        authBackoffState = "AUTH_ERROR";
        authBackoffMsg = errMsg;
      } else if (errState === "RATE_LIMITED") {
        authBackoffUntil = Date.now() + 16 * 60 * 1000;
        authBackoffState = "RATE_LIMITED";
        authBackoffMsg = errMsg;
      } else {
        await closeActiveBrowser();
      }

      try {
        const status = runWorker("status-meta", {
          updates: {
            sync_status: errState,
            last_sync_attempt_at: nowSql,
            consecutive_failures: String(consecutiveFailures),
            sync_last_error: errMsg,
          },
        });
        writeSyncStatus({
          state: errState,
          pending: status.pending,
          failed: status.failed,
          last_sync_at: lastSuccessfulSyncAt,
          last_attempt_at: nowSql,
          last_error: errMsg,
          last_reconcile_summary: lastReconcileSummary,
        });
      } catch {
        writeSyncStatus({
          state: errState,
          pending: null,
          failed: null,
          last_sync_at: lastSuccessfulSyncAt,
          last_attempt_at: nowSql,
          last_error: errMsg,
          last_reconcile_summary: lastReconcileSummary,
        });
      }

      if (lastOnlineState !== errState || cycleCount % 10 === 1) {
        logErr(`[${errState}] ${errMsg}`);
      }
      lastOnlineState = errState;
      return { ok: false, state: errState, error: errMsg };
    }
  }

  async function waitForNextCycle() {
    const deadline = Date.now() + config.poll_interval_seconds * 1000;
    while (Date.now() < deadline) {
      if (reloadConfigIfChanged()) {
        return { mirrorMode: false, forceReconcileNow: true };
      }
      const trigger = consumeTriggerFile();
      if (trigger) {
        authBackoffUntil = 0;
        authBackoffState = null;
        authBackoffMsg = "";
        if (trigger.requeueFailed) {
          try { runWorker("requeue-failed"); } catch {}
        }
        return {
          mirrorMode: trigger.mode === "mirror",
          pullCloudMode: trigger.mode === "pull_cloud",
          forceReconcileNow: true,
        };
      }
      await new Promise((r) => setTimeout(r, Math.min(1000, Math.max(100, deadline - Date.now()))));
    }
    return { mirrorMode: false, pullCloudMode: false, forceReconcileNow: false };
  }

  try {
    let nextOpts = {
      mirrorMode: false,
      pullCloudMode: forcePullCloud,
      forceReconcileNow: forcePullCloud,
    };
    const initialTrigger = consumeTriggerFile();
    if (initialTrigger) {
      if (initialTrigger.requeueFailed) {
        try { runWorker("requeue-failed"); } catch {}
      }
      nextOpts = {
        mirrorMode: initialTrigger.mode === "mirror",
        pullCloudMode: initialTrigger.mode === "pull_cloud" || forcePullCloud,
        forceReconcileNow: true,
      };
    }
    do {
      await syncCycle(nextOpts);
      if (isOnce) break;
      nextOpts = await waitForNextCycle();
    } while (true);
  } finally {
    await closeActiveBrowser();
  }
}

main().catch((err) => {
  logErr(`Fatal bridge error: ${err.stack || err.message}`);
  process.exit(1);
});
