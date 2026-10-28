import { useEffect, useRef, useState } from "react";
import type {
  ProviderId,
  ProviderSettings,
  ProviderSettingsUpdate,
} from "../../../packages/api-contracts/providers";

export const providerNames: Record<ProviderId, string> = {
  openai: "OpenAI",
  deepseek: "DeepSeek",
  gemini: "Gemini",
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
  const [keys, setKeys] = useState<Partial<Record<ProviderId, string>>>({});
  const [clearKeys, setClearKeys] = useState<ProviderId[]>([]);
  const [busy, setBusy] = useState(false);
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

  function change(next: Partial<ProviderSettings>) {
    setDraft((old) => ({ ...old, ...next }));
    setMessage("");
    setError("");
  }
  async function save() {
    setBusy(true);
    setError("");
    setMessage("");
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
  function keyField(id: ProviderId) {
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
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <fieldset className="provider-picker" disabled={busy}>
          <legend className="sr-only">对话服务</legend>
          {(["openai", "deepseek", "gemini"] as const).map((id) => (
            <label key={id}>
              <input
                type="radio"
                name="provider"
                checked={selected === id}
                onChange={() =>
                  change({
                    selectedProvider: id,
                    ...(id === "gemini"
                      ? {
                          transcription: {
                            ...draft.transcription,
                            provider: "gemini",
                            model: "gemini-3.5-transcribe",
                            enabled: true,
                          },
                        }
                      : {}),
                  })
                }
              />
              <span>{providerNames[id]}</span>
            </label>
          ))}
        </fieldset>
        {keyField(selected)}
        <div className="api-field">
          <label htmlFor="provider-model">对话模型</label>
          <input
            id="provider-model"
            value={draft.models[selected]}
            required
            maxLength={120}
            disabled={busy}
            spellCheck={false}
            onChange={(e) =>
              change({
                models: { ...draft.models, [selected]: e.target.value },
              })
            }
          />
        </div>
        <details className="transcription-settings">
          <summary>
            录音转写 · {providerNames[draft.transcription.provider]}
          </summary>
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
          {selected !== draft.transcription.provider &&
            keyField(draft.transcription.provider)}
          <div className="api-field">
            <label htmlFor="transcription-model">转写模型</label>
            <input
              id="transcription-model"
              value={draft.transcription.model}
              required
              disabled={busy}
              maxLength={120}
              spellCheck={false}
              onChange={(e) =>
                change({
                  transcription: {
                    ...draft.transcription,
                    model: e.target.value,
                  },
                })
              }
            />
          </div>
          <p className="settings-note">复用所选服务的密钥，保留考生原话。</p>
        </details>
        {selected === "gemini" && (
          <details className="transcription-settings" open>
            <summary>考官声音与实时搭档 · Gemini</summary>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.voice.enabled}
                onChange={(e) =>
                  change({
                    voice: { ...draft.voice, enabled: e.target.checked },
                  })
                }
              />
              自然语音
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draft.voice.live}
                onChange={(e) =>
                  change({ voice: { ...draft.voice, live: e.target.checked } })
                }
              />
              Part 3 实时讨论
            </label>
            {(
              [
                ["model", "朗读模型"],
                ["liveModel", "实时模型"],
                ["examiner", "考官音色"],
                ["partner", "搭档音色"],
              ] as const
            ).map(([field, label]) => (
              <div className="api-field" key={field}>
                <label htmlFor={`voice-${field}`}>{label}</label>
                <input
                  id={`voice-${field}`}
                  value={draft.voice[field]}
                  disabled={busy}
                  maxLength={120}
                  onChange={(e) =>
                    change({
                      voice: { ...draft.voice, [field]: e.target.value },
                    })
                  }
                />
              </div>
            ))}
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
                })
              }
            >
              使用 Gemini 全流程
            </button>
          </details>
        )}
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
        <p className="settings-note storage-note">
          {saved.storage === "dpapi"
            ? "密钥由本机 Windows 加密保存。"
            : "密钥仅保留在服务内存，重启后需重新填写。"}
          保存不会调用模型；测试连接会发送一条虚构短句，可能产生少量费用。
        </p>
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
          <button type="submit" className="primary" disabled={busy || !dirty}>
            {busy ? "处理中…" : "保存设置"}
          </button>
          <button
            type="button"
            className="outline-button"
            disabled={busy || dirty || !saved.hasKey[selected]}
            onClick={() => void test()}
          >
            测试连接
          </button>
          {dirty && <span>保存后可测试</span>}
        </div>
      </form>
    </dialog>
  );
}
