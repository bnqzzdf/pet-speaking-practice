import { useEffect, useState } from "react";
import type { Feedback } from "../../../packages/api-contracts/providers";
import type { ApiRequest } from "./provider-settings";

export function FeedbackPanel({
  sessionId,
  revision,
  request,
}: {
  sessionId: string;
  revision: number;
  request: ApiRequest;
}) {
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    setFeedback(null);
    request(`/api/sessions/${sessionId}/feedback`)
      .then((value: Feedback) => {
        if (current) setFeedback(value);
      })
      .catch((e: Error) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [sessionId, revision]);
  return (
    <section className="feedback-panel" aria-label="练习反馈">
      <div className="feedback-heading">
        <h2>看看这次怎么说</h2>
        <button
          className="outline-button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError("");
            try {
              setFeedback(
                await request(`/api/sessions/${sessionId}/feedback`, {}),
              );
            } catch (e) {
              setError((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy
            ? "正在整理…"
            : feedback?.status === "ready"
              ? "更新反馈"
              : "生成反馈"}
        </button>
      </div>
      {feedback?.status === "ready" ? (
        <>
          <div className="feedback-grid">
            {[
              { title: "继续保持", items: feedback.strengths },
              { title: "下次试试", items: feedback.improvements },
            ].map(
              ({ title, items }) =>
                items.length > 0 && (
                  <div key={title}>
                    <h3>{title}</h3>
                    {items.map((item, i) => (
                      <div
                        className="feedback-item"
                        key={`${item.turnId}-${i}`}
                      >
                        <blockquote>{item.quote}</blockquote>
                        <p>{item.observation}</p>
                      </div>
                    ))}
                  </div>
                ),
            )}
          </div>
          <p className="practice-target">{feedback.nextPracticeTarget}</p>
        </>
      ) : (
        <p className="settings-note">
          根据本次有效转写生成，调用已选服务。排除的回答不会参与。
        </p>
      )}
      <p className="settings-note">
        自动转写可能有误，请结合回听核对。反馈不评价发音，也不预测考试分数。
      </p>
      {error && (
        <p className="settings-error" role="alert">
          {error}
        </p>
      )}
      {busy && (
        <p className="settings-note" role="status">
          正在整理回答，练习记录已保存在本机。
        </p>
      )}
    </section>
  );
}
