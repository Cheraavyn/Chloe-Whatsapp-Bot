import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import sharp from "sharp";
import webpmux from "node-webpmux";
import ffmpegPath from "ffmpeg-static";

const MAX_OUTPUT_BYTES = 12 * 1024 * 1024;
const MAX_STICKER_BYTES = 500 * 1024;
export const STICKER_PACK_NAME = "Stiker punya Chloe";
const STICKER_PACK_ID = "chloe-bot-stickers";
const STICKER_PACK_PUBLISHER = "Chloe Bot";
const STICKER_EXIF_HEADER = Buffer.from([
  0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x01, 0x00, 0x41,
  0x57, 0x07, 0x00, 0x00, 0x00, 0x00, 0x00, 0x16, 0x00, 0x00, 0x00,
]);

export async function addStickerMetadata(buffer) {
  const image = new webpmux.Image();
  await image.load(buffer);
  const metadata = Buffer.from(JSON.stringify({
    "sticker-pack-id": STICKER_PACK_ID,
    "sticker-pack-name": STICKER_PACK_NAME,
    "sticker-pack-publisher": STICKER_PACK_PUBLISHER,
    emojis: [],
  }));
  const header = Buffer.from(STICKER_EXIF_HEADER);
  header.writeUInt32LE(metadata.length, 14);
  image.exif = Buffer.concat([header, metadata]);
  return image.save(null);
}

export function getMessageMedia(message) {
  if (!message) return null;
  for (const key of ["ephemeralMessage", "viewOnceMessage", "viewOnceMessageV2", "documentWithCaptionMessage"]) {
    if (message[key]?.message) return getMessageMedia(message[key].message);
  }
  for (const key of ["imageMessage", "videoMessage", "documentMessage", "stickerMessage"]) {
    if (message[key]) {
      return { ...message[key], mediaType: key.slice(0, -"Message".length).toLowerCase() };
    }
  }
  return null;
}

export async function readMessageMedia(message, downloadContent, maxBytes) {
  const media = getMessageMedia(message);
  if (!media) throw new Error("Media tidak ditemukan.");
  const type = media.mediaType === "sticker" ? "sticker" : media.mimetype?.split("/")[0];
  if (!["image", "video", "sticker"].includes(type)) throw new Error("Format media tidak didukung.");

  const stream = await downloadContent(media, type);
  const chunks = [];
  let size = 0;
  for await (const chunk of stream) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`Ukuran media melebihi batas ${Math.ceil(maxBytes / 1024 / 1024)} MB.`);
    chunks.push(chunk);
  }
  if (!size) throw new Error("Media kosong atau gagal diunduh.");
  return { buffer: Buffer.concat(chunks), mimetype: media.mimetype, mediaType: type };
}

export function escapeXml(value) {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&apos;",
  })[character]);
}

function wrapStickerText(text, maxLineLength) {
  const characters = [...text.trim()];
  if (!characters.length) throw new Error("Teks sticker tidak boleh kosong.");
  if (characters.length > 140) throw new Error("Teks sticker maksimal 140 karakter.");

  const lines = [];
  let line = "";
  for (const word of text.trim().split(/\s+/)) {
    const parts = [];
    const chars = [...word];
    for (let index = 0; index < chars.length; index += maxLineLength) {
      parts.push(chars.slice(index, index + maxLineLength).join(""));
    }
    for (let index = 0; index < parts.length; index += 1) {
      const part = parts[index];
      const next = line ? `${line} ${part}` : part;
      if (line && (parts.length > 1 || [...next].length > maxLineLength)) {
        lines.push(line);
        line = "";
      }
      line = line ? `${line} ${part}` : part;
      if (index < parts.length - 1) {
        lines.push(line);
        line = "";
      }
    }
  }
  if (line) lines.push(line);
  if (lines.length > 7) throw new Error("Teks terlalu panjang untuk sticker.");
  return lines;
}

export function createStickerSvg(text) {
  const lines = wrapStickerText(text, 18);

  const firstY = 256 - ((lines.length - 1) * 58) / 2;
  const textElements = lines.map((item, index) =>
    `<text x="256" y="${firstY + index * 58}" text-anchor="middle" dominant-baseline="middle" font-family="Arial, sans-serif" font-size="48" font-weight="700" fill="#171717" stroke="#ffffff" stroke-width="12" stroke-linejoin="round" paint-order="stroke">${escapeXml(item)}</text>`,
  ).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="transparent"/>${textElements}</svg>`;
}

export function createBratStickerSvg(text, scale = 1) {
  const normalized = String(text).toLowerCase();
  const lines = wrapStickerText(normalized, 14);
  if (lines.length > 3) throw new Error("Teks terlalu panjang untuk sticker brat.");

  const fontSize = [150, 110, 82][lines.length - 1];
  const lineHeight = Math.round(fontSize * 1.05);
  const firstY = 256 - ((lines.length - 1) * lineHeight) / 2;
  const transform = scale === 1 ? "" : ` transform="translate(256 256) scale(${scale.toFixed(3)}) translate(-256 -256)"`;
  const textElements = lines.map((item, index) =>
    `<text x="256" y="${firstY + index * lineHeight}" text-anchor="middle" dominant-baseline="middle" font-family="Arial Narrow, Arial, sans-serif" font-size="${fontSize}" font-weight="400" fill="#000000"${transform}>${escapeXml(item)}</text>`,
  ).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><rect width="512" height="512" fill="#ffffff"/>${textElements}</svg>`;
}

function darkPixelBounds(data, info) {
  let minX = info.width;
  let maxX = 0;
  let minY = info.height;
  let maxY = 0;

  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      const offset = (y * info.width + x) * info.channels;
      if (data[offset] < 200 || data[offset + 1] < 200 || data[offset + 2] < 200) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }

  if (maxX < minX || maxY < minY) return null;
  return { width: maxX - minX + 1, height: maxY - minY + 1 };
}

export async function textToSticker(text) {
  const sticker = await sharp(Buffer.from(createStickerSvg(text)))
    .webp({ quality: 90, effort: 4 })
    .toBuffer();
  return addStickerMetadata(sticker);
}

export async function bratTextToSticker(text) {
  const base = await sharp(Buffer.from(createBratStickerSvg(text)))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const bounds = darkPixelBounds(base.data, base.info);
  const scale = bounds ? Math.min(470 / bounds.width, 360 / bounds.height) : 1;
  const svg = Buffer.from(createBratStickerSvg(text, scale));
  const sticker = await sharp(svg)
    .blur(1.2)
    .webp({ quality: 90, effort: 4 })
    .toBuffer();
  return addStickerMetadata(sticker);
}

export async function stickerToImage(buffer) {
  return sharp(buffer, { animated: false, limitInputPixels: 40_000_000 })
    .rotate()
    .png()
    .toBuffer();
}

export async function createSticker(buffer, mimetype) {
  if (mimetype.startsWith("image/") && mimetype !== "image/gif") {
    for (const quality of [70, 55, 40]) {
      const sticker = await sharp(buffer, { limitInputPixels: 40_000_000 })
        .rotate()
        .resize(512, 512, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .webp({ quality, effort: 6 })
        .toBuffer();
      if (sticker.length <= MAX_STICKER_BYTES) return addStickerMetadata(sticker);
    }
    throw new Error("Gambar terlalu kompleks untuk ukuran sticker WhatsApp.");
  }
  if (!mimetype.startsWith("video/") && mimetype !== "image/gif") {
    throw new Error("Sticker hanya menerima gambar atau video.");
  }
  const animated = await runFfmpeg(buffer, [
    "-t", "6",
    "-vf", "fps=10,scale=384:384:force_original_aspect_ratio=decrease,pad=384:384:(ow-iw)/2:(oh-ih)/2:color=0x00000000",
    "-an", "-c:v", "libwebp", "-loop", "0", "-q:v", "50", "-compression_level", "6", "-preset", "picture",
    "-f", "webp", "pipe:1",
  ], 30_000, MAX_STICKER_BYTES).catch((error) => {
    if (error.message.includes("Hasil media melebihi")) {
      throw new Error("Video terlalu berat untuk sticker. Coba video yang lebih pendek.");
    }
    throw error;
  });
  for (const quality of [50, 40, 30]) {
    const sticker = await sharp(animated, { animated: true, limitInputPixels: 40_000_000 })
      .webp({ quality, effort: 6, loop: 0 })
      .toBuffer();
    if (sticker.length <= MAX_STICKER_BYTES) return addStickerMetadata(sticker);
  }
  throw new Error("Video terlalu berat untuk sticker. Coba video yang lebih pendek.");
}

export async function enhanceImage(buffer) {
  const image = sharp(buffer, { limitInputPixels: 40_000_000 }).rotate();
  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height) throw new Error("Dimensi gambar tidak terbaca.");
  const swapsDimensions = [5, 6, 7, 8].includes(metadata.orientation);
  const width = swapsDimensions ? metadata.height : metadata.width;
  const height = swapsDimensions ? metadata.width : metadata.height;
  const scale = Math.min(2, 2048 / Math.max(width, height));
  return image
    .resize(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)), { fit: "inside" })
    .sharpen()
    .jpeg({ quality: 92, mozjpeg: true })
    .toBuffer();
}

export async function transformImage(buffer, operation, angle) {
  const image = sharp(buffer, { limitInputPixels: 40_000_000 });
  if (operation === "rotate") {
    if (![90, 180, 270].includes(angle)) throw new Error("Sudut rotasi harus 90, 180, atau 270 derajat.");
    image.rotate(angle);
  } else {
    image.rotate();
    if (operation === "blur") image.blur(8);
    else if (operation === "mirror") image.flop();
    else if (operation === "compress") {
      image.resize(1920, 1920, { fit: "inside", withoutEnlargement: true });
    } else {
      throw new Error("Jenis pengolahan gambar tidak dikenal.");
    }
  }
  return image.webp({ quality: operation === "compress" ? 70 : 85, effort: 5 }).toBuffer();
}

export async function runFfmpeg(input, outputArgs, timeoutMs = 30_000, maxOutputBytes = MAX_OUTPUT_BYTES, inputArgs = []) {
  if (!ffmpegPath) throw new Error("Binary FFmpeg tidak tersedia di hosting.");
  const directory = await mkdtemp(path.join(os.tmpdir(), "chloebot-"));
  const formatIndex = outputArgs.indexOf("-f");
  const format = formatIndex >= 0 ? outputArgs[formatIndex + 1] : "media";
  const outputPath = path.join(directory, `output.${format}`);
  const args = [
    "-hide_banner", "-loglevel", "error", "-y", ...inputArgs, "-i", "pipe:0",
    ...outputArgs.slice(0, -1), "-fs", String(maxOutputBytes), outputPath,
  ];

  try {
    await new Promise((resolve, reject) => {
      const child = spawn(ffmpegPath, args, { stdio: ["pipe", "ignore", "pipe"] });
      let stderr = "";
      let timedOut = false;
      let inputError = null;
      const timer = setTimeout(() => {
        timedOut = true;
        child.kill("SIGKILL");
      }, timeoutMs);

      child.stderr.on("data", (chunk) => {
        if (stderr.length < 4096) stderr += chunk.toString();
      });
      child.on("error", (error) => {
        clearTimeout(timer);
        reject(new Error(`FFmpeg gagal dijalankan: ${error.message}`));
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        if (code !== 0) {
          reject(new Error(timedOut ? "FFmpeg melewati batas waktu pemrosesan." : stderr.trim() || `FFmpeg berhenti dengan kode ${code}.`));
          return;
        }
        if (inputError) {
          reject(new Error(`Gagal mengirim media ke FFmpeg: ${inputError.message}`));
          return;
        }
        resolve();
      });
      child.stdin.on("error", (error) => {
        if (!["EPIPE", "EOF"].includes(error.code)) inputError = error;
      });
      child.stdin.end(input);
    });

    const outputStat = await stat(outputPath);
    if (outputStat.size > maxOutputBytes) {
      throw new Error(`Hasil media melebihi batas ${Math.floor(maxOutputBytes / 1024)} KB.`);
    }
    return await readFile(outputPath);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export function mediaToGif(buffer) {
  return runFfmpeg(buffer, [
    "-t", "15",
    "-vf", "fps=12,scale=480:-1:flags=lanczos",
    "-loop", "0", "-f", "gif", "pipe:1",
  ]);
}

export function mediaToMp4(buffer) {
  return runFfmpeg(buffer, [
    "-t", "30",
    "-vf", "scale=720:-2:force_original_aspect_ratio=decrease",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "26", "-c:a", "aac", "-b:a", "128k",
    "-pix_fmt", "yuv420p", "-movflags", "+faststart",
    "-f", "mp4", "pipe:1",
  ]);
}
