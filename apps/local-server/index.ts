import express from "express";
import { readFileSync } from "node:fs";
import { Service } from "./service.ts";
import { DomainError, type Event } from "../../packages/exam-core/index.ts";
import { ProviderError } from "../../packages/ai-adapters/providers.ts";
const app = express(),
  service = new Service();
app.disable("x-powered-by");
app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  res.set("X-Content-Type-Options", "nosniff");
  const host = req.headers.host ?? "";
  if (
    !["127.0.0.1:8787", "127.0.0.1:5173"].includes(host) ||
    (req.headers.origin &&
      !["http://127.0.0.1:5173", "http://127.0.0.1:8787"].includes(
        req.headers.origin,
      ))
  ) {
    res.status(403).json({ error: "LOCAL_ORIGIN_REQUIRED" });
    return;
  }
  next();
});
app.use(express.json({ limit: "1mb" }));
app.get("/api/health", (_req, res) =>
  res.json({
    mode: "local-technical-prototype",
    provider: service.providers.view().enabled ? "configured" : "disabled",
    contentVersion: "pet-local-0.1.0",
  }),
);
app.get("/api/sets", (_req, res) =>
  res.json(service.packs.map((p) => ({ id: p.id, title: p.title }))),
);
app.get("/api/provider-settings", (_req, res) =>
  res.json(service.providers.view()),
);
app.put("/api/provider-settings", (req, res) =>
  res.json(service.providers.update(req.body)),
);
app.post("/api/provider-settings/test", async (req, res) =>
  res.json(await service.providers.test(req.body.provider)),
);
app.post("/api/sessions", (req, res) => {
  const b = req.body;
  res.json(
    service.create(
      b.setId,
      b.deviceId,
      b.mode,
      b.part,
      b.side,
      b.syntheticMode === true,
      {
        providerMode: b.providerMode,
        adultDataConfirmed: b.adultDataConfirmed === true,
      },
    ),
  );
});
const token = (req: express.Request) =>
  req.headers.authorization?.replace(/^Bearer /, "") ?? "";
app.use("/api/sessions/:id", (req, res, next) => {
  try {
    service.authorize(req.params.id, token(req));
    next();
  } catch (e) {
    next(e);
  }
});
app.get("/api/sessions/:id", (req, res) =>
  res.json(service.view(service.read(req.params.id))),
);
app.post("/api/sessions/:id/events", async (req, res) => {
  const e = req.body as Event;
  if (
    !e.eventId ||
    typeof e.eventId !== "string" ||
    !e.payload ||
    typeof e.payload !== "object"
  )
    throw new DomainError("INVALID_EVENT");
  if (e.type === "ANSWER_SUBMITTED")
    res.json(await service.submitWithProvider(req.params.id, e));
  else res.json(service.event(req.params.id, e));
});
app.post("/api/sessions/:id/partner/retry", (req, res) =>
  res.json(service.retryPartner(req.params.id, req.body.deviceId)),
);
app.get("/api/sessions/:id/feedback", (req, res) =>
  res.json(service.feedback(req.params.id)),
);
app.post("/api/sessions/:id/feedback", async (req, res) =>
  res.json(await service.rebuildFeedback(req.params.id)),
);
app.post("/api/sessions/:id/recordings", (req, res) =>
  res.json(
    service.startRecording(
      req.params.id,
      req.body.deviceId,
      req.body.epoch,
      req.body.mime,
      req.body.synthetic === true,
      req.body.recordingRequestId,
    ),
  ),
);
app.post("/api/sessions/:id/discard-incomplete", (req, res) =>
  res.json(service.abandonIncomplete(req.params.id, req.body.deviceId)),
);
app.get("/api/sessions/:id/images/:card", (req, res) => {
  const s = service.read(req.params.id),
    p = service.pack(s),
    card = s.part === 2 ? p.p2[s.cardId] : s.part === 3 ? p.p3 : undefined;
  if (!card || card.id !== req.params.card)
    throw new DomainError("ASSET_UNAVAILABLE", 404);
  res.type("jpeg").send(readFileSync(`content/private/images/${card.id}.jpg`));
});
app.post("/api/sessions/:id/takeover", (req, res) => {
  if (typeof req.body.deviceId !== "string" || !req.body.deviceId)
    throw new DomainError("INVALID_DEVICE");
  res.json(service.takeover(req.params.id, req.body.deviceId));
});
app.post("/api/sessions/:id/exclude", (req, res) =>
  res.json(service.exclude(req.params.id, req.body.turnId)),
);
app.get("/api/sessions/:id/diagnostics", (req, res) =>
  res.json(service.diagnostics(req.params.id)),
);
app.delete("/api/sessions/:id", (req, res) => {
  service.delete(req.params.id);
  res.json({ deleted: true });
});
app.use("/api/recordings/:rid", (req, res, next) => {
  try {
    const r = service.recording(req.params.rid);
    const s = service.authorize(r.session, token(req));
    if (req.method !== "GET" && req.headers["x-device-id"] !== s.deviceId)
      throw new DomainError("DEVICE_TAKEN_OVER", 409);
    next();
  } catch (e) {
    next(e);
  }
});
app.put(
  "/api/recordings/:rid/chunks/:seq",
  express.raw({ type: "application/octet-stream", limit: "5mb" }),
  (req, res) =>
    res.json(
      service.chunk(
        req.params.rid,
        Number(req.params.seq),
        req.body,
        req.headers["x-chunk-sha256"] as string,
      ),
    ),
);
app.post("/api/recordings/:rid/finalize", (req, res) =>
  res.json(service.finalize(req.params.rid, req.body.count, req.body.duration)),
);
app.get("/api/recordings/:rid/audio", (req, res) => {
  const r = service.recording(req.params.rid);
  if (!r.finalized || r.synthetic)
    throw new DomainError("AUDIO_UNAVAILABLE", 404);
  const rows = service.db
    .prepare("SELECT data FROM chunks WHERE recording=? ORDER BY seq")
    .all(r.id) as { data: Uint8Array }[];
  res.type(r.mime).send(Buffer.concat(rows.map((x) => Buffer.from(x.data))));
});
app.use(
  (
    err: Error,
    _req: express.Request,
    res: express.Response,
    _next: express.NextFunction,
  ) => {
    res
      .status(
        err instanceof DomainError
          ? err.status
          : err instanceof ProviderError
            ? 503
            : 500,
      )
      .json({
        error:
          err instanceof DomainError || err instanceof ProviderError
            ? err.code
            : "INTERNAL_ERROR",
      });
  },
);
setInterval(async () => {
  try {
    await service.runJobs();
  } catch {
    console.error(JSON.stringify({ error: "JOB_RUN_FAILED" }));
  }
}, 1000).unref();
app.listen(8787, "127.0.0.1", () =>
  console.log("PET local service: http://127.0.0.1:8787"),
);
