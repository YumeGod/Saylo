import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AI } from "./ai";
import { directory } from "./store";

const pending = new Map<string, Promise<Buffer>>();
function systemSpeech(text: string, voice: 0 | 1, file: string) {
  return new Promise<void>((resolve, reject) => {
    const child = execFile(
      "/usr/bin/say",
      [
        "-v",
        voice === 0 ? "Samantha" : "Eddy",
        "-r",
        "160",
        "-o",
        file,
        "--file-format=WAVE",
        "--data-format=LEI16@22050",
        "-f",
        "-",
      ],
      { timeout: 15000 },
      (err) => (err ? reject(err) : resolve()),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(text.replace(/[\[\]]/g, ""));
  });
}
export async function speech(text: string, voice: 0 | 1, ai?: AI, cache = false) {
  if (!cache && ai) return ai.speak(text, voice);
  const ext = ai ? "mp3" : "wav";
  const env = process.env;
  const hash = createHash("sha256")
    .update(
      JSON.stringify([ext, env.SAYLO_TTS_MODEL, env.SAYLO_VOICE_A, env.SAYLO_VOICE_B, voice, text]),
    )
    .digest("hex");
  const folder = join(directory(), "speech"),
    file = join(folder, hash + "." + ext);
  await mkdir(folder, { recursive: true });
  if (cache)
    try {
      return await readFile(file);
    } catch {}
  const active = pending.get(file);
  if (active) return active;
  const job = (async () => {
    const tmp = join(folder, randomUUID() + "." + ext);
    try {
      if (ai) await writeFile(tmp, await ai.speak(text, voice));
      else await systemSpeech(text, voice, tmp);
      const bytes = await readFile(tmp);
      if (!bytes.length) throw new Error("Empty audio");
      if (cache) await rename(tmp, file);
      return bytes;
    } finally {
      await rm(tmp, { force: true });
    }
  })();
  pending.set(file, job);
  try {
    return await job;
  } finally {
    pending.delete(file);
  }
}
