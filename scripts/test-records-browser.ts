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
const service = new Service(
  ":memory:",
  new ProviderSettingsStore(".local", {}, false),
  async () => {
    throw Error("External providers forbidden in records test");
  },
);
const wav = pcmWav(Buffer.alloc(32000), 16000);
const created = service.create("SET-00", "test", "single", 2, "A"),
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
const discussion = service.create("SET-00", "test", "single", 3, "A", true),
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
    synthetic: true,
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
        headers: { host: "127.0.0.1:8787" },
      },
    },
  },
});
const browser = await chromium.launch({
  channel: process.env.PET_BROWSER_CHANNEL ?? "msedge",
  headless: true,
});
const page = await browser.newPage({
  viewport: { width: 1280, height: 1000 },
  acceptDownloads: true,
});
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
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
  if (
    await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)
  )
    throw Error("Mobile horizontal overflow");
  await page.reload();
  await expect(candidate).toBeVisible();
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
  await page.getByRole("link", { name: "全部练习记录", exact: false }).click();
  await page.getByRole("link", { name: "返回练习", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "练习记录", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "练习记录", exact: true }).click();
  await expect(page.locator(".record-card")).toHaveCount(3);
  if (errors.length) throw Error(errors.join("\n"));
  console.log(
    "PASS: library filters, persistent detail route, picture, inline playback, original audio download, WAV assessment ZIP, Markdown, mobile layout and practice navigation; no real API calls.",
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
