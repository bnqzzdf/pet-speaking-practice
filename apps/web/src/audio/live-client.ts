import { AudioEngine, pcmBase64 } from "./engine";
import { VoiceGate } from "./voice-gate";
import { errorMessage } from "../errors";

export class LiveClient {
  private socket?: WebSocket;
  private closed = false;
  private active = false;
  private frames: Int16Array[] = [];
  private ping?: ReturnType<typeof setInterval>;
  private invite?: ReturnType<typeof setTimeout>;
  private control?: {
    resolve: () => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  };
  private gate = new VoiceGate(1600);
  constructor(
    private audio: AudioEngine,
    private onState: (s: any) => void,
    private onStatus: (s: string) => void,
    private onError: (s: string) => void,
  ) {}
  connect(auth: {
    sessionId: string;
    token: string;
    deviceId: string;
    epoch: number;
  }) {
    this.socket = new WebSocket(
      `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/live`,
    );
    this.socket.onopen = () => this.send({ type: "auth", ...auth });
    this.socket.onmessage = async (e) => {
      if (this.closed) return;
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === "ready") {
          this.onStatus("listening");
          this.audio.onReceipt = (r) => {
            this.send({ type: "playback", ...r });
            if (r.status === "completed") this.onStatus("listening");
          };
          await this.audio.capture((pcm, rms) => this.frame(pcm, rms));
          if (this.closed) {
            this.audio.stopCapture();
            return;
          }
          this.ping = setInterval(() => this.send({ type: "ping" }), 10000);
          this.invite = setTimeout(() => {
            if (!this.active) this.send({ type: "invite" });
          }, 8000);
        } else if (msg.type === "audio") {
          this.onStatus("speaking");
          this.audio.queue(msg.messageId, msg.data, msg.sampleRate);
        } else if (msg.type === "turn-complete")
          this.audio.complete(msg.messageId);
        else if (msg.type === "interrupted") {
          this.audio.stop();
          this.onStatus("listening");
        } else if (msg.type === "state") this.onState(msg.state);
        else if (msg.type === "control-complete") {
          this.onState(msg.state);
          const pending = this.control;
          this.control = undefined;
          if (pending) {
            clearTimeout(pending.timer);
            pending.resolve();
          }
          this.active = false;
          this.close();
        } else if (msg.type === "error") throw Error(errorMessage(msg.error));
      } catch (e) {
        this.onError((e as Error).message);
        this.close();
      }
    };
    this.socket.onerror = () => {
      if (!this.closed) {
        this.onError("实时连接失败，请恢复讨论");
        this.close();
      }
    };
    this.socket.onclose = () => {
      if (!this.closed) {
        this.onError("实时连接已断开，录音保留在本机，请恢复讨论");
        this.close();
      }
    };
  }
  private send(message: object) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      if (this.socket.bufferedAmount > 1_000_000) {
        this.onError("网络过慢，讨论已暂停");
        this.close();
        return;
      }
      this.socket.send(JSON.stringify(message));
    }
  }
  private frame(pcm: Int16Array, rms: number) {
    if (this.closed) return;
    const change = this.gate.feed(rms, 100, this.audio.playing);
    if (!this.active) {
      this.frames.push(pcm);
      // Keep the whole 600 ms interruption confirmation plus a short pre-roll.
      if (this.frames.length > 8) this.frames.shift();
    }
    if (change === "start") {
      clearTimeout(this.invite);
      this.audio.stop();
      this.active = true;
      this.onStatus("listening");
      this.send({ type: "start" });
      for (const frame of this.frames)
        this.send({ type: "audio", data: pcmBase64(frame) });
      this.frames = [];
    } else if (this.active) this.send({ type: "audio", data: pcmBase64(pcm) });
    if (change === "end") this.endTurn();
  }
  endTurn() {
    if (this.active) {
      this.active = false;
      this.gate = new VoiceGate(1600);
      this.send({ type: "end" });
      this.onStatus("thinking");
    }
  }
  transition(action: "PAUSE" | "END_SESSION" | "DISCUSSION_END_REQUESTED") {
    this.audio.stopCapture();
    this.audio.stop();
    return new Promise<void>((resolve, reject) => {
      if (this.closed || this.socket?.readyState !== WebSocket.OPEN) {
        reject(Error("实时连接已断开，请重新连接"));
        return;
      }
      const timer = setTimeout(() => {
        this.control = undefined;
        reject(Error("保存讨论超时，请重新连接"));
        this.close();
      }, 10000);
      this.control = { resolve, reject, timer };
      this.send({ type: "control", action });
    });
  }
  close() {
    if (this.closed) return;
    this.endTurn();
    this.closed = true;
    clearInterval(this.ping);
    clearTimeout(this.invite);
    if (this.control) {
      clearTimeout(this.control.timer);
      this.control.reject(Error("实时连接已断开，请重新连接"));
      this.control = undefined;
    }
    this.audio.stop();
    this.audio.onReceipt = undefined;
    this.audio.stopCapture();
    this.socket?.close();
  }
}
