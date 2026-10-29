/** Production UI, synthetic images/audio, in-memory database: no live API calls. */
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";

const output = "output/library-browser";
mkdirSync(output, { recursive: true });
const picture = spawnSync(
  ffmpeg.path,
  [
    "-v",
    "error",
    "-f",
    "lavfi",
    "-i",
    "testsrc=size=640x400",
    "-frames:v",
    "1",
    "-f",
    "image2pipe",
    "-vcodec",
    "png",
    "pipe:1",
  ],
  { windowsHide: true },
).stdout;
const settings = new ProviderSettingsStore(".local", {}, false);
settings.update({
  enabled: true,
  adultOrSyntheticOnly: true,
  keys: { gemini: "fake-library-browser" },
});
let calls = 0;
const service = new Service(":memory:", settings, async () => {
  calls++;
  return new Response(
    JSON.stringify({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            {
              type: "audio",
              data: pcmWav(Buffer.alloc(16000), 16000).toString("base64"),
            },
          ],
        },
      ],
    }),
  );
});
let working: Promise<void> = Promise.resolve();
const timer = setInterval(() => {
  working = service.speechJobs.tick();
  void working.catch(() => {});
}, 100);
const server = createApp(service).listen(0, "127.0.0.1");
await once(server, "listening");
const port = (server.address() as { port: number }).port;
const front = await preview({
  configFile: "apps/web/vite.config.ts",
  preview: {
    host: "127.0.0.1",
    port: 5175,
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
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
  ],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("response", (r) => {
  if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`);
});
try {
  await page.goto("http://127.0.0.1:5175/#/library");
  await expect(page.locator(".library-card")).toHaveCount(18);
  await page.getByRole("button", { name: "新建 Part 2", exact: true }).click();
  await page.getByLabel("题名", { exact: true }).fill("浏览器测试照片");
  await page
    .getByLabel("选择题图文件")
    .setInputFiles({
      name: "photo.png",
      mimeType: "image/png",
      buffer: picture,
    });
  await expect(page.locator(".library-upload img")).toBeVisible();
  await page
    .getByLabel("考官台词（英文）")
    .fill("Please describe this colourful photograph.");
  await page.getByRole("button", { name: "预览练习", exact: true }).click();
  await expect(
    page.locator("dialog[open] .library-preview-image img"),
  ).toBeVisible();
  await expect(page.locator("dialog[open] .library-script")).toHaveCount(0);
  await page.getByLabel("显示台词").check();
  await expect(page.locator("dialog[open] .library-script")).toContainText(
    "colourful photograph",
  );
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await page.getByRole("button", { name: "保存并启用", exact: true }).click();
  await expect(page.locator(".library-editor")).toHaveCount(0);
  expect(calls).toBe(0);
  await page.getByRole("searchbox").fill("浏览器测试照片");
  let card = page.locator(".library-card");
  await expect(card).toHaveCount(1);
  await card.locator("summary").click();
  await card.getByRole("button", { name: "准备语音", exact: true }).click();
  await expect(page.locator(".library-plan-count strong")).toHaveText("1");
  await page.getByRole("button", { name: "生成缺失语音", exact: true }).click();
  await expect(card).toContainText("语音就绪");
  expect(calls).toBe(1);
  await card.getByRole("button", { name: "预览 / 试听", exact: true }).click();
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "试听", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "确认已试听", exact: true }),
  ).toBeEnabled();
  await page.getByRole("button", { name: "确认已试听", exact: true }).click();
  await page
    .locator("dialog[open]")
    .getByRole("button", { name: "关闭", exact: true })
    .click();
  await card.getByRole("button", { name: "加入题组", exact: true }).click();
  await page.getByRole("button", { name: "加入并替换", exact: true }).click();
  const q = service.library.list().find((q) => q.title === "浏览器测试照片")!;
  expect(service.library.sets()[0].p2Sides?.A).toBe(q.id);
  await card.getByRole("button", { name: "练习", exact: true }).click();
  await expect(page.getByLabel("图片描述时长")).toHaveValue("180");
  await page.getByRole("checkbox", { name: /本次为成人测试/ }).check();
  await page.getByRole("button", { name: "开始模拟", exact: true }).click();
  await expect
    .poll(() => {
      const row = service.db
        .prepare("SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1")
        .get() as { id: string } | undefined;
      return row ? service.read(row.id).phase : "none";
    })
    .toBe("RECORDING");
  expect(calls).toBe(1);
  await expect(page.getByAltText("当前练习原图")).toBeVisible();
  await page.screenshot({ path: `${output}/part2-practice.png` });
  await page.getByRole("button", { name: "题库", exact: true }).click();
  await expect(page.locator(".library-heading h1")).toHaveText("题库");
  await page.getByRole("button", { name: "新建 Part 3", exact: true }).click();
  await page.getByLabel("题名", { exact: true }).fill("浏览器测试讨论");
  await page
    .getByLabel("选择题图文件")
    .setInputFiles({
      name: "options.png",
      mimeType: "image/png",
      buffer: picture,
    });
  await expect(page.locator(".library-upload img")).toBeVisible();
  await page
    .getByLabel("任务情境（英文）")
    .fill("A friend is visiting your town.");
  await page
    .getByLabel("讨论目标（英文）")
    .fill("Decide which activity is best.");
  for (const [i, text] of ["visiting a museum", "having a picnic"].entries()) {
    await page
      .getByRole("button", { name: "＋ 添加选项", exact: true })
      .click();
    await page
      .getByRole("textbox", { name: `选项 ${i + 1}`, exact: true })
      .fill(text);
  }
  await page.getByRole("button", { name: "填入句式模板", exact: true }).click();
  await expect(page.getByLabel("考官台词（英文）")).toContainText(
    "talk together",
  );
  await page.screenshot({ path: `${output}/part3-editor.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `${output}/part3-editor-mobile.png`,
    fullPage: true,
  });
  await page.getByRole("button", { name: "保存并启用", exact: true }).click();
  await expect(page.locator(".library-editor")).toHaveCount(0);
  expect(calls).toBe(1);
  await page.getByRole("searchbox").fill("浏览器测试讨论");
  await page
    .locator(".library-card")
    .getByRole("button", { name: "练习", exact: true })
    .click();
  await page.getByRole("checkbox", { name: /本次为成人测试/ }).check();
  const before = (
    service.db.prepare("SELECT count(*) n FROM sessions").get() as { n: number }
  ).n;
  await page.getByRole("button", { name: "开始模拟", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "准备并开始", exact: true }),
  ).toBeVisible();
  expect(
    (
      service.db.prepare("SELECT count(*) n FROM sessions").get() as {
        n: number;
      }
    ).n,
  ).toBe(before);
  expect(calls).toBe(1);
  await page.screenshot({
    path: `${output}/preflight-mobile.png`,
    fullPage: true,
  });
  // Keep the real-time provider disconnected in this test; the existing voice browser suite covers Live.
  await page.getByRole("button", { name: "改用文字演示", exact: true }).click();
  await page.getByRole("button", { name: "开始练习", exact: true }).click();
  await expect(page.getByAltText("当前练习原图")).toBeVisible();
  await page.getByRole("button", { name: "题库", exact: true }).click();
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.screenshot({ path: `${output}/library.png`, fullPage: true });
  expect(errors).toEqual([]);
  console.log(
    "PASS: Part 2/3 editing, PNG upload, preview, speech preparation/listening, set assignment, cached practice, preflight without empty session and mobile layout",
  );
} finally {
  clearInterval(timer);
  await working;
  await browser.close();
  await new Promise<void>((resolve) => front.httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  service.db.close();
}
