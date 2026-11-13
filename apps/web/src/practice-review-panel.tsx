import type {
  AssessmentEvidence,
  PracticeReview,
} from "../../../packages/api-contracts/assessment";
import { errorMessage } from "./errors";

export function reviewMarkdown(review: PracticeReview) {
  return [
    "# 我的口语复习",
    "",
    review.summary,
    "",
    "## 这次先练",
    "",
    ...review.priorities.map(
      (p, i) =>
        `${i + 1}. **${p.title}**\n\n${p.reason}\n\n怎么练：${p.action}\n`,
    ),
    ...review.answers.map((a) =>
      [
        `## Part ${a.part} · ${a.questionText}`,
        "",
        `做得好的地方：${a.strength}`,
        "",
        "### 我的原话",
        "",
        a.originalAnswer,
        "",
        "### 试着这样改",
        "",
        a.improvedAnswer,
        "",
        a.whyBetter,
        "",
        "### 参考回答",
        "",
        a.referenceAnswer,
        "",
        ...a.corrections.map(
          (c) => `- ${c.quote} → ${c.better}\n\n  ${c.reason}`,
        ),
        "",
        ...(a.phrases.length
          ? [
              "### 可以带走的表达",
              "",
              ...a.phrases.map((p) => `- ${p.english}：${p.chinese}`),
              "",
            ]
          : []),
        "### 合上答案再说一次",
        "",
        a.retryTask,
        "",
        ...a.selfCheck.map((c) => `- [ ] ${c}`),
        "",
      ].join("\n"),
    ),
    `评分版本：${review.assessmentVersion} · 复习版本：${review.version}`,
  ].join("\n");
}

export function PracticeReviewPanel({
  sessionId,
  review,
  turnCount,
  busy,
  disabled,
  reason,
  onGenerate,
  onEvidence,
}: {
  sessionId: string;
  review: PracticeReview | null;
  turnCount: number;
  busy: boolean;
  disabled: boolean;
  reason: string | null;
  onGenerate: () => void;
  onEvidence?: (evidence: AssessmentEvidence) => void;
}) {
  return (
    <section
      className="practice-review"
      aria-label="复习与提高"
      aria-busy={busy}
    >
      <div className="feedback-heading">
        <h2>复习与提高</h2>
        <div className="review-actions">
          {review && (
            <button
              className="quiet-button"
              onClick={() => {
                const url = URL.createObjectURL(
                  new Blob([reviewMarkdown(review)], {
                    type: "text/markdown;charset=utf-8",
                  }),
                );
                const link = document.createElement("a");
                link.href = url;
                link.download = `PET-复习-${sessionId.slice(0, 8)}.md`;
                link.click();
                URL.revokeObjectURL(url);
              }}
            >
              下载复习单
            </button>
          )}
          <button className="primary" disabled={disabled} onClick={onGenerate}>
            {busy ? "正在准备复习…" : review ? "重新生成建议" : "生成复习建议"}
          </button>
        </div>
      </div>
      {busy && <p role="status">正在结合本次评分，整理改进示例和重练方法…</p>}
      {review ? (
        <>
          <p>{review.summary}</p>
          <ol className="review-priorities">
            {review.priorities.map((p, i) => (
              <li key={i}>
                <h3>{p.title}</h3>
                <p>{p.reason}</p>
                <p className="review-drill">{p.action}</p>
              </li>
            ))}
          </ol>
          <h3>
            重点回答 · {review.answers.length} / {turnCount}
          </h3>
          {review.answers.map((a, index) => (
            <details
              className="review-answer"
              key={a.turnId}
              open={index === 0 ? true : undefined}
            >
              <summary>
                <span>Part {a.part}</span> {a.questionText}
              </summary>
              <div className="review-answer-body">
                <p className="review-strength">{a.strength}</p>
                <div className="review-answer-grid">
                  <div>
                    <h4>我的原话</h4>
                    <blockquote lang="en">{a.originalAnswer}</blockquote>
                    {onEvidence ? (
                      <button
                        className="quiet-button"
                        onClick={() =>
                          onEvidence({
                            turnId: a.turnId,
                            quote: "",
                            assetId: null,
                            startMs: null,
                            endMs: null,
                          })
                        }
                      >
                        查看原回答与录音
                      </button>
                    ) : (
                      <a
                        href={`#/records/${sessionId}`}
                        className="quiet-button"
                      >
                        查看原回答与录音
                      </a>
                    )}
                  </div>
                  <div className="review-improved">
                    <h4>试着这样改</h4>
                    <p lang="en">{a.improvedAnswer}</p>
                  </div>
                </div>
                <p>{a.whyBetter}</p>
                {a.corrections.length > 0 && (
                  <ul className="review-corrections">
                    {a.corrections.map((c, i) => (
                      <li key={i}>
                        <p lang="en">
                          <q>{c.quote}</q> → <strong>{c.better}</strong>
                        </p>
                        <p>{c.reason}</p>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="review-reference">
                  <h4>参考回答</h4>
                  <p lang="en">{a.referenceAnswer}</p>
                </div>
                {a.phrases.length > 0 && (
                  <ul className="review-phrases">
                    {a.phrases.map((p, i) => (
                      <li key={i}>
                        <strong lang="en">{p.english}</strong>
                        <span>{p.chinese}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="review-retry">
                  <h4>合上答案再说一次</h4>
                  <p>{a.retryTask}</p>
                  <ul>
                    {a.selfCheck.map((check, i) => (
                      <li key={i}>{check}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </details>
          ))}
        </>
      ) : (
        !busy && (
          <p className="settings-note">
            {reason
              ? errorMessage(reason)
              : "根据本次评分，选出最多 6 条重点回答，提供改写、参考回答和重练方法。"}
          </p>
        )
      )}
    </section>
  );
}
