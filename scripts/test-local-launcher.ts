/** Tests a separate, empty installation; never opens the user's DB or API keys. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, expect } from "@playwright/test";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const temporary = join(projectRoot, "tmp");
mkdirSync(temporary, { recursive: true });
const fixture = mkdtempSync(join(temporary, "pet launcher's "));
const launcher = join(fixture, "scripts", "launch-local.mjs");
const url = "http://127.0.0.1:5173";
const env = { ...process.env };
for (const key of [
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "DEEPSEEK_API_KEY",
  "DASHSCOPE_API_KEY",
])
  delete env[key];
function run(...args: string[]) {
  return new Promise<string>((done, reject) => {
    const child = spawn(process.execPath, [launcher, "--no-browser", ...args], {
      cwd: fixture,
      env,
      windowsHide: true,
    });
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.stderr.on("data", (data) => (output += data));
    child.on("error", reject);
    child.on("exit", (code) =>
      code === 0 ? done(output) : reject(Error(output)),
    );
  });
}
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
try {
  for (const path of [
    "apps",
    "packages",
    "scripts",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ])
    cpSync(join(projectRoot, path), join(fixture, path), { recursive: true });
  symlinkSync(
    join(projectRoot, "node_modules"),
    join(fixture, "node_modules"),
    "junction",
  );
  // A stale lock from a stopped launcher must not block a new launch.
  mkdirSync(join(fixture, ".local"));
  writeFileSync(join(fixture, ".local", "launcher.lock"), "2147483647");
  await Promise.all([run(), run()]);
  const state = () =>
    JSON.parse(readFileSync(join(fixture, ".local", "launcher.json"), "utf8"));
  const first = state();
  assert.equal(
    (await (await fetch(`${url}/api/health`)).json()).mode,
    "local-technical-prototype",
  );
  assert.equal(
    (
      await fetch(`${url}/api/health`, {
        headers: { Origin: "http://evil.example" },
      })
    ).status,
    403,
  );
  assert.equal(
    (await fetch(`${url}/__pet_stop`, { method: "POST" })).status,
    403,
  );
  assert.equal(
    (
      await fetch(`${url}/__pet_stop`, {
        method: "POST",
        headers: { "X-PET-Launcher": first.token, Origin: url },
      })
    ).status,
    403,
  );
  const settings = await (await fetch(`${url}/api/provider-settings`)).json();
  assert.ok(Object.values(settings.hasKey).every((value) => !value));
  browser = await chromium.launch({
    channel: process.env.PET_BROWSER_CHANNEL ?? "msedge",
    headless: true,
  });
  const page = await browser.newPage();
  await page.goto(url);
  await expect(
    page.getByRole("button", { name: "API 设置", exact: true }),
  ).toBeVisible();
  assert.ok(
    await page.evaluate(
      () => window.isSecureContext && !!navigator.mediaDevices?.getUserMedia,
    ),
  );
  await run();
  assert.equal(state().pid, first.pid);
  await browser.close();
  browser = undefined;
  await run("--stop");
  assert.equal(existsSync(join(fixture, ".local", "launcher.json")), false);
  await run("--stop");
  await run();
  assert.notEqual(state().pid, first.pid);
  await run("--stop");
  // An unrelated listener must be reported and must not be stopped or replaced.
  const { createServer } = await import("node:http");
  const unrelated = createServer((_req, res) => res.end("another app"));
  await new Promise<void>((done) => unrelated.listen(5173, "127.0.0.1", done));
  try {
    await assert.rejects(run(), /5173/);
    assert.equal(await (await fetch(url)).text(), "another app");
  } finally {
    await new Promise<void>((done) => unrelated.close(() => done()));
  }
  console.log(
    "PASS: first build, concurrent/repeated launch, stale lock, same-origin APIs, browser and microphone context, safe stop/restart, and unrelated-port protection; no real keys or account calls.",
  );
} finally {
  await browser?.close();
  await run("--stop").catch(() => {});
  // Validate the absolute cleanup target, including its parent, before removal.
  const target = realpathSync(fixture);
  if (
    !target.startsWith(realpathSync(temporary) + sep) ||
    !dirname(target).endsWith(sep + "tmp")
  )
    throw Error("Unsafe launcher-test cleanup target");
  rmSync(target, { recursive: true, force: true });
}
