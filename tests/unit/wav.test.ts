import { describe, expect, it } from "vitest";
import { downsample, encodeWav, joinChunks, peak, takeName } from "../../lib/wav";

describe("wav", () => {
  it("joins chunks in order", () => {
    expect(Array.from(joinChunks([new Float32Array([1, 2]), new Float32Array([3])]))).toEqual([1, 2, 3]);
  });

  it("downsamples 48 kHz to 16 kHz by averaging", () => {
    const out = downsample(new Float32Array([0.3, 0.3, 0.3, 0.6, 0.6, 0.6]), 48000, 16000);
    expect(out.length).toBe(2);
    expect(out[0]).toBeCloseTo(0.3);
    expect(out[1]).toBeCloseTo(0.6);
  });

  it("writes a valid mono 16-bit WAV header", () => {
    const buf = encodeWav(new Float32Array([0, 1, -1]), 16000);
    const v = new DataView(buf);
    const str = (o: number) => String.fromCharCode(...new Uint8Array(buf, o, 4));
    expect(str(0)).toBe("RIFF");
    expect(str(8)).toBe("WAVE");
    expect(str(36)).toBe("data");
    expect(v.getUint16(22, true)).toBe(1);
    expect(v.getUint32(24, true)).toBe(16000);
    expect(v.getUint32(40, true)).toBe(6);
    expect(v.getInt16(46, true)).toBe(32767);
    expect(v.getInt16(48, true)).toBe(-32768);
  });

  it("silence from a dead microphone is exactly zero", () => {
    expect(peak(new Float32Array(100))).toBe(0);
    expect(peak(new Float32Array([0, -0.2, 0.1]))).toBeCloseTo(0.2);
  });

  it("names the file by its type", () => {
    expect(takeName("audio/wav")).toBe("take.wav");
    expect(takeName("audio/mp4")).toBe("take.m4a");
    expect(takeName("audio/webm;codecs=opus")).toBe("take.webm");
    expect(takeName("")).toBe("take.webm");
  });
});
