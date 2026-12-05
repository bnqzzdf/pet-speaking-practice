import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  LibraryQuestion,
  LibrarySetSummary,
  Part3Draft,
  SpeechPlan,
  SpeechJob,
} from "../../../packages/api-contracts/library";
import { SiteHeader } from "./site-header";
import { ProviderSettingsDialog } from "./provider-settings";
import type { ProviderSettings } from "../../../packages/api-contracts/providers";
import { errorMessage } from "./errors";
import { libraryRequest as api, libraryBlob } from "./library-api";
import "./library.css";
import { LibraryTransferPanel } from "./library-transfer-panel";
import { LibrarySetEditor } from "./library-set-editor";
import { LibraryComposer } from "./library-composer";
import { AssetImage, Pagination } from "./question-picker";

type Question = LibraryQuestion & {
  audioId?: string | null;
  followupAudioId?: string | null;
  reviewedAt?: number | null;
  speechStatus?: "ready" | "preparing" | "failed" | "outdated" | "missing";
};
type SetSummary = LibrarySetSummary;
type Plan = SpeechPlan & { configVersion: number };
const statuses = { draft: "草稿", enabled: "已启用", archived: "已归档" };
const jobNames = {
  queued: "等待生成",
  running: "正在生成",
  completed: "已完成",
  failed: "生成失败",
  cancelled: "已停止",
};
const p2Template =
  "Now I'd like you to talk on your own about something. Here is a photograph. Please tell us what you can see in the photograph.";
function part3Intro(situation: string, goal: string) {
  return `Now, in this part of the test you're going to talk about something together. ${situation.trim()} Here are some ideas. ${goal.trim()} All right? Now, talk together.`;
}
const empty = (part: 1 | 2 | 3 | 4): Question => ({
  id: "",
  version: 1,
  part,
  title: "",
  intro: part === 2 ? p2Template : "",
  assetId: "",
  situation: "",
  goal: "",
  options: [],
  tags: "",
  source: "",
  notes: "",
  status: "draft",
  updatedAt: 0,
});

function savedView() {
  try {
    const value = JSON.parse(localStorage.getItem("pet.library.view") ?? "{}");
    return {
      filter: ["all", "1", "2", "3", "4", "sets"].includes(value.filter)
        ? value.filter
        : "2",
      topic: typeof value.topic === "string" ? value.topic : "",
      search: typeof value.search === "string" ? value.search : "",
      archived: value.archived === true,
      page: Number.isInteger(value.page) && value.page > 0 ? value.page : 1,
      scroll: Number.isFinite(value.scroll) ? value.scroll : 0,
    };
  } catch {
    return {
      filter: "2",
      topic: "",
      search: "",
      archived: false,
      page: 1,
      scroll: 0,
    };
  }
}

export function LibraryPage({
  onPractice,
}: {
  onPractice: (id: string, part: 0 | 1 | 2 | 3 | 4) => void;
}) {
  const [questions, setQuestions] = useState<Question[]>([]),
    [sets, setSets] = useState<SetSummary[]>([]);
  const [jobs, setJobs] = useState<SpeechJob[]>([]),
    [settings, setSettings] = useState<ProviderSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const createMenu = useRef<HTMLDivElement>(null);
  const createTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!createOpen) return;
    const dismiss = (event: PointerEvent) => {
      if (!createMenu.current?.contains(event.target as Node))
        setCreateOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCreateOpen(false);
        createTrigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [createOpen]);
  const [editingSet, setSetEditing] = useState<SetSummary | null | undefined>(
    undefined,
  );
  const [previewScript, setPreviewScript] = useState<"main" | "followup">(
    "main",
  );
  const [saved] = useState(savedView);
  const [filter, setFilter] = useState(saved.filter),
    [topic, setTopic] = useState(saved.topic),
    [search, setSearch] = useState(saved.search),
    [showArchived, setShowArchived] = useState(saved.archived),
    [page, setPage] = useState(saved.page),
    [loaded, setLoaded] = useState(false);
  const resultsStart = useRef<HTMLDivElement>(null),
    editReturn = useRef<number | null>(null),
    restored = useRef(false);

  const [selected, setSelected] = useState<string[]>([]),
    [editing, setEditing] = useState<Question | null>(null);
  const [preview, setPreview] = useState<Question | null>(null),
    [captions, setCaptions] = useState(false);
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [actionBusy, setBusy] = useState(false);
  const [part3DraftStatus, setPart3DraftStatus] = useState<{
    kind: "pending" | "ready" | "error";
    message?: string;
  } | null>(null);
  const generatingPart3 = part3DraftStatus?.kind === "pending";
  const busy = actionBusy || generatingPart3;
  const [plan, setPlan] = useState<{
    data: Plan;
    scope: object;
    force: boolean;
  } | null>(null);
  const [assign, setAssign] = useState<Question | null>(null),
    [target, setTarget] = useState(""),
    [side, setSide] = useState("A");
  const [audio, setAudio] = useState<{ id: string; url: string } | null>(null);
  const [heard, setHeard] = useState<string[]>([]);
  const replay = useRef(0);
  const file = useRef<HTMLInputElement>(null);
  const editor = useRef<HTMLDivElement>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const anyModal = !!(preview || plan || assign);
  useEffect(() => {
    if (anyModal && !modal.current?.open) modal.current?.showModal();
    else if (!anyModal) modal.current?.close();
  }, [anyModal]);
  async function load() {
    // Read job state first: a completed job must never stop polling with older question readiness.
    const j = await api("/speech/jobs");
    const [q, s] = await Promise.all([api("/questions"), api("/sets")]);
    setLoaded(true);
    setQuestions(q);
    setSets(s);
    setJobs(j);
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message));
    void fetch("/api/provider-settings")
      .then((r) => r.json())
      .then(setSettings)
      .catch((e) => setError(e.message));
    return () => {
      replay.current++;
    };
  }, []);
  const running = jobs.some((j) => ["queued", "running"].includes(j.status));
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void load().catch((e) => setError(e.message));
    }, 1500);
    return () => clearInterval(timer);
  }, [running]);
  useEffect(
    () => () => {
      if (audio) URL.revokeObjectURL(audio.url);
    },
    [audio],
  );
  async function action(fn: () => Promise<unknown>) {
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
  function edit(q: Question) {
    editReturn.current = q.id ? window.scrollY : 0;
    setSetEditing(undefined);
    setEditing(structuredClone(q));
    setPart3DraftStatus(null);
    setNotice("");
  }
  useLayoutEffect(() => {
    if (!editing) return;
    editor.current?.scrollIntoView({ block: "start" });
    editor.current
      ?.querySelector<HTMLInputElement>('input:not([type="file"])')
      ?.focus({ preventScroll: true });
  }, [editing?.id, editing?.part]);
  function update(patch: Partial<Question>) {
    setEditing((q) => {
      if (!q) return q;
      const next = { ...q, ...patch };
      if (
        q.part === 3 &&
        (patch.situation !== undefined || patch.goal !== undefined) &&
        q.intro === part3Intro(q.situation, q.goal)
      )
        next.intro = part3Intro(next.situation, next.goal);
      return next;
    });
  }
  async function save(q: Question, close = true) {
    const result = await api(
      q.id ? `/questions/${encodeURIComponent(q.id)}` : "/questions",
      q,
      q.id ? "PUT" : "POST",
    );
    setEditing((current) => (current ? result : null));
    if (!q.id) {
      setFilter(String(q.part));
      setSearch("");
      setTopic("");
      setPage(1);
      setSelected([]);
    }
    await load();
    if (close) setEditing(null);
    setNotice("题目已保存");
    return result as Question;
  }
  async function upload(image?: File) {
    if (!image) return;
    if (image.size > 10 * 1024 * 1024) throw Error("图片不能超过 10 MB。");
    const result = await api("/assets", image);
    update({ assetId: result.id, optionImages: [], compositionKey: "" });
    setPart3DraftStatus(null);
  }
  async function generatePart3(assetId: string) {
    if (busy) return;
    setError("");
    setPart3DraftStatus({ kind: "pending" });
    try {
      const draft: Part3Draft = await api("/questions/part3-draft", {
        assetId,
      });
      setEditing((q) => {
        if (!q || q.part !== 3 || q.id || q.assetId !== assetId) return q;
        const situation = q.situation.trim() ? q.situation : draft.situation;
        const goal = q.goal.trim() ? q.goal : draft.goal;
        return {
          ...q,
          title: q.title.trim() ? q.title : draft.title,
          situation,
          goal,
          options: q.options.some((option) => option.trim())
            ? q.options
            : draft.options,
          intro: q.intro.trim() ? q.intro : part3Intro(situation, goal),
        };
      });
      setPart3DraftStatus({ kind: "ready" });
    } catch (e) {
      setPart3DraftStatus({ kind: "error", message: (e as Error).message });
    }
  }
  async function prepare(scope: object, force = false) {
    setPlan({ data: await api("/speech/plan", scope), scope, force });
  }
  async function listen(id: string) {
    const ticket = ++replay.current;
    const blob = await libraryBlob(`/speech/assets/${encodeURIComponent(id)}`);
    if (ticket !== replay.current) return;
    setAudio({ id, url: URL.createObjectURL(blob) });
  }
  function closeModal() {
    setPreview(null);
    setPlan(null);
    setAssign(null);
    setAudio(null);
    replay.current++;
  }
  const visible = questions.filter(
    (q) =>
      (showArchived || q.status !== "archived") &&
      (filter === "all" || filter === "sets" || String(q.part) === filter) &&
      (!topic ||
        q.tags
          .split(/[,，;；]/)
          .map((s) => s.trim())
          .includes(topic)) &&
      `${q.title} ${q.tags} ${q.intro}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  const matchingSets = sets.filter((s) =>
    s.title.toLowerCase().includes(search.toLowerCase()),
  );
  const size = filter === "1" || filter === "4" ? 20 : 12;
  const total = filter === "sets" ? matchingSets.length : visible.length,
    pages = Math.max(1, Math.ceil(total / size)),
    currentPage = Math.min(page, pages);
  const pageQuestions = visible.slice(
      (currentPage - 1) * size,
      currentPage * size,
    ),
    pageSets = matchingSets.slice((currentPage - 1) * size, currentPage * size);
  function changePage(next: number) {
    setPage(next);
    resultsStart.current?.scrollIntoView({ block: "start" });
  }
  useEffect(() => {
    if (loaded && page > pages) setPage(pages);
  }, [loaded, page, pages]);
  useEffect(() => {
    if (!loaded) return;
    const write = () => {
      try {
        localStorage.setItem(
          "pet.library.view",
          JSON.stringify({
            filter,
            topic,
            search,
            archived: showArchived,
            page: currentPage,
            scroll: window.scrollY,
          }),
        );
      } catch {
        /* storage unavailable */
      }
    };
    if (!restored.current) {
      restored.current = true;
      requestAnimationFrame(() => window.scrollTo(0, saved.scroll));
    }
    write();
    window.addEventListener("scroll", write, { passive: true });
    return () => window.removeEventListener("scroll", write);
  }, [loaded, filter, topic, search, showArchived, currentPage]);
  useEffect(() => {
    if (!editing && editReturn.current !== null) {
      const top = editReturn.current;
      editReturn.current = null;
      requestAnimationFrame(() => window.scrollTo(0, top));
    }
  }, [editing]);
  const previewSaved =
    !!preview?.id &&
    questions.some(
      (q) =>
        q.id === preview.id &&
        q.intro === preview.intro &&
        q.followup === preview.followup,
    );
  const canGeneratePart3 =
    editing?.part === 3 &&
    !editing.id &&
    !!editing.assetId &&
    !editing.compositionKey;
  const needsPart3Draft =
    canGeneratePart3 &&
    (!editing.title.trim() ||
      !editing.situation.trim() ||
      !editing.goal.trim() ||
      !editing.intro.trim() ||
      !editing.options.some((option) => option.trim()));
  return (
    <main className="app-shell library-shell">
      <SiteHeader>
        <a className="quiet-button" href="#/">
          返回练习
        </a>
        <a className="quiet-button" href="#/records">
          练习记录
        </a>
        <button
          className="quiet-button"
          onClick={() => setSettingsOpen(true)}
          disabled={!settings}
        >
          API 设置
        </button>
      </SiteHeader>
      <div className="library-heading">
        <h1>题库</h1>
        <div className="library-actions library-heading-actions">
          <button
            className="outline-button"
            aria-expanded={transferOpen}
            aria-controls="library-transfer"
            onClick={() => setTransferOpen((open) => !open)}
          >
            导入 / 导出
          </button>
          <div
            className="library-create"
            ref={createMenu}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget))
                setCreateOpen(false);
            }}
          >
            <button
              className="primary"
              ref={createTrigger}
              disabled={busy}
              aria-expanded={createOpen}
              aria-controls="library-create-options"
              onClick={() => setCreateOpen((open) => !open)}
            >
              <span aria-hidden="true">＋</span>
              新建
              <svg
                className="library-chevron"
                viewBox="0 0 16 16"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
              >
                <path d="m4 6 4 4 4-4" />
              </svg>
            </button>
            <div
              id="library-create-options"
              className="library-menu library-create-options"
              hidden={!createOpen}
              role="group"
              aria-label="新建类型"
            >
              {([1, 2, 3, 4] as const).map((part) => (
                <button
                  key={part}
                  disabled={busy}
                  onClick={() => {
                    setCreateOpen(false);
                    edit(empty(part));
                  }}
                >
                  新建 Part {part}
                </button>
              ))}
              <button
                disabled={busy}
                onClick={() => {
                  setCreateOpen(false);
                  setEditing(null);
                  setSetEditing(null);
                  createTrigger.current?.focus();
                }}
              >
                新建题组
              </button>
            </div>
          </div>
        </div>
      </div>
      <LibraryTransferPanel
        open={transferOpen}
        ids={selected.length ? selected : visible.map((q) => q.id)}
        onImported={async () => {
          setSelected([]);
          setFilter("all");
          setSearch("");
          setTopic("");
          setPage(1);
          await load();
        }}
      />
      {error && (
        <div className="error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <p role="status" className="library-notice">
          {notice}
        </p>
      )}
      {editing && (
        <section className="library-editor" ref={editor} aria-label="编辑题目">
          <div className="library-section-heading">
            <h2>
              {editing.id ? "编辑题目" : "新建题目"} · Part {editing.part}
            </h2>
            <button
              className="quiet-button"
              disabled={busy}
              onClick={() => setEditing(null)}
            >
              关闭编辑
            </button>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!busy) void action(() => save(editing));
            }}
          >
            <div
              className={
                editing.part === 1 || editing.part === 4
                  ? "library-text-editor"
                  : "library-editor-grid"
              }
            >
              {(editing.part === 2 || editing.part === 3) && (
                <div>
                  <div
                    className="library-upload"
                    tabIndex={0}
                    role="group"
                    aria-label="上传题图"
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => {
                      e.preventDefault();
                      if (!busy)
                        void action(() => upload(e.dataTransfer.files[0]));
                    }}
                    onPaste={(e) => {
                      const image = [...e.clipboardData.files].find((f) =>
                        f.type.startsWith("image/"),
                      );
                      if (image) {
                        e.preventDefault();
                        if (!busy) void action(() => upload(image));
                      }
                    }}
                  >
                    <AssetImage id={editing.assetId} title={editing.title} />
                    <div className="library-actions library-upload-actions">
                      <button
                        type="button"
                        className="outline-button"
                        disabled={busy}
                        onClick={() => file.current?.click()}
                      >
                        {editing.assetId ? "更换图片" : "上传图片"}
                      </button>
                      {canGeneratePart3 && (
                        <button
                          type="button"
                          className="primary"
                          disabled={busy || !needsPart3Draft}
                          onClick={() => void generatePart3(editing.assetId)}
                        >
                          {generatingPart3
                            ? "正在识别图卡…"
                            : "用 Gemini 补全题目"}
                        </button>
                      )}
                    </div>
                    {canGeneratePart3 && part3DraftStatus?.kind === "ready" && (
                      <span role="status" className="library-hint">
                        草稿已填入。请对照题图核对选项和考官台词，再保存。
                      </span>
                    )}
                    {canGeneratePart3 && part3DraftStatus?.kind === "error" && (
                      <div role="alert" className="error">
                        {part3DraftStatus.message}
                      </div>
                    )}
                    <span className="library-hint">
                      JPG / PNG / WebP · 最大 10 MB
                    </span>
                    <input
                      ref={file}
                      type="file"
                      aria-label="选择题图文件"
                      accept="image/jpeg,image/png,image/webp"
                      hidden
                      onChange={(e) => {
                        const image = e.target.files?.[0];
                        e.target.value = "";
                        if (!busy) void action(() => upload(image));
                      }}
                    />
                  </div>
                </div>
              )}
              <div className="library-fields">
                <label>
                  题名
                  <input
                    required
                    maxLength={160}
                    value={editing.title}
                    onChange={(e) => update({ title: e.target.value })}
                  />
                </label>
                {editing.part === 3 && (
                  <>
                    <label>
                      任务情境（英文）
                      <textarea
                        rows={3}
                        value={editing.situation}
                        onChange={(e) => update({ situation: e.target.value })}
                      />
                    </label>
                    <label>
                      讨论目标（英文）
                      <textarea
                        rows={2}
                        value={editing.goal}
                        onChange={(e) => update({ goal: e.target.value })}
                      />
                    </label>
                    <fieldset className="library-options">
                      <legend>选项（英文，与图卡一致）</legend>
                      {editing.options.map((option, i) => (
                        <div key={i}>
                          <input
                            aria-label={`选项 ${i + 1}`}
                            maxLength={200}
                            value={option}
                            onChange={(e) =>
                              update({
                                options: editing.options.map((v, n) =>
                                  n === i ? e.target.value : v,
                                ),
                              })
                            }
                          />
                          <button
                            type="button"
                            className="quiet-button"
                            aria-label={`删除选项 ${i + 1}`}
                            onClick={() =>
                              update({
                                options: editing.options.filter(
                                  (_, n) => n !== i,
                                ),
                                optionImages: editing.optionImages?.filter(
                                  (_, n) => n !== i,
                                ),
                              })
                            }
                          >
                            ×
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        className="quiet-button"
                        disabled={editing.options.length >= 20}
                        onClick={() =>
                          update({ options: [...editing.options, ""] })
                        }
                      >
                        ＋ 添加选项
                      </button>
                    </fieldset>
                    <LibraryComposer
                      key={editing.id}
                      question={editing}
                      onChange={update}
                      onBusy={setBusy}
                    />
                  </>
                )}
                <label>
                  考官台词（英文）
                  <textarea
                    rows={6}
                    maxLength={6000}
                    value={editing.intro}
                    onChange={(e) => update({ intro: e.target.value })}
                  />
                </label>
                {(editing.part === 2 || editing.part === 3) && (
                  <button
                    type="button"
                    className="quiet-button library-template"
                    onClick={() =>
                      update({
                        intro:
                          editing.part === 2
                            ? p2Template
                            : part3Intro(editing.situation, editing.goal),
                      })
                    }
                  >
                    填入句式模板
                  </button>
                )}
                {(editing.part === 1 || editing.part === 4) && (
                  <label>
                    固定追问（可选）
                    <textarea
                      rows={3}
                      maxLength={6000}
                      value={editing.followup ?? ""}
                      onChange={(e) => update({ followup: e.target.value })}
                    />
                  </label>
                )}
                <label>
                  主题
                  <input
                    value={editing.tags}
                    onChange={(e) => update({ tags: e.target.value })}
                  />
                </label>
                <details>
                  <summary>出处与备注</summary>
                  <label>
                    出处
                    <input
                      value={editing.source}
                      onChange={(e) => update({ source: e.target.value })}
                    />
                  </label>
                  <label>
                    备注
                    <textarea
                      value={editing.notes}
                      onChange={(e) => update({ notes: e.target.value })}
                    />
                  </label>
                </details>
              </div>
            </div>
            <div className="library-editor-footer">
              <button
                type="button"
                className="quiet-button"
                disabled={generatingPart3}
                onClick={() => {
                  setPreview(editing);
                  setCaptions(false);
                }}
              >
                预览练习
              </button>
              <div className="library-actions">
                <button
                  type="button"
                  className="outline-button"
                  disabled={busy || !editing.title.trim()}
                  onClick={() =>
                    void action(() => save({ ...editing, status: "draft" }))
                  }
                >
                  保存草稿
                </button>
                <button
                  className="primary"
                  type="button"
                  disabled={busy || !editing.title.trim()}
                  onClick={() =>
                    void action(() => save({ ...editing, status: "enabled" }))
                  }
                >
                  保存并启用
                </button>
              </div>
            </div>
          </form>
        </section>
      )}
      {editingSet !== undefined && (
        <LibrarySetEditor
          key={editingSet?.id ?? "new"}
          initial={editingSet}
          questions={questions}
          onSaved={load}
          onClose={() => setSetEditing(undefined)}
        />
      )}
      <div className="library-browse" ref={resultsStart}>
        <div className="library-tabs" aria-label="题库筛选">
          {[
            ["all", "全部"],
            ["1", "Part 1"],
            ["2", "Part 2"],
            ["3", "Part 3"],
            ["4", "Part 4"],
            ["sets", "题组"],
          ].map(([value, label]) => (
            <button
              key={value}
              aria-pressed={filter === value}
              onClick={() => {
                setFilter(value);
                setPage(1);
                setSelected([]);
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="library-toolbar">
          <input
            type="search"
            aria-label="搜索题目"
            placeholder="搜索题目"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
              setSelected([]);
            }}
          />
          {filter !== "sets" && (
            <>
              <select
                aria-label="主题筛选"
                value={topic}
                onChange={(e) => {
                  setTopic(e.target.value);
                  setPage(1);
                  setSelected([]);
                }}
              >
                <option value="">全部主题</option>
                {[
                  ...new Set(
                    questions.flatMap((q) =>
                      q.tags
                        .split(/[,，;；]/)
                        .map((s) => s.trim())
                        .filter(Boolean),
                    ),
                  ),
                ]
                  .sort()
                  .map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
              </select>
              <button
                className="quiet-button library-random"
                disabled={!visible.some((q) => q.status === "enabled")}
                onClick={() => {
                  const pool = visible.filter((q) => q.status === "enabled");
                  const q = pool[Math.floor(Math.random() * pool.length)];
                  if (q) onPractice(`question:${q.id}`, q.part);
                }}
              >
                随机练一题
              </button>
            </>
          )}
          <button
            className="outline-button"
            disabled={busy}
            onClick={() => void action(() => prepare({ all: true }))}
          >
            准备全部语音
          </button>
        </div>
      </div>
      {filter !== "sets" && (
        <div className="library-selection">
          <label>
            <input
              type="checkbox"
              disabled={!pageQuestions.length}
              ref={(input) => {
                if (input)
                  input.indeterminate =
                    pageQuestions.some((q) => selected.includes(q.id)) &&
                    !pageQuestions.every((q) => selected.includes(q.id));
              }}
              checked={
                pageQuestions.length > 0 &&
                pageQuestions.every((q) => selected.includes(q.id))
              }
              onChange={(e) =>
                setSelected((ids) =>
                  e.target.checked
                    ? [...new Set([...ids, ...pageQuestions.map((q) => q.id)])]
                    : ids.filter(
                        (id) => !pageQuestions.some((q) => q.id === id),
                      ),
                )
              }
            />
            选择本页
          </label>
          <span className="library-selection-count">
            {selected.length ? `已选 ${selected.length} 项` : `共 ${total} 项`}
          </span>
          {selected.length > 0 && (
            <div className="library-bulk-actions">
              <button
                className="quiet-button"
                disabled={selected.length === visible.length}
                onClick={() => setSelected(visible.map((q) => q.id))}
              >
                选择全部筛选结果（{visible.length}）
              </button>
              <button
                className="quiet-button"
                disabled={busy}
                onClick={() =>
                  void action(() => prepare({ questionIds: selected }))
                }
              >
                准备所选语音（{selected.length}）
              </button>
              <button className="quiet-button" onClick={() => setSelected([])}>
                清除选择（{selected.length}）
              </button>
            </div>
          )}
          <label className="library-archived">
            <input
              type="checkbox"
              checked={showArchived}
              onChange={(e) => {
                setShowArchived(e.target.checked);
                setPage(1);
                setSelected([]);
              }}
            />
            显示归档
          </label>
        </div>
      )}
      <Pagination
        page={currentPage}
        pages={pages}
        total={total}
        showTotal={filter === "sets"}
        onChange={changePage}
      />
      {filter === "sets" ? (
        <div className="library-sets">
          {pageSets.map((s) => (
            <article key={s.id}>
              <h2>{s.title}</h2>
              <p>
                {statuses[s.status]} · Part 1：{s.p1.length} 题 · Part 4：
                {s.p4.length} 题
              </p>
              {!s.available && <p>题组尚未启用或包含不完整、已归档题目。</p>}
              <p>
                Part 2 A：
                {questions.find((q) => q.id === s.p2Sides?.A)?.title}
              </p>
              <p>
                Part 2 B：
                {questions.find((q) => q.id === s.p2Sides?.B)?.title}
              </p>
              <p>Part 3：{questions.find((q) => q.id === s.p3)?.title}</p>
              <div className="library-actions">
                <button
                  className="primary"
                  disabled={!s.available}
                  onClick={() => onPractice(s.id, 0)}
                >
                  练习题组
                </button>
                <button
                  className="quiet-button"
                  disabled={generatingPart3}
                  onClick={() => {
                    setEditing(null);
                    setSetEditing(s);
                  }}
                >
                  编辑题组
                </button>
                <button
                  className="outline-button"
                  disabled={busy || !s.available}
                  onClick={() => void action(() => prepare({ setId: s.id }))}
                >
                  准备题组语音
                </button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <div
          className={`library-grid ${filter === "1" || filter === "4" ? "library-text-list" : ""}`}
        >
          {pageQuestions.map((q) => (
            <article
              className={`library-card ${q.part === 1 || q.part === 4 ? "library-card-text" : ""}`}
              key={q.id}
            >
              <div className="library-card-picture">
                {q.part === 1 || q.part === 4 ? (
                  <span className="library-text-part">P{q.part}</span>
                ) : (
                  <AssetImage id={q.assetId} title={q.title} />
                )}
                <label className="library-card-select">
                  <input
                    type="checkbox"
                    aria-label={`选择 ${q.title}`}
                    checked={selected.includes(q.id)}
                    onChange={(e) =>
                      setSelected((ids) =>
                        e.target.checked
                          ? [...ids, q.id]
                          : ids.filter((id) => id !== q.id),
                      )
                    }
                  />
                </label>
              </div>
              <div className="library-card-body">
                <div className="library-card-meta">
                  <span>Part {q.part}</span>
                  <span>{statuses[q.status]}</span>
                  <span
                    className={
                      q.speechStatus === "ready" ? "library-ready" : ""
                    }
                  >
                    {q.speechStatus === "ready"
                      ? q.reviewedAt
                        ? "已试听"
                        : "语音就绪"
                      : {
                          preparing: "准备中",
                          failed: "生成失败",
                          outdated: "语音需更新",
                          missing: "未准备语音",
                          ready: "语音就绪",
                        }[q.speechStatus ?? "missing"]}
                  </span>
                </div>
                <h2>{q.title}</h2>
                {q.tags && <p className="library-card-tags">{q.tags}</p>}
                <div className="library-card-buttons">
                  <button
                    className="primary"
                    disabled={busy || q.status !== "enabled"}
                    onClick={() => onPractice(`question:${q.id}`, q.part)}
                  >
                    练习
                  </button>
                  <button
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => edit(q)}
                  >
                    编辑
                  </button>
                  <details>
                    <summary aria-label={`${q.title} 更多操作`}>•••</summary>
                    <div className="library-menu">
                      <button
                        onClick={() => {
                          setPreview(q);
                          setCaptions(false);
                        }}
                      >
                        预览 / 试听
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void action(() => prepare({ questionIds: [q.id] }))
                        }
                      >
                        准备语音
                      </button>
                      <button
                        disabled={generatingPart3}
                        onClick={() =>
                          edit({
                            ...q,
                            id: "",
                            title: `${q.title}（副本）`,
                            status: "draft",
                            audioId: null,
                          })
                        }
                      >
                        复制题目
                      </button>
                      <button
                        disabled={q.status !== "enabled" || !sets.length}
                        onClick={() => {
                          setAssign(q);
                          setTarget(sets[0]?.id ?? "");
                          setSide("A");
                        }}
                      >
                        加入题组
                      </button>
                      <button
                        disabled={busy}
                        onClick={() =>
                          void action(async () => {
                            await save(
                              {
                                ...q,
                                status:
                                  q.status === "archived"
                                    ? "draft"
                                    : "archived",
                              },
                              false,
                            );
                            setEditing(null);
                          })
                        }
                      >
                        {q.status === "archived" ? "恢复为草稿" : "归档"}
                      </button>
                    </div>
                  </details>
                </div>
              </div>
            </article>
          ))}
        </div>
      )}
      {pages > 1 && (
        <Pagination
          page={currentPage}
          pages={pages}
          total={total}
          onChange={changePage}
        />
      )}
      {filter !== "sets" && !visible.length && (
        <p className="library-empty">没有符合条件的题目。</p>
      )}
      {jobs.length > 0 && (
        <section className="library-jobs" aria-label="语音生成任务">
          <h2>语音任务</h2>
          {jobs.slice(0, 5).map((job) => (
            <div key={job.id} className="library-job">
              <div>
                <strong>{jobNames[job.status]}</strong>
                <span>
                  {job.items.filter((i) => i.status === "ready").length} /{" "}
                  {job.items.length} · {job.profile.voice}
                </span>
                <progress
                  max={job.items.length || 1}
                  value={job.items.filter((i) => i.status === "ready").length}
                />
                {job.items.some((i) => i.error) && (
                  <p>{errorMessage(job.items.find((i) => i.error)!.error!)}</p>
                )}
              </div>
              {["queued", "running"].includes(job.status) ? (
                <button
                  className="quiet-button"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      await api(`/speech/jobs/${job.id}/cancel`, {});
                      await load();
                    })
                  }
                >
                  停止
                </button>
              ) : (
                ["failed", "cancelled"].includes(job.status) && (
                  <button
                    className="quiet-button"
                    disabled={busy}
                    onClick={() =>
                      void action(async () => {
                        await api(`/speech/jobs/${job.id}/retry`, {
                          requestId: crypto.randomUUID(),
                        });
                        await load();
                      })
                    }
                  >
                    重试未完成项
                  </button>
                )
              )}
            </div>
          ))}
        </section>
      )}
      <dialog
        ref={modal}
        className="library-dialog"
        onCancel={(e) => {
          e.preventDefault();
          closeModal();
        }}
      >
        <button
          className="quiet-button library-dialog-close"
          onClick={closeModal}
        >
          关闭
        </button>
        {preview && (
          <>
            <h2>{preview.title || "题目预览"}</h2>
            {(preview.part === 2 || preview.part === 3) && (
              <div className="library-preview-image">
                <AssetImage id={preview.assetId} title={preview.title} />
              </div>
            )}
            {preview.followup && (
              <label>
                试听内容
                <select
                  value={previewScript}
                  onChange={(e) =>
                    setPreviewScript(e.target.value as "main" | "followup")
                  }
                >
                  <option value="main">主问题</option>
                  <option value="followup">固定追问</option>
                </select>
              </label>
            )}
            <label className="library-caption-switch">
              <input
                type="checkbox"
                checked={captions}
                onChange={(e) => setCaptions(e.target.checked)}
              />
              显示台词
            </label>
            {captions && (
              <p className="library-script">
                {(preview.followup && previewScript === "followup"
                  ? preview.followup
                  : preview.intro) || "尚未填写台词"}
              </p>
            )}
            {preview.part === 3 && (
              <details>
                <summary>核对选项</summary>
                <ul>
                  {preview.options.map((v, i) => (
                    <li key={i}>{v}</li>
                  ))}
                </ul>
              </details>
            )}
            {previewSaved ? (
              <div className="library-actions">
                <button
                  className="outline-button"
                  disabled={busy}
                  onClick={() =>
                    void action(async () => {
                      const result: Plan = await api("/speech/plan", {
                        questionIds: [preview.id],
                        script: preview.followup ? previewScript : "main",
                      });
                      const id = result.items[0]?.audioId;
                      if (!id) throw Error("请先准备这道题的语音。");
                      await listen(id);
                    })
                  }
                >
                  试听
                </button>
                <button
                  className="quiet-button"
                  disabled={busy}
                  onClick={() => {
                    const id = preview.id;
                    setPreview(null);
                    void action(() =>
                      prepare(
                        {
                          questionIds: [id],
                          script: preview.followup ? previewScript : "main",
                        },
                        true,
                      ),
                    );
                  }}
                >
                  重新生成语音
                </button>
              </div>
            ) : (
              <p>保存题目后可准备和试听语音。</p>
            )}
          </>
        )}
        {plan && (
          <>
            <h2>{plan.force ? "重新生成语音" : "准备语音"}</h2>
            <p>
              {plan.data.profile.voice} · {plan.data.profile.model}
            </p>
            <div className="library-plan-count">
              <strong>{plan.force ? 1 : plan.data.missing}</strong>
              <span>
                段待生成 ·{" "}
                {plan.force
                  ? plan.data.items.reduce((n, i) => n + i.text.length, 0)
                  : plan.data.characters}{" "}
                字符
              </span>
            </div>
            <p>
              已有 {plan.data.ready} 段可复用。生成使用已配置的 Gemini API。
            </p>
            <details>
              <summary>查看台词（{plan.data.total}）</summary>
              {plan.data.items.map((item) => (
                <p className="library-script" key={item.key}>
                  {item.text}
                </p>
              ))}
            </details>
            <button
              className="primary"
              disabled={busy || (!plan.force && !plan.data.missing)}
              onClick={() =>
                void action(async () => {
                  await api("/speech/jobs", {
                    ...plan.scope,
                    force: plan.force,
                    configVersion: plan.data.configVersion,
                    keys: plan.data.items.map((i) => i.key),
                    requestId: crypto.randomUUID(),
                  });
                  setPlan(null);
                  await load();
                  setNotice("语音任务已创建，离开题库页面后仍会继续。");
                })
              }
            >
              {plan.force ? "生成新版本" : "生成缺失语音"}
            </button>
          </>
        )}
        {assign && (
          <>
            <h2>加入题组</h2>
            <p>{assign.title}</p>
            <label>
              题组
              <select
                value={target}
                onChange={(e) => setTarget(e.target.value)}
              >
                {sets.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
            {assign.part === 2 && (
              <label>
                图片位置
                <select value={side} onChange={(e) => setSide(e.target.value)}>
                  <option value="A">图片 A</option>
                  <option value="B">图片 B</option>
                </select>
              </label>
            )}
            <p>
              {assign.part === 1 || assign.part === 4
                ? `添加到 Part ${assign.part} 末尾`
                : `替换题组中的 Part ${assign.part}${assign.part === 2 ? ` 图片 ${side}` : " 讨论题"}`}
              ，已有练习记录保留原题。
            </p>
            <button
              className="primary"
              disabled={busy || !target}
              onClick={() =>
                void action(async () => {
                  await api(`/sets/${encodeURIComponent(target)}/questions`, {
                    questionId: assign.id,
                    side,
                    version: sets.find((s) => s.id === target)?.version,
                  });
                  setAssign(null);
                  await load();
                  setNotice("题组已更新");
                })
              }
            >
              {assign.part === 1 || assign.part === 4
                ? "加入题组"
                : "加入并替换"}
            </button>
          </>
        )}
        {error && anyModal && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
        {audio && (
          <div className="library-listen">
            <audio
              controls
              autoPlay
              src={audio.url}
              onEnded={() => setHeard((ids) => [...ids, audio.id])}
            />
            <button
              className="quiet-button"
              disabled={busy || !heard.includes(audio.id)}
              onClick={() =>
                void action(async () => {
                  await api(`/speech/assets/${audio.id}/review`, {});
                  await load();
                  setNotice("已记录试听确认");
                })
              }
            >
              确认已试听
            </button>
          </div>
        )}
      </dialog>
      {settingsOpen && settings && (
        <ProviderSettingsDialog
          initial={settings}
          request={async (path, body, method = body ? "POST" : "GET") => {
            const response = await fetch(path, {
              method,
              headers: { "Content-Type": "application/json" },
              body: body ? JSON.stringify(body) : undefined,
            });
            const data = await response.json();
            if (!response.ok) throw Error(errorMessage(data.error));
            return data;
          }}
          onClose={() => setSettingsOpen(false)}
          onSaved={(value) => {
            setSettings(value);
            void load().catch((e) => setError(e.message));
          }}
        />
      )}
    </main>
  );
}
