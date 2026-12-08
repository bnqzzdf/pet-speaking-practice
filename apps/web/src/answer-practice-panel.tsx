import { useEffect, useRef, useState } from "react";
import type {
  AnswerPracticeTurn,
  AnswerPracticeView,
} from "../../../packages/api-contracts/answer-practice";
import { errorMessage } from "./errors";
import "./answer-practice.css";

const headers = { "X-PET-Records": "1" };
const base = (id: string) => `/api/records/${encodeURIComponent(id)}`;
async function request(path: string, init: RequestInit = {}) {
  const response = await fetch(path, {
    ...init,
    headers: { ...headers, ...init.headers },
  });
  if (!response.ok) throw Error(errorMessage((await response.json()).error));
  return response;
}
const time = (ms: number) =>
  `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

function SavedMedia({
  path,
  label,
  image = false,
  hideLabel,
}: {
  path: string;
  label: string;
  image?: boolean;
  hideLabel?: string;
}) {
  const [url, setUrl] = useState("");
  const [shown, setShown] = useState(true);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL(url);
    },
    [url],
  );
  async function load() {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setError("");
    try {
      const blob = await (
        await request(path, { signal: controller.signal })
      ).blob();
      if (!controller.signal.aborted) setUrl(URL.createObjectURL(blob));
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }
  return (
    <div className="answer-media">
      {!url ? (
        <button
          className="quiet-button"
          disabled={loading}
          onClick={() => void load()}
        >
          {loading ? "正在读取…" : label}
        </button>
      ) : image ? (
        <>
          {hideLabel && (
            <button
              className="quiet-button"
              aria-expanded={shown}
              onClick={() => setShown(!shown)}
            >
              {shown ? hideLabel : label}
            </button>
          )}
          {shown && <img src={url} alt={label} />}
        </>
      ) : (
        <>
          <span>{label}</span>
          <audio
            controls
            preload="metadata"
            src={url}
            aria-label={label}
            onPlay={(e) => {
              const current = e.currentTarget;
              document.querySelectorAll("audio").forEach((a) => {
                if (a !== current) a.pause();
              });
            }}
          />
        </>
      )}
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
    </div>
  );
}

type PendingRetry = { id: string; blob: Blob; durationMs: number };
function RetryRecorder({
  sessionId,
  turn,
  onSaved,
  onLock,
  onHide,
}: {
  sessionId: string;
  turn: AnswerPracticeTurn;
  onSaved: (view: AnswerPracticeView) => void;
  onLock: (locked: boolean) => void;
  onHide: () => void;
}) {
  const [state, setState] = useState<
    "idle" | "starting" | "recording" | "saving"
  >("idle");
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<PendingRetry | null>(null);
  const [preview, setPreview] = useState("");
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const alive = useRef(true);
  const interval = useRef<ReturnType<typeof setInterval> | null>(null);
  const started = useRef(0);
  const saving = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (interval.current) clearInterval(interval.current);
      if (recorder.current?.state === "recording") recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);
  useEffect(() => {
    if (!pending) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(pending.blob);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [pending]);
  useEffect(() => {
    if (state === "idle" && !pending) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [state, pending]);
  function stop() {
    if (interval.current) clearInterval(interval.current);
    if (recorder.current?.state === "recording") recorder.current.stop();
    stream.current?.getTracks().forEach((t) => t.stop());
  }
  async function save(value: PendingRetry) {
    if (saving.current) return;
    saving.current = true;
    setState("saving");
    setError("");
    try {
      const view = (await (
        await request(
          `${base(sessionId)}/retries/${encodeURIComponent(turn.id)}`,
          {
            method: "POST",
            headers: {
              "Content-Type": value.blob.type,
              "X-PET-Retry-Id": value.id,
              "X-PET-Duration-Ms": String(value.durationMs),
            },
            body: value.blob,
          },
        )
      ).json()) as AnswerPracticeView;
      if (alive.current) {
        setPending(null);
        onSaved(view);
        onLock(false);
      }
    } catch (e) {
      if (alive.current) setError(`录音尚未保存：${(e as Error).message}`);
    } finally {
      saving.current = false;
      if (alive.current) setState("idle");
    }
  }
  async function start() {
    if (state !== "idle" || pending) return;
    setError("");
    setState("starting");
    onLock(true);
    try {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      )
        throw Error("当前浏览器不支持录音，请用 Edge 或 Chrome 打开本机页面。");
      document.querySelectorAll("audio").forEach((a) => a.pause());
      const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!alive.current) {
        mic.getTracks().forEach((t) => t.stop());
        return;
      }
      stream.current = mic;
      document.querySelectorAll("audio").forEach((a) => a.pause());
      const mimeType = [
        "audio/webm;codecs=opus",
        "audio/mp4",
        "audio/ogg;codecs=opus",
      ].find((m) => MediaRecorder.isTypeSupported(m));
      if (!mimeType) throw Error("当前浏览器没有可用的录音格式。");
      const rec = new MediaRecorder(mic, { mimeType });
      recorder.current = rec;
      const chunks: Blob[] = [];
      let failed = false;
      rec.ondataavailable = (e) => {
        if (e.data.size) chunks.push(e.data);
      };
      rec.onerror = () => {
        failed = true;
        stop();
        if (alive.current) {
          setState("idle");
          onLock(false);
          setError("录音中断，请重新录制。");
        }
      };
      rec.onstop = () => {
        mic.getTracks().forEach((t) => t.stop());
        if (interval.current) clearInterval(interval.current);
        if (!alive.current || failed) return;
        const value = {
          id: crypto.randomUUID(),
          blob: new Blob(chunks, { type: rec.mimeType }),
          durationMs: Math.min(
            120_000,
            Math.max(1, Math.round(performance.now() - started.current)),
          ),
        };
        if (value.blob.size < 16) {
          setState("idle");
          onLock(false);
          setError("没有录到声音，请重新录制。");
          return;
        }
        setPending(value);
        void save(value);
      };
      started.current = performance.now();
      setElapsed(0);
      rec.start(1000);
      setState("recording");
      onHide();
      interval.current = setInterval(() => {
        const ms = performance.now() - started.current;
        setElapsed(ms);
        if (ms >= 120_000) stop();
      }, 250);
    } catch (e) {
      stream.current?.getTracks().forEach((t) => t.stop());
      if (alive.current) {
        setState("idle");
        onLock(false);
        setError(
          (e as Error).name === "NotAllowedError"
            ? "请允许麦克风访问后再试。"
            : (e as Error).message,
        );
      }
    }
  }
  return (
    <div className="answer-retry-controls">
      {state === "recording" ? (
        <>
          <span role="status" className="answer-recording">
            录音中 {time(elapsed)} / 2:00
          </span>
          <button className="primary" onClick={stop}>
            完成并保存
          </button>
        </>
      ) : pending ? (
        <>
          {preview && (
            <audio src={preview} controls aria-label="尚未保存的重练录音" />
          )}
          <button
            className="primary"
            disabled={state === "saving"}
            onClick={() => void save(pending)}
          >
            {state === "saving" ? "正在保存…" : "重试保存"}
          </button>
          <button
            className="quiet-button"
            disabled={state === "saving"}
            onClick={() => {
              setPending(null);
              setError("");
              onLock(false);
            }}
          >
            放弃这段录音
          </button>
        </>
      ) : (
        <button
          className="primary"
          disabled={state !== "idle"}
          onClick={() => void start()}
        >
          {state === "starting" ? "正在打开麦克风…" : "再答一次"}
        </button>
      )}
      {state === "idle" && !pending && (
        <span className="settings-note">最多 2 分钟 · 录音保存在本机</span>
      )}
      {error && (
        <p role="alert" className="settings-error">
          {error}
        </p>
      )}
    </div>
  );
}

function AnswerCard({
  sessionId,
  turn,
  busy,
  locked,
  onGenerate,
  onSaved,
  onLock,
}: {
  sessionId: string;
  turn: AnswerPracticeTurn;
  busy: boolean;
  locked: boolean;
  onGenerate: () => void;
  onSaved: (view: AnswerPracticeView) => void;
  onLock: (locked: boolean) => void;
}) {
  const [hidden, setHidden] = useState(false);
  const answer = turn.reference;
  const discussion = turn.part === 3;
  const originalAudio = turn.recordings.map((a, i) => (
    <SavedMedia
      key={a.id}
      path={`${base(sessionId)}/files/${encodeURIComponent(a.id)}`}
      label={`回听原回答${turn.recordings.length > 1 ? ` · 片段 ${i + 1}` : ""}`}
    />
  ));
  const originalAnswer = (
    <div>
      <h4>我的回答</h4>
      <blockquote lang="en">{turn.originalAnswer}</blockquote>
      {originalAudio}
    </div>
  );
  const generate = (
    <button className="primary" disabled={busy} onClick={onGenerate}>
      {busy ? "正在生成…" : discussion ? "生成这轮参考" : "生成本题参考"}
    </button>
  );
  return (
    <div className="review-answer-body">
      {!discussion && turn.image && (
        <SavedMedia
          key={turn.image.id}
          path={`${base(sessionId)}/files/${encodeURIComponent(turn.image.id)}`}
          label="查看本题原图"
          image
        />
      )}
      {turn.partnerText && (
        <blockquote className="answer-partner" lang="en">
          <span>搭档刚才说</span>
          {turn.partnerText}
        </blockquote>
      )}
      {hidden ? (
        <div className="answer-hidden">
          <p>参考已收起，用自己的话再说一次。</p>
          <button
            className="quiet-button"
            disabled={locked}
            onClick={() => setHidden(false)}
          >
            查看参考与改进
          </button>
        </div>
      ) : discussion ? (
        <>
          <div
            className={
              answer
                ? "review-answer-grid"
                : "review-answer-grid answer-original-only"
            }
          >
            {originalAnswer}
            {answer && (
              <div className="review-improved">
                <h4>这轮参考</h4>
                <p lang="en">{answer.improvedAnswer}</p>
              </div>
            )}
          </div>
          {answer ? (
            <p className="answer-discussion-note">{answer.whyBetter}</p>
          ) : (
            generate
          )}
        </>
      ) : (
        <>
          {answer && <p className="review-strength">{answer.strength}</p>}
          <div className="review-answer-grid">
            {originalAnswer}
            <div className="review-improved">
              <h4>试着这样改</h4>
              {answer ? <p lang="en">{answer.improvedAnswer}</p> : generate}
            </div>
          </div>
          {answer && (
            <>
              <p>{answer.whyBetter}</p>
              {turn.image && !answer.imageUsed && (
                <p className="settings-note">
                  本次参考仅依据回答文字，未读取原图。
                </p>
              )}
              {!!answer.corrections.length && (
                <ul className="review-corrections">
                  {answer.corrections.slice(0, 2).map((c, i) => (
                    <li key={i}>
                      <p lang="en">
                        <q>{c.quote}</q> → <strong>{c.better}</strong>
                      </p>
                      <p>{c.reason}</p>
                    </li>
                  ))}
                </ul>
              )}
              <details className="review-reference">
                <summary>参考回答</summary>
                <p lang="en">{answer.referenceAnswer}</p>
                {!!answer.phrases.length && (
                  <ul className="review-phrases">
                    {answer.phrases.map((p, i) => (
                      <li key={i}>
                        <strong lang="en">{p.english}</strong>
                        <span>{p.chinese}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </>
          )}
        </>
      )}
      {answer && (
        <div
          className={
            discussion && !hidden
              ? "review-retry answer-retry-action"
              : "review-retry"
          }
        >
          {!discussion && <h4>合上答案再说一次</h4>}
          {(!discussion || hidden) && <p>{answer.retryTask}</p>}
          <RetryRecorder
            sessionId={sessionId}
            turn={turn}
            onSaved={onSaved}
            onLock={onLock}
            onHide={() => setHidden(true)}
          />
          {(!discussion || hidden) && (
            <ul className="answer-checks">
              {answer.selfCheck.map((check, i) => (
                <li key={i}>
                  <label>
                    <input type="checkbox" />
                    {check}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      {!!turn.retries.length && !locked && (
        <div className="answer-replays">
          <h4>{discussion && !hidden ? "重练录音" : "前后听一听"}</h4>
          {(!discussion || hidden) && originalAudio}
          {turn.retries.map((retry, i) => (
            <SavedMedia
              key={retry.id}
              path={`${base(sessionId)}/retries/${encodeURIComponent(retry.id)}/audio`}
              label={`第 ${i + 1} 次重练 · ${time(retry.durationMs)}`}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export function AnswerPracticePanel({
  sessionId,
  revision,
}: {
  sessionId: string;
  revision: number;
}) {
  const [view, setView] = useState<AnswerPracticeView | null>(null);
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState("");
  const [locked, setLocked] = useState(false);
  const [error, setError] = useState("");
  const active = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    active.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    setView(null);
    setError("");
    setBusy("");
    setLocked(false);
    setOpen(false);
    setSelected("");
    const refresh = async () => {
      try {
        const data = (await (
          await request(`${base(sessionId)}/references`, {
            signal: controller.signal,
          })
        ).json()) as AnswerPracticeView;
        if (controller.signal.aborted) return;
        setView(data);
        setSelected((previous) => previous || data.turns[0]?.id || "");
        if (data.busyTurnIds.length || data.pendingTranscription)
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
  async function generate(turnId: string) {
    if (busy) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(turnId);
    setError("");
    try {
      const result = (await (
        await request(
          `${base(sessionId)}/references/${encodeURIComponent(turnId)}`,
          { method: "POST", signal: controller.signal },
        )
      ).json()) as AnswerPracticeView;
      if (!controller.signal.aborted) setView(result);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy("");
    }
  }
  const groups = new Map<string, { turn: AnswerPracticeTurn; index: number }[]>();
  view?.turns.forEach((turn, index) => {
    const key =
      turn.part === 3 ? `discussion:${turn.questionId}` : `turn:${turn.id}`;
    const item = { turn, index };
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  });
  function renderTurn(turn: AnswerPracticeTurn, index: number) {
    const discussion = turn.part === 3;
    const expanded = selected === turn.id;
    return (
      <article key={turn.id} className="review-answer">
        <button
          className="answer-question"
          aria-expanded={expanded}
          disabled={locked}
          onClick={() => setSelected(expanded ? "" : turn.id)}
        >
          <span>
            {discussion ? `第 ${index + 1} 轮` : `Part ${turn.part} · ${index + 1}`}
          </span>
          {(!discussion || !expanded) && (
            <strong lang="en">
              {discussion ? turn.originalAnswer : turn.questionText}
            </strong>
          )}
          {(!discussion || turn.reference) && (
            <span>{turn.reference ? "已生成" : "待生成"}</span>
          )}
          {discussion && <i className="answer-chevron" aria-hidden="true" />}
        </button>
        {expanded && (
          <AnswerCard
            sessionId={sessionId}
            turn={turn}
            busy={!!busy || !view?.ready || !!view.busyTurnIds.length}
            locked={locked}
            onGenerate={() => void generate(turn.id)}
            onSaved={setView}
            onLock={setLocked}
          />
        )}
      </article>
    );
  }
  return (
    <section
      className="feedback-panel answer-practice"
      aria-label="逐题参考与改进"
    >
      <div className="feedback-heading">
        <h2>参考与改进</h2>
        <button
          className="primary"
          disabled={locked || !view?.turns.length}
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {open ? "收起" : "查看参考与改进"}
        </button>
      </div>
      {error && (
        <p className="settings-error" role="alert">
          {error}
          <button className="quiet-button" onClick={() => location.reload()}>
            重新加载
          </button>
        </p>
      )}
      {!view && !error && <p role="status">正在读取回答…</p>}
      {view && (
        <>
          {view.reason && (
            <p className="settings-note">{errorMessage(view.reason)}</p>
          )}
          {view.pendingTranscription && view.turns.length > 0 && (
            <p role="status" className="settings-note">
              其余回答仍在核对转写，完成后会自动显示。
            </p>
          )}
          {!!view.turns.length && (
            <p className="answer-count">
              已生成 {view.turns.filter((t) => t.reference).length} /{" "}
              {view.turns.length} 条回答
            </p>
          )}
          {open &&
            [...groups].map(([key, items]) => {
              const [{ turn, index }] = items;
              if (turn.part !== 3) return renderTurn(turn, index);
              const image = items.find((item) => item.turn.image)?.turn.image;
              return (
                <section
                  className="answer-discussion"
                  key={key}
                  aria-label="Part 3 讨论"
                >
                  <div className="answer-discussion-header">
                    <h3>Part 3 讨论</h3>
                    {image && (
                      <SavedMedia
                        key={image.id}
                        path={`${base(sessionId)}/files/${encodeURIComponent(image.id)}`}
                        label="查看题图"
                        hideLabel="收起题图"
                        image
                      />
                    )}
                  </div>
                  {items.map(({ turn }, round) => renderTurn(turn, round))}
                </section>
              );
            })}
        </>
      )}
    </section>
  );
}
