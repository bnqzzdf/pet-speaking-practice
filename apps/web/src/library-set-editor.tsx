import { useState } from "react";
import type {
  LibraryQuestion,
  LibrarySetSummary,
  LibraryStatus,
} from "../../../packages/api-contracts/library";
import { libraryRequest as api } from "./library-api";
import { QuestionPicker, AssetImage } from "./question-picker";
export function LibrarySetEditor({
  initial,
  questions,
  onSaved,
  onClose,
}: {
  initial: LibrarySetSummary | null;
  questions: LibraryQuestion[];
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState(initial?.title ?? ""),
    [p1, setP1] = useState(initial?.p1 ?? []),
    [p4, setP4] = useState(initial?.p4 ?? []),
    [a, setA] = useState(initial?.p2Sides.A ?? ""),
    [b, setB] = useState(initial?.p2Sides.B ?? ""),
    [p3, setP3] = useState(initial?.p3 ?? "");
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [picking, setPicking] = useState<1 | 4 | "A" | "B" | 3 | null>(null);
  const candidates = (part: number) =>
    questions.filter((q) => q.part === part && q.status === "enabled");
  async function save(status: LibraryStatus) {
    setBusy(true);
    setError("");
    try {
      await api(
        initial ? `/sets/${initial.id}` : "/sets",
        {
          title,
          status,
          p1,
          p4,
          p2A: a,
          p2B: b,
          p3,
          version: initial?.version,
        },
        initial ? "PUT" : "POST",
      );
      await onSaved();
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function ordered(part: 1 | 4, values: string[], set: (v: string[]) => void) {
    return (
      <fieldset>
        <legend>Part {part}</legend>
        <ol>
          {values.map((id, index) => (
            <li key={id}>
              <span>{questions.find((q) => q.id === id)?.title ?? id}</span>
              <button
                type="button"
                className="quiet-button"
                disabled={busy || index === 0}
                aria-label={`Part ${part} 第 ${index + 1} 题上移`}
                onClick={() => {
                  const next = [...values];
                  [next[index - 1], next[index]] = [
                    next[index],
                    next[index - 1],
                  ];
                  set(next);
                }}
              >
                ↑
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={busy || index === values.length - 1}
                aria-label={`Part ${part} 第 ${index + 1} 题下移`}
                onClick={() => {
                  const next = [...values];
                  [next[index + 1], next[index]] = [
                    next[index],
                    next[index + 1],
                  ];
                  set(next);
                }}
              >
                ↓
              </button>
              <button
                type="button"
                className="quiet-button"
                disabled={busy}
                aria-label={`Part ${part} 删除第 ${index + 1} 题`}
                onClick={() => set(values.filter((v) => v !== id))}
              >
                ×
              </button>
            </li>
          ))}
        </ol>
        <button
          type="button"
          className="outline-button"
          aria-label={`添加 Part ${part} 题目`}
          disabled={busy || values.length >= 30}
          onClick={() => setPicking(part)}
        >
          添加题目
        </button>
      </fieldset>
    );
  }
  return (
    <section
      className="library-editor library-set-editor"
      aria-label="编辑完整题组"
    >
      <div className="library-section-heading">
        <h2>{initial ? "编辑题组" : "新建完整题组"}</h2>
        <button className="quiet-button" disabled={busy} onClick={onClose}>
          关闭组卷
        </button>
      </div>
      <label>
        题组名称
        <input
          value={title}
          maxLength={160}
          onChange={(e) => setTitle(e.target.value)}
        />
      </label>
      <div className="library-editor-grid">
        {ordered(1, p1, setP1)}
        {ordered(4, p4, setP4)}
      </div>
      <div className="library-editor-grid set-picture-grid">
        {(["A", "B", 3] as const).map((slot) => {
          const id = slot === "A" ? a : slot === "B" ? b : p3,
            q = questions.find((q) => q.id === id);
          return (
            <div className="set-question-slot" key={slot}>
              <h3>{slot === 3 ? "Part 3 讨论题" : `Part 2 图片 ${slot}`}</h3>
              {q && (
                <>
                  <div className="set-question-thumb">
                    <AssetImage id={q.assetId} title={q.title} />
                  </div>
                  <p>
                    {q.title}
                    {q.status !== "enabled"
                      ? `（${q.status === "draft" ? "草稿" : "已归档"}）`
                      : ""}
                  </p>
                </>
              )}
              <button
                type="button"
                className="outline-button"
                disabled={busy}
                aria-label={
                  slot === 3 ? "选择 Part 3 讨论题" : `选择 Part 2 图片 ${slot}`
                }
                onClick={() => setPicking(slot)}
              >
                {q ? "更换题目" : "选择题目"}
              </button>
              {q && (
                <button
                  type="button"
                  className="quiet-button"
                  disabled={busy}
                  aria-label={
                    slot === 3
                      ? "移除 Part 3 讨论题"
                      : `移除 Part 2 图片 ${slot}`
                  }
                  onClick={() => {
                    if (slot === "A") setA("");
                    else if (slot === "B") setB("");
                    else setP3("");
                  }}
                >
                  移除
                </button>
              )}
            </div>
          );
        })}
      </div>
      {picking !== null && (
        <QuestionPicker
          title={
            typeof picking === "number"
              ? `选择 Part ${picking} 题目`
              : `选择 Part 2 图片 ${picking}`
          }
          items={candidates(
            picking === "A" || picking === "B" ? 2 : picking,
          ).map((q) => ({ ...q, text: q.intro }))}
          multiple={picking === 1 || picking === 4}
          excluded={picking === 1 ? p1 : picking === 4 ? p4 : []}
          limit={
            30 - (picking === 1 ? p1.length : picking === 4 ? p4.length : 0)
          }
          selected={
            picking === "A"
              ? [a]
              : picking === "B"
                ? [b]
                : picking === 3
                  ? [p3]
                  : []
          }
          onConfirm={(ids) => {
            if (picking === 1) setP1([...p1, ...ids]);
            else if (picking === 4) setP4([...p4, ...ids]);
            else if (picking === "A") setA(ids[0]);
            else if (picking === "B") setB(ids[0]);
            else setP3(ids[0]);
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <div className="library-actions">
        <button
          className="outline-button"
          disabled={busy || !title.trim()}
          onClick={() => void save("draft")}
        >
          保存题组草稿
        </button>
        <button
          className="primary"
          disabled={busy || !title.trim()}
          onClick={() => void save("enabled")}
        >
          保存并启用题组
        </button>
        {initial && (
          <button
            className="quiet-button"
            disabled={busy}
            onClick={() => void save("archived")}
          >
            归档题组
          </button>
        )}
      </div>
    </section>
  );
}
