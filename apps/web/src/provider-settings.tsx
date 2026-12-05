import { useEffect, useEffectEvent, useRef, useState } from "react";
import { geminiThinkingLevels } from "../../../packages/api-contracts/providers";
import type {
  CredentialProvider,
  GeminiThinkingLevel,
  ModelCapability,
  ProviderId,
  ProviderModelOption,
  ProviderSettings,
  ProviderSettingsUpdate,
} from "../../../packages/api-contracts/providers";

export const providerNames: Record<CredentialProvider, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  gemini: "Gemini",
  qwen: "千问",
};

interface ChoiceOption {
  value: string;
  label: string;
}

const TEXT_MODEL_PRESETS: Record<ProviderId, ChoiceOption[]> = {
  gemini: [
    { value: "gemini-3.8-flash", label: "应用默认（gemini-3.8-flash）" },
    { value: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen" },
  ],
  openai: [
    { value: "gpt-6-luna", label: "应用默认（gpt-6-luna）" },
    { value: "gpt-4o-mini", label: "轻量快速（gpt-4o-mini）" },
    { value: "gpt-4o", label: "均衡质量（gpt-4o）" },
    { value: "gpt-4.1-mini", label: "新一代轻量（gpt-4.1-mini）" },
    { value: "gpt-4.1", label: "新一代标准（gpt-4.1）" },
  ],
  deepseek: [
    { value: "deepseek-flash", label: "应用默认（deepseek-flash）" },
    { value: "deepseek-chat", label: "标准对话（deepseek-chat）" },
    { value: "deepseek-reasoner", label: "深度推理（deepseek-reasoner）" },
  ],
};

const TRANSCRIPTION_MODEL_PRESETS: Record<"gemini" | "openai", ChoiceOption[]> =
  {
    gemini: [
      {
        value: "gemini-3.5-transcribe",
        label: "应用默认（gemini-3.5-transcribe）",
      },
    ],
    openai: [
      { value: "gpt-transcribe", label: "应用默认（gpt-transcribe）" },
      {
        value: "gpt-4o-mini-transcribe",
        label: "快速转写（gpt-4o-mini-transcribe）",
      },
      { value: "gpt-4o-transcribe", label: "高精度转写（gpt-4o-transcribe）" },
      { value: "whisper-1", label: "经典 Whisper（whisper-1）" },
    ],
  };

const SPEECH_MODEL_PRESETS: ChoiceOption[] = [
  { value: "gemini-3.8-flash-tts", label: "应用默认（gemini-3.8-flash-tts）" },
  {
    value: "gemini-3.8-flash-lite-tts",
    label: "Gemini 3.8 Flash-Lite TTS",
  },
];

const REALTIME_MODEL_PRESETS: Record<"gemini" | "qwen", ChoiceOption[]> = {
  gemini: [
    { value: "gemini-3.8-live", label: "应用默认（gemini-3.8-live）" },
    { value: "gemini-4-live", label: "Gemini 4 Live" },
  ],
  qwen: [
    {
      value: "qwen3.8-omni-flash-realtime",
      label: "应用默认（qwen3.8-omni-flash-realtime）",
    },
    {
      value: "qwen-omni-turbo-realtime",
      label: "千问实时（qwen-omni-turbo-realtime）",
    },
  ],
};

const thinkingLabels: Record<GeminiThinkingLevel, string> = {
  minimal: "最低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
};

const GEMINI_VOICE_PRESETS: ChoiceOption[] = [
  { value: "Kore", label: "Kore（女声·清晰）" },
  { value: "Puck", label: "Puck（男声·自然）" },
  { value: "Aoede", label: "Aoede（女声·温和）" },
  { value: "Charon", label: "Charon（男声·沉稳）" },
  { value: "Fenrir", label: "Fenrir（男声·明快）" },
  { value: "Zephyr", label: "Zephyr（女声·轻快）" },
  { value: "Leda", label: "Leda（女声·柔和）" },
  { value: "Orus", label: "Orus（男声·稳重）" },
];

const QWEN_VOICE_PRESETS: ChoiceOption[] = [
  { value: "Tina", label: "Tina（女声·自然）" },
  { value: "Cherry", label: "Cherry（女声·明亮）" },
  { value: "Ethan", label: "Ethan（男声·温和）" },
  { value: "Chelsie", label: "Chelsie（女声·轻快）" },
  { value: "Serena", label: "Serena（女声·舒缓）" },
];

function SelectOrCustomField({
  id,
  label,
  value,
  presets,
  fetched,
  customOptionLabel = "自定义模型名…",
  customPlaceholder = "输入完整模型名",
  maxLength = 120,
  disabled,
  fetchButton,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  presets: ChoiceOption[];
  fetched?: ProviderModelOption[];
  customOptionLabel?: string;
  customPlaceholder?: string;
  maxLength?: number;
  disabled: boolean;
  fetchButton?: {
    loading: boolean;
    hasSavedKey: boolean;
    error?: string;
    onClick: () => void;
  };
  onChange: (value: string) => void;
}) {
  const [customExplicit, setCustomExplicit] = useState(false);
  const fetchedOptions: ChoiceOption[] = (fetched ?? []).map((m) => ({
    value: m.id,
    label: m.label ? `${m.label}（${m.id}）` : m.id,
  }));
  const fetchedIds = new Set(fetchedOptions.map((o) => o.value));
  const remainingPresets = presets.filter((p) => !fetchedIds.has(p.value));
  const knownValues = new Set([
    ...fetchedIds,
    ...remainingPresets.map((p) => p.value),
  ]);
  const custom = customExplicit || (!!value && !knownValues.has(value));

  return (
    <div className="api-field">
      <div className="field-heading">
        <label htmlFor={id}>{label}</label>
        {fetchButton && (
          <button
            type="button"
            className="quiet-button model-fetch-button"
            disabled={
              disabled || fetchButton.loading || !fetchButton.hasSavedKey
            }
            title={
              fetchButton.hasSavedKey
                ? undefined
                : "请先填写并保存 API Key 后再获取可用模型"
            }
            onClick={fetchButton.onClick}
          >
            {fetchButton.loading
              ? "获取中…"
              : fetched !== undefined
                ? "刷新列表"
                : "从 API 获取"}
          </button>
        )}
      </div>
      <div className="api-field-stack">
        <select
          id={custom ? `${id}-preset` : id}
          aria-label={custom ? `${label}预设` : undefined}
          value={custom ? "__custom__" : value}
          disabled={disabled}
          onChange={(e) => {
            const next = e.target.value;
            if (next === "__custom__") {
              setCustomExplicit(true);
              return;
            }
            setCustomExplicit(false);
            onChange(next);
          }}
        >
          {fetchedOptions.length > 0 ? (
            <>
              <optgroup label="账号可用模型（从 API 获取）">
                {fetchedOptions.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </optgroup>
              {remainingPresets.length > 0 && (
                <optgroup label="常用推荐预设">
                  {remainingPresets.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              )}
            </>
          ) : (
            remainingPresets.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))
          )}
          <option value="__custom__">{customOptionLabel}</option>
        </select>
        {custom && (
          <input
            id={id}
            value={value}
            required
            disabled={disabled}
            maxLength={maxLength}
            spellCheck={false}
            placeholder={customPlaceholder}
            onChange={(e) => onChange(e.target.value)}
          />
        )}
        {fetchButton?.error ? (
          <p className="settings-error" role="alert">
            {fetchButton.error}
          </p>
        ) : fetched?.length === 0 ? (
          <p className="settings-note" role="status">
            API 未返回适用模型。
          </p>
        ) : null}
      </div>
    </div>
  );
}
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
  const [modelLookup, setModelLookup] = useState<{
    scope: string;
    loading: boolean;
    options?: ProviderModelOption[];
    error?: string;
  }>();
  const [modelRefresh, setModelRefresh] = useState<{
    provider: CredentialProvider;
    configVersion: number;
    endpoint: string;
  }>();
  const [previewAudio, setPreviewAudio] = useState("");
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<
    "realtime" | "speech" | "transcription" | "text"
  >("realtime");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const selected = draft.selectedProvider;
  const modelProvider =
    tab === "text"
      ? selected
      : tab === "realtime"
        ? draft.realtime.provider
        : tab === "transcription"
          ? draft.transcription.provider
          : "gemini";
  const refresh =
    modelRefresh?.provider === modelProvider &&
    modelRefresh.configVersion === saved.configVersion
      ? modelRefresh
      : undefined;
  const modelEndpoint =
    modelProvider === "qwen"
      ? refresh?.endpoint || saved.realtime.endpoint
      : undefined;
  const hasModelKey = saved.hasKey[modelProvider];
  const modelScope = JSON.stringify([
    modelProvider,
    saved.configVersion,
    modelEndpoint,
  ]);
  const currentLookup =
    modelLookup?.scope === modelScope ? modelLookup : undefined;
  const thinkingOptions =
    selected === "gemini" && saved.geminiThinkingLevels
      ? geminiThinkingLevels(draft.models.gemini.trim())
      : [];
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

  const requestModels = useEffectEvent(
    (
      provider: CredentialProvider,
      endpoint?: string,
    ): Promise<ProviderModelOption[]> =>
      request("/api/provider-settings/models", { provider, endpoint }),
  );
  useEffect(() => {
    if (!hasModelKey) return;
    let active = true;
    setModelLookup((previous) => ({
      scope: modelScope,
      loading: true,
      options: previous?.scope === modelScope ? previous.options : undefined,
    }));
    void requestModels(modelProvider, modelEndpoint).then(
      (options) => {
        if (active)
          setModelLookup({ scope: modelScope, loading: false, options });
      },
      (error: Error) => {
        if (active)
          setModelLookup((previous) => ({
            scope: modelScope,
            options: previous?.options,
            loading: false,
            error: error.message,
          }));
      },
    );
    return () => {
      active = false;
    };
  }, [hasModelKey, modelScope, modelProvider, modelEndpoint, refresh]);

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
        geminiThinkingLevels: draft.geminiThinkingLevels,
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
  function modelsFor(
    capability: ModelCapability,
  ): ProviderModelOption[] | undefined {
    return currentLookup?.options?.filter((model) =>
      model.capabilities.includes(capability),
    );
  }
  const modelFetchButton = {
    loading: currentLookup?.loading ?? false,
    hasSavedKey: hasModelKey,
    error: currentLookup?.error,
    onClick: () =>
      setModelRefresh({
        provider: modelProvider,
        configVersion: saved.configVersion,
        endpoint: draft.realtime.endpoint,
      }),
  };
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
                    <SelectOrCustomField
                      key="qwen-model"
                      id="qwen-model"
                      label="实时模型"
                      value={draft.realtime.model}
                      presets={REALTIME_MODEL_PRESETS.qwen}
                      fetched={modelsFor("realtime")}
                      disabled={busy}
                      fetchButton={modelFetchButton}
                      onChange={(value) =>
                        change({
                          realtime: { ...draft.realtime, model: value },
                        })
                      }
                    />
                    <SelectOrCustomField
                      key="qwen-voice"
                      id="qwen-voice"
                      label="搭档音色"
                      value={draft.realtime.voice}
                      presets={QWEN_VOICE_PRESETS}
                      customOptionLabel="自定义音色名…"
                      customPlaceholder="输入完整音色名"
                      disabled={busy}
                      onChange={(value) =>
                        change({
                          realtime: { ...draft.realtime, voice: value },
                        })
                      }
                    />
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
                  <SelectOrCustomField
                    key="voice-liveModel"
                    id="voice-liveModel"
                    label="实时模型"
                    value={draft.voice.liveModel}
                    presets={REALTIME_MODEL_PRESETS.gemini}
                    fetched={modelsFor("realtime")}
                    disabled={busy}
                    fetchButton={modelFetchButton}
                    onChange={(value) =>
                      change({ voice: { ...draft.voice, liveModel: value } })
                    }
                  />
                  <SelectOrCustomField
                    key="voice-partner"
                    id="voice-partner"
                    label="搭档音色"
                    value={draft.voice.partner}
                    presets={GEMINI_VOICE_PRESETS}
                    customOptionLabel="自定义音色名…"
                    customPlaceholder="输入完整音色名"
                    disabled={busy}
                    onChange={(value) =>
                      change({ voice: { ...draft.voice, partner: value } })
                    }
                  />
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
              <SelectOrCustomField
                key="voice-model"
                id="voice-model"
                label="朗读模型"
                value={draft.voice.model}
                presets={SPEECH_MODEL_PRESETS}
                fetched={modelsFor("speech")}
                disabled={busy}
                fetchButton={modelFetchButton}
                onChange={(value) =>
                  change({ voice: { ...draft.voice, model: value } })
                }
              />
              <SelectOrCustomField
                key="voice-examiner"
                id="voice-examiner"
                label="考官音色"
                value={draft.voice.examiner}
                presets={GEMINI_VOICE_PRESETS}
                customOptionLabel="自定义音色名…"
                customPlaceholder="输入完整音色名"
                disabled={busy}
                onChange={(value) =>
                  change({ voice: { ...draft.voice, examiner: value } })
                }
              />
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
              <SelectOrCustomField
                key={`transcription-model-${draft.transcription.provider}`}
                id="transcription-model"
                label="转写模型"
                value={draft.transcription.model}
                presets={
                  TRANSCRIPTION_MODEL_PRESETS[draft.transcription.provider]
                }
                fetched={modelsFor("transcription")}
                disabled={busy}
                fetchButton={modelFetchButton}
                onChange={(value) =>
                  change({
                    transcription: { ...draft.transcription, model: value },
                  })
                }
              />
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
              <div
                className={
                  thinkingOptions.length ? "settings-field-grid" : undefined
                }
              >
                <SelectOrCustomField
                  key={`provider-model-${selected}`}
                  id="provider-model"
                  label="文字模型"
                  value={draft.models[selected]}
                  presets={TEXT_MODEL_PRESETS[selected]}
                  fetched={modelsFor("text")}
                  disabled={busy}
                  fetchButton={modelFetchButton}
                  onChange={(value) =>
                    change({ models: { ...draft.models, [selected]: value } })
                  }
                />
                {thinkingOptions.length > 0 && (
                  <div className="api-field">
                    <div className="field-heading">
                      <label htmlFor="gemini-thinking-level">思考程度</label>
                    </div>
                    <select
                      id="gemini-thinking-level"
                      disabled={busy}
                      value={
                        draft.geminiThinkingLevels?.[
                          draft.models.gemini.trim()
                        ] ?? ""
                      }
                      onChange={(e) => {
                        const model = draft.models.gemini.trim();
                        const value = e.target.value;
                        const level = thinkingOptions.find(
                          (option) => option === value,
                        );
                        const levels = { ...draft.geminiThinkingLevels };
                        if (level) levels[model] = level;
                        else delete levels[model];
                        change({ geminiThinkingLevels: levels });
                      }}
                    >
                      <option value="">模型默认</option>
                      {thinkingOptions.map((level) => (
                        <option key={level} value={level}>
                          {thinkingLabels[level]}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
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
