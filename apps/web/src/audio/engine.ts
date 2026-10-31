export type PlaybackReceipt = {
  messageId: string;
  status: "started" | "completed" | "interrupted";
  playedMs: number;
};
export class AudioEngine {
  context?: AudioContext;
  private analyser?: AnalyserNode;
  private mic?: MediaStream;
  private captureNode?: AudioWorkletNode;
  private captureSource?: MediaStreamAudioSourceNode;
  private moduleReady?: Promise<void>;
  private sources = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private generation = 0;
  private captureGeneration = 0;
  private micGeneration = 0;
  private receipts = new Map<
    string,
    { start: number; end: number; done: boolean }
  >();
  private tick?: ReturnType<typeof setInterval>;
  onReceipt?: (receipt: PlaybackReceipt) => void;
  onLevel?: (level: number) => void;
  get running() {
    return this.context?.state === "running";
  }
  get playing() {
    return this.sources.size > 0;
  }
  async unlock() {
    if (!this.context) {
      this.context = new AudioContext();
      this.analyser = this.context.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.connect(this.context.destination);
      this.tick = setInterval(() => {
        const data = new Float32Array(512);
        this.analyser!.getFloatTimeDomainData(data);
        this.onLevel?.(
          Math.min(
            1,
            Math.sqrt(data.reduce((a, x) => a + x * x, 0) / data.length) * 8,
          ),
        );
        const now = this.context!.currentTime;
        for (const [id, r] of this.receipts)
          if (r.done && now >= r.end) {
            this.onReceipt?.({
              messageId: id,
              status: "completed",
              playedMs: Math.round((r.end - r.start) * 1000),
            });
            this.receipts.delete(id);
          }
      }, 50);
    }
    await this.context.resume();
    if (!this.running) throw Error("请点击恢复声音");
  }
  async microphone() {
    if (
      !this.mic ||
      !this.mic.getAudioTracks().some((t) => t.readyState === "live")
    ) {
      const generation = this.micGeneration;
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (generation !== this.micGeneration) {
        stream.getTracks().forEach((t) => t.stop());
        throw Error("录音已取消");
      }
      this.mic = stream;
    }
    return this.mic;
  }
  stop() {
    this.generation++;
    const now = this.context?.currentTime ?? 0;
    for (const [messageId, r] of this.receipts)
      this.onReceipt?.({
        messageId,
        status: "interrupted",
        playedMs: Math.round(
          Math.max(0, Math.min(now, r.end) - r.start) * 1000,
        ),
      });
    this.receipts.clear();
    for (const source of this.sources) {
      source.onended = null;
      try {
        source.stop();
      } catch {}
      source.disconnect();
    }
    this.sources.clear();
    this.nextTime = 0;
    this.onLevel?.(0);
  }
  async play(bytes: ArrayBuffer) {
    if (!this.running) throw Error("请点击恢复声音");
    this.stop();
    const g = this.generation;
    const audio = await this.context!.decodeAudioData(bytes);
    if (g !== this.generation) return false;
    const source = this.context!.createBufferSource();
    source.buffer = audio;
    source.connect(this.analyser!);
    this.sources.add(source);
    source.start();
    return new Promise<boolean>((resolve) => {
      const timer = setInterval(() => {
        if (g !== this.generation) {
          clearInterval(timer);
          resolve(false);
        }
      }, 50);
      source.onended = () => {
        clearInterval(timer);
        this.sources.delete(source);
        source.disconnect();
        resolve(g === this.generation);
      };
    });
  }
  queue(messageId: string, base64: string, sampleRate: number) {
    if (!this.running) throw Error("请点击恢复声音");
    const binary = atob(base64),
      view = new DataView(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++)
      view.setUint8(i, binary.charCodeAt(i));
    const buffer = this.context!.createBuffer(1, binary.length / 2, sampleRate),
      channel = buffer.getChannelData(0);
    for (let i = 0; i < channel.length; i++)
      channel[i] = view.getInt16(i * 2, true) / 32768;
    const start = Math.max(this.context!.currentTime + 0.035, this.nextTime),
      end = start + buffer.duration;
    const receipt = this.receipts.get(messageId);
    if (receipt) receipt.end = end;
    else {
      this.receipts.set(messageId, { start, end, done: false });
      this.onReceipt?.({ messageId, status: "started", playedMs: 0 });
    }
    this.nextTime = end;
    const source = this.context!.createBufferSource();
    source.buffer = buffer;
    source.connect(this.analyser!);
    source.onended = () => {
      this.sources.delete(source);
      source.disconnect();
    };
    this.sources.add(source);
    source.start(start);
  }
  complete(messageId: string) {
    const r = this.receipts.get(messageId);
    if (r) r.done = true;
  }
  async capture(onFrame: (pcm: Int16Array, rms: number) => void) {
    if (!this.running) throw Error("请点击恢复声音");
    this.stopCapture();
    const generation = this.captureGeneration;
    const stream = await this.microphone();
    this.moduleReady ??= this.context!.audioWorklet.addModule(
      new URL("./pcm-worklet.js", import.meta.url),
    );
    await this.moduleReady;
    if (generation !== this.captureGeneration) return;
    this.captureSource = this.context!.createMediaStreamSource(stream);
    this.captureNode = new AudioWorkletNode(this.context!, "pet-pcm");
    this.captureNode.port.onmessage = (e) => {
      const pcm = new Int16Array(e.data);
      let square = 0;
      for (const n of pcm) square += (n / 32768) ** 2;
      onFrame(pcm, Math.sqrt(square / pcm.length));
    };
    this.captureSource.connect(this.captureNode);
    this.captureNode.connect(this.context!.destination);
  }
  stopCapture() {
    this.captureGeneration++;
    if (this.captureNode) {
      this.captureNode.port.onmessage = null;
      this.captureNode.disconnect();
      this.captureNode.port.close();
    }
    this.captureSource?.disconnect();
    this.captureNode = undefined;
    this.captureSource = undefined;
  }
  releaseMicrophone() {
    this.micGeneration++;
    this.stopCapture();
    this.mic?.getTracks().forEach((t) => t.stop());
    this.mic = undefined;
  }
  dispose() {
    this.stop();
    this.releaseMicrophone();
    clearInterval(this.tick);
    void this.context?.close();
  }
}
export function pcmBase64(pcm: Int16Array) {
  const bytes = new Uint8Array(pcm.length * 2),
    view = new DataView(bytes.buffer);
  pcm.forEach((x, i) => view.setInt16(i * 2, x, true));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}
