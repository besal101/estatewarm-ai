import { API_URL, session } from "./api";

// PCM16 mono at 24 kHz. Schedule each incoming buffer on the microphone's
// audio clock. A barge-in must also stop chunks that haven't played yet.
export class ReplyPlayback {
  private abort = new AbortController();
  private nodes = new Set<AudioBufferSourceNode>();
  private next = 0;
  private ended = false;
  private heard = false;
  private timer?: number;

  constructor(private audio: AudioContext, private onStart: () => void, private onEnd: (error: boolean) => void) {}

  async play(base: string, runId: string) {
    const signal = this.abort.signal;
    this.timer = window.setTimeout(() => this.stop(true), 40_000);
    try {
      const token = session.get()?.token;
      if (!token) throw new Error("Sign in required");
      const response = await fetch(API_URL + base + "/speech", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ runId }), signal, cache: "no-store",
      });
      if (!response.ok || !response.body || !response.headers.get("content-type")?.startsWith("application/octet-stream"))
        throw new Error("Voice unavailable");
      const reader = response.body.getReader();
      let carry: number | undefined;
      while (!signal.aborted) {
        const { value, done } = await reader.read();
        if (done || signal.aborted) break;
        const bytes = new Uint8Array(value.length + (carry === undefined ? 0 : 1));
        if (carry !== undefined) bytes[0] = carry;
        bytes.set(value, bytes.length - value.length);
        carry = bytes.length % 2 ? bytes.at(-1) : undefined;
        const length = Math.floor(bytes.length / 2);
        if (!length) continue;
        const view = new DataView(bytes.buffer);
        const buffer = this.audio.createBuffer(1, length, 24000);
        const channel = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) channel[i] = view.getInt16(2 * i, true) / 32768;
        const node = this.audio.createBufferSource();
        node.buffer = buffer;
        node.connect(this.audio.destination);
        node.onended = () => {
          this.nodes.delete(node);
          node.disconnect();
          if (this.ended && !this.nodes.size) this.stop();
        };
        this.nodes.add(node);
        this.next = Math.max(this.next, this.audio.currentTime + 0.06);
        node.start(this.next);
        this.next += buffer.duration;
        if (!this.heard) { this.heard = true; this.onStart(); }
      }
      this.ended = true;
      if (!this.nodes.size) this.stop(!this.heard);
    } catch {
      if (!signal.aborted) this.stop(true);
    }
  }

  stop(error = false) {
    if (this.abort.signal.aborted) return;
    this.abort.abort();
    clearTimeout(this.timer);
    for (const node of this.nodes) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
    this.nodes.clear();
    this.onEnd(error);
  }
}
