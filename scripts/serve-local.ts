import express from "express";
import { createHash, randomBytes } from "node:crypto";
import { writeFileSync, readFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { Service } from "../apps/local-server/service.ts";
import { createApp } from "../apps/local-server/http.ts";
import { attachLive } from "../apps/local-server/live.ts";

const service = new Service();
const app = createApp(service);
const root = resolve(".");
const project = createHash("sha256").update(root.toLowerCase()).digest("hex");
const token = randomBytes(32).toString("hex");
const statePath = resolve(".local/launcher.json");
let stopping = false;
const work = new Set<Promise<unknown>>();
function run(job: () => Promise<unknown>) {
  const promise = job().catch(() => console.error("BACKGROUND_JOB_FAILED"));
  work.add(promise);
  void promise.finally(() => work.delete(promise));
}
const jobs = setInterval(() => run(() => service.runJobs()), 1000);
const speech = setInterval(() => run(() => service.speechJobs.tick()), 500);

app.get("/__pet_local", (_req, res) =>
  res.json({ app: "pet-speaking-practice", project }),
);
app.post("/__pet_stop", (req, res) => {
  if (req.headers["x-pet-launcher"] !== token || req.headers.origin) {
    res.sendStatus(403);
    return;
  }
  res.json({ stopping: true });
  void shutdown();
});
app.use(express.static(resolve("dist")));
const server = app.listen(5173, "127.0.0.1", () => {
  writeFileSync(statePath, JSON.stringify({ pid: process.pid, token }));
  console.log("PET ready: http://127.0.0.1:5173");
});
const live = attachLive(server, service);
server.on("error", () => {
  console.error("LOCAL_SERVER_START_FAILED");
  process.exit(1);
});

async function shutdown() {
  if (stopping) return;
  stopping = true;
  clearInterval(jobs);
  clearInterval(speech);
  for (const client of live.clients) client.close();
  const closed = new Promise<void>((done) => live.close(() => done()));
  const httpClosed = new Promise<void>((done) => server.close(() => done()));
  server.closeIdleConnections();
  // Give live recordings and provider jobs time to settle before closing SQLite.
  const timeout = setTimeout(() => process.exit(0), 10_000);
  timeout.unref();
  await Promise.allSettled([closed, httpClosed, ...work]);
  service.db.close();
  try {
    if (JSON.parse(readFileSync(statePath, "utf8")).pid === process.pid)
      unlinkSync(statePath);
  } catch {}
  clearTimeout(timeout);
  process.exit(0);
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
