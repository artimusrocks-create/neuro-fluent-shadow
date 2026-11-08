/** Raw microphone samples → a small mono 16-bit WAV file. Pure functions, so they can be unit-tested. */

export const WAV_RATE = 16000; // plenty for speech recognition, and 30 s stays under 1 MB

/** Glue the recorded pieces into one array. */
export function joinChunks(chunks: Float32Array[]): Float32Array {
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const out = new Float32Array(total);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Lower the sample rate by averaging the samples that fall into each output slot. */
export function downsample(input: Float32Array, from: number, to = WAV_RATE): Float32Array {
  if (!input.length || from <= to) return input;
  const ratio = from / to;
  const len = Math.floor(input.length / ratio);
  const out = new Float32Array(len);
  for (let i = 0; i < len; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    for (let j = start; j < end; j++) sum += input[j];
    out[i] = end > start ? sum / (end - start) : input[start] ?? 0;
  }
  return out;
}

/** Loudest sample, 0..1. Exactly 0 means the microphone delivered nothing at all. */
export function peak(input: Float32Array): number {
  let p = 0;
  for (let i = 0; i < input.length; i++) {
    const v = Math.abs(input[i]);
    if (v > p) p = v;
  }
  return p;
}

/** Mono 16-bit PCM WAV. */
export function encodeWav(samples: Float32Array, rate = WAV_RATE): ArrayBuffer {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => {
    for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i));
  };
  str(0, "RIFF");
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // bytes per second
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  str(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return buf;
}

/** File name the speech-to-text service understands, from the recording's type. */
export function takeName(type: string): string {
  if (type.includes("wav")) return "take.wav";
  if (type.includes("mp4") || type.includes("aac") || type.includes("m4a")) return "take.m4a";
  if (type.includes("ogg")) return "take.ogg";
  return "take.webm";
}
