import {
  DEFAULT_VOICE,
  DEFAULT_REALTIME,
  GEMINI_THINKING_LEVELS,
  geminiThinkingLevels,
} from "../../packages/api-contracts/providers.ts";
import {
  listQwenModels,
  qwenRealtimeUrl,
  testQwenRealtime,
} from "../../packages/ai-adapters/qwen-realtime.ts";
import {
  listProviderModels,
  ProviderError,
  testProvider,
  type Fetcher,
} from "../../packages/ai-adapters/providers.ts";
import type {
  CredentialProvider,
  RealtimeSettings,
} from "../../packages/api-contracts/providers.ts";
import {
  readFileSync,
  writeFileSync,
  mkdirSync,
  existsSync,
  renameSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { z } from "zod";
import type {
  ProviderId,
  ProviderSettings,
  ProviderSettingsUpdate,
  LockedProvider,
} from "../../packages/api-contracts/providers.ts";

const ids = ["openai", "deepseek", "gemini"] as const;
const credentialIds = [...ids, "qwen"] as const;
const model = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9._-]+$/);
const updateSchema = z
  .object({
    selectedProvider: z.enum(ids).optional(),
    enabled: z.boolean().optional(),
    adultOrSyntheticOnly: z.boolean().optional(),
    models: z
      .object({
        openai: model.optional(),
        deepseek: model.optional(),
        gemini: model.optional(),
      })
      .strict()
      .optional(),
    geminiThinkingLevels: z
      .record(model, z.enum(GEMINI_THINKING_LEVELS))
      .refine((levels) =>
        Object.entries(levels).every(([id, level]) =>
          geminiThinkingLevels(id).includes(level),
        ),
      )
      .optional(),
    keys: z
      .object({
        openai: z.string().max(4096).optional(),
        deepseek: z.string().max(4096).optional(),
        gemini: z.string().max(4096).optional(),
        qwen: z.string().max(4096).optional(),
      })
      .strict()
      .optional(),
    clearKeys: z.array(z.enum(credentialIds)).max(4).optional(),
    realtime: z
      .object({
        provider: z.enum(["gemini", "qwen"]).optional(),
        endpoint: z
          .string()
          .trim()
          .max(500)
          .refine((value) => {
            try {
              qwenRealtimeUrl(value, DEFAULT_REALTIME.model);
              return true;
            } catch {
              return false;
            }
          })
          .optional(),
        model: model.optional(),
        voice: model.optional(),
      })
      .strict()
      .optional(),
    transcription: z
      .object({
        enabled: z.boolean().optional(),
        model: model.optional(),
        provider: z.enum(["gemini", "openai"]).optional(),
      })
      .strict()
      .optional(),
    voice: z
      .object({
        enabled: z.boolean().optional(),
        model: model.optional(),
        examiner: model.optional(),
        partner: model.optional(),
        live: z.boolean().optional(),
        liveModel: model.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
type Saved = {
  selectedProvider: ProviderId;
  enabled: boolean;
  adultOrSyntheticOnly: boolean;
  models: Record<ProviderId, string>;
  geminiThinkingLevels: NonNullable<ProviderSettings["geminiThinkingLevels"]>;
  transcription: {
    enabled: boolean;
    model: string;
    provider: "openai" | "gemini";
  };
  voice: typeof DEFAULT_VOICE;
  realtime: RealtimeSettings;
  configVersion: number;
};
export class ProviderSettingsStore {
  private settings: Saved = {
    selectedProvider: "gemini",
    enabled: false,
    adultOrSyntheticOnly: false,
    models: {
      openai: "gpt-6-luna",
      deepseek: "deepseek-flash",
      gemini: "gemini-3.8-flash",
    },
    geminiThinkingLevels: {},
    transcription: {
      enabled: true,
      model: "gemini-3.5-transcribe",
      provider: "gemini",
    },
    voice: { ...DEFAULT_VOICE },
    realtime: { ...DEFAULT_REALTIME },
    configVersion: 1,
  };
  private keys: Partial<Record<CredentialProvider, string>> = {};
  readonly storage: "dpapi" | "memory";
  private generation = 1;
  constructor(
    private directory = ".local",
    private env: NodeJS.ProcessEnv = process.env,
    private persistent = true,
  ) {
    this.storage =
      process.platform === "win32" && persistent ? "dpapi" : "memory";
    if (!persistent) return;
    mkdirSync(directory, { recursive: true });
    const configPath = `${directory}/provider-settings.json`;
    if (existsSync(configPath)) {
      const parsed = JSON.parse(readFileSync(configPath, "utf8"));
      const clean = updateSchema.parse(parsed.settings);
      const { keys: _keys, clearKeys: _clearKeys, ...safe } = clean;
      this.settings = {
        ...this.settings,
        ...safe,
        models: { ...this.settings.models, ...clean.models },
        transcription: {
          ...this.settings.transcription,
          ...clean.transcription,
          provider: clean.transcription?.provider ?? "openai",
        },
        voice: { ...DEFAULT_VOICE, ...clean.voice },
        realtime: { ...DEFAULT_REALTIME, ...clean.realtime },
        configVersion: Number.isInteger(parsed.configVersion)
          ? parsed.configVersion
          : 1,
      };
    }
    if (
      this.storage === "dpapi" &&
      existsSync(`${directory}/provider-keys.dpapi`)
    ) {
      try {
        this.keys = z
          .object({
            openai: z.string().max(4096).optional(),
            deepseek: z.string().max(4096).optional(),
            gemini: z.string().max(4096).optional(),
            qwen: z.string().max(4096).optional(),
          })
          .strict()
          .parse(
            JSON.parse(
              this.dpapi(
                "unprotect",
                readFileSync(`${directory}/provider-keys.dpapi`, "utf8"),
              ),
            ),
          );
      } catch {
        throw new ProviderError("KEYSTORE_UNLOCK_FAILED");
      }
    }
  }
  private dpapi(operation: "protect" | "unprotect", input: string) {
    const script =
      operation === "protect"
        ? "$s=[Console]::In.ReadToEnd(); $b=[Text.Encoding]::UTF8.GetBytes($s); [Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))"
        : "$s=[Console]::In.ReadToEnd(); $b=[Convert]::FromBase64String($s); [Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser)))";
    const result = spawnSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Add-Type -AssemblyName System.Security; " + script,
      ],
      {
        input,
        encoding: "utf8",
        windowsHide: true,
        timeout: 10_000,
        maxBuffer: 100_000,
      },
    );
    if (result.status !== 0 || result.error)
      throw new ProviderError("KEYSTORE_WRITE_FAILED");
    return result.stdout;
  }
  private envKey(id: CredentialProvider) {
    return (
      this.env[
        id === "qwen"
          ? "DASHSCOPE_API_KEY"
          : id === "gemini"
            ? "GEMINI_API_KEY"
            : id === "deepseek"
              ? "DEEPSEEK_API_KEY"
              : "OPENAI_API_KEY"
      ]?.trim() || ""
    );
  }
  private key(id: CredentialProvider) {
    return this.envKey(id) || this.keys[id] || "";
  }
  view(): ProviderSettings {
    return {
      ...structuredClone(this.settings),
      hasKey: Object.fromEntries(
        credentialIds.map((id) => [id, !!this.key(id)]),
      ) as ProviderSettings["hasKey"],
      keySource: Object.fromEntries(
        credentialIds.map((id) => [
          id,
          this.envKey(id) ? "env" : this.keys[id] ? this.storage : "none",
        ]),
      ) as ProviderSettings["keySource"],
      storage: this.storage,
      transcription: {
        ...this.settings.transcription,
        hasKey: !!this.key(this.settings.transcription.provider),
      },
      geminiPracticeAllowed: true,
    };
  }
  update(input: ProviderSettingsUpdate) {
    let patch: ProviderSettingsUpdate;
    try {
      patch = updateSchema.parse(input);
    } catch {
      throw new ProviderError("INVALID_PROVIDER_SETTINGS");
    }
    if (patch.clearKeys?.some((id) => !!this.envKey(id)))
      throw new ProviderError("ENV_KEY_CANNOT_BE_CLEARED");
    const nextKeys = { ...this.keys };
    for (const id of patch.clearKeys ?? []) delete nextKeys[id];
    for (const id of credentialIds) {
      const value = patch.keys?.[id]?.trim();
      if (value) {
        if (/[\r\n]/.test(value)) throw new ProviderError("INVALID_API_KEY");
        nextKeys[id] = value;
      }
    }
    const { keys: _keys, clearKeys: _clear, ...plain } = patch;
    const next: Saved = {
      ...this.settings,
      ...plain,
      models: { ...this.settings.models, ...patch.models },
      transcription: { ...this.settings.transcription, ...patch.transcription },
      voice: { ...this.settings.voice, ...patch.voice },
      realtime: { ...this.settings.realtime, ...patch.realtime },
      configVersion: this.settings.configVersion + 1,
    };
    if (this.persistent) {
      if (this.storage === "dpapi") {
        const encrypted = this.dpapi("protect", JSON.stringify(nextKeys));
        writeFileSync(`${this.directory}/provider-keys.dpapi.tmp`, encrypted);
        renameSync(
          `${this.directory}/provider-keys.dpapi.tmp`,
          `${this.directory}/provider-keys.dpapi`,
        );
      }
      const { configVersion, ...settings } = next;
      writeFileSync(
        `${this.directory}/provider-settings.json.tmp`,
        JSON.stringify({ settings, configVersion }),
      );
      renameSync(
        `${this.directory}/provider-settings.json.tmp`,
        `${this.directory}/provider-settings.json`,
      );
    }
    this.keys = nextKeys;
    this.settings = next;
    this.generation++;
    return this.view();
  }
  lock(synthetic: boolean): LockedProvider {
    this.assertEnabled();
    const id = this.settings.selectedProvider;
    if (!this.key(id)) throw new ProviderError("PROVIDER_KEY_REQUIRED");
    if (
      !synthetic &&
      (!this.settings.transcription.enabled ||
        !this.key(this.settings.transcription.provider))
    )
      throw new ProviderError("TRANSCRIPTION_REQUIRED");
    if (id === "gemini" && this.settings.voice.enabled && !this.key("gemini"))
      throw new ProviderError("PROVIDER_KEY_REQUIRED");
    const qwen =
      this.settings.realtime.provider === "qwen" && this.settings.voice.live;
    if (qwen && !this.key("qwen")) throw new ProviderError("QWEN_KEY_REQUIRED");
    return {
      mode: "api",
      ...this.textModel(id),
      transcriptionModel: this.settings.transcription.model,
      transcriptionProvider: this.settings.transcription.provider,
      voice:
        id === "gemini"
          ? { ...this.settings.voice, live: !qwen && this.settings.voice.live }
          : undefined,
      ...(qwen ? { realtime: { ...this.settings.realtime } } : {}),
      configVersion: this.settings.configVersion,
      dataScope: synthetic ? "synthetic" : "adult",
    };
  }
  private assertEnabled() {
    if (!this.settings.enabled || !this.settings.adultOrSyntheticOnly)
      throw new ProviderError("PROVIDER_DISABLED");
  }
  private textModel<Id extends ProviderId>(id: Id) {
    const model = this.settings.models[id];
    const thinkingLevel =
      id === "gemini" &&
      Object.hasOwn(this.settings.geminiThinkingLevels, model)
        ? this.settings.geminiThinkingLevels[model]
        : undefined;
    return { id, model, ...(thinkingLevel && { thinkingLevel }) };
  }
  config(locked: LockedProvider) {
    this.assertEnabled();
    const key = this.key(locked.id);
    if (!key) throw new ProviderError("PROVIDER_KEY_REQUIRED");
    return {
      id: locked.id,
      model: locked.model,
      ...(locked.thinkingLevel && { thinkingLevel: locked.thinkingLevel }),
      key,
    };
  }
  geminiImageConfig() {
    this.assertEnabled();
    const key = this.key("gemini");
    if (!key) throw new ProviderError("PART3_GEMINI_KEY_REQUIRED");
    return { ...this.textModel("gemini"), key };
  }
  transcriptionKey(locked: LockedProvider) {
    this.config(locked);
    const provider = locked.transcriptionProvider ?? "openai";
    if (!this.settings.transcription.enabled || !this.key(provider))
      throw new ProviderError("TRANSCRIPTION_REQUIRED");
    return this.key(provider);
  }
  voiceConfig(locked: LockedProvider) {
    this.config(locked);
    if (
      !locked.voice?.enabled ||
      !this.settings.voice.enabled ||
      !this.key("gemini")
    )
      throw new ProviderError("VOICE_NOT_CONFIGURED");
    return { ...locked.voice, key: this.key("gemini") };
  }
  liveConfig(locked: LockedProvider) {
    this.config(locked);
    if (locked.realtime?.provider === "qwen") {
      if (
        !this.key("qwen") ||
        !this.settings.voice.live ||
        this.settings.realtime.provider !== "qwen"
      )
        throw new ProviderError("QWEN_KEY_REQUIRED");
      return { ...locked.realtime, key: this.key("qwen") };
    }
    const voice = this.voiceConfig(locked);
    return {
      provider: "gemini" as const,
      model: voice.liveModel,
      voice: voice.partner,
      endpoint: "",
      key: voice.key,
    };
  }
  async testRealtime() {
    // This explicit test sends only a synthetic greeting, independent of practice consent.
    if (!this.key("qwen")) throw new ProviderError("QWEN_KEY_REQUIRED");
    const stamp = this.stamp();
    const result = await testQwenRealtime(
      this.key("qwen"),
      this.settings.realtime,
    );
    this.assertStamp(stamp);
    return result;
  }
  speechProfile() {
    return {
      model: this.settings.voice.model,
      voice: this.settings.voice.examiner,
      style: "speech-v1" as const,
    };
  }
  speechKey() {
    this.assertEnabled();
    if (!this.settings.voice.enabled || !this.key("gemini"))
      throw new ProviderError("VOICE_NOT_CONFIGURED");
    return this.key("gemini");
  }
  stamp() {
    return this.generation;
  }
  assertStamp(stamp: number) {
    if (stamp !== this.generation)
      throw new ProviderError("PROVIDER_CONFIGURATION_CHANGED");
  }
  async test(id: ProviderId, fetcher?: Fetcher) {
    if (!ids.includes(id)) throw new ProviderError("INVALID_PROVIDER");
    const key = this.key(id);
    if (!key) throw new ProviderError("PROVIDER_KEY_REQUIRED");
    return testProvider({ ...this.textModel(id), key }, fetcher);
  }
  async listModels(
    id: CredentialProvider,
    endpoint?: string,
    fetcher?: Fetcher,
  ) {
    if (!credentialIds.includes(id))
      throw new ProviderError("INVALID_PROVIDER");
    const key = this.key(id);
    if (!key)
      throw new ProviderError(
        id === "qwen" ? "QWEN_KEY_REQUIRED" : "PROVIDER_KEY_REQUIRED",
      );
    if (id === "qwen")
      return listQwenModels(
        key,
        endpoint?.trim() || this.settings.realtime.endpoint,
        fetcher,
      );
    return listProviderModels({ id, key }, fetcher);
  }
}
