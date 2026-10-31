import { useEffect, useRef, useState } from "react";
import { libraryBlob } from "./library-api";
import "./question-picker.css";

export interface PickerItem {
  id: string;
  title: string;
  part?: number;
  tags?: string;
  assetId?: string;
  text?: string;
  kind?: "question" | "set";
}
export const topicsOf = (tags = "") =>
  tags
    .split(/[,，;；]/)
    .map((t) => t.trim())
    .filter(Boolean);
export function AssetImage({ id, title }: { id: string; title: string }) {
  const [url, setUrl] = useState(""),
    [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    let object = "";
    setUrl("");
    setError("");
    if (id)
      void libraryBlob(`/assets/${encodeURIComponent(id)}`, abort.signal)
        .then((blob) => {
          if (abort.signal.aborted) return;
          object = URL.createObjectURL(blob);
          setUrl(object);
        })
        .catch((e) => {
          if (!abort.signal.aborted) setError(e.message);
        });
    return () => {
      abort.abort();
      if (object) URL.revokeObjectURL(object);
    };
  }, [id]);
  return url ? (
    <img src={url} alt={title || "题目图片"} />
  ) : (
    <span className="library-image-empty">
      {error || (id ? "加载图片…" : "添加图片")}
    </span>
  );
}
export function Pagination({
  page,
  pages,
  total,
  onChange,
  showTotal = true,
}: {
  page: number;
  pages: number;
  total: number;
  onChange: (page: number) => void;
  showTotal?: boolean;
}) {
  return (
    <nav className="question-pagination" aria-label="题目分页">
      <span>
        {showTotal && `共 ${total} 项 · `}
        {page} / {pages} 页
      </span>
      <button
        type="button"
        className="quiet-button"
        disabled={page <= 1}
        onClick={() => onChange(page - 1)}
      >
        上一页
      </button>
      <button
        type="button"
        className="quiet-button"
        disabled={page >= pages}
        onClick={() => onChange(page + 1)}
      >
        下一页
      </button>
    </nav>
  );
}
export function QuestionPicker({
  title,
  items,
  selected = [],
  multiple = false,
  excluded = [],
  limit = 30,
  onConfirm,
  onClose,
}: {
  title: string;
  items: PickerItem[];
  selected?: string[];
  multiple?: boolean;
  excluded?: string[];
  limit?: number;
  onConfirm: (ids: string[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    results = useRef<HTMLDivElement>(null);
  const [opener] = useState(() => document.activeElement as HTMLElement | null);
  const [search, setSearch] = useState(""),
    [topic, setTopic] = useState(""),
    [page, setPage] = useState(1),
    [chosen, setChosen] = useState(selected);
  const hasKinds =
    items.some((i) => i.kind === "set") &&
    items.some((i) => i.kind === "question");
  const [kind, setKind] = useState(
    items.find((i) => selected.includes(i.id))?.kind ?? "question",
  );
  useEffect(() => {
    const node = dialog.current;
    node?.showModal();
    return () => {
      node?.close();
      requestAnimationFrame(() => opener?.focus({ preventScroll: true }));
    };
  }, []);
  const scoped = items.filter((i) => !hasKinds || i.kind === kind);
  const filtered = scoped.filter(
    (i) =>
      (!topic || topicsOf(i.tags).includes(topic)) &&
      `${i.title} ${i.tags ?? ""} ${i.text ?? ""}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
  );
  const imageMode = scoped.some((i) => i.assetId),
    size = imageMode ? 12 : 20,
    pages = Math.max(1, Math.ceil(filtered.length / size)),
    current = Math.min(page, pages);
  const shown = filtered.slice((current - 1) * size, current * size);
  const valid = chosen.filter(
    (id) => items.some((i) => i.id === id) && !excluded.includes(id),
  );
  function reset(fn: () => void) {
    fn();
    setPage(1);
    results.current?.scrollTo(0, 0);
  }
  return (
    <dialog
      ref={dialog}
      className="question-picker"
      aria-label={title}
      onKeyDownCapture={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          onClose();
        }
      }}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <header>
        <h2>{title}</h2>
        <button type="button" className="quiet-button" onClick={onClose}>
          取消
        </button>
      </header>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (valid.length) onConfirm(valid);
        }}
      >
        <div className="picker-filters">
          <input
            autoFocus
            type="search"
            aria-label="搜索候选题目"
            placeholder="搜索题名、主题"
            value={search}
            onChange={(e) => reset(() => setSearch(e.target.value))}
          />
          <select
            aria-label="候选题目主题"
            value={topic}
            onChange={(e) => reset(() => setTopic(e.target.value))}
          >
            <option value="">全部主题</option>
            {[...new Set(scoped.flatMap((i) => topicsOf(i.tags)))]
              .sort()
              .map((t) => (
                <option key={t}>{t}</option>
              ))}
          </select>
        </div>
        {hasKinds && (
          <div className="picker-kinds">
            {(["question", "set"] as const).map((k) => (
              <button
                type="button"
                key={k}
                aria-pressed={kind === k}
                onClick={() =>
                  reset(() => {
                    setKind(k);
                    setTopic("");
                  })
                }
              >
                {k === "question" ? "独立题目" : "题组中的这一部分"}
              </button>
            ))}
          </div>
        )}
        <div
          className={`picker-results ${imageMode ? "picker-pictures" : ""}`}
          ref={results}
        >
          {shown.map((item) => {
            const existing = excluded.includes(item.id),
              checked = chosen.includes(item.id),
              disabled =
                existing || (multiple && !checked && valid.length >= limit);
            return (
              <article key={item.id} className={checked ? "is-selected" : ""}>
                <label>
                  {item.assetId && (
                    <div className="picker-thumbnail">
                      <AssetImage id={item.assetId} title={item.title} />
                    </div>
                  )}
                  <div className="picker-option">
                    <input
                      type={multiple ? "checkbox" : "radio"}
                      name="picked-question"
                      aria-label={`选择 ${item.title}`}
                      disabled={disabled}
                      checked={existing || checked}
                      onChange={() =>
                        setChosen((ids) =>
                          multiple
                            ? checked
                              ? ids.filter((id) => id !== item.id)
                              : [...ids, item.id]
                            : [item.id],
                        )
                      }
                    />
                    <span>
                      <strong>{item.title}</strong>
                      {existing ? (
                        <small>已加入</small>
                      ) : item.tags ? (
                        <small>{item.tags}</small>
                      ) : null}
                    </span>
                  </div>
                </label>
                {item.text && (
                  <details>
                    <summary>预览题目</summary>
                    <p>{item.text}</p>
                  </details>
                )}
              </article>
            );
          })}
          {!shown.length && (
            <p className="picker-empty">没有符合条件的题目。</p>
          )}
        </div>
        <Pagination
          page={current}
          pages={pages}
          total={filtered.length}
          onChange={(p) => {
            setPage(p);
            results.current?.scrollTo(0, 0);
          }}
        />
        <footer>
          {multiple && (
            <span>
              已选择 {valid.length} / {limit}
            </span>
          )}
          <button type="submit" className="primary" disabled={!valid.length}>
            {multiple
              ? `加入所选（${valid.length}）`
              : items.find((i) => i.id === valid[0])?.kind === "set"
                ? "使用这个题组"
                : "使用这道题"}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
