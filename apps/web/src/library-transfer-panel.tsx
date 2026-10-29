import { useRef, useState } from "react";
import type { ImportPreview } from "../../../packages/api-contracts/library";
import { libraryHeaders, libraryRequest as api } from "./library-api";
import { errorMessage } from "./errors";

async function download(path: string, name: string, body?: unknown) {
  const r = await fetch(`/api/library${path}`, {
    method: body ? "POST" : "GET",
    headers: {
      ...libraryHeaders,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) throw Error(errorMessage((await r.json()).error));
  const url = URL.createObjectURL(await r.blob()),
    link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
export function LibraryTransferPanel({
  ids,
  onImported,
}: {
  ids: string[];
  onImported: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null),
    [choices, setChoices] = useState<Record<string, string>>({});
  const input = useRef<HTMLInputElement>(null);
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="library-transfer">
      <div className="library-actions">
        <button className="outline-button" onClick={() => setOpen((v) => !v)}>
          导入 / 导出
        </button>
        {open && (
          <>
            <button
              className="quiet-button"
              disabled={busy}
              onClick={() =>
                void run(() => download("/template", "questions.xlsx"))
              }
            >
              下载 Excel 模板
            </button>
            <button
              className="quiet-button"
              disabled={busy || !ids.length}
              onClick={() =>
                void run(() =>
                  download("/exports", "pet-questions-json.zip", {
                    ids,
                    format: "json",
                  }),
                )
              }
            >
              导出 JSON 题包
            </button>
            <button
              className="quiet-button"
              disabled={busy || !ids.length}
              onClick={() =>
                void run(() =>
                  download("/exports", "pet-questions-excel.zip", {
                    ids,
                    format: "xlsx",
                  }),
                )
              }
            >
              导出 Excel 题包
            </button>
          </>
        )}
      </div>
      {open && (
        <div className="library-transfer-body">
          <p>
            导出 {ids.length} 道题。导入支持 ZIP 题包，或不含图片的
            XLSX；图片与表格一起放入 ZIP。
          </p>
          <button
            className="primary"
            disabled={busy}
            onClick={() => input.current?.click()}
          >
            选择文件导入
          </button>
          <input
            ref={input}
            type="file"
            accept=".zip,.xlsx"
            hidden
            aria-label="选择题库导入文件"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file)
                void run(async () => {
                  if (file.size > 50 * 1024 * 1024)
                    throw Error("导入文件不能超过 50 MB。");
                  if (preview)
                    await api(`/imports/${preview.id}`, undefined, "DELETE");
                  setPreview(null);
                  const r = await fetch("/api/library/imports", {
                    method: "POST",
                    headers: {
                      ...libraryHeaders,
                      "Content-Type": "application/octet-stream",
                      "X-Filename": file.name.toLowerCase().endsWith(".xlsx")
                        ? "questions.xlsx"
                        : "questions.zip",
                    },
                    body: file,
                  });
                  const result = await r.json();
                  if (!r.ok) throw Error(errorMessage(result.error));
                  setPreview(result);
                  setChoices({});
                });
            }}
          />
          {busy && <p role="status">正在处理…</p>}
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {notice && <p role="status">{notice}</p>}
          {preview && (
            <>
              <h3>导入预览 · {preview.entries.length} 道题</h3>
              {preview.errors.length > 0 && (
                <div className="error" role="alert">
                  <ul>
                    {preview.errors.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="library-table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>题名</th>
                      <th>Part</th>
                      <th>检查结果</th>
                      <th>处理方式</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.entries.map((e) => (
                      <tr key={e.key}>
                        <td>{e.title}</td>
                        <td>{e.part}</td>
                        <td>
                          {
                            {
                              new: "新增",
                              duplicate: "内容相同",
                              conflict: "ID 相同、内容不同",
                            }[e.kind]
                          }
                        </td>
                        <td>
                          <select
                            aria-label={`${e.title} 导入方式`}
                            value={
                              choices[e.key] ??
                              (e.kind === "new" ? "new" : "skip")
                            }
                            onChange={(v) =>
                              setChoices((c) => ({
                                ...c,
                                [e.key]: v.target.value,
                              }))
                            }
                          >
                            {e.kind === "new" && (
                              <option value="new">新增草稿</option>
                            )}
                            <option value="skip">跳过</option>
                            {e.kind === "conflict" && (
                              <option value="update">更新为草稿</option>
                            )}
                            <option value="copy">另存新题</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="library-actions">
                <button
                  className="primary"
                  disabled={busy || !!preview.errors.length}
                  onClick={() =>
                    void run(async () => {
                      const result = await api(
                        `/imports/${preview.id}/commit`,
                        { choices },
                      );
                      await onImported();
                      setPreview(null);
                      setNotice(
                        `已新增 ${result.added}、更新 ${result.updated}、跳过 ${result.skipped} 道题。新增和更新内容已保存为草稿。`,
                      );
                    })
                  }
                >
                  确认导入草稿
                </button>
                <button
                  className="quiet-button"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await api(`/imports/${preview.id}`, undefined, "DELETE");
                      setPreview(null);
                    })
                  }
                >
                  取消导入
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
