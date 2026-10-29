import { useRef, useState } from "react";
import type { LibraryQuestion } from "../../../packages/api-contracts/library";
import { libraryBlob, libraryRequest as api } from "./library-api";
export async function composeOptions(
  options: string[],
  assets: string[],
): Promise<Blob> {
  if (
    options.length < 2 ||
    options.length > 12 ||
    options.length !== assets.length ||
    options.some((s) => !s.trim()) ||
    assets.some((s) => !s)
  )
    throw Error("请为 2–12 个选项各填写名称并上传图片。");
  const loaded = await Promise.allSettled(
    assets.map(async (id) =>
      createImageBitmap(await libraryBlob(`/assets/${id}`)),
    ),
  );
  const images = loaded.flatMap((result) =>
    result.status === "fulfilled" ? [result.value] : [],
  );
  try {
    const failed = loaded.find((result) => result.status === "rejected");
    if (failed?.status === "rejected") throw failed.reason;
    const cols = options.length <= 4 ? 2 : 3,
      rows = Math.ceil(options.length / cols),
      w = 440,
      h = 440;
    const canvas = document.createElement("canvas");
    canvas.width = cols * w;
    canvas.height = rows * h;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = "24px Arial, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#203a32";
    images.forEach((im, i) => {
      const x = (i % cols) * w,
        y = Math.floor(i / cols) * h;
      const scale = Math.min(390 / im.width, 280 / im.height);
      ctx.drawImage(
        im,
        x + (w - im.width * scale) / 2,
        y + 20 + (280 - im.height * scale) / 2,
        im.width * scale,
        im.height * scale,
      );
      const lines: string[] = [];
      let line = "";
      for (const char of options[i]) {
        if (ctx.measureText(line + char).width > 390) {
          lines.push(line);
          line = char;
        } else line += char;
      }
      if (line) lines.push(line);
      if (lines.length > 4)
        throw Error(`选项“${options[i]}”太长，请缩短后排版。`);
      lines.forEach((text, n) =>
        ctx.fillText(text, x + w / 2, y + 335 + n * 28),
      );
    });
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(Error("排版失败"))),
        "image/png",
      ),
    );
  } finally {
    images.forEach((im) => im.close());
  }
}
export function LibraryComposer({
  question,
  onChange,
  onBusy,
}: {
  question: LibraryQuestion;
  onChange: (patch: Partial<LibraryQuestion>) => void;
  onBusy: (busy: boolean) => void;
}) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const assets = question.options.map(
    (_, i) => question.optionImages?.[i] ?? "",
  );
  const current = useRef(question);
  current.current = question;
  function unchanged() {
    if (
      current.current.id !== question.id ||
      JSON.stringify(current.current.options) !==
        JSON.stringify(question.options)
    )
      throw Error("题目或选项已改变，请重新操作。");
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    onBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      onBusy(false);
    }
  }
  return (
    <details className="library-composer">
      <summary>用选项图片自动排版</summary>
      <p>为每个选项上传小图，生成一张完整图卡。</p>
      {question.options.map((name, i) => (
        <label key={i}>
          {name || `选项 ${i + 1}`}
          <input
            type="file"
            aria-label={`选项 ${i + 1} 图片`}
            accept="image/png,image/jpeg,image/webp"
            disabled={busy}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file)
                void run(async () => {
                  if (file.size > 10 * 1024 * 1024)
                    throw Error("图片不能超过 10 MB。");
                  const a = await api("/assets", file);
                  unchanged();
                  const next = [...assets];
                  next[i] = a.id;
                  onChange({ optionImages: next, compositionKey: "" });
                });
            }}
          />
          {assets[i] && <small>已上传</small>}
        </label>
      ))}
      {question.optionImages?.length &&
      question.compositionKey !== JSON.stringify([question.options, assets]) ? (
        <p>选项或图片已改变，请重新生成图卡后启用。</p>
      ) : null}
      <div className="library-actions">
        <button
          type="button"
          className="outline-button"
          disabled={busy}
          onClick={() =>
            void run(async () => {
              const options = question.options.map((s) => s.trim());
              const image = await composeOptions(options, assets);
              const a = await api("/assets", image);
              unchanged();
              onChange({
                assetId: a.id,
                optionImages: assets,
                options,
                compositionKey: JSON.stringify([options, assets]),
              });
            })
          }
        >
          {busy ? "正在排版…" : "生成图卡"}
        </button>
        <button
          type="button"
          className="quiet-button"
          disabled={busy}
          onClick={() => onChange({ optionImages: [], compositionKey: "" })}
        >
          改用完整图卡
        </button>
      </div>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </details>
  );
}
