import { boundedFetch, ProviderError, type Fetcher } from "./providers.ts";
import { mp4ToWav } from "./audio-container.ts";

const endpoint =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
type Block = {
  type?: string;
  text?: string;
  data?: string;
  mime_type?: string;
};
function outputs(result: Record<string, unknown>): Block[] {
  if (result.status !== "completed")
    throw new ProviderError("PROVIDER_INCOMPLETE");
  const steps = result.steps as { type?: string; content?: Block[] }[];
  if (!Array.isArray(steps)) throw new ProviderError("PROVIDER_INVALID_OUTPUT");
  return steps
    .filter((s) => s.type === "model_output")
    .flatMap((s) => s.content ?? []);
}
async function interaction(
  key: string,
  body: object,
  fetcher?: Fetcher,
  limit = 256_000,
) {
  return boundedFetch(
    endpoint,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ ...body, store: false }),
    },
    fetcher ?? fetch,
    90_000,
    limit,
  );
}
export async function transcribeGemini(
  key: string,
  model: string,
  audio: Uint8Array,
  mime: string,
  fetcher?: Fetcher,
) {
  // Base64 and JSON must fit the provider's 20 MB inline request limit.
  if (!audio.length || audio.length > 14_000_000)
    throw new ProviderError("TRANSCRIPTION_SIZE_LIMIT");
  let type = mime.split(";")[0];
  if (type === "audio/mp4") {
    audio = await mp4ToWav(audio);
    type = "audio/wav";
  }
  if (
    ![
      "audio/webm",
      "audio/ogg",
      "audio/wav",
      "audio/m4a",
      "audio/mp4",
    ].includes(type)
  )
    throw new ProviderError("TRANSCRIPTION_FORMAT_UNSUPPORTED");
  const result = await interaction(
    key,
    {
      model,
      input: [
        {
          type: "audio",
          data: Buffer.from(audio).toString("base64"),
          mime_type: type,
        },
      ],
      generation_config: {
        transcription_config: {
          mode: { type: "verbatim" },
          language_codes: ["en-GB"],
        },
      },
    },
    fetcher,
  );
  const text = outputs(result)
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("")
    .trim();
  if (!text || text.length > 12_000)
    throw new ProviderError("TRANSCRIPT_EMPTY_OR_TOO_LARGE");
  return text;
}
export async function synthesizeGemini(
  key: string,
  model: string,
  voice: string,
  text: string,
  fetcher?: Fetcher,
) {
  if (!text.trim() || text.length > 6000)
    throw new ProviderError("SPEECH_TEXT_INVALID");
  const result = await interaction(
    key,
    {
      model,
      input: [
        {
          type: "user_input",
          content: [
            {
              type: "text",
              text,
              annotations: [
                {
                  type: "speech_metadata",
                  style:
                    "Natural British English. Calm, clear, conversational delivery with natural pauses. Read exactly the provided words.",
                },
              ],
            },
          ],
        },
      ],
      response_format: { type: "audio", mime_type: "audio/wav" },
      generation_config: { speech_config: [{ voice }] },
    },
    fetcher,
    24_000_000,
  );
  const block = outputs(result)
    .filter((b) => b.type === "audio")
    .at(-1);
  if (!block?.data || !/^[A-Za-z0-9+/]*={0,2}$/.test(block.data))
    throw new ProviderError("SPEECH_AUDIO_INVALID");
  const audio = Buffer.from(block.data, "base64");
  if (
    audio.length <= 44 ||
    audio.subarray(0, 4).toString() !== "RIFF" ||
    audio.subarray(8, 12).toString() !== "WAVE" ||
    audio.readUInt32LE(4) + 8 !== audio.length
  )
    throw new ProviderError("SPEECH_AUDIO_INVALID");
  let rate = 0,
    align = 0,
    dataBytes = 0;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const size = audio.readUInt32LE(offset + 4),
      start = offset + 8;
    if (start + size > audio.length)
      throw new ProviderError("SPEECH_AUDIO_INVALID");
    const chunk = audio.toString("ascii", offset, offset + 4);
    if (chunk === "fmt " && size >= 16) {
      const format = audio.readUInt16LE(start),
        channels = audio.readUInt16LE(start + 2);
      rate = audio.readUInt32LE(start + 4);
      align = audio.readUInt16LE(start + 12);
      const bits = audio.readUInt16LE(start + 14);
      if (
        ![1, 3].includes(format) ||
        !channels ||
        channels > 2 ||
        ![8, 16, 24, 32].includes(bits) ||
        align !== (channels * bits) / 8 ||
        rate < 8000 ||
        rate > 192000 ||
        audio.readUInt32LE(start + 8) !== rate * align
      )
        throw new ProviderError("SPEECH_AUDIO_INVALID");
    }
    if (chunk === "data") dataBytes += size;
    offset = start + size + (size % 2);
  }
  if (
    !rate ||
    !align ||
    !dataBytes ||
    dataBytes % align ||
    dataBytes / (rate * align) > 600
  )
    throw new ProviderError("SPEECH_AUDIO_INVALID");
  return audio;
}

export function pcmWav(pcm: Buffer, sampleRate: number): Buffer {
  if (
    !pcm.length ||
    pcm.length % 2 ||
    ![16000, 24000, 48000].includes(sampleRate)
  )
    throw new ProviderError("AUDIO_PCM_INVALID");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
