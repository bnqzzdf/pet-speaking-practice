import { useEffect, useRef, useState } from "react";
import type {
  ProviderSettings,
  ProviderSettingsUpdate,
  CredentialProvider,
} from "../../../packages/api-contracts/providers";

export const providerNames: Record<CredentialProvider, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  qwen: "千问",
};
export type ApiRequest = (
  path: string,
  body?: unknown,
  method?: string,
) => Promise<any>;

export function ProviderSettingsDialog({
  initial,
  request,
  onSaved,
  onClose,
}: {
  initial: ProviderSettings;
  request: ApiRequest;
  onSaved: (settings: ProviderSettings) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [keys, setKeys] = useState<Partial<Record<CredentialProvider, string>>>(
    {},
  );
  const [clearKeys, setClearKeys] = useState<CredentialProvider[]>([]);
  const [previewAudio, setPreviewAudio] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<
    "realtime" | "speech" | "transcription" | "text"
  >("realtime");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selected = draft.selectedProvider;
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(saved) ||
    Object.values(keys).some((value) => !!value?.trim()) ||
    clearKeys.length > 0;

  useEffect(() => {
    dialog.current?.showModal();
    return () => dialog.current?.close();
  }, []);
  useEffect(() => {
    dialog.current?.querySelector(".settings-body")?.scrollTo(0, 0);
  }, [tab]);
  useEffect(() => {
    if (previewAudio && tab === "realtime")
      dialog.current
        ?.querySelector(".settings-audio")
        ?.scrollIntoView({ block: "nearest" });
  }, [previewAudio, tab]);

  function change(next: Partial<ProviderSettings>) {
    setPreviewAudio("");
    setDraft((old) => ({ ...old, ...next }));
    setMessage("");
    setError("");
  }
  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
    setPreviewAudio("");
    try {
      const update: ProviderSettingsUpdate = {
        selectedProvider: draft.selectedProvider,
        enabled: draft.enabled,
        adultOrSyntheticOnly: draft.adultOrSyntheticOnly,
        models: draft.models,
        transcription: {
          enabled: draft.transcription.enabled,
          model: draft.transcription.model,
          provider: draft.transcription.provider,
        },
        voice: draft.voice,
        realtime: draft.realtime,
        keys,
        clearKeys,
      };
      const next: ProviderSettings = await request(
        "/api/provider-settings",
        update,
        "PUT",
      );
      setKeys({});
      setClearKeys([]);
      setDraft(next);
      setSaved(next);
      onSaved(next);
      setMessage("已保存。设置用于下一次练习。");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function test() {
    setBusy(true);
    setError("");
    setMessage("");
    try {
      await request("/api/provider-settings/test", { provider: selected });
      setMessage(`${providerNames[selected]} 连接测试通过。`);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function testRealtime() {
    setBusy(true);
    setError("");
    setMessage("");
    setPreviewAudio("");
    try {
      const result = await request("/api/provider-settings/test-realtime", {});
      setPreviewAudio(`data:${result.mime};base64,${result.audio}`);
      setMessage("千问连接成功，测试语音已生成，可点击播放。");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function keyField(id: CredentialProvider) {
    const source = saved.keySource[id];
    const clearing = clearKeys.includes(id);
    return (
      <div className="api-field" key={id}>
        <div className="field-heading">
          <label htmlFor={`api-key-${id}`}>{providerNames[id]} API Key</label>
          <span>
            {clearing
              ? "待移除"
              : source === "env"
                ? "来自环境变量"
                : saved.hasKey[id]
                  ? "已配置"
                  : "未配置"}
          </span>
        </div>
        <input
          id={`api-key-${id}`}
          type="password"
          value={keys[id] ?? ""}
          autoComplete="new-password"
          spellCheck={false}
          autoCapitalize="none"
          disabled={busy || source === "env" || clearing}
          placeholder={saved.hasKey[id] ? "留空保留现有密钥" : "粘贴 API Key"}
          onChange={(e) => {
            setKeys((old) => ({ ...old, [id]: e.target.value }));
            setMessage("");
          }}
        />
        {saved.hasKey[id] && source !== "env" && (
          <button
            type="button"
            className="quiet-button key-remove"
            disabled={busy}
            onClick={() => {
              setClearKeys((old) =>
                clearing ? old.filter((p) => p !== id) : [...old, id],
              );
              setKeys((old) => ({ ...old, [id]: "" }));
              setMessage("");
            }}
          >
            {clearing ? "保留密钥" : "移除密钥"}
          </button>
        )}
      </div>
    );
  }

  const tabs = [
    ["realtime", "实时搭档"],
    ["speech", "考官语音"],
    ["transcription", "录音转写"],
    ["text", "文字与反馈"],
  ] as const;
  function inputField(
    id: string,
    label: string,
    value: string,
    update: (value: string) => void,
    maxLength = 120,
  ) {
    return (
      <div className="api-field" key={id}>
        <label htmlFor={id}>{label}</label>
        <input
          id={id}
          value={value}
          required
          disabled={busy}
          maxLength={maxLength}
          spellCheck={false}
          onChange={(e) => update(e.target.value)}
        />
      </div>
    );
  }
  const testHint = dirty
    ? "请先保存修改，再测试。"
    : tab === "realtime" && !saved.hasKey.qwen
      ? "请填写并保存百炼 API Key。"
      : "";
  return (
    <dialog
      ref={dialog}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="settings-heading">
        <h2 id="settings-title">API 设置</h2>
        <button
          type="button"
          className="quiet-button"
          aria-label="关闭 API 设置"
          disabled={busy}
          onClick={onClose}
        >
          关闭
        </button>
      </div>
      <div className="settings-tabs" role="tablist" aria-label="设置分类">
        {tabs.map(([id, label], index) => (
          <button
            key={id}
            type="button"
            role="tab"
            id={`settings-tab-${id}`}
            aria-selected={tab === id}
            aria-controls="settings-panel"
            tabIndex={tab === id ? 0 : -1}
            disabled={busy}
            onClick={() => {
              setTab(id);
              setMessage("");
              setError("");
            }}
            onKeyDown={(e) => {
              const next =
                e.key === "ArrowRight"
                  ? (index + 1) % tabs.length
                  : e.key === "ArrowLeft"
                    ? (index + tabs.length - 1) % tabs.length
                    : e.key === "Home"
                      ? 0
                      : e.key === "End"
                        ? tabs.length - 1
                        : undefined;
              if (next !== undefined) {
                e.preventDefault();
                setTab(tabs[next][0]);
                setMessage("");
                setError("");
                document
                  .getElementById(`settings-tab-${tabs[next][0]}`)
                  ?.focus();
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <form
        className="settings-form"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <div
          className="settings-body"
          id="settings-panel"
          role="tabpanel"
          aria-labelledby={`settings-tab-${tab}`}
        >
          {tab === "realtime" && (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.voice.live}
                  disabled={busy}
                  onChange={(e) =>
                    change({
                      voice: { ...draft.voice, live: e.target.checked },
                    })
                  }
                />
                启用 Part 3 实时讨论
              </label>
              <div className="api-field">
                <label htmlFor="realtime-provider">实时语音服务</label>
                <select
                  id="realtime-provider"
                  disabled={busy}
                  value={draft.realtime.provider}
                  onChange={(e) =>
                    change({
                      realtime: {
                        ...draft.realtime,
                        provider: e.target.value as "gemini" | "qwen",
                      },
                    })
                  }
                >
                  <option value="gemini">Gemini Live</option>
                  <option value="qwen">千问 Qwen-Omni</option>
                </select>
              </div>
              {draft.realtime.provider === "qwen" ? (
                <>
                  {keyField("qwen")}
                  {inputField(
                    "qwen-endpoint",
                    "百炼接入地址",
                    draft.realtime.endpoint,
                    (value) =>
                      change({
                        realtime: { ...draft.realtime, endpoint: value },
                      }),
                    500,
                  )}
                  <div className="settings-field-grid">
                    {inputField(
                      "qwen-model",
                      "实时模型",
                      draft.realtime.model,
                      (value) =>
                        change({
                          realtime: { ...draft.realtime, model: value },
                        }),
                    )}
                    {inputField(
                      "qwen-voice",
                      "搭档音色",
                      draft.realtime.voice,
                      (value) =>
                        change({
                          realtime: { ...draft.realtime, voice: value },
                        }),
                    )}
                  </div>
                  <p className="settings-note">
                    千问用于 Part 3 实时讨论。其他环节使用各自设置的服务。
                  </p>
                  <div className="settings-test-row">
                    <button
                      type="button"
                      className="outline-button"
                      disabled={busy || dirty || !saved.hasKey.qwen}
                      onClick={() => void testRealtime()}
                    >
                      {busy ? "处理中…" : "测试千问语音"}
                    </button>
                    {testHint && <span>{testHint}</span>}
                  </div>
                  {previewAudio && (
                    <audio
                      className="settings-audio"
                      controls
                      src={previewAudio}
                      aria-label="千问测试回复"
                    />
                  )}
                </>
              ) : (
                <>
                  {keyField("gemini")}
                  {inputField(
                    "voice-liveModel",
                    "实时模型",
                    draft.voice.liveModel,
                    (value) =>
                      change({ voice: { ...draft.voice, liveModel: value } }),
                  )}
                  {inputField(
                    "voice-partner",
                    "搭档音色",
                    draft.voice.partner,
                    (value) =>
                      change({ voice: { ...draft.voice, partner: value } }),
                  )}
                  {selected !== "gemini" && (
                    <p className="settings-note">
                      Gemini 实时讨论需在“文字与反馈”中选择
                      Gemini，并启用考官自然语音。
                    </p>
                  )}
                </>
              )}
            </>
          )}
          {tab === "speech" && (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.voice.enabled}
                  disabled={busy}
                  onChange={(e) =>
                    change({
                      voice: { ...draft.voice, enabled: e.target.checked },
                    })
                  }
                />
                启用 Gemini 考官自然语音
              </label>
              {keyField("gemini")}
              {inputField(
                "voice-model",
                "朗读模型",
                draft.voice.model,
                (value) => change({ voice: { ...draft.voice, model: value } }),
              )}
              {inputField(
                "voice-examiner",
                "考官音色",
                draft.voice.examiner,
                (value) =>
                  change({ voice: { ...draft.voice, examiner: value } }),
              )}
              <p className="settings-note">
                用于考官固定台词和题库语音预生成。搭档音色在“实时搭档”中设置。
              </p>
              {selected !== "gemini" && (
                <p className="settings-note">
                  练习中使用 Gemini 自然语音，还需在“文字与反馈”中选择 Gemini。
                </p>
              )}
            </>
          )}
          {tab === "transcription" && (
            <>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draft.transcription.enabled}
                  disabled={busy}
                  onChange={(e) =>
                    change({
                      transcription: {
                        ...draft.transcription,
                        enabled: e.target.checked,
                      },
                    })
                  }
                />
                启用录音转写
              </label>
              <div className="api-field">
                <label htmlFor="transcription-provider">转写服务</label>
                <select
                  id="transcription-provider"
                  value={draft.transcription.provider}
                  disabled={busy}
                  onChange={(e) => {
                    const provider = e.target.value as "gemini" | "openai";
                    change({
                      transcription: {
                        ...draft.transcription,
                        provider,
                        model:
                          provider === "gemini"
                            ? "gemini-3.5-transcribe"
                            : "gpt-transcribe",
                      },
                    });
                  }}
                >
                  <option value="gemini">Gemini</option>
                  <option value="openai">OpenAI</option>
                </select>
              </div>
              {keyField(draft.transcription.provider)}
              {inputField(
                "transcription-model",
                "转写模型",
                draft.transcription.model,
                (value) =>
                  change({
                    transcription: { ...draft.transcription, model: value },
                  }),
              )}
              <p className="settings-note">
                将录音转成文字，保留考生原话；同一服务共用密钥。
              </p>
            </>
          )}
          {tab === "text" && (
            <>
              <fieldset disabled={busy} className="provider-choice">
                <legend>文字搭档与练后反馈</legend>
                <div className="provider-picker">
                  {(["openai", "deepseek", "gemini"] as const).map((id) => (
                    <label key={id}>
                      <input
                        type="radio"
                        name="provider"
                        checked={selected === id}
                        onChange={() => change({ selectedProvider: id })}
                      />
                      <span>{providerNames[id]}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              {keyField(selected)}
              {inputField(
                "provider-model",
                "文字模型",
                draft.models[selected],
                (value) =>
                  change({ models: { ...draft.models, [selected]: value } }),
              )}
              <div className="settings-test-row">
                <button
                  type="button"
                  className="outline-button"
                  disabled={busy || dirty || !saved.hasKey[selected]}
                  onClick={() => void test()}
                >
                  测试文字连接
                </button>
                {selected === "gemini" && (
                  <button
                    type="button"
                    className="quiet-button"
                    disabled={busy}
                    onClick={() =>
                      change({
                        transcription: {
                          ...draft.transcription,
                          provider: "gemini",
                          model: "gemini-3.5-transcribe",
                          enabled: true,
                        },
                        voice: { ...draft.voice, enabled: true, live: true },
                        realtime: { ...draft.realtime, provider: "gemini" },
                      })
                    }
                  >
                    使用 Gemini 全流程
                  </button>
                )}
                {dirty && <span>请先保存修改，再测试。</span>}
              </div>
            </>
          )}
        </div>
        <div className="settings-footer">
          <div className="api-switches">
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.enabled}
                disabled={busy}
                onChange={(e) => change({ enabled: e.target.checked })}
              />
              启用 API 练习
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.adultOrSyntheticOnly}
                disabled={busy}
                onChange={(e) =>
                  change({ adultOrSyntheticOnly: e.target.checked })
                }
              />
              当前仅用成人录音或虚构文字测试
            </label>
          </div>
          {error && (
            <p className="settings-error" role="alert">
              {error}
            </p>
          )}
          {message && (
            <p className="settings-success" role="status">
              {message}
            </p>
          )}
          <div className="settings-actions">
            <p className="settings-note">
              {saved.storage === "dpapi"
                ? "密钥由本机加密保存。"
                : "密钥仅保留在内存中。"}
              <br />
              测试会发送虚构问候语，可能产生少量费用。
            </p>
            <button type="submit" className="primary" disabled={busy || !dirty}>
              {busy ? "处理中…" : "保存设置"}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
}
