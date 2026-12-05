import express from "express";
import { libraryRoutes } from "./library-http.ts";
import { Service } from "./service.ts";
import { DomainError, type Event } from "../../packages/exam-core/index.ts";
import { ProviderError } from "../../packages/ai-adapters/providers.ts";
import { PracticeRecords } from "./records.ts";
import type { ExportFormat } from "../../packages/api-contracts/records.ts";

export function createApp(service: Service) {
  const app = express();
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
  app.use("/api/library", libraryRoutes(service));
  const records = new PracticeRecords(service);
  // This local library also covers old sessions whose browser token was lost.
  // A custom header prevents cross-origin forms, images and navigations from reading it.
  app.use("/api/records", (req, res, next) => {
    if (
      req.headers["x-pet-records"] !== "1" ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      res.status(403).json({ error: "LOCAL_RECORDS_REQUIRED" });
      return;
    }
    next();
  });
  const exportFormat = (value: unknown): ExportFormat => {
    if (value === undefined || value === "original") return "original";
    if (value === "wav") return "wav";
    throw new DomainError("INVALID_EXPORT_FORMAT");
  };
  app.get("/api/records", (_req, res) => res.json(records.list()));
  app.get("/api/records/:id", (req, res) =>
    res.json(records.detail(req.params.id)),
  );
  app.get("/api/records/:id/assessment", (req, res) =>
    res.json(service.assessments.view(req.params.id)),
  );
  app.post("/api/records/:id/assessment", async (req, res) =>
    res.json(await service.assessments.generate(req.params.id)),
  );
  app.post("/api/records/:id/review", async (req, res) =>
    res.json(await service.assessments.generateReview(req.params.id)),
  );
  app.get("/api/records/:id/references", (req, res) =>
    res.json(service.answerPractice.view(req.params.id)),
  );
  app.post("/api/records/:id/references/:turnId", async (req, res) =>
    res.json(await service.answerPractice.generate(req.params.id, req.params.turnId)),
  );
  app.post("/api/records/:id/retries/:turnId",
    express.raw({ type: "audio/*", limit: "16mb" }), (req, res) =>
      res.json(service.answerPractice.saveRetry(req.params.id, req.params.turnId,
        String(req.headers["x-pet-retry-id"] ?? ""), Number(req.headers["x-pet-duration-ms"]),
        String(req.headers["content-type"] ?? ""), req.body)),
  );
  app.get("/api/records/:id/retries/:retryId/audio", (req, res) => {
    const file = service.answerPractice.retryFile(req.params.id, req.params.retryId);
    res.type(file.mime).send(file.data);
  });
  app.get("/api/records/:id/transcript", (req, res) => {
    const detail = records.detail(req.params.id);
    res
      .attachment(`PET-${detail.summary.id.slice(0, 8)}-conversation.md`)
      .type("text/markdown")
      .send(records.markdown(detail));
  });
  app.get("/api/records/:id/export", async (req, res) => {
    const bundle = await records.bundle(
      req.params.id,
      exportFormat(req.query.format),
    );
    res.attachment(bundle.filename).type("application/zip").send(bundle.data);
  });
  app.get("/api/records/:id/files/:assetId", async (req, res) => {
    const file = await records.file(
      req.params.id,
      req.params.assetId,
      exportFormat(req.query.format),
    );
    if (req.query.download === "1")
      res.attachment(file.filename.split("/").at(-1)!);
    res.type(file.mimeType).send(file.data);
  });
  app.get("/api/health", (_req, res) =>
    res.json({
      mode: "local-technical-prototype",
      provider: service.providers.view().enabled ? "configured" : "disabled",
      contentVersion: "pet-local-0.1.0",
    }),
  );
  app.get("/api/sets", (_req, res) =>
    res.json(
      service.packs.map((p) => ({
        id: p.id,
        title: p.title,
        singlePart: p.singlePart,
      })),
    ),
  );
  app.get("/api/provider-settings", (_req, res) =>
    res.json(service.providers.view()),
  );
  app.put("/api/provider-settings", (req, res) =>
    res.json(service.providers.update(req.body)),
  );
  app.post("/api/provider-settings/test", async (req, res) =>
    res.json(await service.providers.test(req.body.provider, service.fetcher)),
  );
  app.post("/api/provider-settings/models", async (req, res) =>
    res.json(
      await service.providers.listModels(
        req.body?.provider,
        typeof req.body?.endpoint === "string" ? req.body.endpoint : undefined,
        service.fetcher,
      ),
    ),
  );
  app.post("/api/provider-settings/test-realtime", async (_req, res) =>
    res.json(await service.providers.testRealtime()),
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
        },
        b.part2Seconds,
        b.contentVersion,
        b.requirePrepared === true ? b.configVersion : undefined,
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
  app.get("/api/sessions/:id/speech/manifest", (req, res) => {
    const s = service.read(req.params.id);
    res.json({
      count: service.conversations.scripts(s, service.pack(s)).length,
    });
  });
  app.post("/api/sessions/:id/speech/prepare", async (req, res) => {
    const s = service.read(req.params.id);
    if (
      req.headers["x-device-id"] !== s.deviceId ||
      s.phase === "FINISHED" ||
      s.phase === "PAUSED"
    )
      throw new DomainError("INVALID_SPEECH_STATE");
    const scripts = service.conversations.scripts(s, service.pack(s));
    if (!Number.isInteger(req.body.index) || !scripts[req.body.index])
      throw new DomainError("INVALID_SCRIPT");
    await service.conversations.speech(s, scripts[req.body.index], "examiner");
    res.json({ prepared: true });
  });
  app.post("/api/sessions/:id/speech", async (req, res) => {
    const s = service.read(req.params.id);
    if (
      req.headers["x-device-id"] !== s.deviceId ||
      req.body.utteranceId !== s.utteranceId ||
      !["PROMPT", "PARTNER_PLAYING"].includes(s.phase)
    )
      throw new DomainError("INVALID_SPEECH_STATE");
    service.conversations.sync(s, service.pack(s));
    const m = service.conversations.get(s.id, s.utteranceId)!;
    const audio = await service.conversations.speech(
      s,
      m.text,
      m.role === "partner" ? "partner" : "examiner",
    );
    const now = service.read(s.id);
    if (
      now.epoch !== s.epoch ||
      now.utteranceId !== s.utteranceId ||
      now.deviceId !== s.deviceId ||
      now.phase !== s.phase
    )
      throw new DomainError("STALE_EPOCH", 409);
    service.conversations.patch(s.id, m.id, { audioId: audio.id });
    res.type("audio/wav").send(audio.data);
  });
  app.get("/api/sessions/:id/messages/:messageId/audio", (req, res) => {
    res
      .type("audio/wav")
      .send(service.conversations.audio(req.params.id, req.params.messageId));
  });
  app.get("/api/sessions/:id/messages", (req, res) =>
    res.json(service.conversations.list(req.params.id)),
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
    const image = service.library.image(card);
    res.type(image.mime).send(image.data);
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
    res.json(
      service.finalize(req.params.rid, req.body.count, req.body.duration),
    ),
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
  app.use("/api", (_req, res) =>
    res.status(404).json({ error: "LOCAL_API_ROUTE_UNAVAILABLE" }),
  );
  app.use(
    (
      err: Error,
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      if (/^\/api\/records\/[^/]+\/(assessment|review)$/.test(_req.path))
        console.error(
          JSON.stringify({
            time: new Date().toISOString(),
            path: _req.path,
            error:
              err instanceof DomainError || err instanceof ProviderError
                ? err.code
                : "INTERNAL_ERROR",
            ...(err instanceof ProviderError && err.diagnostics
              ? { diagnostics: err.diagnostics }
              : {}),
          }),
        );
      res
        .status(
          err instanceof DomainError
            ? err.status
            : (err as { type?: string }).type === "entity.too.large"
              ? 413
              : err instanceof ProviderError
                ? 503
                : 500,
        )
        .json({
          error:
            err instanceof DomainError || err instanceof ProviderError
              ? err.code
              : (err as { type?: string }).type === "entity.too.large"
                ? /^\/api\/records\/[^/]+\/retries\//.test(_req.path)
                  ? "INVALID_RETRY_RECORDING"
                  : _req.path.startsWith("/api/library/imports")
                  ? "IMPORT_SIZE_LIMIT"
                  : "IMAGE_SIZE_LIMIT"
                : "INTERNAL_ERROR",
        });
    },
  );

  return app;
}
