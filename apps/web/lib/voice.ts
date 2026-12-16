import { ReplyPlayback } from "./playback";
import { api } from "./api";

// One outstanding commit. A late, repeated or reordered completion cannot submit a different turn.
export class TranscriptBuffer {
  private parts = new Map<string, string>();
  private finals = new Map<string, string>();
  private failures = new Set<string>();
  private committed?: string;
  private closed = false;

  receive(event: { type: string; item_id?: string; delta?: string; transcript?: string }, waiting: boolean) {
    const id = event.item_id;
    if (this.closed || typeof id !== "string" || !id) return;
    const prefix = "conversation.item.input_audio_transcription.";
    if (event.type === prefix + "delta" && typeof event.delta === "string" && (!this.committed || id === this.committed)) {
      const draft = ((this.parts.get(id) ?? "") + event.delta).slice(0, 2001);
      this.parts.set(id, draft);
      return { draft };
    }
    if (!waiting) return;
    if (event.type === "input_audio_buffer.committed" && !this.committed) this.committed = id;
    if (event.type === prefix + "completed" && typeof event.transcript === "string") this.finals.set(id, event.transcript);
    if (event.type === prefix + "failed") this.failures.add(id);
    if (!this.committed) return;
    if (this.failures.has(this.committed)) throw new Error("Transcription failed");
    const final = this.finals.get(this.committed);
    if (final !== undefined) {
      this.closed = true;
      return { final: final.trim() };
    }
  }
}

// Adaptive noise floor, short onset debounce and a longer trailing pause. The
// track is already flowing when speech starts, preserving the first syllable.
export class SpeechGate {
  private floor = 0.003;
  private first = -1;
  private last = -1;
  active = false;

  sample(rms: number, now: number) {
    const loud = rms >= Math.max(0.012, this.floor * 3);
    if (loud) {
      if (this.first < 0) this.first = now;
      this.last = now;
      if (!this.active && now - this.first >= 65) {
        this.active = true;
        return "start";
      }
    } else if (!this.active) {
      this.floor = this.floor * 0.95 + rms * 0.05;
      this.first = -1;
    }
    if (this.active && (now - this.last >= 480 || now - this.first >= 45_000)) return "finish";
  }
}

type Events = {
  status: (value: "listening" | "speaking" | "finishing" | "muted" | "reading") => void;
  playbackError: () => void;
  partial: (text: string) => void;
  final: (text: string) => Promise<string | undefined>;
  failed: (message: string) => void;
  meter: (level: number) => void;
};

export class VoiceConnection {
  private stop = new AbortController();
  private pc?: RTCPeerConnection;
  private track?: MediaStreamTrack;
  private audio?: AudioContext;
  private channel?: RTCDataChannel;
  private meter?: number;
  private watchdog?: number;
  private duration?: number;
  private gate = new SpeechGate();
  private transcript = new TranscriptBuffer();
  private mode: "connecting" | "listening" | "speaking" | "finishing" | "reply" | "muted" | "closed" = "connecting";
  private idle = 0;
  private playback?: ReplyPlayback;

  constructor(private base: string, private events: Events) {}

  async connect() {
    const signal = this.stop.signal;
    try {
      if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection || !window.AudioContext)
        return this.fail("Use a browser with microphone access on HTTPS or localhost.");
      this.arm(25_000, "Couldn’t connect. Check microphone permission and try again.");
      const audio = this.audio = new AudioContext();
      const resumed = audio.resume().catch(() => undefined);
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
      if (signal.aborted) { stream.getTracks().forEach((track) => track.stop()); return; }
      const track = this.track = stream.getAudioTracks()[0]!;
      track.enabled = false;
      track.onended = () => this.fail("Microphone disconnected.");
      await resumed;
      if (signal.aborted) return;
      if (audio.state !== "running") return this.fail("Allow audio in this tab to start a call.");
      const analyser = audio.createAnalyser();
      analyser.fftSize = 2048;
      audio.createMediaStreamSource(stream).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      const pc = this.pc = new RTCPeerConnection();
      pc.addTrack(track, stream);
      pc.onconnectionstatechange = () => {
        if (["disconnected", "failed", "closed"].includes(pc.connectionState)) this.fail("Voice connection lost. Start a new call.");
      };
      const channel = this.channel = pc.createDataChannel("oai-events");
      channel.onclose = channel.onerror = () => this.fail("Voice connection closed.");
      channel.onmessage = (message) => {
        try {
          const event = JSON.parse(message.data);
          if (event?.type === "error") return this.fail("Transcription stopped. Try starting the call again.");
          if (this.mode !== "speaking" && this.mode !== "finishing" && this.mode !== "listening") return;
          const result = this.transcript.receive(event, this.mode === "finishing");
          if (result?.draft !== undefined && result.draft.trim()) {
            this.idle = performance.now();
            if (this.mode === "listening") this.begin();
            this.events.partial(result.draft);
          }
          if (result?.final !== undefined) void this.answer(result.final);
        } catch { this.fail("Couldn’t transcribe this turn. Please try again."); }
      };
      channel.onopen = () => {
        if (signal.aborted) return;
        this.listen();
        this.duration = window.setTimeout(() => this.fail("The 15-minute call ended. Start another to continue."), 900_000);
        this.meter = window.setInterval(() => {
          if (this.mode !== "listening" && this.mode !== "speaking") return;
          analyser.getFloatTimeDomainData(samples);
          let energy = 0;
          for (const x of samples) energy += x * x;
          const rms = Math.sqrt(energy / samples.length);
          this.events.meter(Math.min(1, rms * 9));
          const now = performance.now();
          const action = this.gate.sample(rms, now);
          if (action === "start") this.begin();
          if (action === "finish" || (this.mode === "speaking" && !this.gate.active && now - this.idle > 900)) this.finish();
          if (this.mode === "listening" && now - this.idle > 15_000 && rms < 0.008) {
            this.send("clear");
            this.idle = now;
            this.transcript = new TranscriptBuffer();
          }
        }, 32);
      };
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      const secret = await api<{ value: string }>(this.base + "/session", { method: "POST", body: { consent: true }, signal });
      const res = await fetch("https://api.openai.com/v1/realtime/calls", {
        method: "POST", headers: { Authorization: "Bearer " + secret.value, "Content-Type": "application/sdp" },
        body: offer.sdp!, signal, redirect: "error",
      });
      if (!res.ok) throw new Error("Connection failed");
      await pc.setRemoteDescription({ type: "answer", sdp: await res.text() });
    } catch (error) {
      if (signal.aborted) return;
      this.fail(error instanceof DOMException && error.name === "NotAllowedError" ? "Allow microphone access to start a call." :
        error instanceof Error && error.message.includes("429") ? "Call limit reached. Please try later." :
          "Couldn’t connect to transcription. Check your microphone and OpenAI settings.");
    }
  }

  private send(command: "commit" | "clear") {
    try { this.channel?.send(JSON.stringify({ type: "input_audio_buffer." + command })); }
    catch { this.fail("Voice connection lost."); }
  }

  private arm(ms: number, message: string) {
    clearTimeout(this.watchdog);
    this.watchdog = window.setTimeout(() => this.fail(message), ms);
  }

  private listen() {
    if (!this.track || this.stop.signal.aborted) return;
    clearTimeout(this.watchdog);
    this.gate = new SpeechGate();
    this.transcript = new TranscriptBuffer();
    this.idle = performance.now();
    this.track.enabled = true;
    this.events.status(this.mode = "listening");
  }

  skip() {
    this.playback?.stop();
  }

  private speak(runId: string) {
    if (!this.audio || this.stop.signal.aborted || this.mode !== "listening") return;
    const playback = new ReplyPlayback(this.audio, () => this.events.status("reading"), (error) => {
      if (this.playback !== playback) return;
      this.playback = undefined;
      if (this.mode !== "listening" || this.stop.signal.aborted) return;
      if (error) this.events.playbackError();
      this.events.status("listening");
    });
    this.playback = playback;
    void playback.play(this.base, runId);
  }

  private begin() {
    if (this.mode !== "listening") return;
    this.idle = performance.now();
    this.mode = "speaking";
    this.skip();
    this.events.status("speaking");
    this.events.partial("");
  }

  mute() {
    if (this.mode === "muted") { this.listen(); return; }
    if (!this.track || !["listening", "speaking"].includes(this.mode)) return;
    this.track.enabled = false;
    this.events.status(this.mode = "muted");
    this.skip();
    this.send("clear");
  }

  finish() {
    if (this.mode !== "speaking" || !this.track) return;
    this.track.enabled = false;
    this.events.status(this.mode = "finishing");
    this.arm(10_000, "No final transcript received. Please retry.");
    this.send("commit");
  }

  private async answer(text: string) {
    this.mode = "reply";
    clearTimeout(this.watchdog);
    try {
      const runId = await this.events.final(text);
      if (this.stop.signal.aborted) return;
      this.send("clear");
      // Reopen before synthesis starts. Speech onset cancels queued audio and
      // takes the next turn without clearing the caller's first syllable.
      this.listen();
      if (runId) this.speak(runId);
    } catch { this.fail("Unable to finish this turn. Check the conversation before retrying."); }
  }

  private fail(message: string) {
    if (this.stop.signal.aborted) return;
    this.close();
    this.events.failed(message);
  }

  close() {
    this.mode = "closed";
    this.stop.abort();
    this.skip();
    clearTimeout(this.watchdog);
    clearTimeout(this.duration);
    clearInterval(this.meter);
    this.track?.stop();
    this.channel?.close();
    this.pc?.close();
    void this.audio?.close().catch(() => {});
  }
}
