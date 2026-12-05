/** Production UI, synthetic images/audio, in-memory database: no live API calls. */
import { chromium, expect as baseExpect } from "@playwright/test";
import { preview } from "vite";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { zipSync, unzipSync, strToU8 } from "fflate";
import ExcelJS from "exceljs";
const expect = baseExpect.configure({ timeout: 15000 });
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
let draftCalls = 0;
const service = new Service(":memory:", settings, async (url, init) => {
  if (String(url).endsWith(":generateContent")) {
    draftCalls++;
    const body = JSON.parse(String(init?.body));
    expect(body.contents[0].parts.at(-1).inlineData).toEqual({
      mimeType: "image/png",
      data: picture.toString("base64"),
    });
    return Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            parts: [
              {
                text: JSON.stringify({
                  title: "A day in town",
                  situation: "A group of students is visiting your town.",
                  goal: "Talk together and decide which activity is best.",
                  options: ["visiting a museum", "having a picnic"],
                }),
              },
            ],
          },
        },
      ],
    });
  }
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
  void working.catch((e) => console.error("Speech worker failed", e));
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
  // Route changes must preserve the page edges, brand, and header height.
  for (const width of [1280, 768, 720, 390, 320]) {
    await page.setViewportSize({ width, height: 960 });
    let baseline: unknown;
    for (const route of ["home", "library", "records"]) {
      await page.goto(
        `http://127.0.0.1:5175/#/${route === "home" ? "" : route}`,
      );
      await expect(
        page.getByRole("navigation", { name: "主导航" }),
      ).toBeVisible();
      if (route === "home") {
        await page
          .getByRole("radio", { name: "本机演示搭档", exact: true })
          .check();
        await expect(
          page.locator(".setup-card .practice-mode-status"),
        ).toHaveText("本机练习");
      }
      await expect(
        page.locator(".site-header .practice-mode-status"),
      ).toHaveCount(0);
      await page.locator(".site-header").scrollIntoViewIfNeeded();
      const geometry = await page.evaluate(() => {
        const [header, brand, icon, name] = [
          ".site-header",
          ".brand",
          ".brand-mark",
          ".brand-name",
        ].map((selector) => {
          const element = document.querySelector(selector)!;
          const { x, y, width, height } = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            x,
            y,
            width,
            height,
            fontSize: style.fontSize,
            fontWeight: style.fontWeight,
          };
        });
        return {
          header,
          brand,
          icon,
          name,
          overflow: document.documentElement.scrollWidth > innerWidth,
        };
      });
      expect(geometry.overflow).toBe(false);
      if (route === "home") baseline = geometry;
      else
        expect(geometry, `${route} must align with home at ${width}px`).toEqual(
          baseline,
        );
      if (width === 1280 || width === 390) {
        await page.screenshot({
          path: `${output}/header-${route}-${width}.png`,
          animations: "disabled",
        });
      }
      if (route === "home") {
        await page.getByRole("radio", { name: "AI 搭档", exact: true }).check();
        await expect(
          page.locator(".setup-card .practice-mode-status"),
        ).not.toHaveText("本机练习");
      } else {
        await page.getByRole("link", { name: "PET 口语练习室首页" }).click();
        await expect(
          page.getByRole("region", { name: "设置练习" }),
        ).toBeVisible();
      }
    }
  }
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.goto("http://127.0.0.1:5175/");
  await page.getByRole("button", { name: "更换题组", exact: true }).click();
  await expect(page.locator(".question-picker[open] article")).toHaveCount(
    service.library.sets().length,
  );
  await page
    .locator(".question-picker[open]")
    .getByRole("searchbox")
    .fill("不存在的题目");
  await expect(page.locator(".picker-empty")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "更换题组", exact: true }),
  ).toBeFocused();
  await page.locator('input[name="practice-part"][value="2"]').check();
  await page.getByRole("button", { name: "更换题目", exact: true }).click();
  await page.getByRole("button", { name: "独立题目", exact: true }).click();
  await expect(page.locator(".picker-thumbnail img")).toHaveCount(12);
  const candidate = service.library.list().find((q) => q.part === 2)!;
  await page
    .locator(".question-picker[open]")
    .getByRole("searchbox")
    .fill(candidate.title);
  await page
    .getByRole("radio", { name: `选择 ${candidate.title}`, exact: true })
    .check();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `${output}/picker-mobile.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "使用这道题", exact: true }).click();
  await expect(page.locator(".practice-choice-current")).toContainText(
    candidate.title,
  );
  expect(calls).toBe(0);
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.goto("http://127.0.0.1:5175/#/library");
  await expect(page.locator(".library-card")).toHaveCount(12);
  const createButton = page.getByRole("button", { name: "新建", exact: true });
  await expect(
    page.getByRole("button", { name: /选择全部筛选结果/ }),
  ).toBeHidden();
  await createButton.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(
    page.getByRole("button", { name: "新建 Part 1", exact: true }),
  ).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(createButton).toBeFocused();
  await expect(createButton).toHaveAttribute("aria-expanded", "false");
  await createButton.click();
  await page.getByRole("heading", { name: "题库", exact: true }).click();
  await expect(createButton).toHaveAttribute("aria-expanded", "false");
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.screenshot({
    path: `${output}/library-toolbar-desktop.png`,
    animations: "disabled",
  });
  await createButton.click();
  await page.screenshot({
    path: `${output}/library-create-menu.png`,
    animations: "disabled",
  });
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("heading", { name: "题库", exact: true }).click();
  await page.screenshot({
    path: `${output}/library-toolbar-mobile.png`,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.getByRole("button", { name: "Part 1", exact: true }).click();
  await expect(page.locator(".library-card-text")).toHaveCount(20);
  await page.getByLabel("选择本页", { exact: true }).check();
  await expect(
    page.getByRole("button", { name: "清除选择（20）", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /选择全部筛选结果/ }).click();
  const p1Count = service.library.list().filter((q) => q.part === 1).length;
  await expect(
    page.getByRole("button", { name: `清除选择（${p1Count}）`, exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: /清除选择/ }).click();
  await page
    .getByRole("button", { name: "下一页", exact: true })
    .first()
    .click();
  const pageTitle = await page
    .locator(".library-card h2")
    .first()
    .textContent();
  await page
    .locator(".library-card")
    .first()
    .getByRole("button", { name: "编辑", exact: true })
    .click();
  await page.getByRole("button", { name: "关闭编辑", exact: true }).click();
  await expect(page.locator(".library-card h2").first()).toHaveText(pageTitle!);
  await page.reload();
  await expect(page.locator(".library-card h2").first()).toHaveText(pageTitle!);
  await page.screenshot({
    path: `${output}/text-pagination.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "Part 2", exact: true }).click();
  await createButton.click();
  await page.getByRole("button", { name: "新建 Part 2", exact: true }).click();
  await page.getByLabel("题名", { exact: true }).fill("浏览器测试照片");
  await page.getByLabel("选择题图文件").setInputFiles({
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
  await createButton.click();
  await page.getByRole("button", { name: "新建 Part 3", exact: true }).click();
  await page.getByLabel("题名", { exact: true }).fill("浏览器测试讨论");
  await page.getByLabel("选择题图文件").setInputFiles({
    name: "options.png",
    mimeType: "image/png",
    buffer: picture,
  });
  await expect(page.locator(".library-upload img")).toBeVisible();
  await page
    .getByLabel("任务情境（英文）")
    .fill("A friend is visiting your town.");
  expect(draftCalls).toBe(0);
  await page.getByRole("button", { name: "用 Gemini 补全题目" }).click();
  await expect(page.getByText("草稿已填入。", { exact: false })).toBeVisible();
  expect(draftCalls).toBe(1);
  expect(service.library.list().some((q) => q.title === "浏览器测试讨论")).toBe(
    false,
  );
  await expect(page.getByLabel("题名", { exact: true })).toHaveValue(
    "浏览器测试讨论",
  );
  await expect(page.getByLabel("任务情境（英文）")).toHaveValue(
    "A friend is visiting your town.",
  );
  await expect(page.getByLabel("讨论目标（英文）")).toHaveValue(
    "Talk together and decide which activity is best.",
  );
  await expect(page.getByLabel("考官台词（英文）")).toHaveValue(
    /A friend is visiting your town\..*Talk together and decide which activity is best\./,
  );
  for (const [i, text] of ["visiting a museum", "having a picnic"].entries()) {
    await expect(
      page.getByRole("textbox", { name: `选项 ${i + 1}`, exact: true }),
    ).toHaveValue(text);
  }
  await page
    .getByLabel("讨论目标（英文）")
    .fill("Decide which activity is best.");
  await expect(page.getByLabel("考官台词（英文）")).toHaveValue(
    /Decide which activity is best\./,
  );
  await page.getByLabel("考官台词（英文）").fill("Please talk together.");
  await page
    .getByLabel("讨论目标（英文）")
    .fill("Decide which activity your friend would enjoy most.");
  await expect(page.getByLabel("考官台词（英文）")).toHaveValue(
    "Please talk together.",
  );
  await page.getByRole("button", { name: "填入句式模板", exact: true }).click();
  await page.getByText("用选项图片自动排版", { exact: true }).click();
  for (const i of [1, 2]) {
    await page.getByLabel(`选项 ${i} 图片`, { exact: true }).setInputFiles({
      name: `option${i}.png`,
      mimeType: "image/png",
      buffer: picture,
    });
    await expect(page.locator(".library-composer small")).toHaveCount(i);
  }
  await page.getByRole("button", { name: "生成图卡", exact: true }).click();
  await expect
    .poll(() =>
      page
        .locator(".library-upload img")
        .evaluate((im: HTMLImageElement) => im.naturalWidth),
    )
    .toBe(880);
  await expect(
    page.getByRole("button", { name: "保存并启用", exact: true }),
  ).toBeEnabled();
  await expect(page.getByLabel("考官台词（英文）")).toContainText(
    "talk together",
  );
  await page
    .locator(".library-editor")
    .screenshot({ path: `${output}/part3-editor.png` });
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.locator(".library-editor").screenshot({
    path: `${output}/part3-editor-mobile.png`,
  });
  await page.getByRole("button", { name: "保存并启用", exact: true }).click();
  await expect(page.locator(".library-editor")).toHaveCount(0);
  expect(calls).toBe(1);
  await page.getByRole("searchbox").fill("浏览器测试讨论");
  await page
    .locator(".library-card")
    .getByRole("button", { name: "练习", exact: true })
    .click();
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
  // Part 1/4 editing, fixed followups and independent practice use the same library.
  for (const part of [1, 4]) {
    await createButton.click();
    await page
      .getByRole("button", { name: `新建 Part ${part}`, exact: true })
      .click();
    await page.getByLabel("题名", { exact: true }).fill(`浏览器文字题 ${part}`);
    await page
      .getByLabel("考官台词（英文）")
      .fill(`What do you enjoy about ${part === 1 ? "school" : "travel"}?`);
    await page.getByLabel("固定追问（可选）").fill("Why do you enjoy it?");
    await page.getByLabel("主题", { exact: true }).fill("生活");
    await page.getByRole("button", { name: "保存并启用", exact: true }).click();
    await expect(page.locator(".library-editor")).toHaveCount(0);
  }
  expect(calls).toBe(1);
  await page.getByRole("button", { name: "全部", exact: true }).click();
  await page.getByLabel("主题筛选").selectOption("生活");
  await expect(page.locator(".library-card")).toHaveCount(2);
  await page.getByRole("button", { name: "随机练一题", exact: true }).click();
  await expect(page).toHaveURL(/part=[14]/);
  await expect(page.locator(".library-heading")).toHaveCount(0);
  await page.goto("http://127.0.0.1:5175/#/library");
  await page.getByRole("searchbox").fill("浏览器文字题 4");
  card = page.locator(".library-card");
  await card.locator("summary").click();
  await card.getByRole("button", { name: "准备语音", exact: true }).click();
  await expect(page.locator(".library-plan-count strong")).toHaveText("2");
  await page.getByRole("button", { name: "生成缺失语音", exact: true }).click();
  await expect(card).toContainText("语音就绪");
  expect(calls).toBe(3);
  await card.getByRole("button", { name: "预览 / 试听", exact: true }).click();
  await page.getByLabel("试听内容").selectOption("followup");
  await page.getByLabel("显示台词").check();
  await expect(page.locator(".library-script")).toContainText(
    "Why do you enjoy it?",
  );
  await page.getByRole("button", { name: "重新生成语音", exact: true }).click();
  await expect(page.locator(".library-plan-count strong")).toHaveText("1");
  await page.getByRole("button", { name: "生成新版本", exact: true }).click();
  await expect.poll(() => calls).toBe(4);
  await page.getByRole("searchbox").fill("");
  await createButton.click();
  await page.getByRole("button", { name: "新建题组", exact: true }).click();
  await page.getByLabel("题组名称").fill("浏览器完整题组");
  const qs = service.library.list(),
    p1 = qs.find((q) => q.title === "浏览器文字题 1")!,
    p4 = qs.find((q) => q.title === "浏览器文字题 4")!;
  const p2 = qs.find((q) => q.title === "浏览器测试照片")!,
    p3 = qs.find((q) => q.title === "浏览器测试讨论")!;
  const another = qs.find((q) => q.part === 1 && q.id !== p1.id)!;
  async function pick(label: string, titles: string[], multi = false) {
    await page.getByRole("button", { name: label, exact: true }).click();
    const dialog = page.locator(".question-picker[open]");
    for (const title of titles) {
      await dialog.getByRole("searchbox").fill(title);
      await dialog
        .getByRole(multi ? "checkbox" : "radio", {
          name: `选择 ${title}`,
          exact: true,
        })
        .check();
    }
    await dialog
      .getByRole("button", { name: multi ? /加入所选/ : "使用这道题" })
      .click();
    await expect(dialog).toHaveCount(0);
  }
  await pick("添加 Part 1 题目", [p1.title, another.title], true);
  await page.getByLabel("Part 1 第 2 题上移").click();
  await pick("添加 Part 4 题目", [p4.title], true);
  await pick("选择 Part 2 图片 A", [p2.title]);
  await pick("选择 Part 2 图片 B", [p2.title]);
  await pick("选择 Part 3 讨论题", [p3.title]);
  await page.screenshot({ path: `${output}/set-editor.png`, fullPage: false });
  await page
    .getByRole("button", { name: "保存并启用题组", exact: true })
    .click();
  await expect(page.locator(".library-set-editor")).toHaveCount(0);
  const set = service.library.sets().find((s) => s.title === "浏览器完整题组")!;
  expect(set.p1.map((q) => q.id)).toEqual([another.id, p1.id]);
  // ZIP import preview, duplicate handling, template download and Excel export.
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  const data = Buffer.from(
    zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          schemaVersion: 1,
          questions: [
            {
              id: "browser-import",
              part: 1,
              title: "批量导入文字题",
              intro: "What is your favourite food?",
            },
          ],
        }),
      ),
    }),
  );
  const choose = () =>
    page.getByLabel("选择题库导入文件").setInputFiles({
      name: "questions.zip",
      mimeType: "application/zip",
      buffer: data,
    });
  await choose();
  await expect(page.locator(".library-table-wrap")).toContainText(
    "批量导入文字题",
  );
  expect(service.library.list().some((q) => q.id === "browser-import")).toBe(
    false,
  );
  await page.getByRole("button", { name: "确认导入草稿", exact: true }).click();
  await expect(page.locator(".library-transfer-body")).toContainText(
    "已新增 1",
  );
  expect(service.library.get("browser-import").status).toBe("draft");
  await choose();
  await expect(page.locator(".library-table-wrap")).toContainText("内容相同");
  await page.screenshot({
    path: `${output}/import-preview.png`,
    fullPage: false,
  });
  await page.getByRole("button", { name: "确认导入草稿", exact: true }).click();
  await expect(page.locator(".library-transfer-body")).toContainText("跳过 1");
  await page.getByRole("searchbox").fill("批量导入文字题");
  await page.getByLabel("主题筛选").selectOption("");
  await expect(
    page.getByRole("button", { name: "导出 Excel 题包", exact: true }),
  ).toBeEnabled();
  await page.screenshot({
    path: `${output}/before-export.png`,
    fullPage: false,
  });
  const downloadPromise = page.waitForEvent("download").catch(() => null);
  const exportedResponse = page.waitForResponse((r) =>
    r.url().endsWith("/api/library/exports"),
  );
  await page
    .getByRole("button", { name: "导出 Excel 题包", exact: true })
    .click({ timeout: 10000 });
  const exportResponse = await exportedResponse;
  expect(exportResponse.status(), await exportResponse.text()).toBe(200);
  const download = (await downloadPromise)!,
    files = unzipSync(readFileSync((await download.path())!));
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(
    Buffer.from(files["questions.xlsx"]) as unknown as ExcelJS.Buffer,
  );
  expect(wb.getWorksheet("题目")!.getCell("C2").text).toBe("批量导入文字题");
  const templatePromise = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "下载 Excel 模板", exact: true })
    .click();
  expect((await templatePromise).suggestedFilename()).toBe("questions.xlsx");
  expect(calls).toBe(4);
  await page.setViewportSize({ width: 390, height: 844 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({
    path: `${output}/import-mobile.png`,
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 960 });
  await page.getByRole("button", { name: "导入 / 导出", exact: true }).click();
  await page.getByRole("searchbox").fill("浏览器");
  await page.screenshot({ path: `${output}/library.png`, fullPage: true });
  expect(errors).toEqual([]);
  console.log(
    "PASS: searchable practice/set pickers, multi-selection, keyboard focus, library pagination/persistence/bulk scope, Part 1–4 editing, composition, speech, import/export and mobile layout",
  );
} catch (e) {
  console.error(
    "Browser errors:",
    errors,
    "Alerts:",
    await page.getByRole("alert").allTextContents(),
    "Jobs:",
    service.speechJobs.list().map((j) => ({
      status: j.status,
      items: j.items.map((i) => ({ status: i.status, error: i.error })),
    })),
    "Calls:",
    calls,
  );
  await page.screenshot({ path: `${output}/failure.png`, fullPage: false });
  throw e;
} finally {
  clearInterval(timer);
  await working;
  await browser.close();
  await new Promise<void>((resolve) => front.httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  service.db.close();
}
