/* Resample the actual hardware rate to 16 kHz; send 100 ms frames, not containers. */
class PetPCM extends AudioWorkletProcessor {
  constructor() {
    super();
    this.acc = 0;
    this.sum = 0;
    this.count = 0;
    this.frame = new Int16Array(1600);
    this.index = 0;
  }
  process(inputs, outputs) {
    const input = inputs[0]?.[0];
    if (input)
      for (const sample of input) {
        this.sum += sample;
        this.count++;
        this.acc += 16000;
        if (this.acc >= sampleRate) {
          this.acc -= sampleRate;
          this.frame[this.index++] = Math.round(
            Math.max(-1, Math.min(1, this.sum / this.count)) * 32767,
          );
          this.sum = 0;
          this.count = 0;
          if (this.index === 1600) {
            this.port.postMessage(this.frame.buffer, [this.frame.buffer]);
            this.frame = new Int16Array(1600);
            this.index = 0;
          }
        }
      }
    // No local microphone monitoring (which would cause feedback).
    for (const channel of outputs[0] ?? []) channel.fill(0);
    return true;
  }
}
registerProcessor("pet-pcm", PetPCM);
