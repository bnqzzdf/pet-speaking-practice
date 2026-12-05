import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import type {
  ProviderModelOption,
  RealtimeSettings,
} from "../api-contracts/providers.ts";
import {
  boundedFetch,
  ProviderError,
  SAFE_MODEL_ID,
  type Fetcher,
} from "./providers.ts";
import { pcmWav } from "./gemini-audio.ts";

/** Accept the user's HTTP base URL, but never send a key to an arbitrary host. */
export function qwenRealtimeUrl(endpoint: string, model: string) {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ProviderError("INVALID_QWEN_ENDPOINT");
  }
  if (
    !["https:", "wss:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    !/^[a-z0-9][a-z0-9-]*\.(cn-beijing|ap-southeast-1)\.maas\.aliyuncs\.com$/.test(
      url.hostname,
    ) ||
    !["/", "/compatible-mode/v1", "/api-ws/v1/realtime"].includes(
      url.pathname.replace(/\/$/, "") || "/",
    ) ||
    !/^[a-zA-Z0-9._-]{1,120}$/.test(model)
  )
    throw new ProviderError("INVALID_QWEN_ENDPOINT");
  url.protocol = "wss:";
  url.pathname = "/api-ws/v1/realtime";
  url.searchParams.set("model", model);
  return url.toString();
}

/** Derive the allowlisted HTTPS /models discovery URL from a Bailian endpoint. */
export function qwenModelsUrl(endpoint: string) {
  const url = new URL(qwenRealtimeUrl(endpoint, "model"));
  url.protocol = "https:";
  url.pathname = "/compatible-mode/v1/models";
  url.search = "";
  return url.toString();
}

export function connectQwen(key: string, config: RealtimeSettings) {
  return new WebSocket(qwenRealtimeUrl(config.endpoint, config.model), {
    headers: { Authorization: `Bearer ${key}` },
    maxPayload: 2_000_000,
    handshakeTimeout: 15_000,
    followRedirects: false,
  });
}

export function qwenSetup(voice: string, instructions: string) {
  return {
    type: "session.update",
    event_id: randomUUID(),
    session: {
      modalities: ["text", "audio"],
      instructions,
      // The browser's existing 1.6s speech gate controls turns and interruption.
      turn_detection: null,
      input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
      audio: {
        input: {
          format: {
            type: "pcm",
            sample_rate: 16000,
            sample_format: "s16le",
            channels: 1,
            packing: "interleaved",
            channel_layout: "mono",
          },
        },
        output: { voice, format: { type: "pcm", sample_rate: 24000 } },
      },
    },
  };
}

/** Normalize Qwen events to the gateway's audio/transcript packet shape. */
export class QwenRealtimeProtocol {
  private generation = 0;
  private speaking = false;
  private commits: { turnId: string; generation: number }[] = [];
  private items = new Map<string, string>();
  private requested: number | undefined;
  private response:
    { id: string; generation: number; cancelled: boolean } | undefined;
  private wantResponse = false;
  private cancelEvents = new Set<string>();
  private configured = false;
  constructor(private send: (packet: object) => void) {}
  private emit(type: string, data: object = {}) {
    const event_id = randomUUID();
    this.send({ type, event_id, ...data });
    return event_id;
  }
  private cancel() {
    if (this.response && !this.response.cancelled) {
      this.response.cancelled = true;
      this.cancelEvents.add(this.emit("response.cancel"));
    }
  }
  start() {
    this.generation++;
    this.speaking = true;
    this.wantResponse = false;
    this.cancel();
    this.emit("input_audio_buffer.clear");
  }
  audio(data: string) {
    this.emit("input_audio_buffer.append", { audio: data });
  }
  end(turnId: string, bytes: number) {
    this.speaking = false;
    if (bytes < 3200) return;
    this.commits.push({ turnId, generation: this.generation });
    this.emit("input_audio_buffer.commit");
  }
  invite(
    text = "Please start our discussion with one short suggestion and invite my opinion.",
  ) {
    this.emit("conversation.item.create", {
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text }],
      },
    });
    this.wantResponse = true;
    this.flush();
  }
  private flush() {
    if (
      this.wantResponse &&
      !this.speaking &&
      this.requested === undefined &&
      !this.response
    ) {
      this.wantResponse = false;
      this.requested = this.generation;
      this.emit("response.create");
    }
  }
  receive(packet: any): any {
    if (packet.type === "error") {
      const e = packet.error;
      // A response can finish between the cancellation request and its receipt.
      if (
        this.cancelEvents.delete(e?.event_id) &&
        /cancel.*not.*active|no.*active.*response|response_cancel_not_active/i.test(
          String(e?.code) + " " + String(e?.message),
        )
      )
        return;
      throw new ProviderError("QWEN_PROVIDER_ERROR");
    }
    if (packet.type === "session.updated") {
      if (this.configured) return;
      this.configured = true;
      return { setupComplete: true };
    }
    if (packet.type === "input_audio_buffer.committed") {
      const turn = this.commits.shift();
      if (!turn || typeof packet.item_id !== "string")
        throw new ProviderError("QWEN_PROTOCOL_ERROR");
      this.items.set(packet.item_id, turn.turnId);
      if (turn.generation === this.generation && !this.speaking) {
        this.wantResponse = true;
        this.flush();
      }
      return;
    }
    if (
      packet.type === "conversation.item.input_audio_transcription.completed"
    ) {
      const turnId = this.items.get(packet.item_id);
      this.items.delete(packet.item_id);
      if (turnId && typeof packet.transcript === "string")
        return {
          serverContent: {
            inputTranscription: {
              turnId,
              text: packet.transcript,
              replace: true,
            },
          },
        };
      return;
    }
    if (packet.type === "conversation.item.input_audio_transcription.failed") {
      this.items.delete(packet.item_id);
      // The saved recording still goes through the independent verbatim ASR job.
      return;
    }
    if (packet.type === "response.created") {
      if (
        typeof packet.response?.id !== "string" ||
        this.requested === undefined ||
        this.response
      )
        throw new ProviderError("QWEN_PROTOCOL_ERROR");
      this.response = {
        id: packet.response.id,
        generation: this.requested,
        cancelled: false,
      };
      this.requested = undefined;
      if (this.response.generation !== this.generation || this.speaking)
        this.cancel();
      return;
    }
    const id = packet.response_id ?? packet.response?.id;
    const response = this.response;
    if (!response || id !== response.id) return;
    const stale =
      response.cancelled ||
      response.generation !== this.generation ||
      this.speaking;
    if (packet.type === "response.done") {
      this.response = undefined;
      const status = packet.response?.status;
      if (!stale && status !== "completed")
        throw new ProviderError("QWEN_RESPONSE_INCOMPLETE");
      this.flush();
      return stale ? undefined : { serverContent: { turnComplete: true } };
    }
    if (stale) return;
    if (
      packet.type === "response.audio.delta" &&
      typeof packet.delta === "string"
    )
      return {
        serverContent: {
          modelTurn: {
            parts: [
              {
                inlineData: {
                  data: packet.delta,
                  mimeType: "audio/pcm;rate=24000",
                },
              },
            ],
          },
        },
      };
    if (
      packet.type === "response.audio_transcript.delta" &&
      typeof packet.delta === "string"
    )
      return { serverContent: { outputTranscription: { text: packet.delta } } };
    if (
      packet.type === "response.audio_transcript.done" &&
      typeof packet.transcript === "string"
    )
      return {
        serverContent: {
          outputTranscription: { text: packet.transcript, replace: true },
        },
      };
  }
}

/** Explicit user-triggered smoke test; no microphone, saved conversations or keys in output. */
export async function testQwenRealtime(
  key: string,
  config: RealtimeSettings,
  connect = connectQwen,
  timeout = 30_000,
) {
  const socket = connect(key, config);
  return new Promise<{
    ok: true;
    provider: "qwen";
    model: string;
    audio: string;
    mime: string;
  }>((resolve, reject) => {
    let settled = false;
    const chunks: Buffer[] = [];
    let bytes = 0;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.close();
      if (error) reject(error);
      else
        resolve({
          ok: true,
          provider: "qwen",
          model: config.model,
          audio: pcmWav(Buffer.concat(chunks), 24000).toString("base64"),
          mime: "audio/wav",
        });
    };
    const timer = setTimeout(() => {
      finish(new ProviderError("LIVE_TIMEOUT"));
      socket.terminate();
    }, timeout);
    const protocol = new QwenRealtimeProtocol((p) =>
      socket.send(JSON.stringify(p)),
    );
    socket.on("open", () =>
      socket.send(
        JSON.stringify(
          qwenSetup(
            config.voice,
            "This is a synthetic connection test. When asked to respond, say only: Hello, I am ready to practise English with you.",
          ),
        ),
      ),
    );
    socket.on("unexpected-response", (_req, res) => {
      res.resume();
      finish(
        new ProviderError(
          res.statusCode === 401 || res.statusCode === 403
            ? "PROVIDER_AUTH_FAILED"
            : res.statusCode === 429
              ? "PROVIDER_RATE_LIMIT"
              : "QWEN_CONNECTION_FAILED",
        ),
      );
      socket.terminate();
    });
    socket.on("error", () =>
      finish(new ProviderError("QWEN_CONNECTION_FAILED")),
    );
    socket.on("close", () =>
      finish(new ProviderError("QWEN_CONNECTION_FAILED")),
    );
    socket.on("message", (raw) => {
      try {
        const packet = protocol.receive(JSON.parse(raw.toString()));
        if (packet?.setupComplete)
          protocol.invite(
            "Say only: Hello, I am ready to practise English with you.",
          );
        for (const part of packet?.serverContent?.modelTurn?.parts ?? []) {
          const pcm = Buffer.from(part.inlineData.data, "base64");
          bytes += pcm.length;
          if (pcm.length % 2 || bytes > 24000 * 2 * 15)
            throw new ProviderError("LIVE_AUDIO_FORMAT");
          chunks.push(pcm);
        }
        if (packet?.serverContent?.turnComplete)
          finish(bytes ? undefined : new ProviderError("SPEECH_AUDIO_INVALID"));
      } catch (e) {
        finish(
          e instanceof ProviderError
            ? e
            : new ProviderError("QWEN_PROTOCOL_ERROR"),
        );
      }
    });
  });
}

/** Query available Qwen/Bailian models from the allowlisted compatible-mode endpoint. */
export async function listQwenModels(
  key: string,
  endpoint: string,
  fetcher: Fetcher = fetch,
): Promise<ProviderModelOption[]> {
  const result = await boundedFetch(
    qwenModelsUrl(endpoint),
    { method: "GET", headers: { Authorization: `Bearer ${key}` } },
    fetcher,
    20_000,
    1_000_000,
  );
  if (!Array.isArray(result.data))
    throw new ProviderError("PROVIDER_INVALID_OUTPUT");
  const allSafe: string[] = [];
  const realtime = new Map<string, ProviderModelOption>();
  for (const entry of result.data as Array<{ id?: unknown }>) {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!SAFE_MODEL_ID.test(id)) continue;
    allSafe.push(id);
    if (/realtime|omni/i.test(id) && !realtime.has(id))
      realtime.set(id, { id, capabilities: ["realtime"] });
  }
  const options = realtime.size
    ? [...realtime.values()]
    : [...new Set(allSafe)].map((id) => ({
        id,
        capabilities: ["realtime"] as ProviderModelOption["capabilities"],
      }));
  return options.sort((a, b) => a.id.localeCompare(b.id));
}
