import React, { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";
import { Icon, VersionNote, parts } from "./ui";
import { ProviderSettingsDialog, providerNames } from "./provider-settings";
import { FeedbackPanel } from "./feedback-panel";
import { errorMessage } from "./errors";
import type {
  LockedProvider,
  PartnerJobView,
  ProviderSettings,
} from "../../../packages/api-contracts/providers";
type View = {
  mode: "full" | "single";
  selectedPart: number;
  syntheticMode?: boolean;
  provider?: LockedProvider | { mode: "demo" };
  partnerJob?: PartnerJobView | null;
  id: string;
  part: number;
  phase: string;
  epoch: number;
  revision: number;
  deviceId: string;
  turnId: string;
  utteranceId: string;
  allowed: string[];
  current: {
    questionId: string;
    text: string;
    card: null | { id: string; hash: string; displayRevision: number };
  };
  turns: {
    id: string;
    questionId: string;
    text: string;
    synthetic: boolean;
    excluded: boolean;
    recordingIds: string[];
    status: string;
  }[];
  completion: {
    workflowFinished: boolean;
    allSelectedQuestionsAnswered: boolean;
    evidenceComplete: boolean;
  };
};
const device =
  sessionStorage.petDevice ?? (sessionStorage.petDevice = crypto.randomUUID());
let credentials: { id: string; token: string } | null = JSON.parse(
  localStorage.petSession ?? "null",
);
async function api(
  path: string,
  body?: unknown,
  method = body ? "POST" : "GET",
  headers: Record<string, string> = {},
) {
  const r = await fetch(path, {
    method,
    headers: {
      "X-Device-Id": device,
      ...(body && !(body instanceof Blob)
        ? { "Content-Type": "application/json" }
        : {}),
      ...(credentials ? { Authorization: `Bearer ${credentials.token}` } : {}),
      ...headers,
    },
    body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined,
  });
  let x;
  try {
    x = await r.json();
  } catch {
    throw Error("本地服务正在重启或连接中断，请稍后重新连接");
  }
  if (!r.ok) throw Error(errorMessage(x.error));
  return x;
}
async function bytesHash(blob: Blob) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()),
    ),
  ]
    .map((x) => x.toString(16).padStart(2, "0"))
    .join("");
}
function App() {
  const [s, setS] = useState<View | null>(null),
    [sets, setSets] = useState<{ id: string; title: string }[]>([]),
    [setId, setSetId] = useState("SET-00"),
    [part, setPart] = useState("0"),
    [side, setSide] = useState("A"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [image, setImage] = useState(""),
    [zoom, setZoom] = useState(false),
    [demo, setDemo] = useState(localStorage.petDemo === "true"),
    [text, setText] = useState(""),
    [status, setStatus] = useState(""),
    [audio, setAudio] = useState("");
  const [providerSettings, setProviderSettings] =
    useState<ProviderSettings | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [providerMode, setProviderMode] = useState<"demo" | "api">("demo");
  const [adultDataConfirmed, setAdultDataConfirmed] = useState(false);
  const [recordingLive, setRecordingLive] = useState(false);
  const state = useRef(s);
  state.current = s;
  const recorder = useRef<MediaRecorder | null>(null),
    stream = useRef<MediaStream | null>(null),
    pending = useRef<Promise<unknown>>(Promise.resolve()),
    rid = useRef(""),
    seq = useRef(0),
    started = useRef(0),
    generation = useRef(0),
    drafts = useRef<string[]>([]),
    speech = useRef<SpeechSynthesisUtterance | null>(null);
  async function guard(f: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await f();
    } catch (e) {
      setError((e as Error).message);
      if (
        state.current &&
        localStorage.getItem(`pet:recording:${state.current.id}`)
      )
        setStatus("录音保留在本机，可重试提交。");
      if (credentials)
        try {
          setS(await api(`/api/sessions/${credentials.id}`));
        } catch {}
    } finally {
      setBusy(false);
    }
  }
  async function refresh() {
    setSets(await api("/api/sets"));
    setProviderSettings(await api("/api/provider-settings"));
    if (credentials) {
      const key = `pet:pending:${credentials.id}`,
        old = localStorage.getItem(key);
      if (old) {
        try {
          await api(`/api/sessions/${credentials.id}/events`, JSON.parse(old));
          localStorage.removeItem(key);
        } catch (e) {
          if (!/Failed to fetch|NetworkError/.test((e as Error).message))
            localStorage.removeItem(key);
          else throw e;
        }
      }
      const next = await api(`/api/sessions/${credentials.id}`);
      setDemo(next.syntheticMode === true);
      setS((prev) => (!prev || next.revision >= prev.revision ? next : prev));
    }
  }
  async function event(
    type: string,
    payload: Record<string, unknown> = {},
    snapshot = state.current,
  ) {
    if (!snapshot) throw Error("没有当前练习");
    const e = {
      eventId: crypto.randomUUID(),
      revision: snapshot.revision,
      epoch: snapshot.epoch,
      deviceId: device,
      type,
      payload,
    };
    const key = `pet:pending:${snapshot.id}`;
    localStorage.setItem(key, JSON.stringify(e));
    const x = await api(`/api/sessions/${snapshot.id}/events`, e);
    localStorage.removeItem(key);
    setS((prev) =>
      !prev || x.state.revision >= prev.revision ? x.state : prev,
    );
    return x.state as View;
  }
  function stopPlayback() {
    generation.current++;
    speechSynthesis.cancel();
    speech.current = null;
    setStatus("");
  }
  async function pause() {
    stopPlayback();
    const saving =
      recorder.current?.state === "recording"
        ? stopRecording(false)
        : Promise.resolve();
    await event("PAUSE");
    await saving;
  }
  useEffect(() => {
    api("/api/sets")
      .then(setSets)
      .catch((e) => setError(e.message));
    refresh().catch(() => setError("上次练习不可用，可新建本机练习"));
    const handler = () => {
      if (
        document.hidden &&
        state.current &&
        state.current.phase !== "PAUSED" &&
        state.current.phase !== "FINISHED"
      )
        void guard(pause);
    };
    document.addEventListener("visibilitychange", handler);
    return () => {
      document.removeEventListener("visibilitychange", handler);
      stopPlayback();
    };
  }, []);
  useEffect(() => {
    if (!s || s.phase !== "PARTNER_PENDING") return;
    const timer = setInterval(
      () => refresh().catch((e) => setError(e.message)),
      1000,
    );
    return () => clearInterval(timer);
  }, [s?.phase]);
  const card = s?.current.card;
  useEffect(() => {
    stopPlayback();
  }, [s?.epoch, s?.deviceId]);
  useEffect(() => {
    setImage("");
    if (!s || !card || !credentials) return;
    let cancelled = false,
      url = "";
    fetch(`/api/sessions/${s.id}/images/${card.id}`, {
      headers: { Authorization: `Bearer ${credentials.token}` },
    })
      .then(async (r) => {
        if (!r.ok) throw Error("图片未能加载，请重试原图");
        const b = await r.blob();
        if ((await bytesHash(b)) !== card.hash) throw Error("图片校验失败");
        url = URL.createObjectURL(b);
        const img = new Image();
        img.src = url;
        await img.decode();
        if (cancelled) return;
        setImage(url);
        if (state.current?.phase === "WAIT_IMAGE")
          await event("IMAGE_DECODED", {
            cardId: card.id,
            hash: card.hash,
            displayRevision: card.displayRevision,
          });
      })
      .catch((e) => {
        if (!cancelled) setError(`这张图片还没加载出来：${e.message}`);
      });
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [card?.id, card?.displayRevision]);
  async function play() {
    if (!s) return;
    stopPlayback();
    const g = generation.current,
      u = new SpeechSynthesisUtterance(s.current.text);
    u.lang = "en-GB";
    u.rate = 0.9;
    speech.current = u;
    setStatus("正在播放…");
    u.onend = () => {
      if (
        g === generation.current &&
        state.current?.utteranceId === s.utteranceId
      )
        void guard(async () => {
          await event("PLAYBACK_COMPLETED", { utteranceId: s.utteranceId }, s);
          setStatus("");
        });
    };
    u.onerror = () => {
      if (g === generation.current) {
        setStatus("");
        setError("播放失败，请重试，或使用明确的文字降级确认");
      }
    };
    speechSynthesis.speak(u);
  }
  async function startRecording() {
    if (!s) return;
    drafts.current = JSON.parse(
      localStorage[`pet:drafts:${s.id}:${s.turnId}`] ?? "[]",
    );
    if (!demo) {
      if (
        !navigator.mediaDevices?.getUserMedia ||
        typeof MediaRecorder === "undefined"
      )
        throw Error("本设备不支持录音");
      stream.current = await navigator.mediaDevices.getUserMedia({
        audio: true,
      });
    }
    const next = await event("ANSWER_STARTED", { turnId: s.turnId });
    if (demo) {
      setStatus("");
      return;
    }
    const mime = [
      "audio/webm;codecs=opus",
      "audio/mp4",
      "audio/ogg;codecs=opus",
    ].find((m) => MediaRecorder.isTypeSupported(m));
    if (!mime) {
      stream.current?.getTracks().forEach((t) => t.stop());
      throw Error("没有可用录音格式，请暂停");
    }
    const r = await api(`/api/sessions/${s.id}/recordings`, {
      recordingRequestId: crypto.randomUUID(),
      deviceId: device,
      epoch: next.epoch,
      mime,
    });
    rid.current = r.recordingId;
    seq.current = 0;
    started.current = Date.now();
    pending.current = Promise.resolve();
    const m = new MediaRecorder(stream.current!, { mimeType: mime });
    recorder.current = m;
    m.ondataavailable = (e) => {
      if (!e.data.size) return;
      const n = seq.current++,
        recordingId = rid.current;
      pending.current = pending.current
        .catch(() => {})
        .then(async () => {
          await cacheChunk(recordingId, n, e.data);
          try {
            await uploadChunk(recordingId, n, e.data);
          } catch {
            setStatus("录音已留在这台设备，等待重传");
          }
        });
    };
    m.start(2000);
    setRecordingLive(true);
    setStatus("");
  }
  async function uploadChunk(recordingId: string, n: number, b: Blob) {
    await api(`/api/recordings/${recordingId}/chunks/${n}`, b, "PUT", {
      "Content-Type": "application/octet-stream",
      "X-Chunk-Sha256": await bytesHash(b),
    });
  }
  async function stopRecording(submit: boolean) {
    const snap = state.current!;
    if (demo) {
      if (submit) {
        const r = await api(`/api/sessions/${snap.id}/recordings`, {
          deviceId: device,
          epoch: snap.epoch,
          mime: "text/x-synthetic",
          synthetic: true,
        });
        const b = new Blob([text || "Synthetic answer"]);
        await uploadChunk(r.recordingId, 0, b);
        await api(`/api/recordings/${r.recordingId}/finalize`, {
          count: 1,
          duration: 1000,
        });
        await event("ANSWER_SUBMITTED", {
          turnId: snap.turnId,
          questionId: snap.current.questionId,
          recordingIds: [r.recordingId],
          text: text || "Synthetic answer",
        });
        setText("");
      }
      return;
    }
    const m = recorder.current;
    if (!m || m.state === "inactive") {
      if (submit && localStorage.getItem(`pet:recording:${snap.id}`))
        return finishDraft(true, snap);
      throw Error("录音未在运行，请暂停后重新录音");
    }
    await new Promise<void>((resolve) => {
      m.onstop = () => resolve();
      m.stop();
    });
    stream.current?.getTracks().forEach((t) => t.stop());
    await pending.current;
    setRecordingLive(false);
    localStorage[`pet:recording:${snap.id}`] = JSON.stringify({
      rid: rid.current,
      count: seq.current,
      duration: Date.now() - started.current,
      turnId: snap.turnId,
      questionId: snap.current.questionId,
    });
    await finishDraft(submit, snap);
  }
  async function finishDraft(submit: boolean, snap = state.current!) {
    const raw = localStorage[`pet:recording:${snap.id}`];
    if (!raw) throw Error("没有可重传的录音清单，请暂停后重新录制当前题");
    const info = JSON.parse(raw) as {
      rid: string;
      count: number;
      duration: number;
      turnId: string;
      questionId: string;
    };
    if (info.turnId !== snap.turnId)
      throw Error("这段草稿属于先前轮次，不能提交到新题");
    await retryChunks(info.rid);
    await api(`/api/recordings/${info.rid}/finalize`, {
      count: info.count,
      duration: info.duration,
    });
    await clearAudioCache(info.rid);
    drafts.current = JSON.parse(
      localStorage[`pet:drafts:${snap.id}:${snap.turnId}`] ?? "[]",
    );
    if (!drafts.current.includes(info.rid)) drafts.current.push(info.rid);
    localStorage[`pet:drafts:${snap.id}:${snap.turnId}`] = JSON.stringify(
      drafts.current,
    );
    setStatus("录音已保存到本机");
    if (submit) {
      if (snap.provider?.mode === "api") setStatus("录音已保存，正在转写…");
      await event("ANSWER_SUBMITTED", {
        turnId: snap.turnId,
        questionId: snap.current.questionId,
        recordingIds: drafts.current,
      });
      localStorage.removeItem(`pet:drafts:${snap.id}:${snap.turnId}`);
      drafts.current = [];
      setStatus("");
    }
    localStorage.removeItem(`pet:recording:${snap.id}`);
  }
  async function replay(r: string) {
    const response = await fetch(`/api/recordings/${r}/audio`, {
      headers: { Authorization: `Bearer ${credentials!.token}` },
    });
    if (!response.ok) throw Error("这段录音不可回听");
    if (audio) URL.revokeObjectURL(audio);
    setAudio(URL.createObjectURL(await response.blob()));
  }
  async function beginPractice() {
    const x = await api("/api/sessions", {
      setId,
      deviceId: device,
      mode: part === "0" ? "full" : "single",
      part: Number(part) || 1,
      side,
      syntheticMode: demo,
      providerMode,
      adultDataConfirmed,
    });
    credentials = { id: x.state.id, token: x.token };
    localStorage.petSession = JSON.stringify(credentials);
    setStatus("");
    setS(x.state);
  }
  async function checkMicrophone() {
    const st = await navigator.mediaDevices.getUserMedia({ audio: true });
    st.getTracks().forEach((t) => t.stop());
    setStatus("麦克风已授权");
  }
  async function endPractice() {
    stopPlayback();
    if (recorder.current?.state === "recording") await stopRecording(false);
    await event("END_SESSION");
  }
  async function discardRecording() {
    if (!s) return;
    stopPlayback();
    if (recorder.current?.state === "recording") {
      recorder.current.ondataavailable = null;
      recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      await pending.current.catch(() => {});
    }
    await api("/api/sessions/" + s.id + "/discard-incomplete", {
      deviceId: device,
    });
    await clearAudioCache();
    localStorage.removeItem("pet:recording:" + s.id);
    await event("PAUSE");
  }
  async function deletePractice() {
    if (!s) return;
    stopPlayback();
    if (recorder.current?.state === "recording") {
      recorder.current.ondataavailable = null;
      recorder.current.stop();
      stream.current?.getTracks().forEach((t) => t.stop());
      await pending.current.catch(() => {});
    }
    await api("/api/sessions/" + s.id, undefined, "DELETE");
    await clearAudioCache();
    for (const key of Object.keys(localStorage))
      if (
        key.startsWith("pet:drafts:" + s.id + ":") ||
        key === "pet:recording:" + s.id ||
        key === "pet:pending:" + s.id
      )
        localStorage.removeItem(key);
    newPractice();
  }
  function newPractice() {
    stopPlayback();
    if (audio) URL.revokeObjectURL(audio);
    setAudio("");
    setText("");
    setAdultDataConfirmed(false);
    setRecordingLive(false);
    setError("");
    credentials = null;
    localStorage.removeItem("petSession");
    setS(null);
  }
  async function downloadDiagnostics() {
    if (!s) return;
    const d = await api("/api/sessions/" + s.id + "/diagnostics");
    const link = document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }),
    );
    link.href = url;
    link.download = "pet-diagnostics.json";
    link.click();
    URL.revokeObjectURL(url);
  }
  const isPrompt = s?.phase === "PROMPT" || s?.phase === "PARTNER_PLAYING";
  const isImageGate = s?.phase === "WAIT_IMAGE" || s?.phase === "WAIT_READY";
  const finished = s?.phase === "FINISHED";
  const title =
    s?.phase === "PAUSED"
      ? "休息一下。"
      : s?.phase === "PART_END_CONFIRM"
        ? "结束这次讨论？"
        : isImageGate
          ? "先看看这张图片。"
          : s?.phase === "PARTNER_PENDING"
            ? "等搭档回应。"
            : s?.phase === "PARTNER_PLAYING"
              ? "听听搭档的想法。"
              : isPrompt
                ? "听一听。"
                : "轮到你了。";

  function primaryActions() {
    if (!s) return null;
    return (
      <>
        {isImageGate && (
          <button
            className="primary"
            disabled={busy || s.phase !== "WAIT_READY" || !image}
            onClick={() =>
              guard(() =>
                event("IMAGE_CONFIRMED", {
                  cardId: card!.id,
                  hash: card!.hash,
                  displayRevision: card!.displayRevision,
                }),
              )
            }
          >
            我能看到图片 <Icon name="arrow" />
          </button>
        )}
        {isPrompt && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => guard(play)}
          >
            <Icon name="play" />
            {s.phase === "PARTNER_PLAYING" ? "播放回应" : "播放题目"}
          </button>
        )}
        {s.phase === "AWAITING_ANSWER" && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => guard(startRecording)}
          >
            <Icon name="mic" />
            开始回答
          </button>
        )}
        {s.phase === "RECORDING" && (
          <button
            className={"primary" + (!demo ? " recording" : "")}
            disabled={busy}
            onClick={() => guard(() => stopRecording(true))}
          >
            <Icon name="check" />
            {busy
              ? s.provider?.mode === "api" && !demo
                ? "正在转写…"
                : "正在保存…"
              : !demo && !recordingLive
                ? "重新提交回答"
                : s.part === 3
                  ? "本轮说完了"
                  : "我说完了"}
          </button>
        )}
        {s.phase === "PARTNER_PENDING" &&
          (s.partnerJob?.status === "failed" ? (
            <div className="partner-failure" role="alert">
              <p>
                {s.partnerJob.error
                  ? errorMessage(s.partnerJob.error)
                  : "搭档暂时未能回应。"}
              </p>
              {s.partnerJob.retryable && (
                <button
                  className="outline-button"
                  disabled={busy}
                  onClick={() =>
                    guard(async () => {
                      const next = await api(
                        `/api/sessions/${s.id}/partner/retry`,
                        { deviceId: device },
                      );
                      setS(next.state);
                    })
                  }
                >
                  <Icon name="reload" /> 重试回应
                </button>
              )}
            </div>
          ) : (
            <span className="waiting" role="status" aria-label="搭档准备中">
              <span className="loading-dot" aria-hidden="true" />
            </span>
          ))}
        {s.phase === "PART_END_CONFIRM" && (
          <>
            <button
              className="primary"
              disabled={busy}
              onClick={() => guard(() => event("DISCUSSION_END_CONFIRMED"))}
            >
              {s.mode === "single" ? "结束本次练习" : "进入 Part 4"}
              <Icon name="arrow" />
            </button>
            <button
              className="quiet-button"
              disabled={busy}
              onClick={() => guard(() => event("DISCUSSION_END_CANCELLED"))}
            >
              继续讨论
            </button>
          </>
        )}
        {s.phase === "PAUSED" && (
          <button
            className="primary"
            disabled={busy}
            onClick={() => guard(() => event("RESUME"))}
          >
            <Icon name="play" />
            继续练习
          </button>
        )}
        {s.allowed.includes("DISCUSSION_END_REQUESTED") && (
          <button
            className="outline-button"
            disabled={busy}
            onClick={() => guard(() => event("DISCUSSION_END_REQUESTED"))}
          >
            结束讨论
          </button>
        )}
      </>
    );
  }

  return (
    <main className={s ? "app-shell in-session" : "app-shell"}>
      <header className="site-header">
        <div className="brand">
          <span className="brand-mark">
            <Icon name="mic" />
          </span>
          <span>
            PET <span className="brand-name">口语练习室</span>
          </span>
        </div>
        <div className="header-tools">
          <span className="build-status">
            <span />
            {s?.provider?.mode === "api"
              ? providerNames[s.provider.id]
              : "本机练习"}
          </span>
          <button
            className="quiet-button"
            disabled={
              !providerSettings ||
              busy ||
              (!!s && !["FINISHED", "PAUSED"].includes(s.phase))
            }
            onClick={() => setSettingsOpen(true)}
          >
            API 设置
          </button>
        </div>
      </header>
      {error && (
        <div role="alert" className="error">
          <span>{error}</span>
          <button className="quiet-button" onClick={() => guard(refresh)}>
            <Icon name="reload" />
            重新连接
          </button>
        </div>
      )}
      {!s ? (
        <div className="setup-layout">
          <div className="welcome">
            <h1>
              慢慢说，
              <br />
              <span>也没关系。</span>
            </h1>
            <div className="voice-art" aria-hidden="true">
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
              <i />
            </div>
          </div>
          <section className="setup-card" aria-label="设置练习">
            <label className="field-label" htmlFor="set-select">
              题组
            </label>
            <select
              id="set-select"
              value={setId}
              onChange={(e) => setSetId(e.target.value)}
            >
              {!sets.length && <option value="SET-00">正在加载…</option>}
              {sets.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.title}
                </option>
              ))}
            </select>
            <fieldset className="scope-picker">
              <legend className="sr-only">练习范围</legend>
              <label className="scope-option scope-all">
                <input
                  type="radio"
                  name="practice-part"
                  value="0"
                  checked={part === "0"}
                  onChange={() => setPart("0")}
                />
                <span>
                  <strong>完整练习</strong>
                  <span className="scope-check">
                    <Icon name="check" />
                  </span>
                </span>
              </label>
              <div className="part-grid">
                {parts.map((p) => (
                  <label className="scope-option" key={p.id}>
                    <input
                      type="radio"
                      name="practice-part"
                      value={p.id}
                      checked={part === String(p.id)}
                      onChange={() => setPart(String(p.id))}
                    />
                    <span>
                      <span className="part-number">0{p.id}</span>
                      <strong>{p.title}</strong>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset className="input-mode">
              <legend className="sr-only">回答方式</legend>
              {[
                { value: false, label: "录音练习" },
                { value: true, label: "文字演示" },
              ].map((m) => (
                <label key={m.label}>
                  <input
                    type="radio"
                    name="input-mode"
                    checked={demo === m.value}
                    onChange={() => {
                      setDemo(m.value);
                      localStorage.petDemo = String(m.value);
                    }}
                  />
                  <span>{m.label}</span>
                </label>
              ))}
            </fieldset>
            <details className="setup-options">
              <summary>更多设置</summary>
              {(part === "0" || part === "2") && (
                <fieldset className="picture-choice">
                  <legend>Part 2 图片</legend>
                  {["A", "B"].map((v) => (
                    <label key={v}>
                      <input
                        type="radio"
                        name="picture-side"
                        checked={side === v}
                        onChange={() => setSide(v)}
                      />
                      <span>图片 {v}</span>
                    </label>
                  ))}
                </fieldset>
              )}
              <button
                className="quiet-button"
                onClick={() => guard(checkMicrophone)}
              >
                <Icon name="mic" />
                检查麦克风
              </button>
            </details>
            <fieldset className="input-mode provider-mode">
              <legend className="sr-only">搭档模式</legend>
              {(
                [
                  { value: "demo", label: "本机演示搭档" },
                  { value: "api", label: "AI 搭档" },
                ] as const
              ).map((mode) => (
                <label key={mode.value}>
                  <input
                    type="radio"
                    name="provider-mode"
                    checked={providerMode === mode.value}
                    onChange={() => setProviderMode(mode.value)}
                  />
                  <span>{mode.label}</span>
                </label>
              ))}
            </fieldset>
            {providerMode === "api" && (
              <div className="api-practice-status">
                {!providerSettings?.enabled ||
                !providerSettings.adultOrSyntheticOnly ? (
                  <p>请先在 API 设置中启用成人或虚构数据测试。</p>
                ) : providerSettings.selectedProvider === "gemini" ? (
                  <p>
                    Gemini 暂仅支持连接测试，请切换 OpenAI 或 DeepSeek 练习。
                  </p>
                ) : !providerSettings.hasKey[
                    providerSettings.selectedProvider
                  ] ? (
                  <p>
                    请先配置 {providerNames[providerSettings.selectedProvider]}{" "}
                    密钥。
                  </p>
                ) : !demo &&
                  (!providerSettings.transcription.enabled ||
                    !providerSettings.transcription.hasKey) ? (
                  <p>录音练习需要在 API 设置中启用 OpenAI 转写并配置密钥。</p>
                ) : (
                  <>
                    <p>
                      {providerNames[providerSettings.selectedProvider]} ·{" "}
                      {
                        providerSettings.models[
                          providerSettings.selectedProvider
                        ]
                      }
                    </p>
                    {demo ? (
                      <p>输入虚构内容；文字将发送给所选服务。</p>
                    ) : (
                      <label className="check-row">
                        <input
                          type="checkbox"
                          checked={adultDataConfirmed}
                          onChange={(e) =>
                            setAdultDataConfirmed(e.target.checked)
                          }
                        />
                        本次为成人测试；录音发往 OpenAI，转写文字发往所选服务
                      </label>
                    )}
                  </>
                )}
              </div>
            )}
            {status && (
              <p className="live-status" role="status">
                {status}
              </p>
            )}
            <button
              className="primary start-button"
              disabled={
                busy ||
                !sets.length ||
                (providerMode === "api" &&
                  (!providerSettings?.enabled ||
                    !providerSettings.adultOrSyntheticOnly ||
                    providerSettings.selectedProvider === "gemini" ||
                    !providerSettings.hasKey[
                      providerSettings.selectedProvider
                    ] ||
                    (!demo &&
                      (!adultDataConfirmed ||
                        !providerSettings.transcription.enabled ||
                        !providerSettings.transcription.hasKey))))
              }
              onClick={() => guard(beginPractice)}
            >
              {busy ? "正在准备…" : "开始练习"}
              <Icon name="arrow" />
            </button>
          </section>
        </div>
      ) : (
        <>
          <ol
            className={"progress" + (s.mode === "single" ? " single-part" : "")}
            aria-label="练习进度"
          >
            {parts
              .filter((p) => s.mode === "full" || p.id === s.selectedPart)
              .map((p) => (
                <li
                  key={p.id}
                  aria-current={s.part === p.id ? "step" : undefined}
                  className={
                    s.part === p.id ? "active" : s.part > p.id ? "passed" : ""
                  }
                >
                  <span className="step-number">
                    {s.part > p.id ? <Icon name="check" /> : "0" + p.id}
                  </span>
                  <span>{p.title}</span>
                </li>
              ))}
          </ol>
          {finished ? (
            <section className="result-panel">
              <span className="result-mark">
                <Icon name="check" />
              </span>
              <h1>
                {s.completion.workflowFinished
                  ? "这次练习，完成了。"
                  : "先练到这里。"}
              </h1>
              <p>
                {s.mode === "single"
                  ? "Part " + s.selectedPart + " 单项练习"
                  : "完整固定题练习"}
              </p>
              <dl className="result-stats">
                <div>
                  <dt>已提交回答</dt>
                  <dd>
                    {s.turns.filter((t) => t.status === "answered").length}
                  </dd>
                </div>
                <div>
                  <dt>已跳过</dt>
                  <dd>
                    {s.turns.filter((t) => t.status === "skipped").length}
                  </dd>
                </div>
                <div>
                  <dt>评分</dt>
                  <dd className="unavailable">不提供</dd>
                </div>
              </dl>
              {!s.completion.allSelectedQuestionsAnswered && (
                <p className="result-note">有主问题尚未作答。</p>
              )}
              {demo && (
                <p className="result-note">
                  文字演示记录，不作为口语评价依据。
                </p>
              )}
              <button className="primary" onClick={newPractice}>
                再练一次
                <Icon name="arrow" />
              </button>
            </section>
          ) : (
            <section className="practice-panel" aria-label="当前练习">
              <div className="stage-heading">
                <h1>{s.deviceId !== device ? "在另一页面继续中。" : title}</h1>
                <div className="session-tools">
                  {demo && <span className="mode-tag">文字演示</span>}
                  {s.deviceId === device && s.allowed.includes("PAUSE") && (
                    <button
                      className="quiet-button pause-button"
                      onClick={() => guard(pause)}
                    >
                      <Icon name="pause" />
                      暂停
                    </button>
                  )}
                </div>
              </div>
              {s.deviceId !== device ? (
                <div className="takeover-state">
                  <button
                    className="primary"
                    onClick={() =>
                      guard(async () =>
                        setS(
                          await api("/api/sessions/" + s.id + "/takeover", {
                            deviceId: device,
                          }),
                        ),
                      )
                    }
                  >
                    在此页面继续
                    <Icon name="arrow" />
                  </button>
                </div>
              ) : (
                <>
                  <div
                    className={"practice-stage" + (card ? " with-image" : "")}
                  >
                    {card && (
                      <div className="image-pane">
                        {image ? (
                          <button
                            className={
                              "image-button" + (zoom ? " expanded" : "")
                            }
                            aria-label={zoom ? "缩小原图" : "放大原图"}
                            aria-pressed={zoom}
                            onClick={() => setZoom(!zoom)}
                          >
                            <img src={image} alt="当前练习原图" />
                            <span className="zoom-icon">
                              <Icon name="expand" />
                            </span>
                          </button>
                        ) : (
                          <div className="image-placeholder" role="status">
                            <span className="loading-dot" />
                            图片加载中
                          </div>
                        )}
                      </div>
                    )}
                    <div
                      className={
                        "dialogue-pane" + (isPrompt ? " has-prompt" : "")
                      }
                    >
                      {isPrompt ? (
                        <>
                          <span className="speaker-label">
                            {s.phase === "PARTNER_PLAYING"
                              ? s.provider?.mode === "api"
                                ? "AI 搭档"
                                : "演示搭档"
                              : "考官"}
                          </span>
                          <div className="prompt-text" key={s.utteranceId}>
                            {s.current.text}
                          </div>
                        </>
                      ) : s.phase === "RECORDING" && demo ? (
                        <textarea
                          aria-label="演示回答"
                          placeholder="输入演示回答…"
                          value={text}
                          onChange={(e) => setText(e.target.value)}
                          autoFocus
                        />
                      ) : (
                        <div
                          className={
                            "turn-indicator" +
                            (s.phase === "RECORDING" ? " is-recording" : "")
                          }
                        >
                          <span className="turn-symbol">
                            <Icon
                              name={
                                s.phase === "PAUSED"
                                  ? "pause"
                                  : isImageGate
                                    ? "check"
                                    : s.phase === "PART_END_CONFIRM"
                                      ? "arrow"
                                      : "mic"
                              }
                            />
                          </span>
                          {s.phase === "RECORDING" && recordingLive && (
                            <span className="recording-status">
                              <span />
                              录音中
                            </span>
                          )}
                          {s.phase === "PAUSED" && <span>进度已保留</span>}
                          {s.phase === "PART_END_CONFIRM" && (
                            <span>
                              {s.mode === "single"
                                ? "结束后查看本次记录。"
                                : "下一部分：Part 4 延伸交流。"}
                            </span>
                          )}
                        </div>
                      )}
                      {status && (
                        <p className="live-status" role="status">
                          {status}
                        </p>
                      )}
                    </div>
                  </div>
                  <div className="practice-controls">
                    <div className="primary-actions">{primaryActions()}</div>
                    <div className="secondary-actions">
                      {isImageGate && (
                        <button
                          className="quiet-button"
                          disabled={busy}
                          onClick={() => guard(() => event("IMAGE_RETRY"))}
                        >
                          <Icon name="reload" />
                          重载图片
                        </button>
                      )}
                      {isPrompt && (
                        <details className="action-menu" key={s.utteranceId}>
                          <summary>改用文字</summary>
                          <div className="menu-content">
                            <button
                              className="quiet-button"
                              disabled={busy}
                              onClick={() =>
                                guard(() => {
                                  stopPlayback();
                                  return event("PLAYBACK_COMPLETED", {
                                    utteranceId: s.utteranceId,
                                  });
                                })
                              }
                            >
                              读完了，继续
                              <Icon name="arrow" />
                            </button>
                          </div>
                        </details>
                      )}
                      {s.phase === "AWAITING_ANSWER" && (
                        <button
                          className="quiet-button"
                          disabled={busy}
                          onClick={() =>
                            guard(() =>
                              event("QUESTION_SKIPPED", {
                                turnId: s.turnId,
                                questionId: s.current.questionId,
                              }),
                            )
                          }
                        >
                          跳过本题
                        </button>
                      )}
                      {s.phase === "RECORDING" && !demo && (
                        <details className="action-menu">
                          <summary>录音有问题？</summary>
                          <div className="menu-content">
                            <button
                              className="quiet-button"
                              disabled={busy}
                              onClick={() => guard(() => finishDraft(true))}
                            >
                              补传本轮录音
                            </button>
                            <button
                              className="quiet-button danger"
                              disabled={busy}
                              onClick={() => guard(discardRecording)}
                            >
                              舍弃未完成片段，重新录制
                            </button>
                          </div>
                        </details>
                      )}
                      {s.allowed.includes("END_SESSION") && (
                        <details className="action-menu">
                          <summary>结束练习</summary>
                          <div className="menu-content">
                            <button
                              className="quiet-button"
                              onClick={() => guard(endPractice)}
                            >
                              结束并保留记录
                              <Icon name="arrow" />
                            </button>
                          </div>
                        </details>
                      )}
                    </div>
                  </div>
                </>
              )}
            </section>
          )}
          {finished && s.provider?.mode === "api" && !demo && (
            <FeedbackPanel
              sessionId={s.id}
              revision={s.revision}
              request={api}
            />
          )}
          <details
            className="records-panel"
            key={finished ? "finished-records" : "practice-records"}
            open={finished}
          >
            <summary>
              <span>回答与回听</span>
              <span className="record-count">{s.turns.length}</span>
            </summary>
            {audio && <audio controls src={audio} />}
            {!s.turns.length && (
              <p className="empty-records">回答后会保存在这里。</p>
            )}
            {s.turns.map((t, i) => (
              <div className="turn-row" key={t.id + "-" + i}>
                <div className="turn-label">
                  <span className="turn-number">
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span>
                    {t.excluded
                      ? "已排除"
                      : t.status === "skipped"
                        ? "已跳过"
                        : t.synthetic
                          ? "演示回答"
                          : "已存于本机"}
                  </span>
                </div>
                <div className="turn-actions">
                  {!t.synthetic &&
                    t.recordingIds.map((r, j) => (
                      <button
                        className="quiet-button"
                        key={r}
                        onClick={() => guard(() => replay(r))}
                      >
                        <Icon name="play" />
                        {t.recordingIds.length > 1 ? "片段 " + (j + 1) : "回听"}
                      </button>
                    ))}
                  {!t.excluded && t.status === "answered" && (
                    <button
                      className="quiet-button subtle"
                      onClick={() =>
                        guard(async () =>
                          setS(
                            await api("/api/sessions/" + s.id + "/exclude", {
                              turnId: t.id,
                            }),
                          ),
                        )
                      }
                    >
                      排除
                    </button>
                  )}
                </div>
                {t.text && !t.synthetic && (
                  <details className="turn-transcript">
                    <summary>查看自动转写</summary>
                    <p>{t.text}</p>
                  </details>
                )}
              </div>
            ))}
          </details>
          <details className="parent-tools">
            <summary>家长管理</summary>
            <div className="parent-content">
              <details className="diagnostics">
                <summary>诊断信息</summary>
                <pre>
                  {JSON.stringify(
                    {
                      phase: s.phase,
                      revision: s.revision,
                      epoch: s.epoch,
                      sessionId: s.id,
                    },
                    null,
                    2,
                  )}
                </pre>
              </details>
              <div className="parent-actions">
                <button
                  className="quiet-button"
                  onClick={() => guard(downloadDiagnostics)}
                >
                  导出诊断
                </button>
                <details>
                  <summary className="danger">删除本次记录</summary>
                  <button
                    className="quiet-button danger"
                    onClick={() => guard(deletePractice)}
                  >
                    确认删除本次本机记录
                  </button>
                </details>
              </div>
            </div>
          </details>
        </>
      )}
      <footer className="site-footer">
        <span>单人练习 · 非正式考试</span>
        <VersionNote />
      </footer>
      {settingsOpen && providerSettings && (
        <ProviderSettingsDialog
          initial={providerSettings}
          request={api}
          onSaved={setProviderSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}
    </main>
  );
}
async function cacheChunk(recording: string, seq: number, blob: Blob) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("pet-audio-drafts", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("chunks");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction("chunks", "readwrite");
    t.objectStore("chunks").put(
      { recording, seq, blob, created: Date.now() },
      `${recording}:${seq}`,
    );
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  db.close();
}
async function retryChunks(recording: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("pet-audio-drafts", 1);
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const rows = await new Promise<
    { recording: string; seq: number; blob: Blob }[]
  >((resolve, reject) => {
    const r = db.transaction("chunks").objectStore("chunks").getAll();
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  db.close();
  for (const row of rows
    .filter((r) => r.recording === recording)
    .sort((a, b) => a.seq - b.seq))
    await api(
      `/api/recordings/${recording}/chunks/${row.seq}`,
      row.blob,
      "PUT",
      {
        "Content-Type": "application/octet-stream",
        "X-Chunk-Sha256": await bytesHash(row.blob),
      },
    );
}
createRoot(document.getElementById("root")!).render(<App />);
async function clearAudioCache(recording?: string) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open("pet-audio-drafts", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("chunks");
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  await new Promise<void>((resolve, reject) => {
    const t = db.transaction("chunks", "readwrite"),
      store = t.objectStore("chunks");
    if (!recording) store.clear();
    else {
      const r = store.openCursor();
      r.onsuccess = () => {
        const c = r.result;
        if (c) {
          if (c.value.recording === recording) c.delete();
          c.continue();
        }
      };
    }
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  });
  db.close();
}
