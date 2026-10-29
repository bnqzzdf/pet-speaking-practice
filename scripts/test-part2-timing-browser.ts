/** Real browser recording and accelerated clocks; in-memory storage and fake providers only. */
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";

const output = "output/part2-timing";
mkdirSync(output, { recursive: true });
const pcm = Buffer.alloc(16000 * 2 * 4);
for (let i = 0; i < pcm.length / 2; i++)
  pcm.writeInt16LE(
    Math.round(Math.sin((i * 2 * Math.PI * 220) / 16000) * 9000),
    i * 2,
  );
const wav = pcmWav(pcm, 16000);
const mic = resolve(output, "mic.wav");
writeFileSync(mic, wav);
const settings = new ProviderSettingsStore(".local", {}, false);
settings.update({
  enabled: true,
  adultOrSyntheticOnly: true,
  keys: { gemini: "fake-timing-key" },
});
const service = new Service(":memory:", settings, async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  return new Response(
    JSON.stringify({
      status: "completed",
      steps: [
        {
          type: "model_output",
          content: [
            body.response_format
              ? {
                  type: "audio",
                  data: pcmWav(pcm.subarray(0, 8000), 16000).toString("base64"),
                }
              : { type: "text", text: "I can see a child writing at a desk." },
          ],
        },
      ],
    }),
  );
});
function current() {
  const row = service.db
    .prepare("SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1")
    .get() as { id: string } | undefined;
  return row ? service.read(row.id) : undefined;
}
// Timing regression starts with a prepared examiner asset; library browser tests cover preparation.
await service.conversations.render(
  settings.speechProfile(),
  service.packs.find((p) => p.id === "SET-00")!.p2["P2-00A"].intro,
);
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
  channel: "msedge",
  headless: true,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${mic}`,
  ],
});
try {
  for (const [seconds, manual] of [
    [180, true],
    [60, false],
    [120, false],
    [180, false],
  ] as const) {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.clock.install();
    await page.goto("http://127.0.0.1:5174");
    await expect(page.getByLabel("图片描述时长")).toHaveValue("60");
    await page.locator('input[name="practice-part"][value="2"]').check();
    await expect(page.getByLabel("图片描述时长")).toHaveValue("180");
    if (seconds !== 180)
      await page.getByLabel("图片描述时长").selectOption(String(seconds));
    await page.getByRole("checkbox", { name: /本次为成人测试/ }).check();
    await page.getByRole("button", { name: "开始模拟" }).click();
    await expect
      .poll(() => current()?.phase, { timeout: 15000 })
      .toBe("RECORDING");
    await expect(
      page.getByText("说完可提前提交，到时自动提交", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("timer")).not.toHaveText("0:00");
    if (seconds > 60) {
      await page.clock.fastForward(65000);
      await expect(page.getByRole("timer")).toHaveText(/1:\d\d/);
      expect(current()?.phase).toBe("RECORDING");
      if (manual) {
        await page.setViewportSize({ width: 390, height: 844 });
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true);
        await page.screenshot({
          path: `${output}/relaxed-mobile.png`,
          fullPage: true,
        });
        // Manual submission still works after the old one-minute cutoff.
        await page
          .getByRole("button", { name: "我说完了", exact: true })
          .click();
      } else await page.clock.fastForward((seconds - 60) * 1000);
    } else await page.clock.fastForward(61000);
    await expect
      .poll(() => current()?.phase, { timeout: 15000 })
      .toBe("FINISHED");
    expect(current()?.turns).toHaveLength(1);
    expect(current()?.part2Seconds).toBe(seconds);
    expect(errors).toEqual([]);
    await context.close();
    console.log(
      `PASS: ${seconds}s timing, ${manual ? "manual" : "automatic"} submission and saved answer`,
    );
  }
} finally {
  await browser.close();
  await new Promise<void>((resolve) => front.httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  service.db.close();
}
