import { useEffect, useRef, useState } from "react";
import { AvatarPortrait, ExamAvatar } from "./ExamAvatar";
import { adjustMouth, type MouthPlacement } from "./avatar-pack-format";
import {
  createAvatarTemplate,
  downloadAvatarPack,
  exportAvatarPack,
  importAvatarPack,
} from "./avatar-pack";
import {
  avatarOptions,
  avatarStorageKey,
  defaultAvatarPreferences,
  importAvatarImage,
  type AvatarPreferences,
  type AvatarRole,
} from "./avatar-preferences";

export function AvatarSettingsDialog({
  initial,
  onSaved,
  onClose,
}: {
  initial: AvatarPreferences;
  onSaved: (value: AvatarPreferences) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const packUpload = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(initial);
  const [role, setRole] = useState<AvatarRole>("examiner");
  const [preview, setPreview] = useState(false);
  const [level, setLevel] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const choice = draft[role];
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement as HTMLElement | null;
    element?.showModal();
    return () => {
      element?.close();
      trigger?.focus();
    };
  }, []);
  useEffect(() => {
    if (!preview) {
      setLevel(0);
      return;
    }
    const start = performance.now();
    const timer = setInterval(() => {
      const elapsed = performance.now() - start;
      if (elapsed >= 6000) {
        setPreview(false);
        return;
      }
      // A silent visual sample with deliberate pauses, never used in live dialogue.
      setLevel(
        elapsed % 1800 > 1200
          ? 0
          : 0.12 + 0.55 * Math.abs(Math.sin(elapsed / 190)),
      );
    }, 50);
    return () => clearInterval(timer);
  }, [preview]);

  async function importImage(file: File) {
    setBusy(true);
    setError("");
    setPreview(false);
    try {
      const image = await importAvatarImage(file);
      setDraft((old) => ({
        ...old,
        [role]: { ...old[role], kind: "custom", image },
      }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function importPack(file: File) {
    setBusy(true);
    setError("");
    setPreview(false);
    try {
      const pack = await importAvatarPack(file);
      setDraft((old) => ({
        ...old,
        [role]: { ...old[role], kind: "layered", pack },
      }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function download(template: boolean) {
    setError("");
    try {
      if (template)
        downloadAvatarPack(createAvatarTemplate(), "PET-avatar-template.zip");
      else if (choice.pack)
        downloadAvatarPack(exportAvatarPack(choice.pack), "PET-avatar.zip");
    } catch {
      setError("形象包下载失败，请重试。");
    }
  }

  function moveMouth(
    change: Partial<Pick<MouthPlacement, "x" | "y" | "width">>,
  ) {
    setDraft((old) => {
      const pack = old[role].pack;
      return pack
        ? {
            ...old,
            [role]: {
              ...old[role],
              pack: { ...pack, mouth: adjustMouth(pack, change) },
            },
          }
        : old;
    });
  }

  function save() {
    try {
      localStorage.setItem(avatarStorageKey, JSON.stringify(draft));
      onSaved(draft);
      onClose();
    } catch {
      setError("浏览器存储空间不足或不可用，请移除不用的图片或形象包后重试。");
    }
  }

  return (
    <dialog
      ref={dialog}
      className="settings-dialog avatar-settings"
      aria-labelledby="avatar-settings-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="settings-heading">
        <h2 id="avatar-settings-title">虚拟形象</h2>
        <button
          className="quiet-button"
          aria-label="关闭形象设置"
          disabled={busy}
          onClick={onClose}
        >
          关闭
        </button>
      </div>
      <div className="avatar-role-picker" role="group" aria-label="选择角色">
        {(["examiner", "partner"] as const).map((item) => (
          <button
            key={item}
            className="quiet-button"
            aria-pressed={role === item}
            disabled={busy}
            onClick={() => {
              setRole(item);
              setPreview(false);
            }}
          >
            {item === "examiner" ? "考官" : "搭档"}
          </button>
        ))}
      </div>
      <div className="avatar-settings-body">
        <div className="avatar-preview">
          <ExamAvatar
            key={role + choice.kind}
            role={role}
            choice={choice}
            state={preview ? "speaking" : "idle"}
            level={level}
            motion={draft.motion}
          />
          <button
            className="quiet-button"
            aria-pressed={preview}
            disabled={busy}
            onClick={() => setPreview(!preview)}
          >
            {preview ? "停止预览" : "预览说话动作"}
          </button>
          {choice.kind === "layered" && choice.pack && (
            <details className="avatar-mouth-adjustments" key={role}>
              <summary>调整嘴巴</summary>
              {(
                [
                  {
                    key: "x",
                    label: "水平位置",
                    size: choice.pack.canvas.width,
                    max: 100,
                    min: 0,
                  },
                  {
                    key: "y",
                    label: "垂直位置",
                    size: choice.pack.canvas.height,
                    max: 100,
                    min: 0,
                  },
                  {
                    key: "width",
                    label: "嘴巴大小",
                    size: choice.pack.canvas.width,
                    max: Math.min(
                      50,
                      (((choice.pack.canvas.height * 50) /
                        choice.pack.canvas.width) *
                        choice.pack.mouth.width) /
                        choice.pack.mouth.height,
                    ),
                    min: 2,
                  },
                ] as const
              ).map((control) => (
                <label key={control.key}>
                  <span>
                    {control.label}
                    <output>
                      {Math.round(
                        (choice.pack!.mouth[control.key] / control.size) * 100,
                      )}
                      %
                    </output>
                  </span>
                  <input
                    type="range"
                    aria-label={control.label}
                    min={control.min}
                    max={control.max}
                    step="0.1"
                    disabled={busy}
                    value={
                      (choice.pack!.mouth[control.key] / control.size) * 100
                    }
                    onChange={(event) =>
                      moveMouth({
                        [control.key]:
                          (Number(event.target.value) / 100) * control.size,
                      })
                    }
                  />
                </label>
              ))}
            </details>
          )}
        </div>
        <div className="avatar-options">
          <div
            className="avatar-choice-grid"
            role="group"
            aria-label="内置形象"
          >
            {avatarOptions.map((option) => (
              <button
                key={option.id}
                className="avatar-choice"
                aria-pressed={choice.kind === option.id}
                disabled={busy}
                onClick={() =>
                  setDraft((old) => ({
                    ...old,
                    [role]: { ...old[role], kind: option.id },
                  }))
                }
              >
                <AvatarPortrait kind={option.id} />
                <span>{option.name}</span>
              </button>
            ))}
          </div>
          <div className="avatar-import-actions">
            <button
              className="quiet-button"
              disabled={busy}
              onClick={() => upload.current?.click()}
            >
              {busy ? "正在导入…" : choice.image ? "更换图片" : "导入图片"}
            </button>
            {choice.image && (
              <>
                <button
                  className="quiet-button"
                  aria-pressed={choice.kind === "custom"}
                  disabled={busy}
                  onClick={() =>
                    setDraft((old) => ({
                      ...old,
                      [role]: { ...old[role], kind: "custom" },
                    }))
                  }
                >
                  使用我的图片
                </button>
                <button
                  className="quiet-button"
                  disabled={busy}
                  onClick={() =>
                    setDraft((old) => ({
                      ...old,
                      [role]: {
                        ...(old[role].pack ? { pack: old[role].pack } : {}),
                        kind:
                          old[role].kind === "custom"
                            ? defaultAvatarPreferences()[role].kind
                            : old[role].kind,
                      },
                    }))
                  }
                >
                  移除图片
                </button>
              </>
            )}
          </div>
          <input
            ref={upload}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            aria-label="导入形象图片"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importImage(file);
            }}
          />
          <p className="avatar-import-note">
            PNG、JPG、WebP，最大 5 MB。图片仅保存在此浏览器，说话时显示光圈。
          </p>
          <details
            className="avatar-pack-options"
            key={role}
            open={choice.kind === "layered" ? true : undefined}
          >
            <summary>可动嘴形象包</summary>
            {choice.pack && (
              <p className="avatar-pack-name">{choice.pack.name}</p>
            )}
            <div className="avatar-import-actions">
              <button
                className="quiet-button"
                disabled={busy}
                onClick={() => packUpload.current?.click()}
              >
                {choice.pack ? "更换形象包" : "导入形象包"}
              </button>
              <button
                className="quiet-button"
                disabled={busy}
                onClick={() => download(true)}
              >
                下载模板
              </button>
              {choice.pack && (
                <>
                  <button
                    className="quiet-button"
                    disabled={busy}
                    aria-pressed={choice.kind === "layered"}
                    onClick={() =>
                      setDraft((old) => ({
                        ...old,
                        [role]: { ...old[role], kind: "layered" },
                      }))
                    }
                  >
                    使用形象包
                  </button>
                  <button
                    className="quiet-button"
                    disabled={busy}
                    onClick={() => download(false)}
                  >
                    导出形象包
                  </button>
                  <button
                    className="quiet-button"
                    disabled={busy}
                    onClick={() =>
                      setDraft((old) => {
                        const { pack: _pack, ...rest } = old[role];
                        return {
                          ...old,
                          [role]: {
                            ...rest,
                            kind:
                              rest.kind === "layered"
                                ? defaultAvatarPreferences()[role].kind
                                : rest.kind,
                          },
                        };
                      })
                    }
                  >
                    移除形象包
                  </button>
                </>
              )}
            </div>
            <p className="avatar-import-note">
              ZIP，最大 10
              MB。底图不画嘴巴，四张嘴型使用相同尺寸的透明画布。模板可直接导入试用。
            </p>
          </details>
          <input
            ref={packUpload}
            type="file"
            accept=".zip,application/zip"
            aria-label="导入可动嘴形象包"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (file) void importPack(file);
            }}
          />
        </div>
      </div>
      <label className="check-row avatar-motion-option">
        <input
          type="checkbox"
          checked={!draft.motion}
          disabled={busy}
          onChange={(event) => {
            setDraft({ ...draft, motion: !event.target.checked });
          }}
        />
        静态形象（关闭口型与眨眼）
      </label>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      <div className="avatar-settings-footer">
        <button
          className="quiet-button"
          disabled={busy}
          onClick={() => {
            setDraft(defaultAvatarPreferences());
            setPreview(false);
            setError("");
          }}
        >
          恢复默认
        </button>
        <button className="primary" disabled={busy} onClick={save}>
          保存形象
        </button>
      </div>
    </dialog>
  );
}
