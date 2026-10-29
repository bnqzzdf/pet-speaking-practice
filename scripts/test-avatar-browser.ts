/** Production UI, in-memory service, local images; no live provider calls. */
import { chromium, expect } from "@playwright/test";
import { preview } from "vite";
import { once } from "node:events";
import { mkdirSync, readFileSync } from "node:fs";
import { zipSync, strToU8 } from "fflate";
import { readAvatarArchive } from "../apps/web/src/components/avatar-pack.ts";
import { Service } from "../apps/local-server/service.ts";
import { ProviderSettingsStore } from "../apps/local-server/provider-settings.ts";
import { createApp } from "../apps/local-server/http.ts";

const output = "output/avatar-browser";
mkdirSync(output, { recursive: true });
const service = new Service(
  ":memory:",
  new ProviderSettingsStore(".local", {}, false),
  async () => {
    throw Error("Unexpected provider call");
  },
);
const server = createApp(service).listen(0, "127.0.0.1");
await once(server, "listening");
const port = (server.address() as { port: number }).port;
const front = await preview({
  configFile: "apps/web/vite.config.ts",
  preview: {
    host: "127.0.0.1",
    port: 5176,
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
});
const page = await browser.newPage({ viewport: { width: 1280, height: 960 } });
const errors: string[] = [];
page.on("pageerror", (error) => errors.push(error.message));
try {
  await page.goto("http://127.0.0.1:5176");
  const open = () =>
    page.getByRole("button", { name: "虚拟形象", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "虚拟形象" });
  const mouth = dialog.locator(".avatar-preview .avatar-mouth");
  await open();
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByRole("button", { name: "温柔老师", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  const closed = await mouth.getAttribute("d");
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(mouth).not.toHaveAttribute("d", closed!);
  // The sample includes silence while its speaking state is still active.
  await expect(mouth).toHaveAttribute("d", closed!);
  await dialog.getByRole("button", { name: "停止预览" }).click();
  await expect(mouth).toHaveAttribute("d", closed!);
  await dialog.getByRole("button", { name: "小橘猫", exact: true }).click();
  await page.screenshot({
    path: `${output}/desktop.png`,
    animations: "disabled",
  });
  await dialog.getByRole("button", { name: "搭档", exact: true }).click();
  await dialog.getByRole("button", { name: "小机器人", exact: true }).click();
  await dialog
    .getByRole("checkbox", { name: "静态形象", exact: false })
    .check();
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(mouth).toHaveAttribute("d", closed!);
  expect(
    await dialog
      .locator(".avatar-preview .avatar-eyes")
      .evaluate((el) => getComputedStyle(el).animationName),
  ).toBe("none");
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await page.reload();
  await open();
  await expect(
    dialog.getByRole("button", { name: "小橘猫", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await dialog.getByRole("button", { name: "搭档", exact: true }).click();
  await expect(
    dialog.getByRole("button", { name: "小机器人", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByRole("checkbox")).toBeChecked();
  await dialog.getByRole("checkbox").uncheck();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(mouth).toHaveAttribute("d", closed!);
  await dialog.getByRole("button", { name: "停止预览" }).click();
  await page.emulateMedia({ reducedMotion: "no-preference" });

  const file = dialog.getByLabel("导入形象图片", { exact: true });
  await file.setInputFiles({
    name: "broken.png",
    mimeType: "image/png",
    buffer: Buffer.from("not an image"),
  });
  await expect(dialog.getByRole("alert")).toContainText("无法读取");
  await file.setInputFiles({
    name: "unsafe.svg",
    mimeType: "image/svg+xml",
    buffer: Buffer.from("<svg/>"),
  });
  await expect(dialog.getByRole("alert")).toContainText("PNG、JPG 或 WebP");
  await file.setInputFiles({
    name: "large.png",
    mimeType: "image/png",
    buffer: Buffer.alloc(5 * 1024 * 1024 + 1),
  });
  await expect(dialog.getByRole("alert")).toContainText("不能超过 5 MB");
  const image = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 400;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#e2bb89";
    context.fillRect(0, 0, 800, 400);
    context.fillStyle = "#fff5df";
    context.beginPath();
    context.arc(400, 200, 160, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#5c5146";
    context.beginPath();
    context.arc(350, 180, 12, 0, Math.PI * 2);
    context.arc(450, 180, 12, 0, Math.PI * 2);
    context.fill();
    context.strokeStyle = "#5c5146";
    context.lineWidth = 8;
    context.beginPath();
    context.arc(400, 210, 40, 0, Math.PI);
    context.stroke();
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await file.setInputFiles({
    name: "portrait.png",
    mimeType: "image/png",
    buffer: Buffer.from(image, "base64"),
  });
  const imported = dialog.getByRole("img", { name: "自定义形象" });
  await expect(imported).toBeVisible();
  expect(
    await imported.evaluate((el: HTMLImageElement) => [
      el.naturalWidth,
      el.naturalHeight,
    ]),
  ).toEqual([512, 256]);
  expect(await imported.evaluate((el) => getComputedStyle(el).objectFit)).toBe(
    "contain",
  );
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await page.reload();
  await open();
  await dialog.getByRole("button", { name: "搭档", exact: true }).click();
  await expect(imported).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: `${output}/mobile-import.png`,
    animations: "disabled",
  });
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await dialog.getByRole("button", { name: "移除图片" }).click();
  await expect(imported).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(
    page.getByRole("button", { name: "虚拟形象", exact: true }),
  ).toBeFocused();
  await open();
  await dialog.getByRole("button", { name: "搭档", exact: true }).click();
  await expect(imported).toBeVisible(); // Closing without saving keeps the saved image.
  await dialog.getByRole("button", { name: "恢复默认" }).click();
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await open();
  await expect(
    dialog.getByRole("button", { name: "温柔老师", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({
    path: `${output}/mobile.png`,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 1280, height: 960 });
  await dialog.getByText("可动嘴形象包", { exact: true }).click();
  const templateDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "下载模板", exact: true }).click();
  const templatePath = `${output}/PET-avatar-template.zip`;
  await (await templateDownload).saveAs(templatePath);
  const template = readAvatarArchive(
    new Uint8Array(readFileSync(templatePath)),
  );
  expect(template.manifest.name).toBe("薄荷机器人");
  const packInput = dialog.getByLabel("导入可动嘴形象包", { exact: true });
  await packInput.setInputFiles(templatePath);
  const layered = dialog.getByRole("img", { name: "薄荷机器人" });
  const closedLayer = layered.locator('[data-pose="closed"]');
  await expect(layered).toBeVisible();
  await expect(closedLayer).toHaveAttribute("opacity", "1");
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(closedLayer).not.toHaveAttribute("opacity", "1");
  await expect(closedLayer).toHaveAttribute("opacity", "1");
  await dialog.getByRole("button", { name: "停止预览" }).click();
  await expect(closedLayer).toHaveAttribute("opacity", "1");
  await dialog.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(closedLayer).toHaveAttribute("opacity", "1");
  await dialog.getByRole("button", { name: "停止预览" }).click();
  await dialog.getByRole("checkbox").uncheck();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await dialog.getByRole("button", { name: "预览说话动作" }).click();
  await expect(closedLayer).toHaveAttribute("opacity", "1");
  await dialog.getByRole("button", { name: "停止预览" }).click();
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await dialog.getByText("调整嘴巴", { exact: true }).click();
  const originalX = await closedLayer.getAttribute("x");
  await dialog.getByRole("slider", { name: "水平位置" }).fill("60");
  await expect(closedLayer).not.toHaveAttribute("x", originalX!);
  await dialog.getByRole("slider", { name: "垂直位置" }).fill("65");
  await dialog.getByRole("slider", { name: "嘴巴大小" }).fill("25");
  const exportDownload = page.waitForEvent("download");
  await dialog.getByRole("button", { name: "导出形象包", exact: true }).click();
  const exportPath = `${output}/PET-avatar-adjusted.zip`;
  await (await exportDownload).saveAs(exportPath);
  const exported = readAvatarArchive(new Uint8Array(readFileSync(exportPath)));
  expect(
    exported.manifest.mouth.x / exported.manifest.canvas.width,
  ).toBeCloseTo(0.6);
  expect(
    exported.manifest.mouth.y / exported.manifest.canvas.height,
  ).toBeCloseTo(0.65);
  expect(
    exported.manifest.mouth.width / exported.manifest.canvas.width,
  ).toBeCloseTo(0.25);
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await page.reload();
  await open();
  await expect(layered).toBeVisible();
  await dialog.getByText("调整嘴巴", { exact: true }).click();
  expect(
    Number(await dialog.getByRole("slider", { name: "水平位置" }).inputValue()),
  ).toBeCloseTo(60);
  await dialog.getByRole("button", { name: "搭档", exact: true }).click();
  await expect(layered).toHaveCount(0);
  await dialog.getByRole("button", { name: "考官", exact: true }).click();
  await expect(layered).toBeVisible();
  await dialog.getByRole("button", { name: "小橘猫", exact: true }).click();
  await expect(layered).toHaveCount(0);
  await dialog.getByText("可动嘴形象包", { exact: true }).click();
  await dialog.getByRole("button", { name: "使用形象包", exact: true }).click();
  await expect(layered).toBeVisible();

  const invalidPack = async (
    files: Record<string, Uint8Array>,
    message: string,
  ) => {
    await packInput.setInputFiles({
      name: "invalid.zip",
      mimeType: "application/zip",
      buffer: Buffer.from(zipSync(files)),
    });
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(layered).toBeVisible(); // Failed imports must leave the current draft intact.
  };
  await invalidPack(
    {
      ...template.files,
      "avatar.json": strToU8(
        JSON.stringify({
          ...template.manifest,
          mouths: { ...template.manifest.mouths, round: "missing.png" },
        }),
      ),
    },
    "缺少图片",
  );
  await invalidPack(
    { ...template.files, "small.png": Buffer.from(image, "base64") },
    "透明背景",
  );
  await invalidPack(
    {
      ...template.files,
      "avatar.json": strToU8(
        JSON.stringify({
          ...template.manifest,
          canvas: { width: 400, height: 520 },
        }),
      ),
    },
    "画布尺寸不一致",
  );
  await packInput.setInputFiles(exportPath);
  await expect(dialog.getByRole("button", { name: "保存形象" })).toBeEnabled();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(layered).toBeVisible();
  await dialog.getByText("调整嘴巴", { exact: true }).click();
  expect(
    Number(await dialog.getByRole("slider", { name: "嘴巴大小" }).inputValue()),
  ).toBeCloseTo(25);
  // Restore the template's intended mouth placement for visual QA.
  await packInput.setInputFiles(templatePath);
  await expect(dialog.getByRole("button", { name: "保存形象" })).toBeEnabled();
  await page.screenshot({
    path: `${output}/layered-desktop.png`,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await dialog.evaluate((element) => {
    element.scrollTop = 0;
  });
  await page.screenshot({
    path: `${output}/layered-mobile.png`,
    animations: "disabled",
  });
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await open();
  await dialog.getByRole("button", { name: "移除形象包", exact: true }).click();
  await expect(layered).toHaveCount(0);
  await page.keyboard.press("Escape");
  await open();
  await expect(layered).toBeVisible();
  await dialog.getByRole("button", { name: "移除形象包", exact: true }).click();
  await dialog.getByRole("button", { name: "保存形象" }).click();
  await page.reload();
  await open();
  await expect(layered).toHaveCount(0);
  expect(errors).toEqual([]);
  console.log(
    "Avatar browser checks passed: mouth motion, static/reduced motion, independent roles, persistence, image imports, layered template/export round trip, placement, validation, removal, cancellation, mobile layout.",
  );
} finally {
  await browser.close();
  await new Promise<void>((resolve) => front.httpServer.close(() => resolve()));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  service.db.close();
}
