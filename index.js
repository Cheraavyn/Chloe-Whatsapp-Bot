import "dotenv/config";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import makeWASocket, {
  DisconnectReason,
  downloadContentFromMessage,
  fetchLatestWaWebVersion,
  prepareWAMessageMedia,
  useMultiFileAuthState,
} from "@whiskeysockets/baileys";
import qrcode from "qrcode-terminal";
import {
  bratTextToSticker,
  createSticker,
  enhanceImage,
  getMessageMedia,
  mediaToGif,
  mediaToMp4,
  readMessageMedia,
  textToSticker,
  transformImage,
  stickerToImage,
} from "./lib/media.js";
import {
  generateImage,
  makeAnime,
  removeBackground,
} from "./lib/providers.js";
import { download, probeUrl, summarizeInfo } from "./lib/downloader.js";
import { makeSoundSticker } from "./lib/sound-sticker.js";
import {
  installSoundStickerPatch,
  registerSound,
  setSoundStickerMode,
} from "./lib/sticker-audio-patch.js";

const PREFIX = process.env.PREFIX ?? ".";
const SOUND_STICKER_SECONDS = Math.max(1, Math.min(30, Number(process.env.SOUND_STICKER_SECONDS ?? 10)));
setSoundStickerMode(process.env.SOUND_STICKER_MODE || "field26");
installSoundStickerPatch();
const OWNER_NUMBER = (process.env.OWNER_NUMBER || "").replace(/\D/g, "");
const PAID_COMMANDS = new Set(["removebg", "imagine", "anime"]);
const AUTH_DIR = path.resolve(process.env.AUTH_DIR || "./sessions");
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const COOLDOWN_MS = 10_000;
const lastCommandAt = new Map();
let activeJobs = 0;
let pairingRequested = false;
let reconnectAttempts = 0;
const logger = pino({ level: process.env.LOG_LEVEL || "info" });

function messageText(message) {
  const content = message.message || {};
  return content.conversation
    || content.extendedTextMessage?.text
    || content.imageMessage?.caption
    || content.videoMessage?.caption
    || content.documentMessage?.caption
    || "";
}

function getQuotedMessage(message) {
  const content = message.message || {};
  const context = content.extendedTextMessage?.contextInfo
    || content.imageMessage?.contextInfo
    || content.videoMessage?.contextInfo;
  return context?.quotedMessage || null;
}

function parseCommand(text) {
  const trimmed = text.trim();
  if (!trimmed.startsWith(PREFIX)) return null;
  const [name = "", ...args] = trimmed.slice(PREFIX.length).trim().split(/\s+/);
  return name ? { name: name.toLowerCase(), args } : null;
}

function normalizeNumber(value) {
  return String(value || "").match(/^\d+/)?.[0] || "";
}

function isOwner(message, sock) {
  if (!OWNER_NUMBER) return false;
  const sender = message.key.fromMe
    ? sock?.user?.id
    : (message.key.participant || message.key.remoteJid);
  return normalizeNumber(sender) === OWNER_NUMBER;
}

function usage() {
  return [
    "🐾 Chloe Bot",
    `🎨 ${PREFIX}sticker / ${PREFIX}s: buat sticker dengan nama paket Stiker punya Chloe`,
    `🖼️ ${PREFIX}toimg: ubah sticker yang dibalas menjadi PNG`,
    `🔎 ${PREFIX}enhance / ${PREFIX}hd: perbesar dan tajamkan gambar`,
    `🌫️ ${PREFIX}blur: beri efek blur pada gambar`,
    `↔️ ${PREFIX}mirror: cerminkan gambar secara horizontal`,
    `🔄 ${PREFIX}rotate [90|180|270]: putar gambar searah jarum jam`,
    `📦 ${PREFIX}compress: ubah gambar menjadi WebP`,
    `🎞️ ${PREFIX}togif: ubah video menjadi file GIF`,
    `🎬 ${PREFIX}tomp4: ubah GIF atau video menjadi MP4`,
    `✂️ ${PREFIX}removebg: hapus latar gambar, perlu API key`,
    `🖌️ ${PREFIX}imagine <deskripsi>: buat gambar, perlu API Replicate`,
    `🌸 ${PREFIX}anime: ubah gambar ke gaya anime, perlu API Replicate`,
    `✍️ ${PREFIX}ttp <teks>: buat sticker tulisan dengan nama paket Stiker punya Chloe`,
    `📥 ${PREFIX}dl <link>: download video, resolusi setinggi sumber, maks 50 MB`,
    `🎵 ${PREFIX}dla <link>: download audio mp3 128 kbps`,
    `🔍 ${PREFIX}info <link>: lihat judul, durasi, resolusi, dan perkiraan ukuran`,
    `🔊 ${PREFIX}sa: balas video bersuara untuk dibuat stiker animasi bersuara`,
    `ℹ️ ${PREFIX}help: tampilkan daftar perintah`,
    `⬛ ${PREFIX}brat <teks>: sticker teks lowercase condensed, tanpa bold, sedikit blur`,
    `🔒 ${PREFIX}removebg, ${PREFIX}imagine, ${PREFIX}anime: owner saja`,
  ].join("\n");
}

function formatDuration(seconds) {
  if (!seconds) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = String(total % 60).padStart(2, "0");
  return hours ? `${hours}:${String(minutes).padStart(2, "0")}:${secs}` : `${minutes}:${secs}`;
}

function safeFileName(title) {
  return String(title).replace(/[^\w\- ]+/g, "").trim().slice(0, 60) || "media";
}

async function reply(sock, jid, text, quoted) {
  await sock.sendMessage(jid, { text }, { quoted });
}

async function sendImage(sock, jid, buffer, caption, quoted) {
  await sock.sendMessage(jid, { image: buffer, caption }, { quoted });
}

async function handleCommand(sock, message, command) {
  const jid = message.key.remoteJid;
  const quotedMedia = getQuotedMessage(message);
  const currentMedia = getMessageMedia(message.message);
  const mediaMessage = currentMedia ? message.message : quotedMedia;
  const { name, args } = command;

  if (PAID_COMMANDS.has(name) && !isOwner(message, sock)) {
    return reply(sock, jid, "Perintah ini hanya bisa dipakai owner.", message);
  }

  if (name === "help" || name === "menu") {
    return reply(sock, jid, usage(), message);
  }

  if (name === "dl" || name === "dla") {
    const url = args[0];
    if (!url) {
      return reply(sock, jid, `Contoh: ${PREFIX}${name} https://www.tiktok.com/@user/video/123`, message);
    }

    const result = await download(url, name === "dla" ? "audio" : "video");
    try {
      const buffer = await fs.readFile(result.file);
      const detail = [
        result.height ? `${result.height}p` : "",
        result.duration ? formatDuration(result.duration) : "",
        `maks ${result.maxMb} MB`,
      ].filter(Boolean).join(" | ");
      const caption = `${result.title.slice(0, 120)}\n${detail}`;
      const fileName = `${safeFileName(result.title)}.${result.ext}`;

      if (result.ext === "mp3") {
        return sock.sendMessage(jid, { audio: buffer, mimetype: "audio/mpeg", fileName }, { quoted: message });
      }
      if (["jpg", "jpeg", "png", "webp"].includes(result.ext)) {
        const mime = result.ext === "jpg" ? "jpeg" : result.ext;
        return sock.sendMessage(jid, { image: buffer, mimetype: `image/${mime}`, caption }, { quoted: message });
      }
      return sock.sendMessage(jid, { video: buffer, mimetype: "video/mp4", fileName, caption }, { quoted: message });
    } finally {
      await result.cleanup();
    }
  }

  if (name === "info") {
    const url = args[0];
    if (!url) return reply(sock, jid, `Contoh: ${PREFIX}info https://www.youtube.com/watch?v=...`, message);

    const { info, url: cleanUrl } = await probeUrl(url);
    const summary = summarizeInfo(info);
    const lines = [
      `*${String(info.title || "Media").slice(0, 120)}*`,
      `Platform: ${new URL(cleanUrl).hostname}`,
    ];
    if (summary.uploader) lines.push(`Uploader: ${summary.uploader}`);
    if (summary.duration) lines.push(`Durasi: ${formatDuration(summary.duration)}`);
    lines.push(
      `Resolusi terbaik: ${summary.bestHeight ? `${summary.bestHeight}p` : "audio saja"}`,
      `Perkiraan ukuran: ${summary.estimateMb === null ? "tidak tersedia" : `${summary.estimateMb.toFixed(1)} MB`}`,
      "",
      `Unduh: ${PREFIX}dl ${cleanUrl}`,
      `Audio: ${PREFIX}dla ${cleanUrl}`,
    );
    return reply(sock, jid, lines.join("\n"), message);
  }

  if (name === "sa") {
    if (!mediaMessage) {
      return reply(sock, jid, "Balas video bersuara lalu kirim .sa.", message);
    }
    const media = await readMessageMedia(mediaMessage, downloadContentFromMessage, MAX_MEDIA_BYTES);
    if (!media.mimetype.startsWith("video/")) {
      throw new Error("Perintah .sa hanya menerima video yang bersuara.");
    }

    const { sticker, audio, duration } = await makeSoundSticker(media.buffer, SOUND_STICKER_SECONDS);
    const preparedAudio = await prepareWAMessageMedia(
      { audio, mimetype: "audio/ogg; codecs=opus", ptt: false, seconds: duration },
      { upload: sock.waUploadToServer },
    );
    const fileSha256 = createHash("sha256").update(sticker).digest();
    registerSound(fileSha256, preparedAudio.audioMessage);
    return sock.sendMessage(jid, { sticker }, { quoted: message });
  }

  if (name === "ttp") {
    const text = args.join(" ").trim();
    if (!text) return reply(sock, jid, `Contoh: ${PREFIX}ttp Halo dunia`, message);
    return sock.sendMessage(jid, { sticker: await textToSticker(text) }, { quoted: message });
  }

  if (name === "brat") {
    const text = args.join(" ").trim();
    if (!text) return reply(sock, jid, `Contoh: ${PREFIX}brat lu sok asik`, message);
    return sock.sendMessage(jid, { sticker: await bratTextToSticker(text) }, { quoted: message });
  }

  if (name === "imagine") {
    const prompt = args.join(" ").trim();
    if (!prompt) return reply(sock, jid, `Contoh: ${PREFIX}imagine kucing memakai topi`, message);
    if (prompt.length > 500) throw new Error("Deskripsi gambar maksimal 500 karakter.");
    const image = await generateImage(prompt);
    return sendImage(sock, jid, image, "Hasil gambar", message);
  }

  if (!["sticker", "s", "toimg", "enhance", "hd", "blur", "mirror", "rotate", "compress", "togif", "tomp4", "removebg", "anime"].includes(name)) {
    return;
  }
  if (!mediaMessage) {
    return reply(sock, jid, "Balas atau kirim media yang sesuai, lalu jalankan perintah.", message);
  }

  const media = await readMessageMedia(mediaMessage, downloadContentFromMessage, MAX_MEDIA_BYTES);
  if (name === "sticker" || name === "s") {
    return sock.sendMessage(jid, { sticker: await createSticker(media.buffer, media.mimetype) }, { quoted: message });
  }
  if (name === "toimg") {
    if (media.mediaType !== "sticker") throw new Error("Perintah toimg hanya menerima sticker. Balas sticker lalu kirim .toimg.");
    return sendImage(sock, jid, await stickerToImage(media.buffer), "Sticker dikonversi menjadi gambar PNG.", message);
  }
  if (name === "enhance" || name === "hd") {
    if (!media.mimetype.startsWith("image/")) throw new Error("Perintah enhance hanya menerima gambar.");
    return sendImage(sock, jid, await enhanceImage(media.buffer), "Gambar diperbesar dan ditajamkan.", message);
  }
  if (["blur", "mirror", "rotate", "compress"].includes(name)) {
    if (!media.mimetype.startsWith("image/")) throw new Error(`Perintah ${name} hanya menerima gambar.`);
    const angle = name === "rotate" ? (args[0] ? Number(args[0]) : 90) : undefined;
    if (name === "rotate" && (!Number.isInteger(angle) || ![90, 180, 270].includes(angle))) {
      throw new Error(`Gunakan ${PREFIX}rotate 90, ${PREFIX}rotate 180, atau ${PREFIX}rotate 270.`);
    }
    const captions = {
      blur: "Efek blur diterapkan.",
      mirror: "Gambar dicerminkan.",
      rotate: `Gambar diputar ${angle} derajat.`,
      compress: "Gambar dikonversi ke WebP.",
    };
    return sendImage(sock, jid, await transformImage(media.buffer, name, angle), captions[name], message);
  }
  if (name === "togif") {
    if (!media.mimetype.startsWith("video/")) throw new Error("Perintah togif hanya menerima video.");
    return sock.sendMessage(jid, {
      document: await mediaToGif(media.buffer),
      mimetype: "image/gif",
      fileName: "chloe.gif",
    }, { quoted: message });
  }
  if (name === "tomp4") {
    return sock.sendMessage(jid, { video: await mediaToMp4(media.buffer), mimetype: "video/mp4" }, { quoted: message });
  }
  if (name === "removebg") {
    if (!media.mimetype.startsWith("image/")) throw new Error("Perintah removebg hanya menerima gambar.");
    return sendImage(sock, jid, await removeBackground(media.buffer, media.mimetype), "Latar belakang dihapus.", message);
  }
  if (name === "anime") {
    if (!media.mimetype.startsWith("image/")) throw new Error("Perintah anime hanya menerima gambar.");
    return sendImage(sock, jid, await makeAnime(media.buffer, media.mimetype), "Hasil konversi anime.", message);
  }
}

async function connect() {
  await fs.mkdir(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version, isLatest } = await fetchLatestWaWebVersion();
  logger.info({ version, isLatest }, "Versi WhatsApp Web yang dipakai.");
  const sock = makeWASocket({
    auth: state,
    version,
    logger,
    browser: ["Chloe Bot", "Chrome", "1.0.0"],
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  sock.ev.on("creds.update", saveCreds);
  sock.ev.on("connection.update", async ({ connection, lastDisconnect, qr }) => {
    if (qr && !process.env.PAIRING_NUMBER) {
      qrcode.generate(qr, { small: true });
      logger.info("Pindai QR di atas dengan WhatsApp tertaut.");
    }
    if (connection === "open") {
      reconnectAttempts = 0;
      logger.info("Chloe Bot terhubung.");
    }
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code === DisconnectReason.loggedOut) {
        logger.error("Sesi WhatsApp berakhir. Hapus sesi lama dan hubungkan ulang.");
        return;
      }
            reconnectAttempts += 1;
      const delayMs = Math.min(3000 * reconnectAttempts, 30000);
      logger.warn({ code, delayMs }, "Koneksi terputus, mencoba menyambungkan kembali.");
      setTimeout(() => connect().catch((error) => logger.error({ err: error }, "Gagal menyambungkan kembali.")), delayMs);
    }
  });

  if (process.env.PAIRING_NUMBER && !state.creds.registered && !pairingRequested) {
    pairingRequested = true;
    setTimeout(async () => {
      try {
        const number = process.env.PAIRING_NUMBER.replace(/\D/g, "");
        if (!number) throw new Error("PAIRING_NUMBER harus berisi kode negara dan nomor telepon.");
        const code = await sock.requestPairingCode(number);
        logger.info({ code }, "Masukkan kode pairing ini di WhatsApp.");
      } catch (error) {
        pairingRequested = false;
        logger.error({ err: error }, "Tidak dapat membuat kode pairing.");
      }
    }, 1500);
  }

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    for (const message of messages) {
      if (!message.message || !message.key.remoteJid || message.key.remoteJid === "status@broadcast") continue;
      if (message.key.fromMe && !isOwner(message, sock)) continue;
      const command = parseCommand(messageText(message));
      if (!command) continue;

      const sender = message.key.participant || message.key.remoteJid;
      const now = Date.now();
      if (now - (lastCommandAt.get(sender) || 0) < COOLDOWN_MS) {
        await reply(sock, message.key.remoteJid, "Tunggu sebentar sebelum menjalankan perintah berikutnya.", message);
        continue;
      }
      if (activeJobs >= 2) {
        await reply(sock, message.key.remoteJid, "Bot sedang memproses permintaan lain. Coba lagi sebentar.", message);
        continue;
      }
      lastCommandAt.set(sender, now);
      activeJobs += 1;
      try {
        await handleCommand(sock, message, command);
      } catch (error) {
        logger.error({ err: error, command: command.name }, "Perintah gagal.");
        await reply(sock, message.key.remoteJid, error.message || "Perintah gagal diproses.", message);
      } finally {
        activeJobs -= 1;
      }
    }
  });
}

if (process.env.PAIRING_NUMBER && (
  !/^\+?[\d\s()-]{8,20}$/.test(process.env.PAIRING_NUMBER)
  || !/^\d{8,15}$/.test(process.env.PAIRING_NUMBER.replace(/\D/g, ""))
)) {
  throw new Error("PAIRING_NUMBER harus berupa nomor internasional, misalnya 628123456789.");
}
if (process.env.PREFIX === "") throw new Error("PREFIX tidak boleh kosong.");

console.log("Chloe Bot siap");

connect().catch((error) => {
  logger.fatal({ err: error }, "Bot tidak dapat dimulai.");
  process.exitCode = 1;
});
