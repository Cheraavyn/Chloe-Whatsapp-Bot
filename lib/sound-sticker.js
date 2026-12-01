import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import ffmpegPath from "ffmpeg-static";
import { addStickerMetadata } from "./media.js";

const run = promisify(execFile);
const TEMP_DIR = path.join(process.cwd(), "temp");
const SIZE = 512;
const MAX_STICKER_BYTES = 500 * 1024;
const QUALITY_LADDER = [
  { fps: 12, quality: 45 },
  { fps: 10, quality: 38 },
  { fps: 8, quality: 32 },
  { fps: 6, quality: 26 },
];

async function hasAudioTrack(file) {
  try {
    await run(ffmpegPath, ["-hide_banner", "-i", file], { maxBuffer: 8 * 1024 * 1024 });
    return true;
  } catch (error) {
    return /Audio:/i.test(error.stderr || error.message || "");
  }
}

export async function makeSoundSticker(videoBuffer, duration = 10) {
  const seconds = Math.max(1, Math.min(30, Math.floor(Number(duration) || 10)));
  await mkdir(TEMP_DIR, { recursive: true });

  const id = randomUUID();
  const input = path.join(TEMP_DIR, `${id}.mp4`);
  const audio = path.join(TEMP_DIR, `${id}.ogg`);
  const webp = path.join(TEMP_DIR, `${id}.webp`);
  const produced = new Set([input]);

  try {
    await writeFile(input, videoBuffer);
    if (!(await hasAudioTrack(input))) {
      throw new Error("Video ini tidak memiliki audio, jadi tidak bisa dibuat stiker bersuara.");
    }

    await run(ffmpegPath, [
      "-y", "-i", input,
      "-t", String(seconds),
      "-vn",
      "-c:a", "libopus",
      "-ac", "1",
      "-avoid_negative_ts", "make_zero",
      audio,
    ], { maxBuffer: 8 * 1024 * 1024 });
    produced.add(audio);

    if ((await stat(audio)).size === 0) {
      throw new Error("Gagal mengambil audio dari video.");
    }

    let sticker = null;
    for (const { fps, quality } of QUALITY_LADDER) {
      await run(ffmpegPath, [
        "-y", "-i", input,
        "-t", String(seconds),
        "-vf", `fps=${fps},scale=${SIZE}:${SIZE}:force_original_aspect_ratio=decrease,pad=${SIZE}:${SIZE}:(ow-iw)/2:(oh-ih)/2`,
        "-c:v", "libwebp_anim",
        "-quality", String(quality),
        "-loop", "0",
        webp,
      ], { maxBuffer: 8 * 1024 * 1024 });
      produced.add(webp);

      if ((await stat(webp)).size <= MAX_STICKER_BYTES) {
        sticker = await readFile(webp);
        break;
      }
    }
    if (!sticker) throw new Error("Stiker terlalu besar untuk batas 500 KB WhatsApp.");

    sticker = await addStickerMetadata(sticker);
    if (sticker.length > MAX_STICKER_BYTES) {
      throw new Error("Stiker terlalu besar setelah ditambah metadata WhatsApp.");
    }

    return {
      sticker,
      audio: await readFile(audio),
      duration: seconds,
    };
  } finally {
    await Promise.all([...produced].map((file) => unlink(file).catch(() => {})));
  }
}
