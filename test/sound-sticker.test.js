import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { proto } from "@whiskeysockets/baileys";
import ffmpegPath from "ffmpeg-static";
import sharp from "sharp";
import webpmux from "node-webpmux";
import { makeSoundSticker } from "../lib/sound-sticker.js";
import {
  installSoundStickerPatch,
  registerSound,
  setSoundStickerMode,
} from "../lib/sticker-audio-patch.js";

const run = promisify(execFile);

const audioMessage = {
  mimetype: "audio/ogg; codecs=opus",
  seconds: 2,
  fileLength: 12,
  fileSha256: Buffer.alloc(32, 1),
  fileEncSha256: Buffer.alloc(32, 2),
  mediaKey: Buffer.alloc(32, 3),
  directPath: "/audio/path",
  url: "https://example.com/audio.ogg",
  mediaKeyTimestamp: 1,
};

function stickerMessage(fileSha256) {
  return {
    fileSha256,
    fileEncSha256: Buffer.alloc(32, 4),
    mediaKey: Buffer.alloc(32, 5),
    mimetype: "image/webp",
    width: 512,
    height: 512,
    url: "https://example.com/sticker.webp",
    directPath: "/sticker/path",
    fileLength: 6,
    mediaKeyTimestamp: 1,
  };
}

function encodeSticker(fileSha256) {
  return Buffer.from(proto.Message.encode({ stickerMessage: stickerMessage(fileSha256) }).finish());
}

test("mode field26 menyisipkan AudioMessage ke dalam StickerMessage", () => {
  installSoundStickerPatch("field26");
  const buffer = Buffer.from("stiker");
  const fileSha256 = createHash("sha256").update(buffer).digest();
  registerSound(fileSha256, audioMessage);

  const bytes = encodeSticker(fileSha256);
  const audioBytes = Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish());

  assert.ok(bytes.includes(Buffer.from([210])));
  assert.ok(bytes.includes(audioBytes));
  assert.ok(proto.Message.decode(bytes).stickerMessage);
});

test("mode wrapper134 memindahkan stiker ke field 134", () => {
  installSoundStickerPatch("wrapper134");
  const buffer = Buffer.from("stiker wrapper");
  const fileSha256 = createHash("sha256").update(buffer).digest();
  registerSound(fileSha256, audioMessage);

  const bytes = encodeSticker(fileSha256);
  const decoded = proto.Message.decode(bytes);

  assert.equal(decoded.stickerMessage, null);
  assert.ok(bytes.includes(Buffer.from([0xb2, 0x08])));
  assert.ok(bytes.includes(Buffer.from([0xc0, 0x01, 0x00])));
  assert.ok(bytes.includes(Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish())));

  setSoundStickerMode("field26");
});

test("makeSoundSticker menghasilkan WebP animasi dan audio Ogg/Opus", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "chloe-sa-"));
  try {
    const input = path.join(dir, "video.mp4");
    await run(ffmpegPath, [
      "-y", "-f", "lavfi", "-i", "testsrc=size=128x128:rate=10:duration=2",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
      "-c:v", "libx264", "-c:a", "aac", "-shortest", input,
    ], { maxBuffer: 8 * 1024 * 1024 });

    const result = await makeSoundSticker(await readFile(input), 2);

    assert.equal(result.sticker.toString("ascii", 0, 4), "RIFF");
    assert.equal(result.sticker.toString("ascii", 8, 12), "WEBP");
    assert.ok(result.sticker.length <= 500 * 1024);
    assert.equal(result.audio.toString("ascii", 0, 4), "OggS");
    assert.equal(result.duration, 2);

    const image = new webpmux.Image();
    await image.load(result.sticker);
    assert.ok(image.exif);
    const metadataLength = image.exif.readUInt32LE(14);
    const metadata = JSON.parse(image.exif.subarray(22, 22 + metadataLength).toString("utf8"));
    assert.equal(metadata["sticker-pack-name"], "Stiker punya Chloe");
    assert.equal(metadata["sticker-pack-publisher"], "Chloe Bot");
    assert.ok((await sharp(result.sticker, { animated: true }).metadata()).pages > 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("makeSoundSticker menolak video tanpa audio", async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "chloe-sa-"));
  try {
    const input = path.join(dir, "silent.mp4");
    await run(ffmpegPath, [
      "-y", "-f", "lavfi", "-i", "testsrc=size=128x128:rate=10:duration=1",
      "-c:v", "libx264", input,
    ], { maxBuffer: 8 * 1024 * 1024 });

    const silentVideo = await readFile(input);
    await assert.rejects(
      () => makeSoundSticker(silentVideo, 1),
      /tidak memiliki audio/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
