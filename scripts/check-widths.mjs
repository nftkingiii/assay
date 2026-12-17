#!/usr/bin/env node
/**
 * Measure a generated Assay report at 390px and 1280px widths in headless
 * Chromium via the DevTools protocol: page scrollWidth, table scrollWidth and
 * whether the "Cost per passing change" column is visible.
 * Usage: node scripts/check-widths.mjs <report.html>
 * Uses an installed Chromium binary (CHROME_BIN or ~/.cache/ms-playwright).
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

function findChrome() {
  if (process.env.CHROME_BIN && existsSync(process.env.CHROME_BIN)) return process.env.CHROME_BIN;
  const cache = join(homedir(), ".cache", "ms-playwright");
  if (!existsSync(cache)) return null;
  const candidates = [];
  for (const entry of readdirSync(cache)) {
    const dir = join(cache, entry);
    if (entry.startsWith("chromium_headless_shell")) {
      candidates.push(join(dir, "chrome-headless-shell-linux64", "chrome-headless-shell"));
    } else if (entry.startsWith("chromium-")) {
      candidates.push(join(dir, "chrome-linux64", "chrome"));
      candidates.push(join(dir, "chrome-linux", "chrome"));
    }
  }
  return candidates.find((path) => existsSync(path)) ?? null;
}

const htmlPath = resolve(process.argv[2] ?? ".assay/report.html");
if (!existsSync(htmlPath)) {
  console.error(`Report not found: ${htmlPath}`);
  process.exit(2);
}
const chrome = findChrome();
if (chrome === null) {
  console.error("No Chromium binary found (set CHROME_BIN or install Playwright browsers).");
  process.exit(2);
}

const dir = mkdtempSync(join(tmpdir(), "assay-widths-"));
const file = join(dir, "report.html");
writeFileSync(file, readFileSync(htmlPath, "utf8"));

const child = spawn(
  chrome,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${join(dir, "profile")}`,
    "about:blank",
  ],
  { stdio: ["ignore", "ignore", "pipe"] },
);

let ws = null;
let failed = false;
try {
  let stderr = "";
  const wsUrl = await new Promise((resolveUrl, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out starting Chromium: ${stderr.slice(-500)}`)),
      15000,
    );
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
      const match = /DevTools listening on (ws:\/\/\S+)/.exec(stderr);
      if (match !== null) {
        clearTimeout(timer);
        resolveUrl(match[1]);
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Chromium exited (${code}): ${stderr.slice(-500)}`));
    });
  });

  ws = new WebSocket(wsUrl);
  await new Promise((resolveOpen, reject) => {
    ws.addEventListener("open", resolveOpen);
    ws.addEventListener("error", reject);
  });
  let nextId = 0;
  const pending = new Map();
  ws.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    if (message.id !== undefined && pending.has(message.id)) {
      const entry = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    }
  });
  const send = (method, params = {}, sessionId) => {
    const id = ++nextId;
    return new Promise((resolveCall, reject) => {
      pending.set(id, { resolve: resolveCall, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });
  };

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Page.enable", {}, sessionId);

  const measure = `(() => {
    const wrap = document.querySelector(".table-wrap");
    const page = document.querySelector(".page");
    const costTh = [...document.querySelectorAll("thead th")].find((th) => th.textContent.includes("Cost per passing change"));
    let costColumnVisible = false;
    if (wrap && costTh) {
      const r = costTh.getBoundingClientRect();
      const w = wrap.getBoundingClientRect();
      costColumnVisible = r.right <= w.right + 0.5 && r.left >= w.left - 0.5;
    }
    return {
      viewport: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      bodyScrollWidth: document.body.scrollWidth,
      pageClientWidth: page ? page.clientWidth : null,
      pageScrollWidth: page ? page.scrollWidth : null,
      tableWrapClientWidth: wrap ? wrap.clientWidth : null,
      tableWrapScrollWidth: wrap ? wrap.scrollWidth : null,
      costColumnVisible,
      columns: [...document.querySelectorAll("thead th")].map((th) => ({
        label: th.textContent.trim(),
        width: Math.round(th.getBoundingClientRect().width),
      })),
    };
  })()`;

  for (const width of [390, 1280]) {
    await send(
      "Emulation.setDeviceMetricsOverride",
      { width, height: 800, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    const loaded = new Promise((resolveLoad) => {
      const onMessage = (event) => {
        const message = JSON.parse(String(event.data));
        if (message.method === "Page.loadEventFired" && message.sessionId === sessionId) {
          ws.removeEventListener("message", onMessage);
          resolveLoad();
        }
      };
      ws.addEventListener("message", onMessage);
    });
    await send("Page.navigate", { url: `file://${file}` }, sessionId);
    await loaded;
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    const evaluated = await send(
      "Runtime.evaluate",
      { expression: `JSON.stringify(${measure})`, returnByValue: true },
      sessionId,
    );
    const data = JSON.parse(evaluated.result.value);
    console.log(JSON.stringify(data));
    if (data.docScrollWidth > width) {
      console.error(`FAIL: page scrollWidth ${data.docScrollWidth} > viewport ${width}`);
      failed = true;
    }
    if (
      width >= 1280 &&
      (data.tableWrapScrollWidth > data.tableWrapClientWidth + 1 || !data.costColumnVisible)
    ) {
      console.error(
        `FAIL: table does not fit at 1280 (scrollWidth ${data.tableWrapScrollWidth}, clientWidth ${data.tableWrapClientWidth}, cost column visible ${data.costColumnVisible})`,
      );
      failed = true;
    }
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  failed = true;
} finally {
  try {
    ws?.close();
  } catch {
    // ignore
  }
  child.kill("SIGKILL");
  rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
