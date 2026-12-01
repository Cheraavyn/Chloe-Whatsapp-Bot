import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import webpmux from "node-webpmux";
import {
  bratTextToSticker,
  createSticker,
  createBratStickerSvg,
  createStickerSvg,
  enhanceImage,
  getMessageMedia,
  mediaToGif,
  mediaToMp4,
  readMessageMedia,
  runFfmpeg,
  STICKER_PACK_NAME,
  stickerToImage,
  textToSticker,
  transformImage,
} from "../lib/media.js";

async function readStickerMetadata(buffer) {
  const image = new webpmux.Image();
  await image.load(buffer);
  const exif = image.exif;
  assert.ok(exif);
  const metadataLength = exif.readUInt32LE(14);
  return JSON.parse(exif.subarray(22, 22 + metadataLength).toString("utf8"));
}

test("SVG text stickers escape markup characters", () => {
  const svg = createStickerSvg("<Chloe & friends>");
  assert.match(svg, /&lt;Chloe &amp; friends&gt;/);
  assert.doesNotMatch(svg, /<Chloe/);
});

test("Brat stickers use lowercase full-width condensed text on white", async () => {
  const svg = createBratStickerSvg("BrAt");
  assert.match(svg, /fill="#ffffff"/);
  assert.match(svg, /fill="#000000"/);
  assert.match(svg, /text-anchor="middle"/);
  assert.match(svg, /Arial Narrow/);
  assert.match(svg, /font-weight="400"/);
  assert.doesNotMatch(svg, /font-weight="700"/);
  assert.match(svg, />brat</);
  assert.doesNotMatch(svg, /BrAt/);
  assert.doesNotMatch(svg, /stroke=/);

  const sticker = await bratTextToSticker("BrAt");
  assert.equal((await readStickerMetadata(sticker))["sticker-pack-name"], STICKER_PACK_NAME);
  const raw = await sharp(sticker).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = raw.info.width;
  let maxX = 0;
  for (let y = 0; y < raw.info.height; y += 1) {
    for (let x = 0; x < raw.info.width; x += 1) {
      const offset = (y * raw.info.width + x) * raw.info.channels;
      if (raw.data[offset] < 200 || raw.data[offset + 1] < 200 || raw.data[offset + 2] < 200) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
      }
    }
  }
  assert.ok(maxX - minX + 1 > 400, `lebar teks: ${maxX - minX + 1}`);
  const pixel = await sharp(sticker).extract({ left: 0, top: 0, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.ok(pixel.every((channel) => channel > 240));
});

test("text sticker rejects empty and oversized text", () => {
  assert.throws(() => createStickerSvg("  "), /tidak boleh kosong/);
  assert.throws(() => createStickerSvg("x".repeat(141)), /maksimal 140/);
  assert.equal((createStickerSvg("x".repeat(36)).match(/<text /g) || []).length, 2);
});

test("sticker brand text is WhatsApp sticker-pack metadata, not artwork", async () => {
  assert.equal(STICKER_PACK_NAME, "Stiker punya Chloe");
  const image = await sharp({
    create: { width: 64, height: 64, channels: 4, background: "#f05" },
  }).png().toBuffer();
  const sticker = await createSticker(image, "image/png");
  const metadata = await readStickerMetadata(sticker);
  assert.equal(metadata["sticker-pack-name"], STICKER_PACK_NAME);
  assert.equal(metadata["sticker-pack-publisher"], "Chloe Bot");
  const pixel = await sharp(sticker).extract({ left: 256, top: 480, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.ok(pixel[0] > 200);

  const textSticker = await textToSticker("Chloe");
  const textMetadata = await readStickerMetadata(textSticker);
  assert.equal(textMetadata["sticker-pack-name"], STICKER_PACK_NAME);
});

test("Sharp creates bounded WebP stickers and FFmpeg converts media", async () => {
  const image = await sharp({
    create: { width: 64, height: 64, channels: 4, background: "#f05" },
  }).png().toBuffer();
  const sticker = await createSticker(image, "image/png");
  assert.equal(sticker.subarray(0, 4).toString(), "RIFF");
  assert.ok(sticker.length <= 500 * 1024);
  const unmarkedPixel = await sharp(sticker).extract({ left: 256, top: 480, width: 1, height: 1 }).removeAlpha().raw().toBuffer();
  assert.ok(unmarkedPixel[0] > 200);
  assert.ok((await textToSticker("Chloe")).length > 0);
  const converted = await stickerToImage(sticker);
  assert.equal(converted.subarray(1, 4).toString(), "PNG");

  const frameBytes = 64 * 64 * 3;
  const rawVideo = Buffer.alloc(frameBytes * 10);
  for (let frame = 0; frame < 10; frame += 1) {
    rawVideo.fill(40 + frame * 20, frame * frameBytes, (frame + 1) * frameBytes);
  }
  const video = await runFfmpeg(rawVideo, [
    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p",
    "-movflags", "+faststart", "-f", "mp4", "pipe:1",
  ], 30_000, 12 * 1024 * 1024, [
    "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x64", "-framerate", "10",
  ]);
  const animatedSticker = await createSticker(video, "video/mp4");
  assert.equal(animatedSticker.subarray(0, 4).toString(), "RIFF");
  assert.ok(animatedSticker.length <= 500 * 1024);
  assert.equal((await readStickerMetadata(animatedSticker))["sticker-pack-name"], STICKER_PACK_NAME);
  const stickerMetadata = await sharp(animatedSticker, { animated: true }).metadata();
  assert.equal(stickerMetadata.pages, 10);
  assert.deepEqual(stickerMetadata.delay, Array(10).fill(100));
  const gif = await mediaToGif(video);
  assert.equal(gif.subarray(0, 3).toString(), "GIF");
  const mp4 = await mediaToMp4(video);
  assert.equal(mp4.subarray(4, 8).toString(), "ftyp");
});

test("image enhancement respects EXIF rotation", async () => {
  const input = await sharp({
    create: { width: 80, height: 40, channels: 3, background: "#f05" },
  }).jpeg().withMetadata({ orientation: 6 }).toBuffer();
  const output = await enhanceImage(input);
  const dimensions = await sharp(output).metadata();
  assert.equal(dimensions.width, 80);
  assert.equal(dimensions.height, 160);
});

test("local image effects return WebP and rotate to the expected dimensions", async () => {
  const input = await sharp({
    create: { width: 80, height: 40, channels: 3, background: "#f05" },
  }).png().toBuffer();
  const rotated = await transformImage(input, "rotate", 90);
  const rotatedMetadata = await sharp(rotated).metadata();
  assert.equal(rotatedMetadata.format, "webp");
  assert.equal(rotatedMetadata.width, 40);
  assert.equal(rotatedMetadata.height, 80);

  for (const operation of ["blur", "mirror", "compress"]) {
    const output = await transformImage(input, operation);
    assert.equal((await sharp(output).metadata()).format, "webp");
  }
  await assert.rejects(transformImage(input, "rotate", 45), /90, 180, atau 270/);
});

test("FFmpeg accepts input pipe closure after it has produced its bounded output", async () => {
  const rawFrames = Buffer.alloc(64 * 64 * 3 * 100, 128);
  const image = await runFfmpeg(rawFrames, [
    "-frames:v", "1", "-c:v", "mjpeg", "-f", "image2pipe", "pipe:1",
  ], 30_000, 12 * 1024 * 1024, [
    "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "64x64", "-framerate", "10",
  ]);
  assert.equal(image[0], 0xff);
  assert.equal(image[1], 0xd8);
});

test("media reader unwraps quoted-style wrappers and enforces size cap", async () => {
  const message = {
    ephemeralMessage: {
      message: { imageMessage: { mimetype: "image/png" } },
    },
  };
  assert.equal(getMessageMedia(message).mimetype, "image/png");

  const download = async function* () {
    yield Buffer.from("123");
    yield Buffer.from("456");
  };
  await assert.rejects(readMessageMedia(message, download, 5), /melebihi batas 1 MB/);
});

test("media reader downloads stickers using Baileys sticker media type", async () => {
  const message = { stickerMessage: { mimetype: "image/webp" } };
  let downloadedType;
  const download = async function* (_media, type) {
    downloadedType = type;
    yield Buffer.from("sticker");
  };
  const result = await readMessageMedia(message, download, 1024);
  assert.equal(downloadedType, "sticker");
  assert.equal(result.mediaType, "sticker");
});
