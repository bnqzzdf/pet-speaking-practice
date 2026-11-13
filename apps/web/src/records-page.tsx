import { useEffect, useRef, useState } from "react";
import type {
  ExportFormat,
  PracticeRecord,
  PracticeSummary,
  RecordAsset,
} from "../../../packages/api-contracts/records";
import { Icon, parts } from "./ui";
import { SiteHeader } from "./site-header";
import { errorMessage } from "./errors";
import { AssessmentPanel } from "./assessment-panel";
import "./records.css";

const headers = { "X-PET-Records": "1" };
const roles = { examiner: "考官", candidate: "我", partner: "搭档" };
const statuses = {
  completed: "已完成",
  "ended-early": "提前结束",
  "in-progress": "未完成",
};
const date = (value: number | null) =>
  value
    ? new Intl.DateTimeFormat("zh-CN", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(value)
    : "旧记录 · 时间未知";
const duration = (ms: number) =>
  `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
const scope = (s: PracticeSummary) =>
  s.mode === "full"
    ? "完整练习"
    : `Part ${s.selectedPart} · ${parts.find((p) => p.id === s.selectedPart)?.title ?? ""}`;
async function response(path: string, signal?: AbortSignal) {
  const result = await fetch(path, { headers, signal });
  if (!result.ok) {
    const body = await result.json();
    throw Error(errorMessage(body.error));
  }
  return result;
}
async function download(path: string, fallback: string) {
  const result = await response(path),
    blob = await result.blob();
  const filename =
    /filename="?([^";]+)"?/.exec(
      result.headers.get("Content-Disposition") ?? "",
    )?.[1] ?? fallback;
  const url = URL.createObjectURL(blob),
    link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const fileUrl = (
  id: string,
  asset: RecordAsset,
  format: ExportFormat = "original",
) =>
  `/api/records/${encodeURIComponent(id)}/files/${encodeURIComponent(asset.id)}?format=${format}`;

function RecordImage({ id, asset }: { id: string; asset: RecordAsset }) {
  const [url, setUrl] = useState(""),
    [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url = "";
    setUrl("");
    setFailed(false);
    void response(fileUrl(id, asset), controller.signal)
      .then((r) => r.blob())
      .then((blob) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setUrl(url);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [id, asset.id]);
  return url ? (
    <details className="record-picture">
      <summary>查看原题图片</summary>
      <img src={url} alt={`Part ${asset.part} 原题图片`} />
    </details>
  ) : failed ? (
    <p className="settings-note">原题图片暂不可用</p>
  ) : null;
}

export function RecordsPage({ id }: { id?: string }) {
  const [items, setItems] = useState<PracticeSummary[]>([]),
    [detail, setDetail] = useState<PracticeRecord | null>(null);
  const [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [busy, setBusy] = useState("");
  const [search, setSearch] = useState(""),
    [filter, setFilter] = useState("all"),
    [selectedPart, setSelectedPart] = useState(0);
  const [format, setFormat] = useState<ExportFormat>("original");
  const [playing, setPlaying] = useState<{
    id: string;
    url: string;
    startMs?: number;
  } | null>(null);
  const replayRequest = useRef<AbortController | null>(null);
  useEffect(
    () => () => {
      if (playing) URL.revokeObjectURL(playing.url);
    },
    [playing],
  );
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setDetail(null);
    setSelectedPart(0);
    setPlaying(null);
    replayRequest.current?.abort();
    void response(
      id ? `/api/records/${encodeURIComponent(id)}` : "/api/records",
      controller.signal,
    )
      .then((r) => r.json())
      .then((data) => {
        if (controller.signal.aborted) return;
        if (id) setDetail(data);
        else setItems(data);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      replayRequest.current?.abort();
    };
  }, [id]);
  async function run(label: string, action: () => Promise<void>) {
    setBusy(label);
    setError("");
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  }
  async function replay(asset: RecordAsset, startMs?: number) {
    replayRequest.current?.abort();
    const controller = new AbortController();
    replayRequest.current = controller;
    setPlaying(null);
    setError("");
    try {
      const blob = await (
        await response(fileUrl(id!, asset), controller.signal)
      ).blob();
      if (!controller.signal.aborted)
        setPlaying({ id: asset.id, url: URL.createObjectURL(blob), startMs });
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    }
  }
  const filtered = items.filter(
    (item) =>
      (filter === "all" || filter === "synthetic"
        ? filter === "all" || item.synthetic
        : item.status === filter) &&
      `${item.title} ${scope(item)} ${date(item.createdAt)}`
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  const audioCount =
    detail?.assets.filter((a) => a.kind !== "image").length ?? 0;
  return (
    <main className="app-shell records-shell">
      <SiteHeader>
        <a className="quiet-button" href="#/">
          返回练习
        </a>
      </SiteHeader>
      {error && (
        <div className="error" role="alert">
          {error}
          <button className="quiet-button" onClick={() => location.reload()}>
            重新加载
          </button>
        </div>
      )}
      {loading ? (
        <p className="records-empty" role="status">
          正在读取练习记录…
        </p>
      ) : id && detail ? (
        <>
          <a className="record-back" href="#/records">
            ← 全部练习记录
          </a>
          <div className="records-heading">
            <div>
              <p className="record-date">{date(detail.summary.createdAt)}</p>
              <h1>{detail.summary.title}</h1>
              <p>{scope(detail.summary)}</p>
            </div>
            <span className={`record-badge ${detail.summary.status}`}>
              {statuses[detail.summary.status]}
              {detail.summary.synthetic ? " · 文字演示" : ""}
            </span>
          </div>
          <section className="record-export" aria-label="导出练习材料">
            <div className="record-totals">
              <span>
                <strong>{detail.summary.answeredCount}</strong> 条回答
              </span>
              <span>
                <strong>{detail.summary.recordingCount}</strong> 段录音
              </span>
              <span>
                <strong>{duration(detail.summary.durationMs)}</strong> 回答时长
              </span>
            </div>
            <div className="record-export-actions">
              <select
                aria-label="导出录音格式"
                value={format}
                disabled={!!busy}
                onChange={(e) => setFormat(e.target.value as ExportFormat)}
              >
                <option value="original">保留原录音格式</option>
                <option value="wav">转换为 WAV</option>
              </select>
              <button
                className="primary"
                disabled={!!busy}
                onClick={() =>
                  void run("bundle", () =>
                    download(
                      `/api/records/${id}/export?format=${format}`,
                      "PET-assessment.zip",
                    ),
                  )
                }
              >
                {busy === "bundle" ? "正在打包…" : "导出评分材料"}
              </button>
              <button
                className="outline-button"
                disabled={!!busy}
                onClick={() =>
                  void run("text", () =>
                    download(
                      `/api/records/${id}/transcript`,
                      "PET-conversation.md",
                    ),
                  )
                }
              >
                仅导出文本
              </button>
            </div>
            <p>
              导出包含{audioCount ? "录音、" : ""}对话文本、题图和评分说明。
            </p>
            {detail.incompleteRecordingCount > 0 && (
              <p className="record-notice">
                另有 {detail.incompleteRecordingCount}{" "}
                段未完成录音，不纳入导出。
              </p>
            )}
          </section>
          <AssessmentPanel
            sessionId={id}
            revision={detail.revision}
            onEvidence={(ref) => {
              setSelectedPart(0);
              const asset = detail.assets.find((a) => a.id === ref.assetId);
              if (asset) void replay(asset, ref.startMs ?? 0);
              requestAnimationFrame(() =>
                document
                  .getElementById(`record-entry-${ref.turnId}`)
                  ?.scrollIntoView({ behavior: "smooth", block: "center" }),
              );
            }}
          />
          <nav className="record-part-tabs" aria-label="按考试部分查看">
            <button
              className={selectedPart === 0 ? "selected" : ""}
              aria-pressed={selectedPart === 0}
              onClick={() => setSelectedPart(0)}
            >
              全部
            </button>
            {detail.parts.map((p) => (
              <button
                key={p.part}
                className={selectedPart === p.part ? "selected" : ""}
                aria-pressed={selectedPart === p.part}
                onClick={() => setSelectedPart(p.part)}
              >
                Part {p.part}
              </button>
            ))}
          </nav>
          {detail.parts
            .filter((p) => !selectedPart || selectedPart === p.part)
            .map((part) => (
              <section
                className="record-part"
                key={part.part}
                aria-label={`Part ${part.part} 对话记录`}
              >
                <div className="record-part-heading">
                  <h2>
                    Part {part.part}{" "}
                    <span>{parts.find((p) => p.id === part.part)?.title}</span>
                  </h2>
                  {part.imageAssetId && (
                    <RecordImage
                      id={id}
                      asset={detail.assets.find(
                        (a) => a.id === part.imageAssetId,
                      )!}
                    />
                  )}
                </div>
                {detail.entries.filter((e) => e.part === part.part).length ===
                  0 && <p className="records-empty">这一部分还没有记录。</p>}
                {detail.entries
                  .filter((e) => e.part === part.part)
                  .map((entry) => (
                    <article
                      key={entry.id}
                      id={`record-entry-${entry.id}`}
                      className={`record-entry ${entry.role}`}
                    >
                      <div className="record-entry-heading">
                        <strong>{roles[entry.role]}</strong>
                        <span>
                          {entry.followup ? "追问" : ""}
                          {entry.excluded ? " · 不纳入评分" : ""}
                          {entry.synthetic ? " · 文字演示" : ""}
                          {entry.status === "skipped"
                            ? " · 已跳过"
                            : entry.status === "not-submitted"
                              ? " · 未提交片段"
                              : entry.status === "interrupted"
                                ? " · 已中断"
                                : ""}
                        </span>
                      </div>
                      {entry.role === "candidate" &&
                        entry.part !== 3 &&
                        entry.questionText && (
                          <blockquote className="record-question">
                            {entry.questionText}
                          </blockquote>
                        )}
                      <p className="record-text">
                        {entry.text || "暂无转写，可回听原录音。"}
                      </p>
                      {entry.source === "reconstructed-script" && (
                        <small className="record-provenance">
                          从题包补充的题目上下文
                        </small>
                      )}
                      {(entry.transcription === "pending" ||
                        entry.transcription === "failed") && (
                        <small className="record-provenance">
                          {entry.transcription === "pending"
                            ? "录音转写仍在核对"
                            : "实时转写未核对，请以录音为准"}
                        </small>
                      )}
                      {entry.assetIds.map((assetId, index) => {
                        const asset = detail.assets.find(
                          (a) => a.id === assetId,
                        )!;
                        return (
                          <div className="record-file" key={assetId}>
                            <div className="record-file-actions">
                              <span>
                                {entry.assetIds.length > 1
                                  ? `片段 ${index + 1} · `
                                  : ""}
                                {asset.durationMs !== null
                                  ? duration(asset.durationMs) + " · "
                                  : ""}
                                {asset.filename
                                  .split(".")
                                  .at(-1)
                                  ?.toUpperCase()}
                              </span>
                              <button
                                className="quiet-button"
                                onClick={() => void replay(asset)}
                                aria-pressed={playing?.id === assetId}
                              >
                                <Icon name="play" />
                                回听
                              </button>
                              <button
                                className="quiet-button"
                                disabled={!!busy}
                                onClick={() =>
                                  void run(assetId, () =>
                                    download(
                                      fileUrl(id, asset, format) +
                                        "&download=1",
                                      asset.filename.split("/").at(-1)!,
                                    ),
                                  )
                                }
                              >
                                {busy === assetId ? "正在导出…" : "下载录音"}
                              </button>
                            </div>
                            {playing?.id === assetId && (
                              <audio
                                key={assetId}
                                controls
                                src={playing.url}
                                onLoadedMetadata={(e) => {
                                  if (playing.startMs !== undefined)
                                    e.currentTarget.currentTime =
                                      playing.startMs / 1000;
                                }}
                                aria-label={`${roles[entry.role]} Part ${entry.part} 片段 ${index + 1} 回听`}
                              />
                            )}
                          </div>
                        );
                      })}
                    </article>
                  ))}
              </section>
            ))}
        </>
      ) : !id ? (
        <>
          <div className="records-heading">
            <div>
              <h1>练习记录</h1>
              <p>{items.length} 场练习，保存在这台电脑</p>
            </div>
            <a className="outline-button" href="#">
              开始练习
            </a>
          </div>
          <div className="records-filters">
            <input
              type="search"
              aria-label="搜索练习记录"
              placeholder="搜索题组、部分或日期"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <select
              aria-label="筛选练习状态"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            >
              <option value="all">全部记录</option>
              <option value="completed">已完成</option>
              <option value="ended-early">提前结束</option>
              <option value="in-progress">未完成</option>
              <option value="synthetic">文字演示</option>
            </select>
          </div>
          {filtered.length === 0 ? (
            <div className="records-empty">
              {items.length
                ? "没有匹配的记录。"
                : "完成一次练习后，可以在这里回听与导出。"}
            </div>
          ) : (
            <div className="record-list">
              {filtered.map((item) => (
                <a
                  key={item.id}
                  href={`#/records/${encodeURIComponent(item.id)}`}
                  className="record-card"
                >
                  <div>
                    <div className="record-card-top">
                      <h2>{item.title}</h2>
                      <span className={`record-badge ${item.status}`}>
                        {statuses[item.status]}
                      </span>
                    </div>
                    <p>
                      {scope(item)}
                      {item.synthetic ? " · 文字演示" : ""}
                    </p>
                    <time>
                      {date(item.createdAt)}
                      {item.timeSource === "message" ? " · 按最早对话时间" : ""}
                    </time>
                  </div>
                  <div className="record-card-counts">
                    <span>{item.answeredCount} 条回答</span>
                    <span>
                      {item.recordingCount} 段录音 · {duration(item.durationMs)}
                    </span>
                    <Icon name="arrow" />
                  </div>
                </a>
              ))}
            </div>
          )}
        </>
      ) : null}
    </main>
  );
}
