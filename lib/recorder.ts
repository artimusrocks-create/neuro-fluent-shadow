"use client";

/**
 * Records the learner's voice in any browser, iPhone included.
 *
 * iPhones (Safari, and the in-app browsers of Telegram and Instagram, which are Safari underneath) sometimes
 * hand back an EMPTY file from MediaRecorder, and the server then answers «Запись пустая». So we capture the
 * raw sound ourselves through Web Audio and pack it as WAV; MediaRecorder runs alongside as a backup.
 * Apple devices use the WAV first; everyone else keeps MediaRecorder first (it already works there).
 *
 * iOS only lets sound start from a tap: call primeMic() synchronously in the tap handler, before any await.
 */

import { WAV_RATE, downsample, encodeWav, joinChunks, peak } from "./wav";

export class EmptyTake extends Error {
  constructor() {
    super("Запись не получилась: микрофон не дал звука. Попробуй ещё раз. Если не выйдет, открой сайт в Safari или Chrome.");
  }
}

export class NoMic extends Error {
  constructor() {
    super("Нет доступа к микрофону. Разреши его в настройках браузера.");
  }
}

type Ctor = typeof AudioContext;
let shared: AudioContext | null = null;

function ctx(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const C: Ctor | undefined = window.AudioContext || (window as unknown as { webkitAudioContext?: Ctor }).webkitAudioContext;
  if (!C) return null;
  if (!shared || shared.state === "closed") {
    try {
      shared = new C();
    } catch {
      return null;
    }
  }
  return shared;
}

/** Unlock audio inside the tap itself (iOS refuses later, after the permission prompt). */
export function primeMic() {
  try {
    ctx()?.resume().catch(() => {});
  } catch {}
}

/** Every browser on iPhone/iPad is Safari underneath, Chrome and Telegram included. */
export function isApple(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent;
  if (/iPhone|iPad|iPod/.test(ua)) return true;
  if (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) return true; // iPad in desktop mode
  return /Safari/.test(ua) && !/Chrome|Chromium|CriOS|Edg|Firefox|FxiOS|Android/.test(ua); // Safari on a Mac
}

function pickMime(): string {
  if (typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported) return "";
  const options = isApple()
    ? ["audio/mp4", "audio/webm;codecs=opus", "audio/webm"]
    : ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
  return options.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
}

const withTimeout = <T,>(p: Promise<T>, ms: number, fallback: T) =>
  Promise.race([p, new Promise<T>((r) => setTimeout(() => r(fallback), ms))]);

export type Take = { blob: Blob; via: "wav" | "recorder" };
export type Recording = {
  /** Current loudness for the live wave: n values 0..1. */
  levels: (n: number) => number[];
  stop: () => Promise<Take>;
  cancel: () => void;
};

const MAX_SECONDS = 30;

export async function startRecording(): Promise<Recording> {
  const ac = ctx();
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  } catch {
    throw new NoMic();
  }
  // iOS can pause audio while the permission question is on screen: wake it again.
  if (ac && ac.state !== "running") await withTimeout(ac.resume().then(() => true), 800, false).catch(() => false);

  // 1) Raw sound → WAV (the reliable path on iPhone).
  const chunks: Float32Array[] = [];
  let kept = 0;
  let src: MediaStreamAudioSourceNode | null = null;
  let proc: ScriptProcessorNode | null = null;
  let mute: GainNode | null = null;
  let analyser: AnalyserNode | null = null;
  let freq: Uint8Array<ArrayBuffer> | null = null;
  if (ac) {
    try {
      src = ac.createMediaStreamSource(stream);
      analyser = ac.createAnalyser();
      analyser.fftSize = 64;
      freq = new Uint8Array(analyser.frequencyBinCount);
      src.connect(analyser);
      proc = ac.createScriptProcessor(4096, 1, 1);
      const limit = ac.sampleRate * MAX_SECONDS;
      proc.onaudioprocess = (e) => {
        if (kept >= limit) return;
        const data = e.inputBuffer.getChannelData(0);
        chunks.push(new Float32Array(data));
        kept += data.length;
      };
      mute = ac.createGain();
      mute.gain.value = 0; // the processor must reach the speakers to run, but nobody should hear the mic
      src.connect(proc);
      proc.connect(mute);
      mute.connect(ac.destination);
    } catch {
      proc = null;
    }
  }

  // 2) MediaRecorder as a backup (and the first choice outside Apple devices).
  let rec: MediaRecorder | null = null;
  const parts: Blob[] = [];
  let recStopped: Promise<void> = Promise.resolve();
  if (typeof MediaRecorder !== "undefined") {
    try {
      const mime = pickMime();
      rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      rec.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) parts.push(e.data);
      };
      recStopped = new Promise<void>((res) => {
        rec!.onstop = () => res();
        rec!.onerror = () => res();
      });
      // 1-second pieces: Safari leaves pieces under 1 s empty, and if «stop» never fires we still have the rest.
      rec.start(1000);
    } catch {
      rec = null;
    }
  }

  if (!proc && !rec) {
    stream.getTracks().forEach((t) => t.stop());
    throw new EmptyTake();
  }

  let done = false;
  const release = () => {
    stream.getTracks().forEach((t) => t.stop());
    try {
      src?.disconnect();
      proc?.disconnect();
      mute?.disconnect();
      analyser?.disconnect();
    } catch {}
    if (proc) proc.onaudioprocess = null;
    ac?.suspend().catch(() => {});
  };

  return {
    levels(n) {
      if (!analyser || !freq) return new Array(n).fill(0);
      analyser.getByteFrequencyData(freq);
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push(freq[Math.min(freq.length - 1, Math.floor((i / n) * freq.length * 0.8) + 1)] / 255);
      return out;
    },
    async stop() {
      if (done) throw new EmptyTake();
      done = true;
      if (rec && rec.state !== "inactive") {
        try {
          rec.stop();
        } catch {}
        // iPhones sometimes never fire «stop»: don't wait forever.
        await withTimeout(recStopped, 1500, undefined);
      }
      release();

      const pcm = joinChunks(chunks);
      const rate = ac?.sampleRate ?? 48000;
      const alive = pcm.length > rate * 0.3 && peak(pcm) > 0;
      const wav = alive ? new Blob([encodeWav(downsample(pcm, rate, WAV_RATE), WAV_RATE)], { type: "audio/wav" }) : null;
      const recorded = parts.length ? new Blob(parts, { type: rec?.mimeType || parts[0].type || "audio/webm" }) : null;
      const recOk = recorded && recorded.size > 1000 ? recorded : null;

      const order: Take[] = [];
      const w = wav ? { blob: wav, via: "wav" as const } : null;
      const r = recOk ? { blob: recOk, via: "recorder" as const } : null;
      if (isApple()) order.push(...[w, r].filter((x): x is Take => !!x));
      else order.push(...[r, w].filter((x): x is Take => !!x));
      if (!order.length) throw new EmptyTake();
      return order[0];
    },
    cancel() {
      if (done) return;
      done = true;
      try {
        if (rec && rec.state !== "inactive") rec.stop();
      } catch {}
      release();
    },
  };
}
