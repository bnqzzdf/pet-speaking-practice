import { useState } from "react";
import type {
  LibraryQuestion,
  LibrarySetSummary,
  LibraryStatus,
} from "../../../packages/api-contracts/library";
import { libraryRequest as api } from "./library-api";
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
  const candidates = (part: number) =>
    questions.filter((q) => q.part === part && q.status === "enabled");
  const options = (part: number) =>
    questions
      .filter(
        (q) =>
          q.part === part &&
          (q.status === "enabled" || [a, b, p3].includes(q.id)),
      )
      .map((q) => (
        <option key={q.id} value={q.id}>
          {q.title}
          {q.status !== "enabled"
            ? `（${q.status === "draft" ? "草稿" : "已归档"}）`
            : ""}
        </option>
      ));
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
        <select
          aria-label={`添加 Part ${part} 题目`}
          value=""
          disabled={busy || values.length >= 30}
          onChange={(e) => {
            if (e.target.value) set([...values, e.target.value]);
          }}
        >
          <option value="">添加题目…</option>
          {candidates(part)
            .filter((q) => !values.includes(q.id))
            .map((q) => (
              <option key={q.id} value={q.id}>
                {q.title}
              </option>
            ))}
        </select>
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
      <div className="library-editor-grid">
        <label>
          Part 2 图片 A
          <select value={a} onChange={(e) => setA(e.target.value)}>
            <option value="">选择图片…</option>
            {options(2)}
          </select>
        </label>
        <label>
          Part 2 图片 B
          <select value={b} onChange={(e) => setB(e.target.value)}>
            <option value="">选择图片…</option>
            {options(2)}
          </select>
        </label>
      </div>
      <label>
        Part 3 讨论题
        <select value={p3} onChange={(e) => setP3(e.target.value)}>
          <option value="">选择讨论题…</option>
          {options(3)}
        </select>
      </label>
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
