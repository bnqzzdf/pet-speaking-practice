import express from "express";
import { createSession, DomainError } from "../../packages/exam-core/index.ts";
import type { Service } from "./service.ts";

export function libraryRoutes(service: Service) {
  const router = express.Router();
  router.use((req, res, next) => {
    if (
      req.headers["x-pet-library"] !== "1" ||
      req.headers["sec-fetch-site"] === "cross-site"
    ) {
      res.status(403).json({ error: "LOCAL_LIBRARY_REQUIRED" });
      return;
    }
    next();
  });
  const plan = (body: Record<string, unknown>) => {
    let texts: string[] = [],
      contentVersion: string | undefined;
    if (body.practice === true) {
      const pack = service.packs.find((p) => p.id === body.setId);
      if (
        !pack ||
        !["full", "single"].includes(String(body.mode)) ||
        ![1, 2, 3, 4].includes(Number(body.part)) ||
        !["A", "B"].includes(String(body.side)) ||
        (pack.singlePart &&
          (body.mode !== "single" || body.part !== pack.singlePart))
      )
        throw new DomainError("INVALID_SETUP");
      const s = createSession(
        "preview",
        pack,
        "preview",
        body.mode as "single" | "full",
        Number(body.part),
        body.side as "A" | "B",
      );
      texts = service.conversations.scripts(s, pack);
      contentVersion = pack.version;
    } else if (body.setId) {
      const pack = service.packs.find((p) => p.id === body.setId);
      if (!pack) throw new DomainError("INVALID_SETUP");
      texts = [...pack.p1, ...pack.p4].flatMap((q) => [
        q.text,
        ...(q.followup ? [q.followup] : []),
      ]);
      texts.push(...Object.values(pack.p2).map((q) => q.intro));
      if (pack.singlePart !== 2) texts.push(pack.p3.intro);
    } else if (body.all === true) {
      // Include legacy Part 1/4 and both Part 2 sides, as well as independent questions.
      for (const p of service.packs) {
        texts.push(
          ...[...p.p1, ...p.p4].flatMap((q) => [
            q.text,
            ...(q.followup ? [q.followup] : []),
          ]),
        );
        texts.push(...Object.values(p.p2).map((q) => q.intro));
        if (p.singlePart !== 2) texts.push(p.p3.intro);
      }
    } else if (
      Array.isArray(body.questionIds) &&
      body.questionIds.length <= 1000
    ) {
      texts = body.questionIds.map((id) => {
        if (typeof id !== "string") throw new DomainError("INVALID_QUESTION");
        return service.library.get(id).intro;
      });
    } else throw new DomainError("INVALID_SPEECH_JOB");
    if (!texts.length || texts.some((t) => !t.trim()))
      throw new DomainError("QUESTION_INCOMPLETE");
    return {
      ...service.conversations.plan(service.providers.speechProfile(), texts),
      contentVersion,
      configVersion: service.providers.view().configVersion,
    };
  };
  router.get("/questions", (_req, res) => {
    const profile = service.providers.speechProfile();
    const jobs = service.speechJobs
      .list()
      .filter((j) => JSON.stringify(j.profile) === JSON.stringify(profile));
    res.json(
      service.library.list().map((q) => {
        const audioId = q.intro
          ? service.conversations.cached(profile, q.intro)
          : null;
        const review = audioId
          ? (service.db
              .prepare("SELECT reviewed_at FROM speech_reviews WHERE audio=?")
              .get(audioId) as { reviewed_at: number } | undefined)
          : undefined;
        const job = jobs.find((j) => j.items.some((i) => i.text === q.intro));
        const speechStatus = audioId
          ? "ready"
          : job && ["queued", "running"].includes(job.status)
            ? "preparing"
            : job?.status === "failed"
              ? "failed"
              : service.db
                    .prepare(
                      "SELECT 1 FROM speech_assets WHERE text IN (SELECT json_extract(data,'$.intro') FROM library_question_versions WHERE id=?) LIMIT 1",
                    )
                    .get(q.id)
                ? "outdated"
                : "missing";
        return {
          ...q,
          audioId,
          speechStatus,
          reviewedAt: review?.reviewed_at ?? null,
        };
      }),
    );
  });
  router.post("/questions", (req, res) =>
    res.status(201).json(service.library.save(req.body)),
  );
  router.put("/questions/:id", (req, res) =>
    res.json(service.library.save(req.body, req.params.id)),
  );
  router.post(
    "/assets",
    express.raw({
      type: [
        "image/jpeg",
        "image/png",
        "image/webp",
        "application/octet-stream",
      ],
      limit: "10mb",
    }),
    (req, res) => res.status(201).json(service.library.upload(req.body)),
  );
  router.get("/assets/:id", (req, res) => {
    const asset = service.library.asset(req.params.id);
    res.type(asset.mime).send(Buffer.from(asset.data));
  });
  router.get("/sets", (_req, res) =>
    res.json(
      service.library.sets().map((p) => ({
        id: p.id,
        title: p.title,
        version: p.version,
        p2Sides: p.p2Sides,
        p3: p.p3.id,
        available: [...Object.keys(p.p2), p.p3.id].every(
          (id) => service.library.get(id).status !== "archived",
        ),
      })),
    ),
  );
  router.post("/sets/:id/questions", (req, res) =>
    res.json(
      service.library.setQuestion(
        req.params.id,
        req.body.questionId,
        req.body.side,
        req.body.version,
      ),
    ),
  );
  router.post("/speech/plan", (req, res) => res.json(plan(req.body)));
  router.post("/speech/jobs", (req, res) => {
    const current = plan(req.body);
    if (
      req.body.configVersion !== current.configVersion ||
      (req.body.contentVersion &&
        req.body.contentVersion !== current.contentVersion)
    )
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    // Plan confirmation cannot silently generate newly-edited text.
    if (
      JSON.stringify(req.body.keys) !==
      JSON.stringify(current.items.map((i) => i.key))
    )
      throw new DomainError("QUESTION_VERSION_CONFLICT", 409);
    res
      .status(202)
      .json(
        service.speechJobs.create(
          current,
          req.body.requestId,
          req.body.force === true,
        ),
      );
  });
  router.get("/speech/jobs", (_req, res) =>
    res.json(service.speechJobs.list().slice(0, 30)),
  );
  router.get("/speech/jobs/:id", (req, res) =>
    res.json(service.speechJobs.get(req.params.id)),
  );
  router.post("/speech/jobs/:id/cancel", (req, res) =>
    res.json(service.speechJobs.cancel(req.params.id)),
  );
  router.post("/speech/jobs/:id/retry", (req, res) =>
    res.json(service.speechJobs.retry(req.params.id, req.body.requestId)),
  );
  router.get("/speech/assets/:id", (req, res) =>
    res.type("audio/wav").send(service.conversations.asset(req.params.id)),
  );
  router.post("/speech/assets/:id/review", (req, res) => {
    service.conversations.review(req.params.id);
    res.json({ reviewed: true });
  });
  return router;
}
