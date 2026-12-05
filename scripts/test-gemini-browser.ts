/** Local integration test: in-memory DB, synthetic tones, fake Gemini. Never reads account keys. */
import { chromium, expect } from "@playwright/test";
import { createServer as viteServer, preview } from "vite";
import { WebSocket, WebSocketServer } from "ws";
import { once } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";
import { attachLive } from "../apps/local-server/live.ts";
import { pcmWav } from "../packages/ai-adapters/gemini-audio.ts";
import { testQwenRealtime } from "../packages/ai-adapters/qwen-realtime.ts";

const qwenMode = process.argv.includes("--qwen");
const isolated = process.argv.includes("--isolated");
const webPort = isolated ? 5175 : 5173;

mkdirSync("output/gemini-browser", { recursive: true });
const pcm = Buffer.alloc(16000 * 2 * 6);
for (let i = 0; i < 16000 * 2; i++)
  pcm.writeInt16LE(
    Math.round(Math.sin((i * 2 * Math.PI * 220) / 16000) * 9000),
    i * 2,
  );
const fakeMic = resolve("output/gemini-browser/microphone.wav");
writeFileSync(fakeMic, pcmWav(pcm, 16000));
const spoken = pcmWav(pcm.subarray(0, 16000), 16000);
const settings = new ProviderSettingsStore(".local", {}, false);
settings.update({
  enabled: true,
  adultOrSyntheticOnly: true,
  keys: { gemini: "browser-test-key" },
});
const calls: string[] = [];
const modelPageTokens: (string | null)[] = [];
const textChecks: Array<{ model: string; level?: string }> = [];
const service: Service = new Service(
  ":memory:",
  settings,
  async (url, init): Promise<Response> => {
    const endpoint = new URL(String(url));
    if (
      endpoint.pathname === "/compatible-mode/v1/models" &&
      endpoint.hostname === "llm-example.cn-beijing.maas.aliyuncs.com"
    )
      return Response.json({ data: [{ id: "qwen3.8-omni-flash-realtime" }] });
    if (!String(url).startsWith("https://generativelanguage.googleapis.com/"))
      throw Error("Unexpected external provider");
    if (endpoint.pathname === "/v1beta/models") {
      const token = endpoint.searchParams.get("pageToken");
      modelPageTokens.push(token);
      return token === "page-2"
        ? Response.json({
            models: [
              {
                name: "models/gemini-4-neon",
                supportedGenerationMethods: ["generateContent"],
              },
            ],
          })
        : Response.json({
            nextPageToken: "page-2",
            models: [
              {
                name: "models/gemini-3.8-flash",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-4-hydrogen",
                supportedGenerationMethods: ["generateContent"],
              },
              {
                name: "models/gemini-4-live",
                supportedGenerationMethods: ["bidiGenerateContent"],
              },
              {
                name: "models/gemini-4-live-translate",
                supportedGenerationMethods: ["bidiGenerateContent"],
              },
            ],
          });
    }
    const body = JSON.parse(String(init?.body));
    calls.push(body.model ?? "text");
    if (body.contents?.[0]?.parts?.[0]?.text === '{"test":"synthetic"}') {
      textChecks.push({
        model: endpoint.pathname.split("/").at(-1)!.split(":")[0],
        level: body.generationConfig.thinkingConfig?.thinkingLevel,
      });
      return Response.json({
        candidates: [
          {
            finishReason: "STOP",
            content: { parts: [{ text: '{"ok":true}' }] },
          },
        ],
      });
    }
    if (body.response_format)
      return new Response(
        JSON.stringify({
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [{ type: "audio", data: spoken.toString("base64") }],
            },
          ],
        }),
      );
    if (body.input)
      return new Response(
        JSON.stringify({
          status: "completed",
          steps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: "I think the park is better because we can play together.",
                },
              ],
            },
          ],
        }),
      );
    const s = current(),
      t = s.turns.find((t) => !t.excluded)!;
    const assessmentInput = JSON.parse(body.contents[0].parts[0].text);
    const textEvidence = {
      turnId: t.id,
      quote: "I think the park is better",
      assetId: null,
      startMs: null,
      endMs: null,
    };
    const scored = {
      score: 3,
      reason: "You express a preference.",
      evidence: [textEvidence],
    };
    const audio = assessmentInput.turns.find((turn: any) => turn.id === t.id)
      .audio[0];
    return new Response(
      JSON.stringify({
        candidates: [
          {
            finishReason: "STOP",
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    summary: "You express a preference.",
                    dimensions: {
                      grammarVocabulary: scored,
                      discourseManagement: {
                        ...scored,
                        reason: "The reason is connected to the preference.",
                      },
                      pronunciation: {
                        score: 3,
                        reason: "The main words are intelligible.",
                        evidence: [
                          {
                            turnId: t.id,
                            quote: "",
                            assetId: audio.id,
                            startMs: 0,
                            endMs: Math.min(300, audio.durationMs),
                          },
                        ],
                      },
                      interactiveCommunication: {
                        score: null,
                        reason: "Insufficient evidence for this dimension.",
                        evidence: [],
                      },
                    },
                    nextPracticeTarget: "Give another reason.",
                  }),
                },
              ],
            },
          },
        ],
      }),
    );
  },
);
// Keep all four production phases but shorten the private fixture's question count.
for (const p of service.packs.filter((p) => !p.singlePart)) {
  service.db.prepare("UPDATE library_sets SET data=? WHERE id=?").run(
    JSON.stringify({
      ...p,
      p1: [{ ...p.p1[0], followup: null }],
      p4: [{ ...p.p4[0], followup: null }],
    }),
    p.id,
  );
}
function current() {
  const r = service.db
    .prepare(
      "SELECT id FROM sessions WHERE deleted=0 ORDER BY rowid DESC LIMIT 1",
    )
    .get() as { id: string } | undefined;
  return r ? service.read(r.id) : undefined!;
}
const provider = new WebSocketServer({ port: 0, host: "127.0.0.1" });
await once(provider, "listening");
const providerPort = (provider.address() as { port: number }).port;
provider.on("connection", (ws) => {
  let loadingHistory = false;
  let qwenHasInput = false;
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString());
    if (qwenMode) {
      const send = (p: object) => ws.send(JSON.stringify(p));
      if (m.type === "conversation.item.create" && m.item?.content?.[0]?.text)
        qwenHasInput = true;
      if (m.type === "session.update") send({ type: "session.updated" });
      if (m.type === "input_audio_buffer.commit") {
        qwenHasInput = true;
        const item_id = crypto.randomUUID();
        send({ type: "input_audio_buffer.committed", item_id });
        send({
          type: "conversation.item.input_audio_transcription.completed",
          item_id,
          transcript: "I prefer the park.",
        });
      }
      if (m.type === "response.create") {
        if (!qwenHasInput) {
          send({
            type: "error",
            error: {
              message:
                "Cannot create response without input, history, or instructions",
            },
          });
          return;
        }
        const response_id = crypto.randomUUID();
        send({ type: "response.created", response: { id: response_id } });
        send({
          type: "response.audio_transcript.delta",
          response_id,
          delta: "The park sounds good. We can play games there.",
        });
        const chunk = Buffer.alloc(4800);
        for (let i = 0; i < 2400; i++)
          chunk.writeInt16LE(
            Math.round(Math.sin((i * 2 * Math.PI * 330) / 24000) * 7000),
            i * 2,
          );
        for (let i = 0; i < 60; i++)
          send({
            type: "response.audio.delta",
            response_id,
            delta: chunk.toString("base64"),
          });
        send({
          type: "response.done",
          response: { id: response_id, status: "completed" },
        });
      }
      return;
    }
    if (m.setup) {
      loadingHistory = !!m.setup.historyConfig?.initialHistoryInClientContent;
      ws.send(JSON.stringify({ setupComplete: {} }));
    }
    if (loadingHistory && m.clientContent?.turnComplete) {
      loadingHistory = false;
      return;
    }
    if (m.realtimeInput?.activityStart)
      ws.send(JSON.stringify({ serverContent: { interrupted: true } }));
    if (m.realtimeInput?.activityEnd || m.clientContent?.turnComplete) {
      ws.send(
        JSON.stringify({
          serverContent: {
            inputTranscription: { text: "I prefer the park." },
            outputTranscription: {
              text: "The park sounds good. We can play games there.",
            },
          },
        }),
      );
      const chunk = Buffer.alloc(4800);
      for (let i = 0; i < 2400; i++)
        chunk.writeInt16LE(
          Math.round(Math.sin((i * 2 * Math.PI * 330) / 24000) * 7000),
          i * 2,
        );
      for (let i = 0; i < 60; i++)
        ws.send(
          JSON.stringify({
            serverContent: {
              modelTurn: {
                parts: [
                  {
                    inlineData: {
                      mimeType: "audio/pcm;rate=24000",
                      data: chunk.toString("base64"),
                    },
                  },
                ],
              },
            },
          }),
        );
      ws.send(JSON.stringify({ serverContent: { turnComplete: true } }));
    }
  });
});
if (qwenMode)
  settings.testRealtime = () =>
    testQwenRealtime(
      "browser-qwen-key",
      settings.view().realtime,
      () => new WebSocket(`ws://127.0.0.1:${providerPort}`),
    );
const server = createApp(service).listen(isolated ? 0 : 8787, "127.0.0.1");
await once(server, "listening");
const apiPort = (server.address() as { port: number }).port;
const proxy = {
  "/api": {
    target: `http://127.0.0.1:${apiPort}`,
    ws: true,
    // Dedicated test server: retain production's local-origin checks without occupying user ports.
    ...(isolated
      ? { headers: { host: "127.0.0.1:8787", origin: "http://127.0.0.1:5173" } }
      : {}),
  },
};
const gateway = attachLive(
  server,
  service,
  () => new WebSocket(`ws://127.0.0.1:${providerPort}`),
);
const vite = await (async () => {
  if (process.argv.includes("--production")) {
    const production = await preview({
      configFile: "apps/web/vite.config.ts",
      preview: {
        host: "127.0.0.1",
        port: webPort,
        strictPort: true,
        proxy,
      },
    });
    return {
      close: () =>
        new Promise<void>((resolve) =>
          production.httpServer.close(() => resolve()),
        ),
    };
  }
  const development = await viteServer({
    configFile: "apps/web/vite.config.ts",
    server: { host: "127.0.0.1", port: webPort, strictPort: true, proxy },
  });
  await development.listen();
  return development;
})();
let working: Promise<void> | undefined;
const timer = setInterval(() => {
  working = Promise.all([service.runJobs(), service.speechJobs.tick()]).then(
    () => {},
  );
  void working.catch(() => {});
}, 200);
const browser = await chromium.launch({
  channel: process.env.PET_BROWSER_CHANNEL ?? "msedge",
  headless: true,
  args: [
    "--use-fake-ui-for-media-stream",
    "--use-fake-device-for-media-stream",
    `--use-file-for-fake-audio-capture=${fakeMic}`,
  ],
});
const context = await browser.newContext({
    viewport: { width: 1280, height: 900 },
  }),
  page = await context.newPage();
const errors: string[] = [];
page.on("pageerror", (e) => errors.push(e.message));
page.on("console", (msg) => {
  if (msg.type() === "error" && !msg.text().includes("409 (Conflict)"))
    errors.push(`${msg.text()} ${msg.location().url}`);
});
page.on("response", async (response) => {
  // Concurrent transcript corrections can require the client's bounded revision retry.
  if (
    response.status() === 409 &&
    (await response.json()).error === "REVISION_CONFLICT"
  )
    return;
  if (response.status() >= 400)
    errors.push(`${response.status()} ${response.url()}`);
});
try {
  await page.goto(`http://127.0.0.1:${webPort}`);
  if (!qwenMode && process.argv.includes("--settings-only")) {
    await page.getByRole("button", { name: "API 设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "API 设置" });
    const refresh = dialog.getByRole("button", { name: "刷新列表" });
    await expect(refresh).toBeEnabled();
    expect(modelPageTokens).toEqual([null, "page-2"]);
    const realtime = dialog.getByLabel("实时模型", { exact: true });
    await expect(realtime.locator('option[value="gemini-4-live"]')).toHaveCount(
      1,
    );
    await expect(
      realtime.locator('option[value="gemini-4-live-translate"]'),
    ).toHaveCount(0);
    await refresh.click();
    await expect.poll(() => modelPageTokens.length).toBe(4);
    await expect(refresh).toBeEnabled();
    await dialog.getByRole("tab", { name: "考官语音", exact: true }).click();
    await expect(dialog.getByText("API 未返回适用模型。")).toBeVisible();
    await expect(
      dialog
        .getByLabel("朗读模型", { exact: true })
        .locator('option[value="gemini-4-hydrogen"]'),
    ).toHaveCount(0);
    await dialog.getByRole("tab", { name: "文字与反馈", exact: true }).click();
    const model = dialog.getByLabel("文字模型", { exact: true });
    const level = dialog.getByLabel("思考程度");
    await expect(model.locator('option[value="gemini-4-neon"]')).toHaveCount(1);
    await expect(level.locator('option[value="xhigh"]')).toHaveCount(0);
    await model.selectOption("gemini-4-hydrogen");
    await level.selectOption("xhigh");
    await model.selectOption("gemini-3.8-flash");
    await expect(level).toHaveValue("");
    await model.selectOption("gemini-4-hydrogen");
    await expect(level).toHaveValue("xhigh");
    await dialog.getByRole("button", { name: "保存设置" }).click();
    await dialog.getByRole("button", { name: "测试文字连接" }).click();
    await expect(dialog.getByText("Gemini 连接测试通过。")).toBeVisible();
    expect(textChecks).toEqual([
      { model: "gemini-4-hydrogen", level: "XHIGH" },
    ]);
    await dialog.getByRole("button", { name: "关闭 API 设置" }).click();
    await page.getByRole("button", { name: "API 设置", exact: true }).click();
    await dialog.getByRole("tab", { name: "文字与反馈", exact: true }).click();
    await expect(model).toHaveValue("gemini-4-hydrogen");
    await expect(level).toHaveValue("xhigh");
    await page.setViewportSize({ width: 390, height: 844 });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
    )
      throw Error("Gemini settings overflow");
    console.log(
      "PASS: Gemini automatic discovery, refresh, capability filters, and persisted thinking level",
    );

    let sentThinkingInLegacySave: boolean | undefined;
    await page.route("**/api/provider-settings", async (route) => {
      if (route.request().method() === "PUT")
        sentThinkingInLegacySave = Object.hasOwn(
          route.request().postDataJSON(),
          "geminiThinkingLevels",
        );
      const response = await route.fetch();
      const { geminiThinkingLevels: _thinking, ...legacySettings } =
        await response.json();
      await route.fulfill({ response, json: legacySettings });
    });
    await page.reload();
    await page.getByRole("button", { name: "API 设置", exact: true }).click();
    await dialog.getByRole("tab", { name: "文字与反馈", exact: true }).click();
    await expect(model).toHaveValue("gemini-4-hydrogen");
    await expect(level).toHaveCount(0);
    await model.selectOption("gemini-3.8-flash");
    await dialog.getByRole("button", { name: "保存设置" }).click();
    await expect(
      dialog.getByText("已保存。设置用于下一次练习。"),
    ).toBeVisible();
    expect(sentThinkingInLegacySave).toBe(false);
    console.log(
      "PASS: Gemini text settings can open and save with a legacy provider settings response",
    );
  }
  if (qwenMode) {
    await page.getByRole("button", { name: "API 设置", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "API 设置" });
    await dialog
      .getByLabel("实时语音服务", { exact: true })
      .selectOption("qwen");
    await expect(dialog.getByLabel("百炼接入地址")).toHaveValue(
      "https://llm-example.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    );
    await expect(dialog.locator("#qwen-model")).toHaveValue(
      "qwen3.8-omni-flash-realtime",
    );
    await dialog
      .getByLabel("千问 API Key", { exact: true })
      .fill("browser-qwen-key");
    await expect(
      dialog.getByRole("button", { name: "测试千问语音" }),
    ).toBeDisabled();
    await dialog.getByLabel("启用 API 练习", { exact: true }).uncheck();
    await dialog
      .getByLabel("当前仅用成人录音或虚构文字测试", { exact: true })
      .uncheck();
    await dialog.getByRole("button", { name: "保存设置" }).click();
    await expect(
      dialog.getByRole("button", { name: "测试千问语音" }),
    ).toBeEnabled();
    await expect(
      dialog.getByLabel("千问 API Key", { exact: true }),
    ).toHaveValue("");
    await dialog.getByRole("button", { name: "测试千问语音" }).click();
    await expect(dialog.getByLabel("千问测试回复")).toHaveAttribute(
      "src",
      /^data:audio\/wav;base64,/,
    );
    await page.screenshot({
      path: "output/gemini-browser/qwen-settings-desktop.png",
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await dialog.getByLabel("千问测试回复").scrollIntoViewIfNeeded();
    await expect(dialog.getByLabel("千问测试回复")).toBeInViewport();
    await expect(
      dialog.getByRole("button", { name: "保存设置" }),
    ).toBeInViewport();
    await page.screenshot({
      path: "output/gemini-browser/qwen-settings-mobile.png",
      fullPage: true,
    });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
    )
      throw Error("Qwen settings overflow");
    await page.setViewportSize({ width: 1280, height: 900 });
    for (const tab of ["考官语音", "录音转写", "文字与反馈"]) {
      await dialog.getByRole("tab", { name: tab, exact: true }).click();
      await expect(
        dialog.getByRole("tab", { name: tab, exact: true }),
      ).toHaveAttribute("aria-selected", "true");
      await expect(
        dialog.getByRole("button", { name: "保存设置" }),
      ).toBeInViewport();
      if (tab === "考官语音")
        await expect(
          dialog.getByLabel("搭档音色", { exact: true }),
        ).toHaveCount(0);
    }
    await page.screenshot({
      path: "output/gemini-browser/text-settings-desktop.png",
    });
    await dialog.getByRole("tab", { name: "实时搭档", exact: true }).click();
    await dialog.getByLabel("启用 API 练习", { exact: true }).check();
    await dialog
      .getByLabel("当前仅用成人录音或虚构文字测试", { exact: true })
      .check();
    await dialog.getByRole("button", { name: "保存设置" }).click();
    await expect(
      dialog.getByRole("button", { name: "测试千问语音" }),
    ).toBeEnabled();
    await dialog.getByRole("button", { name: "关闭 API 设置" }).click();
    console.log(
      "PASS: Qwen settings save, secret clearing, default endpoint/model and audio smoke test",
    );
  }
  if (!process.argv.includes("--settings-only")) {
    const layeredAvatar = process.argv.includes("--layered-avatar");
    if (layeredAvatar) {
      await page.getByRole("button", { name: "虚拟形象", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "虚拟形象" });
      await dialog.getByText("可动嘴形象包", { exact: true }).click();
      const download = page.waitForEvent("download");
      await dialog
        .getByRole("button", { name: "下载模板", exact: true })
        .click();
      const template = "output/gemini-browser/avatar-template.zip";
      await (await download).saveAs(template);
      for (const role of ["考官", "搭档"]) {
        await dialog.getByRole("button", { name: role, exact: true }).click();
        await dialog
          .getByLabel("导入可动嘴形象包", { exact: true })
          .setInputFiles(template);
        await expect(
          dialog.getByRole("button", { name: "保存形象" }),
        ).toBeEnabled();
        await expect(
          dialog.getByRole("img", { name: "薄荷机器人" }),
        ).toBeVisible();
      }
      await dialog.getByRole("button", { name: "保存形象" }).click();
      await page.evaluate(() => {
        new MutationObserver((changes) => {
          for (const change of changes) {
            const target = change.target as Element;
            if (
              target.matches('.layered-mouth [data-pose="closed"]') &&
              Number(target.getAttribute("opacity")) < 0.99 &&
              target.closest(".exam-avatar.speaking")
            )
              document.documentElement.dataset.layeredSpeechSeen = "true";
          }
        }).observe(document.body, {
          subtree: true,
          attributes: true,
          attributeFilter: ["opacity"],
        });
      });
    }
    await page.getByRole("button", { name: "开始模拟" }).click();
    await page.getByRole("button", { name: "准备并开始", exact: true }).click();
    await expect
      .poll(() => current()?.phase, { timeout: 15000 })
      .toBe("RECORDING");
    await expect(page.locator(".exam-avatar")).toBeVisible();
    if (layeredAvatar) {
      await expect(page.locator("html")).toHaveAttribute(
        "data-layered-speech-seen",
        "true",
      );
      await expect(
        page.locator('.exam-avatar .layered-mouth [data-pose="closed"]'),
      ).toHaveAttribute("opacity", "1");
      console.log(
        "PASS: imported avatar follows real output audio and closes when listening",
      );
    }
    await expect(page.locator(".prompt-text")).toHaveCount(0);
    await expect(page.locator(".conversation-log")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "播放题目", exact: true }),
    ).toHaveCount(0);
    await page.screenshot({ path: "output/gemini-browser/part1.png" });
    console.log(
      "PASS: automatic examiner playback and microphone start, hidden text/logs",
    );
    await expect
      .poll(() => [current()?.part, current()?.phase], { timeout: 25000 })
      .toEqual([2, "RECORDING"]);
    await expect(page.getByAltText("当前练习原图")).toBeVisible();
    await page.screenshot({ path: "output/gemini-browser/part2.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: "output/gemini-browser/part2-mobile.png",
      fullPage: true,
    });
    if (
      await page.evaluate(
        () => document.documentElement.scrollWidth > window.innerWidth,
      )
    )
      throw Error("Mobile horizontal overflow");
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.waitForTimeout(6500);
    if (current().part !== 2 || current().phase !== "RECORDING")
      throw Error("Part 2 must not end on a short pause");
    await page.getByRole("button", { name: "我说完了", exact: true }).click();
    console.log(
      "PASS: Part 1 silence auto-submits; Part 2 preserves thinking pauses and picture-only view",
    );
    await expect
      .poll(() => current()?.phase, { timeout: 15000 })
      .toBe("LIVE_DISCUSSION");
    await expect
      .poll(
        () =>
          service.conversations
            .list(current().id)
            .some((m) => m.role === "partner"),
        { timeout: 20000 },
      )
      .toBe(true);
    await page.screenshot({ path: "output/gemini-browser/part3.png" });
    await expect
      .poll(
        () =>
          service.conversations
            .list(current().id)
            .some((m) => m.role === "partner" && m.status === "interrupted"),
        { timeout: 20000 },
      )
      .toBe(true);
    await page.getByRole("button", { name: "暂停", exact: true }).click();
    await expect.poll(() => current()?.phase).toBe("PAUSED");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await page.getByRole("button", { name: "继续练习", exact: true }).click();
    await expect.poll(() => current()?.phase).toBe("LIVE_DISCUSSION");
    await expect(page.locator(".exam-avatar.listening")).toBeVisible();
    if (layeredAvatar)
      await expect(
        page.locator('.exam-avatar .layered-mouth [data-pose="closed"]'),
      ).toHaveAttribute("opacity", "1");
    await page.getByRole("button", { name: "结束讨论", exact: true }).click();
    await page.getByRole("button", { name: "进入 Part 4" }).click();
    console.log(
      "PASS: Live auto-reply, barge-in, pause/resume and discussion-end serialization",
    );
    await expect
      .poll(() => current()?.phase, { timeout: 25000 })
      .toBe("FINISHED");
    await expect(page.locator(".conversation-log")).toBeVisible();
    await expect
      .poll(() =>
        service.conversations
          .list(current().id)
          .some((m) => m.transcription === "pending"),
      )
      .toBe(false);
    await expect(
      page.getByRole("button", { name: "直接评分", exact: true }),
    ).toBeEnabled();
    await page.getByRole("button", { name: "直接评分", exact: true }).click();
    await expect(page.locator(".assessment-summary")).toBeVisible();
    await page.screenshot({
      path: "output/gemini-browser/result.png",
      fullPage: true,
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({
      path: "output/gemini-browser/result-mobile.png",
      fullPage: true,
    });
    assertNoErrors();
    console.log(
      "PASS: Part 4 automatic finish, full logs, Gemini audio assessment, mobile layout",
    );
    console.log(
      JSON.stringify({
        providerCalls: calls.length,
        turns: current().turns.length,
        messages: service.conversations.list(current().id).length,
        realAccountCalls: 0,
      }),
    );
  }
  assertNoErrors();
} catch (e) {
  await page.screenshot({
    path: "output/gemini-browser/failure.png",
    fullPage: true,
  });
  console.error(
    JSON.stringify({
      phase: current()?.phase,
      part: current()?.part,
      errors,
      alerts: await page.getByRole("alert").allTextContents(),
    }),
  );
  throw e;
} finally {
  clearInterval(timer);
  await browser.close();
  await working;
  await vite.close();
  for (const ws of gateway.clients) ws.terminate();
  for (const ws of provider.clients) ws.terminate();
  gateway.close();
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => provider.close(() => r()));
  service.db.close();
}
function assertNoErrors() {
  if (errors.length) throw Error(errors.join("\n"));
}
