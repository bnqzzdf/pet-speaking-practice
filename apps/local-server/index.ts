import { Service } from "./service.ts";
import { createApp } from "./http.ts";
import { attachLive } from "./live.ts";
const service = new Service(),
  app = createApp(service);
setInterval(async () => {
  try {
    await service.runJobs();
  } catch {
    console.error(JSON.stringify({ error: "JOB_RUN_FAILED" }));
  }
}, 1000).unref();
const server = app.listen(8787, "127.0.0.1", () =>
  console.log("PET local service: http://127.0.0.1:8787"),
);
attachLive(server, service);
setInterval(() => {
  void service.speechJobs
    .tick()
    .catch(() => console.error("SPEECH_JOB_RUN_FAILED"));
}, 500).unref();
