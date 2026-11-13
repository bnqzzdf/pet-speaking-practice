import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "node:net";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const local = join(root, ".local");
const statePath = join(local, "launcher.json");
const lockPath = join(local, "launcher.lock");
const url = "http://127.0.0.1:5173";
const project = createHash("sha256").update(root.toLowerCase()).digest("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const stopping = process.argv.includes("--stop");
const noBrowser = process.argv.includes("--no-browser");
process.chdir(root);
mkdirSync(local, { recursive: true });

async function running() {
  try {
    const result = await fetch(`${url}/__pet_local`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!result.ok) return false;
    const body = await result.json();
    return body.app === "pet-speaking-practice" && body.project === project;
  } catch {
    return false;
  }
}
function openBrowser() {
  if (noBrowser) return;
  const child =
    process.platform === "win32"
      ? spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        })
      : spawn(process.platform === "darwin" ? "open" : "xdg-open", [url], {
          detached: true,
          stdio: "ignore",
        });
  child.on("error", () => console.error(`请在浏览器打开 ${url}`));
  child.unref();
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function lock() {
  for (let attempt = 0; attempt < 1200; attempt++) {
    try {
      const file = openSync(lockPath, "wx");
      writeFileSync(file, String(process.pid));
      closeSync(file);
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      let pid;
      try {
        pid = Number(readFileSync(lockPath, "utf8"));
      } catch {}
      if (pid && !alive(pid)) {
        try {
          unlinkSync(lockPath);
        } catch {}
        continue;
      }
      if (await running()) return false;
      await sleep(250);
    }
  }
  throw Error("启动准备超时，请查看 .local/launcher.log 后重试。");
}
async function portAvailable() {
  await new Promise((done, reject) => {
    const server = createServer();
    server.once("error", () =>
      reject(
        Error(
          "5173 端口已被占用，请先关闭正在运行的旧练习服务或其他占用程序。",
        ),
      ),
    );
    server.listen(5173, "127.0.0.1", () => server.close(done));
  });
}
function runNpm(args) {
  const npm = join(
    dirname(process.execPath),
    "node_modules",
    "npm",
    "bin",
    "npm-cli.js",
  );
  if (!existsSync(npm))
    throw Error("未找到 npm，请安装包含 npm 的 Node.js 24 或更新版本。");
  const log = openSync(join(local, "launcher.log"), "a");
  try {
    const result = spawnSync(process.execPath, [npm, ...args], {
      cwd: root,
      stdio: ["ignore", log, log],
      windowsHide: true,
    });
    if (result.error || result.status !== 0)
      throw Error(`${args.join(" ")} 失败，请查看 .local/launcher.log。`);
  } finally {
    closeSync(log);
  }
}
function fingerprint() {
  const hash = createHash("sha256");
  function visit(path) {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path).sort()) visit(join(path, name));
    } else {
      hash.update(path.slice(root.length));
      hash.update(readFileSync(path));
    }
  }
  for (const name of [
    "apps",
    "packages",
    "scripts",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
  ])
    visit(join(root, name));
  return hash.digest("hex");
}
async function launch() {
  if (Number(process.versions.node.split(".")[0]) < 24)
    throw Error("需要 Node.js 24 或更新版本。");
  if (stopping) {
    if (!(await running())) {
      console.log("服务未运行。");
      return;
    }
    const state = JSON.parse(readFileSync(statePath, "utf8"));
    const result = await fetch(`${url}/__pet_stop`, {
      method: "POST",
      headers: { "X-PET-Launcher": state.token },
      signal: AbortSignal.timeout(5000),
    });
    if (!result.ok) throw Error("无法停止服务，请先结束练习后重试。");
    for (let i = 0; i < 40 && (await running()); i++) await sleep(250);
    if (await running()) throw Error("服务尚未退出，请稍后重试。");
    console.log("服务已停止。");
    return;
  }
  if (await running()) {
    openBrowser();
    return;
  }
  const owned = await lock();
  if (!owned) {
    openBrowser();
    return;
  }
  try {
    if (await running()) {
      openBrowser();
      return;
    }
    await portAvailable();
    if (
      !existsSync(join(root, "node_modules", "tsx", "dist", "loader.mjs")) ||
      !existsSync(join(root, "node_modules", "vite", "package.json"))
    ) {
      console.log("首次启动，正在安装依赖…");
      runNpm(["ci"]);
    }
    const stampPath = join(local, "launcher-build.json");
    const source = fingerprint();
    let stamp;
    try {
      stamp = JSON.parse(readFileSync(stampPath, "utf8"));
    } catch {}
    if (
      !existsSync(join(root, "dist", "index.html")) ||
      stamp?.source !== source
    ) {
      console.log("正在准备练习页面…");
      runNpm(["run", "build"]);
      writeFileSync(stampPath, JSON.stringify({ source }));
    }
    const log = openSync(join(local, "service.log"), "a");
    let child;
    try {
      child = spawn(
        process.execPath,
        ["--import", "tsx", join(root, "scripts", "serve-local.ts")],
        {
          cwd: root,
          detached: true,
          stdio: ["ignore", log, log],
          windowsHide: true,
        },
      );
    } finally {
      closeSync(log);
    }
    let failed;
    child.on("error", (error) => {
      failed = error;
    });
    child.unref();
    for (let i = 0; i < 120; i++) {
      if (await running()) {
        openBrowser();
        console.log(`练习已就绪：${url}`);
        return;
      }
      if (failed || child.exitCode !== null)
        throw Error("服务启动失败，请查看 .local/service.log。");
      await sleep(250);
    }
    // Only terminate the child started by this launch; never touch other processes.
    if (child.pid) child.kill();
    throw Error("服务启动超时，请查看 .local/service.log。");
  } finally {
    try {
      unlinkSync(lockPath);
    } catch {}
  }
}
launch().catch((error) => {
  writeFileSync(
    join(local, "launcher.log"),
    `${new Date().toISOString()} ${error.message}\n`,
    { flag: "a" },
  );
  console.error(error.message);
  process.exitCode = 1;
});
