import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";

const output = "output/records-browser";
mkdirSync(output, { recursive: true });
const settings = new ProviderSettingsStore(".local", {}, false);
settings.update({
  enabled: true,
  adultOrSyntheticOnly: true,
  selectedProvider: "gemini",
  keys: { gemini: "fixture" },
  voice: { enabled: false, live: false },
  transcription: { enabled: true, provider: "gemini" },
});
let assessmentCalls = 0;
let reviewCalls = 0;
let referenceCalls = 0;
const service: Service = new Service(
  ":memory:",
  settings,
  async (url, init): Promise<Response> => {
    if (!String(url).endsWith(":generateContent"))
      throw Error("Unexpected provider call");
    const body = JSON.parse(init!.body as string);
    const input = JSON.parse(body.contents[0].parts[0].text);
    if (input.assessment || input.task === "answer-reference") {
      if (input.task === "answer-reference") referenceCalls++;
      else reviewCalls++;
      if (
        body.contents[0].parts.some((p: any) =>
          p.inlineData?.mimeType.startsWith("audio/"),
        )
      )
        throw Error("Review must reuse assessment without re-uploading audio");
      const review = {
        summary:
          "你已经说清楚了人物在做什么。这次把观察按顺序连起来，用自己的话回答，不要背诵参考答案。",
        priorities: [
          {
            dimension: "discourseManagement",
            title: "把观察按顺序连起来",
            reason: "你说出了人物、动作和感受，可以再把它们说得更连贯。",
            action:
              "用 1 分钟重说，先介绍画面，再说动作，最后说感受，录一次再听。",
            turnIds: [s.turnId],
          },
        ],
        answers: [
          {
            turnId: s.turnId,
            strength: "你用现在进行时正确描述了踢球的动作。",
            improvedAnswer:
              "In this picture, I can see children playing football outside. They look happy.",
            referenceAnswer:
              "In this picture, I can see some children. They are playing football outside. They look happy.",
            whyBetter: "把活动和地点放在一起，听的人更容易跟上你的描述。",
            corrections: [
              {
                quote: "They are outside and they look happy.",
                better: "They are playing football outside. They look happy.",
                reason: "把地点接在动作后面，再单独说感受。",
              },
            ],
            phrases: [
              { english: "In this picture", chinese: "在这张图中" },
              { english: "They look happy", chinese: "他们看起来很开心" },
            ],
            retryTask:
              "合上参考回答，用 1 分钟按“人物—动作和地点—感受”的顺序重新描述这张图。",
            selfCheck: [
              "有没有介绍人物和动作？",
              "有没有说明地点？",
              "有没有用自己的话说？",
            ],
          },
        ],
      };
      const target = input.turns?.[0];
      const part3Answer = {
        turnId: target?.id,
        strength: "你接住了搭档关于乘车的话题。",
        improvedAnswer:
          "I agree. The bus is cheaper, so we could save some money.",
        referenceAnswer:
          "Yes, the bus is cheaper and convenient. Shall we choose it?",
        whyBetter: "接住搭档的观点，再补充一个选择公交车的理由。",
        corrections: [],
        phrases: [],
        retryTask: "用自己的话接住搭档的发言，并补充一个理由。",
        selfCheck: ["有没有回应搭档？", "有没有给出理由？"],
      };
      const answer = target?.part === 3 ? part3Answer : review.answers[0];
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    text: JSON.stringify(
                      input.task === "answer-reference"
                        ? answer
                        : review,
                    ),
                  },
                ],
              },
            },
          ],
        }),
      );
    }
    assessmentCalls++;
    if (
      body.contents[0].parts.filter(
        (p: any) => p.inlineData?.mimeType === "audio/wav",
      ).length !== 2
    )
      throw Error("Assessment must send both candidate recordings");
    const ref = {
      turnId: s.turnId,
      quote: "I can see children playing football.",
      assetId: null,
      startMs: null,
      endMs: null,
    };
    const scored = {
      score: 3,
      reason: "动作描述清楚，可补充更多细节。",
      evidence: [ref],
    };
    const report = {
      summary: "能够清楚描述图片中的活动。",
      nextPracticeTarget: "下次增加一个描述人物的细节。",
      dimensions: {
        grammarVocabulary: scored,
        discourseManagement: scored,
        pronunciation: {
          score: 3.5,
          reason: "主要词语可辨。",
          evidence: [
            {
              turnId: s.turnId,
              quote: "",
              assetId: `recording:${ids[0]}`,
              startMs: 100,
              endMs: 500,
            },
          ],
        },
        interactiveCommunication: {
          score: null,
          reason: "本次为看图独白，无搭档互动。",
          evidence: [],
        },
      },
    };
    return new Response(
      JSON.stringify({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: JSON.stringify(report) }] },
          },
        ],
      }),
    );
  },
);
const wav = pcmWav(Buffer.alloc(32000), 16000);
const created = service.create("SET-00", "test", "single", 2, "A", false, {
    providerMode: "api",
  }),
  s = service.read(created.state.id);
s.phase = "PROMPT";
service.save(s);
const prompt = service.conversations.list(s.id)[0];
service.db
  .prepare("INSERT INTO speech_assets VALUES(?,?,?,?,?)")
  .run("fixture", wav, prompt.text, "fixture", "fixture");
service.conversations.patch(s.id, prompt.id, {
  status: "completed",
  audioId: "fixture",
});
const ids = [randomUUID(), randomUUID()];
for (const rid of ids) {
  service.db
    .prepare(
      "INSERT INTO recordings(id,session,turn,mime,finalized,count,duration,synthetic) VALUES(?,?,?,?,1,1,1000,0)",
    )
    .run(rid, s.id, s.turnId, "audio/wav");
  service.db
    .prepare("INSERT INTO chunks VALUES(?,?,?,?)")
    .run(rid, 0, "fixture", wav);
}
s.turns.push({
  id: s.turnId,
  part: 2,
  questionId: s.cardId,
  status: "answered",
  text: "In this picture, I can see children playing football. They are outside and they look happy.",
  recordingIds: ids,
  synthetic: false,
  excluded: false,
  followup: false,
});
s.phase = "FINISHED";
service.save(s);
const other = service.create("SET-01", "test", "single", 1, "A", true),
  old = service.read(other.state.id);
old.phase = "FINISHED";
old.endedEarly = true;
service.save(old);
const discussion = service.create("SET-00", "test", "single", 3, "A", false, {
    providerMode: "api",
  }),
  pair = service.read(discussion.state.id),
  task = service.pack(pair).p3;
pair.phase = "PROMPT";
service.save(pair);
for (const [index, text] of [
  "I prefer the bus.",
  "Yes, it is cheaper.",
].entries()) {
  pair.turns.push({
    id: `discussion-turn-${index}`,
    part: 3,
    questionId: task.id,
    status: "answered",
    text,
    recordingIds: [],
    synthetic: false,
    excluded: false,
    followup: false,
  });
  if (index === 0) {
    // Keep the partner between the two candidate turns in the conversation log.
    service.save(pair);
    service.conversations.put(pair.id, {
      id: "discussion-partner",
      role: "partner",
      part: 3,
      questionId: task.id,
      text: "I agree. The bus is convenient.",
      source: "model",
      status: "completed",
      createdAt: Date.now(),
      playedMs: 0,
      recordingIds: [],
    });
  }
}
pair.phase = "FINISHED";
service.save(pair);
const server = createApp(service).listen(0, "127.0.0.1");
await once(server, "listening");
const port = (server.address() as { port: number }).port;
const front = await preview({
  configFile: "apps/web/vite.config.ts",
  preview: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${port}`,
        headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:5173" },
      },
    },
  },
});
const browser = await chromium.launch({
  channel: process.env.PET_BROWSER_CHANNEL ?? "msedge",
  headless: true,
  args: [
    "--use-fake-device-for-media-stream",
    "--use-fake-ui-for-media-stream",
  ],
});
const page = await browser.newPage({
  viewport: { width: 1280, height: 1000 },
  acceptDownloads: true,
  permissions: ["microphone"],
});
const errors: string[] = [];
let expectedRetryFailure = false;
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (
    expectedRetryFailure &&
    r.status() === 503 &&
    r.url().includes("/retries/")
  )
    return;
  if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
});
await page.addInitScript(() => {
  const native = navigator.mediaDevices.getUserMedia.bind(
    navigator.mediaDevices,
  );
  const state = window as unknown as {
    denyRetryMic: boolean;
    retryStreams: MediaStream[];
  };
  state.retryStreams = [];
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    if (state.denyRetryMic)
      throw new DOMException("Test denial", "NotAllowedError");
    const stream = await native(constraints);
    state.retryStreams.push(stream);
    return stream;
  };
});
try {
  await page.goto("http://127.0.0.1:5174/#/records");
  await expect(page.locator(".record-card")).toHaveCount(3);
  await page.getByRole("searchbox").fill("no matching record");
  await expect(page.locator(".record-card")).toHaveCount(0);
  await page.getByRole("searchbox").fill("");
  await page.getByLabel("筛选练习状态").selectOption("completed");
  await expect(page.locator(".record-card")).toHaveCount(2);
  await page.screenshot({ path: `${output}/list.png`, fullPage: true });
  await page.locator(`.record-card[href="#/records/${s.id}"]`).click();
  await expect(
    page.getByRole("button", { name: "导出评分材料", exact: true }),
  ).toBeVisible();
  await expect(page.locator(".record-entry.candidate")).toHaveCount(1);
  await expect(
    page.getByRole("button", { name: "直接评分", exact: true }),
  ).toBeEnabled();
  expect(assessmentCalls).toBe(0);
  const reference = page.getByRole("region", {
    name: "逐题参考与改进",
    exact: true,
  });
  await reference
    .getByRole("button", { name: "查看参考与改进", exact: true })
    .click();
  expect(referenceCalls).toBe(0);
  await reference
    .getByRole("button", { name: "生成本题参考", exact: true })
    .click();
  await expect(reference.locator(".review-improved p")).toContainText(
    "children playing football outside",
  );
  expect(assessmentCalls).toBe(0);
  expect(referenceCalls).toBe(1);
  await expect(reference.locator(".review-reference")).not.toHaveAttribute(
    "open",
    "",
  );
  await reference.locator(".review-reference summary").click();
  await expect(reference.locator(".review-reference p")).toBeVisible();
  await reference
    .getByRole("button", { name: "查看本题原图", exact: true })
    .click();
  await expect(reference.getByAltText("查看本题原图")).toBeVisible();
  await reference.screenshot({ path: `${output}/reference.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await reference.screenshot({ path: `${output}/reference-mobile.png` });
  if (
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  )
    throw Error("Reference mobile overflow");
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.evaluate(() => {
    (window as unknown as { denyRetryMic: boolean }).denyRetryMic = true;
  });
  await reference
    .getByRole("button", { name: "再答一次", exact: true })
    .click();
  await expect(reference.getByRole("alert")).toHaveText(
    "请允许麦克风访问后再试。",
  );
  await expect(
    reference.getByRole("button", { name: "收起", exact: true }),
  ).toBeEnabled();
  await page.evaluate(() => {
    (window as unknown as { denyRetryMic: boolean }).denyRetryMic = false;
  });
  await reference
    .getByRole("button", { name: "再答一次", exact: true })
    .click();
  await expect(reference.getByRole("status")).toContainText("录音中");
  await expect(reference.locator(".review-improved")).toHaveCount(0);
  await expect(reference.getByAltText("查看本题原图")).toBeVisible();
  await expect(reference.getByRole("status")).toContainText("0:01", {
    timeout: 5000,
  });
  expectedRetryFailure = true;
  await page.route(
    "**/api/records/*/retries/*",
    (route) =>
      route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "INTERNAL_ERROR" }),
      }),
    { times: 1 },
  );
  await reference
    .getByRole("button", { name: "完成并保存", exact: true })
    .click();
  await expect(reference.getByRole("alert")).toContainText("录音尚未保存");
  expectedRetryFailure = false;
  await expect(reference.getByLabel("尚未保存的重练录音")).toBeVisible();
  expect(
    await page.evaluate(() =>
      (window as unknown as { retryStreams: MediaStream[] }).retryStreams.every(
        (s) => s.getTracks().every((t) => t.readyState === "ended"),
      ),
    ),
  ).toBe(true);
  await reference
    .getByRole("button", { name: "重试保存", exact: true })
    .click();
  await expect(
    reference.getByRole("button", { name: "第 1 次重练", exact: false }),
  ).toBeVisible();
  await reference
    .getByRole("button", { name: "第 1 次重练", exact: false })
    .click();
  await expect(
    reference.getByLabel("第 1 次重练", { exact: false }),
  ).toBeVisible();
  await expect
    .poll(() =>
      reference
        .getByLabel("第 1 次重练", { exact: false })
        .evaluate((node) => (node as HTMLAudioElement).readyState),
    )
    .toBeGreaterThanOrEqual(1);
  await reference.screenshot({ path: `${output}/reference-retry.png` });
  expect(referenceCalls).toBe(1);
  await reference
    .getByRole("button", { name: "查看参考与改进", exact: true })
    .click();
  await page.getByRole("button", { name: "直接评分", exact: true }).click();
  await expect(
    page.getByText("能够清楚描述图片中的活动。", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("3.5 / 5", { exact: true })).toBeVisible();
  await expect(page.getByText("未评", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "回听依据", exact: false }).click();
  await expect(page.locator(".record-entry.candidate audio")).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator(".record-entry.candidate audio")
        .evaluate((node) => (node as HTMLAudioElement).currentTime),
    )
    .toBeCloseTo(0.1, 1);
  expect(assessmentCalls).toBe(1);
  expect(reviewCalls).toBe(0);
  await page.getByRole("button", { name: "生成复习建议", exact: true }).click();
  const review = page.getByRole("region", { name: "复习与提高", exact: true });
  await expect(
    review.getByText("你用现在进行时正确描述了踢球的动作。", { exact: true }),
  ).toBeVisible();
  await expect(review.locator("blockquote")).toHaveText(s.turns[0].text);
  await expect(
    review.getByRole("heading", { name: "参考回答", exact: true }),
  ).toBeVisible();
  await expect(
    review.getByRole("heading", { name: "合上答案再说一次", exact: true }),
  ).toBeVisible();
  expect(reviewCalls).toBe(1);
  const reviewDownload = page.waitForEvent("download");
  await review.getByRole("button", { name: "下载复习单", exact: true }).click();
  await (await reviewDownload).saveAs(`${output}/review.md`);
  const reviewText = readFileSync(`${output}/review.md`, "utf8");
  if (
    !reviewText.includes(s.turns[0].text) ||
    !reviewText.includes("### 参考回答") ||
    !reviewText.includes("- [ ] 有没有用自己的话说？")
  )
    throw Error(
      "Review download must retain original, reference answer and retry checks",
    );
  await review.screenshot({ path: `${output}/review.png` });
  await page.getByText("查看原题图片", { exact: true }).click();
  await expect(page.getByAltText("Part 2 原题图片")).toBeVisible();
  await page
    .locator(".record-entry.examiner")
    .getByRole("button", { name: "回听", exact: true })
    .click();
  await expect(page.locator(".record-entry.examiner audio")).toBeVisible();
  const candidate = page.locator(".record-entry.candidate");
  await expect(candidate.locator(".record-question")).toHaveCount(1);
  await candidate
    .getByRole("button", { name: "回听", exact: true })
    .nth(1)
    .click();
  await expect(candidate.locator("audio")).toBeVisible();
  await expect(page.locator(".record-entry.examiner audio")).toHaveCount(0);
  const audioDownload = page.waitForEvent("download");
  await candidate
    .getByRole("button", { name: "下载录音", exact: true })
    .first()
    .click();
  const audio = await audioDownload;
  await audio.saveAs(`${output}/answer.wav`);
  if (!readFileSync(`${output}/answer.wav`).equals(wav))
    throw Error("Original audio changed on export");
  await page.getByLabel("导出录音格式").selectOption("wav");
  const zipDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "导出评分材料", exact: true }).click();
  const zip = await zipDownload;
  await zip.saveAs(`${output}/assessment.zip`);
  const files = unzipSync(readFileSync(`${output}/assessment.zip`)),
    manifest = JSON.parse(strFromU8(files["manifest.json"]));
  if (
    manifest.entries.find((e: any) => e.role === "candidate").assetIds
      .length !== 2 ||
    manifest.assets.length !== 4
  )
    throw Error("Missing recording or context");
  const mdDownload = page.waitForEvent("download");
  await page.getByRole("button", { name: "仅导出文本", exact: true }).click();
  await (await mdDownload).saveAs(`${output}/conversation.md`);
  await page.screenshot({ path: `${output}/detail.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: `${output}/detail-mobile.png`,
    fullPage: true,
  });
  await review.screenshot({ path: `${output}/review-mobile.png` });
  if (
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  )
    throw Error("Mobile horizontal overflow");
  await page.reload();
  await reference
    .getByRole("button", { name: "查看参考与改进", exact: true })
    .click();
  await expect(reference.locator(".review-improved p")).toContainText(
    "children playing football outside",
  );
  await expect(
    reference.getByRole("button", { name: "第 1 次重练", exact: false }),
  ).toBeVisible();
  expect(referenceCalls).toBe(1);
  await expect(candidate).toBeVisible();
  await expect(page.getByText("3.5 / 5", { exact: true })).toBeVisible();
  expect(assessmentCalls).toBe(1);
  await expect(
    review.getByRole("button", { name: "下载复习单", exact: true }),
  ).toBeVisible();
  expect(reviewCalls).toBe(1);
  await page.getByRole("link", { name: "全部练习记录", exact: false }).click();
  await expect(page.locator(".record-card")).toHaveCount(3);
  await page.locator(`.record-card[href="#/records/${pair.id}"]`).click();
  await expect(page.locator(".record-entry.candidate")).toHaveCount(2);
  await expect(page.locator(".record-question")).toHaveCount(0);
  await expect(page.locator(".record-entry.examiner .record-text")).toHaveText(
    task.intro,
  );
  await expect(page.locator(".record-entry .record-text")).toHaveText([
    task.intro,
    "I prefer the bus.",
    "I agree. The bus is convenient.",
    "Yes, it is cheaper.",
  ]);
  await page.screenshot({
    path: `${output}/discussion-mobile.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 1000 });
  await page.screenshot({ path: `${output}/discussion.png`, fullPage: true });
  await reference.getByRole("button", { name: "查看参考与改进", exact: true }).click();
  const rounds = reference.getByRole("region", { name: "Part 3 讨论" });
  const opening = rounds.getByRole("button", { name: "第 1 轮", exact: true });
  const reply = rounds.getByRole("button", { name: /第 2 轮 Yes, it is cheaper/ });
  await expect(rounds).not.toContainText(task.intro);
  await expect(opening).toHaveAttribute("aria-expanded", "true");
  await expect(rounds.getByText("搭档刚才说")).toHaveCount(0);
  await expect(rounds.getByRole("button", { name: "查看题图" })).toHaveCount(1);
  await rounds.getByRole("button", { name: "查看题图" }).click();
  await expect(rounds.getByAltText("查看题图")).toBeVisible();
  await reply.click();
  await expect(rounds.getByAltText("查看题图")).toBeVisible();
  await expect(rounds.locator(".answer-partner")).toContainText("I agree. The bus is convenient.");
  await rounds.getByRole("button", { name: "收起题图" }).click();
  await expect(rounds.getByAltText("查看题图")).toHaveCount(0);
  await rounds.getByRole("button", { name: "生成这轮参考" }).click();
  await expect(rounds.locator(".review-improved")).toContainText("we could save some money");
  await expect(rounds.locator(".review-reference")).toHaveCount(0);
  await expect(rounds.getByRole("button", { name: "再答一次" })).toBeVisible();
  await reference.screenshot({ path: `${output}/part3-reference.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  await reference.screenshot({ path: `${output}/part3-reference-mobile.png` });
  if (await page.evaluate(() => document.documentElement.scrollWidth > innerWidth))
    throw Error("Part 3 reference mobile overflow");
  await rounds.getByRole("button", { name: "再答一次" }).click();
  await expect(rounds.getByRole("status")).toContainText("录音中");
  await expect(rounds.locator(".review-improved")).toHaveCount(0);
  await expect(rounds.getByText("用自己的话接住搭档的发言，并补充一个理由。")).toBeVisible();
  await expect(rounds.getByRole("status")).toContainText("0:01", { timeout: 5000 });
  await rounds.getByRole("button", { name: "完成并保存" }).click();
  await expect(rounds.getByRole("button", { name: /第 1 次重练/ })).toBeVisible();
  expect(referenceCalls).toBe(2);
  await page.getByRole("link", { name: "全部练习记录", exact: false }).click();
  await page.getByRole("link", { name: "返回练习", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "练习记录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "练习记录", exact: true }).click();
  await expect(page.locator(".record-card")).toHaveCount(3);
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "PASS: independent per-answer references before scoring, folded examples, desktop/mobile comparison, microphone denial recovery, hidden samples while recording, failed-save recovery, released microphone, persisted retry playback without extra model calls; existing assessment, review, exports and navigation also pass. No real API calls.",
  );
} catch (e) {
  await page.screenshot({ path: `${output}/failure.png`, fullPage: true });
  throw e;
} finally {
  await browser.close();
  await new Promise<void>((r) => front.httpServer.close(() => r()));
  await new Promise<void>((r) => server.close(() => r()));
  service.db.close();
}
