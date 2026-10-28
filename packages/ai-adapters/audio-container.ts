import { spawn } from "node:child_process";
import ffmpeg from "@ffmpeg-installer/ffmpeg";
import { ProviderError } from "./providers.ts";

/** Safari's MediaRecorder returns MP4; convert bytes instead of changing the MIME label. */
export function audioToWav(audio: Uint8Array): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const process = spawn(
      ffmpeg.path,
      [
        "-v",
        "error",
        "-i",
        "pipe:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "pcm_s16le",
        "-f",
        "wav",
        "pipe:1",
      ],
      { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
    );
    const chunks: Buffer[] = [];
    let size = 0,
      failed = false;
    const fail = () => {
      if (failed) return;
      failed = true;
      process.kill();
      reject(new ProviderError("AUDIO_DECODE_FAILED"));
    };
    const timer = setTimeout(fail, 20000);
    process.on("error", fail);
    process.stdin.on("error", fail);
    process.stderr.resume();
    process.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 14_000_000) fail();
      else chunks.push(chunk);
    });
    process.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0 || !size) fail();
      else if (!failed) resolve(Buffer.concat(chunks));
    });
    process.stdin.end(audio);
  });
}
export const mp4ToWav = audioToWav;
