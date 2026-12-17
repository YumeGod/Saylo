import { describe, expect, it } from "vitest";
import { monoWav } from "../src/ui/audio";

describe("recording format", () => {
  it("encodes a 16 kHz mono PCM WAV with correct RIFF chunk lengths", async () => {
    const sample = monoWav([new Float32Array(1600)]);
    const bytes = await sample.arrayBuffer();
    const view = new DataView(bytes);
    const tag = (start: number, size: number) =>
      new TextDecoder().decode(bytes.slice(start, start + size));
    expect(sample.type).toBe("audio/wav");
    expect(bytes.byteLength).toBe(3244);
    expect(tag(0, 4)).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(3236);
    expect(tag(8, 8)).toBe("WAVEfmt ");
    expect(view.getUint32(16, true)).toBe(16);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(16000);
    expect(view.getUint32(28, true)).toBe(32000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(tag(36, 4)).toBe("data");
    expect(view.getUint32(40, true)).toBe(3200);
  });

  it("mixes channels and clamps out-of-range samples", async () => {
    const sample = monoWav([
      new Float32Array([1.5, -1.5, 1, 0, 1]),
      new Float32Array([1, -1, 0, -1, -1]),
    ]);
    const view = new DataView(await sample.arrayBuffer());
    expect([0, 1, 2, 3, 4].map((i) => view.getInt16(44 + 2 * i, true))).toEqual([
      32767, -32768, 16384, -16384, 0,
    ]);
  });

  it("caps audio at 30 seconds even if a background tab slows the timer", () => {
    expect(monoWav([new Float32Array(16000 * 32)]).size).toBe(44 + 30 * 16000 * 2);
  });
});
