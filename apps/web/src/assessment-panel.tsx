import { useEffect, useRef, useState } from "react";
import {
  assessmentDimensions,
  type AssessmentEvidence,
  type AssessmentView,
} from "../../../packages/api-contracts/assessment";
import { errorMessage } from "./errors";
import { PracticeReviewPanel } from "./practice-review-panel";
import { AnswerPracticePanel } from "./answer-practice-panel";

const names = {
  grammarVocabulary: "语法与词汇",
  discourseManagement: "表达与连贯",
  pronunciation: "发音",
  interactiveCommunication: "互动交流",
};
const time = (ms: number) =>
  `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}${
    ms % 1000
      ? `.${String(ms % 1000)
          .padStart(3, "0")
          .replace(/0+$/, "")}`
      : ""
  }`;
async function load(
  sessionId: string,
  signal: AbortSignal,
  action?: "score" | "review",
): Promise<AssessmentView> {
  const response = await fetch(
    `/api/records/${encodeURIComponent(sessionId)}/${action === "review" ? "review" : "assessment"}`,
    {
      method: action ? "POST" : "GET",
      headers: { "X-PET-Records": "1" },
      signal,
    },
  );
  const result = await response.json();
  if (!response.ok) throw Error(errorMessage(result.error));
  return result;
}
export function AssessmentPanel({
  sessionId,
  revision,
  onEvidence,
}: {
  sessionId: string;
  revision: number;
  onEvidence?: (evidence: AssessmentEvidence) => void;
}) {
  const [view, setView] = useState<AssessmentView | null>(null);
  const [busy, setBusy] = useState<"score" | "review" | null>(null);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    active.current = controller;
    setView(null);
    setError("");
    setBusy(null);
    const refresh = async () => {
      try {
        const result = await load(sessionId, controller.signal);
        if (controller.signal.aborted) return;
        setView(result);
        if (
          result.busy ||
          result.reviewBusy ||
          result.reason === "TRANSCRIPTION_IN_PROGRESS"
        )
          timer = setTimeout(() => void refresh(), 3000);
      } catch (e) {
        if (!controller.signal.aborted) setError((e as Error).message);
      }
    };
    void refresh();
    return () => {
      controller.abort();
      active.current?.abort();
      clearTimeout(timer);
    };
  }, [sessionId, revision]);
  const generate = async (action: "score" | "review") => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setBusy(action);
    setError("");
    try {
      const result = await load(sessionId, controller.signal, action);
      if (!controller.signal.aborted) setView(result);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy(null);
    }
  };
  const report = view?.report;
  return (
    <>
      <AnswerPracticePanel
        key={sessionId}
        sessionId={sessionId}
        revision={revision}
      />
      <section
        className="feedback-panel assessment-panel"
        aria-label="练习评分"
        aria-busy={!!busy || view?.busy || view?.reviewBusy}
      >
        <div className="feedback-heading">
          <h2>练习评分</h2>
          <button
            className="primary"
            disabled={!view?.ready || !!busy || view.busy || view.reviewBusy}
            onClick={() => void generate("score")}
          >
            {busy === "score" || view?.busy
              ? "正在评分…"
              : report
                ? "重新评分"
                : "直接评分"}
          </button>
        </div>
        {report ? (
          <>
            <p className="assessment-summary">{report.summary}</p>
            <p className="settings-note">
              {report.mode === "audio" ? "已结合考生录音" : "仅依据文本"} ·{" "}
              {report.turnCount} 条回答{report.partial ? " · 部分练习" : ""} ·
              练习参考分，非官方成绩
            </p>
            <div className="feedback-grid assessment-grid">
              {assessmentDimensions.map((key) => {
                const item = report.dimensions[key];
                return (
                  <div className="assessment-dimension" key={key}>
                    <h3>
                      {names[key]}{" "}
                      <strong>
                        {item.score === null ? "未评" : `${item.score} / 5`}
                      </strong>
                    </h3>
                    <p>{item.reason}</p>
                    {item.evidence.map((ref, i) => (
                      <div className="feedback-item" key={i}>
                        {ref.quote && <blockquote>{ref.quote}</blockquote>}
                        {ref.assetId &&
                          ref.startMs !== null &&
                          (onEvidence ? (
                            <button
                              className="quiet-button"
                              onClick={() => onEvidence(ref)}
                            >
                              回听依据 {time(ref.startMs)}–{time(ref.endMs!)}
                            </button>
                          ) : (
                            <a
                              className="quiet-button"
                              href={`#/records/${sessionId}`}
                            >
                              查看录音依据 {time(ref.startMs)}–
                              {time(ref.endMs!)}
                            </a>
                          ))}
                      </div>
                    ))}
                  </div>
                );
              })}
            </div>
            <p className="practice-target">{report.nextPracticeTarget}</p>
            <PracticeReviewPanel
              key={report.version}
              sessionId={sessionId}
              review={view.review}
              turnCount={report.turnCount}
              busy={busy === "review" || view.reviewBusy}
              disabled={
                !view.reviewReady || !!busy || view.busy || view.reviewBusy
              }
              reason={view.reviewReason}
              onGenerate={() => void generate("review")}
              onEvidence={onEvidence}
            />
            <details className="assessment-rubric">
              <summary>评分量表与依据</summary>
              <p>
                每项 0–5 分，可取半分：0 未展示相应能力，1 表达困难，2
                表达有限，3 基本达到 B1 沟通要求，4 表达清楚且有所展开，5
                在所给任务中持续有效、丰富且准确。证据不足时留空，不计零分、不换算总分。这是尚未校准的练习量表。
              </p>
              <p>
                {report.provider} · {report.model} · 第 {report.version} 版 ·{" "}
                {new Date(report.createdAt).toLocaleString("zh-CN")} ·{" "}
                {report.rubricVersion}
              </p>
            </details>
          </>
        ) : view ? (
          <p className="settings-note" role="status">
            {view.reason
              ? errorMessage(view.reason)
              : `${view.stale ? "记录已更新，请重新评分。" : ""}${view.usableTurnCount} 条回答可评，将${view.mode === "audio" ? "录音、转写和题图" : "有效转写与题目"}发送至本场已配置的服务。`}
          </p>
        ) : (
          !error && (
            <p className="settings-note" role="status">
              正在检查评分材料…
            </p>
          )
        )}
        {!report && view?.mode === "text" && view.ready && (
          <p className="settings-note">
            当前文字服务仅评价文本，发音不评分。结合录音评分可在 API
            设置中选择支持音频输入的 Gemini 模型，并用于新练习。
          </p>
        )}
        {error && (
          <p className="settings-error" role="alert">
            {error}
          </p>
        )}
        {(busy === "score" || view?.busy) && (
          <p className="settings-note" role="status">
            正在评价已保存的回答，结果将保存在本机。
          </p>
        )}
      </section>
    </>
  );
}
