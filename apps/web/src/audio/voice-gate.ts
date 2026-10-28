/** Hysteresis plus a pre-roll: silence is not an answer until speech was detected. */
export class VoiceGate {
  speaking = false;
  private loudMs = 0;
  private quietMs = 0;
  private noise = 0.003;
  constructor(readonly silenceMs = 1800) {}
  feed(rms: number, durationMs: number): "start" | "end" | undefined {
    const threshold = Math.max(0.012, this.noise * 3);
    if (rms > threshold) {
      this.loudMs += durationMs;
      this.quietMs = 0;
      if (!this.speaking && this.loudMs >= 180) {
        this.speaking = true;
        return "start";
      }
    } else {
      if (!this.speaking)
        this.noise = this.noise * 0.98 + Math.min(rms, 0.015) * 0.02;
      this.loudMs = 0;
      this.quietMs += durationMs;
      if (this.speaking && this.quietMs >= this.silenceMs) {
        this.speaking = false;
        this.quietMs = 0;
        return "end";
      }
    }
  }
}
