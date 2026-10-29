import { useEffect, useState } from "react";
import { QuestionPicker, AssetImage, type PickerItem } from "./question-picker";
import { libraryRequest } from "./library-api";
import type { LibraryQuestion } from "../../../packages/api-contracts/library";
export type PracticePack = {
  id: string;
  title: string;
  singlePart?: 1 | 2 | 3 | 4;
};
export function PracticeSelector({
  packs,
  id,
  part,
  disabled,
  onChange,
}: {
  packs: PracticePack[];
  id: string;
  part: number;
  disabled: boolean;
  onChange: (id: string) => void;
}) {
  const [questions, setQuestions] = useState<LibraryQuestion[]>([]),
    [open, setOpen] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    libraryRequest("/questions")
      .then((q) => {
        if (active) setQuestions(q);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, []);
  const items: PickerItem[] = packs
    .filter((p) =>
      part === 0 ? !p.singlePart : !p.singlePart || p.singlePart === part,
    )
    .map((p) => {
      const q = questions.find((q) => `question:${q.id}` === p.id);
      return {
        id: p.id,
        title: p.title,
        kind: p.singlePart ? "question" : "set",
        tags: q?.tags,
        assetId: q?.assetId,
        text: q?.intro,
        part: p.singlePart,
      };
    });
  const chosen = items.find((p) => p.id === id);
  return (
    <div className="practice-choice">
      <div className="practice-choice-current">
        {chosen?.assetId && (
          <AssetImage id={chosen.assetId} title={chosen.title} />
        )}
        <strong>
          {chosen
            ? `${chosen.title}${chosen.kind === "set" && part ? ` · Part ${part}` : ""}`
            : "暂无可用题目"}
        </strong>
      </div>
      <div className="practice-choice-actions">
        <button
          type="button"
          className="outline-button"
          disabled={disabled || !items.length}
          onClick={() => setOpen(true)}
        >
          {part ? "更换题目" : "更换题组"}
        </button>
        <button
          type="button"
          className="quiet-button"
          disabled={disabled || !items.length}
          onClick={() => {
            const pool = items.filter((i) => !part || i.kind === "question");
            const candidates = pool.length ? pool : items;
            onChange(
              candidates[Math.floor(Math.random() * candidates.length)].id,
            );
          }}
        >
          随机选择
        </button>
      </div>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {open && (
        <QuestionPicker
          title={part ? `选择 Part ${part} 题目` : "选择完整题组"}
          items={items}
          selected={[id]}
          onConfirm={(ids) => {
            onChange(ids[0]);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}
