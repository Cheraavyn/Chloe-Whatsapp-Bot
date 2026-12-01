import { proto } from "@whiskeysockets/baileys";

const STICKER_AUDIO_TAG = (26 << 3) | 2;
const PREMIUM_TAG = (24 << 3) | 0;
const SOUND_STICKER_TAG = (134 << 3) | 2;
const INNER_MESSAGE_FIELD = 1;
const STICKER_FIELD = 26;
const TTL_MS = 60 * 60 * 1000;
const MAX_ENTRIES = 200;
const MODES = new Set(["field26", "wrapper134"]);

const STICKER_PATCHED = Symbol.for("chloebot.sound-sticker.sticker");
const MESSAGE_PATCHED = Symbol.for("chloebot.sound-sticker.message");

let mode = "field26";
const pending = new Map();

export function setSoundStickerMode(next) {
  if (!MODES.has(next)) throw new Error(`SOUND_STICKER_MODE tidak dikenal: ${next}`);
  mode = next;
}

export function getSoundStickerMode() {
  return mode;
}

export function registerSound(fileSha256, audioMessage) {
  const key = Buffer.from(fileSha256).toString("base64");
  const bytes = Buffer.from(proto.Message.AudioMessage.encode(audioMessage).finish());
  pending.set(key, { bytes, expires: Date.now() + TTL_MS });

  if (pending.size > MAX_ENTRIES) {
    const now = Date.now();
    for (const [entryKey, entry] of pending) {
      if (entry.expires <= now) pending.delete(entryKey);
    }
  }
}

export function unregisterSound(fileSha256) {
  pending.delete(Buffer.from(fileSha256).toString("base64"));
}

function audioFor(sticker) {
  if (!sticker?.fileSha256) return null;
  const key = Buffer.from(sticker.fileSha256).toString("base64");
  const entry = pending.get(key);
  if (!entry) return null;
  if (entry.expires <= Date.now()) {
    pending.delete(key);
    return null;
  }
  return entry.bytes;
}

function varint(value) {
  const bytes = [];
  let current = value;
  while (current > 0x7f) {
    bytes.push((current & 0x7f) | 0x80);
    current = Math.floor(current / 128);
  }
  bytes.push(current);
  return Buffer.from(bytes);
}

function bytesField(field, bytes) {
  const payload = Buffer.from(bytes);
  return Buffer.concat([varint((field << 3) | 2), varint(payload.length), payload]);
}

function patchStickerEncode() {
  const Sticker = proto.Message.StickerMessage;
  if (Sticker.encode[STICKER_PATCHED]) return;

  const original = Sticker.encode;
  const patched = function (message, writer) {
    const result = original.call(this, message, writer);
    const audio = audioFor(message);
    if (audio) {
      if (mode === "wrapper134") result.uint32(PREMIUM_TAG).uint32(0);
      result.uint32(STICKER_AUDIO_TAG).bytes(audio);
    }
    return result;
  };
  patched[STICKER_PATCHED] = true;
  Sticker.encode = patched;
}

function patchMessageEncode() {
  const Message = proto.Message;
  if (Message.encode[MESSAGE_PATCHED]) return;

  const original = Message.encode;
  const patched = function (message, writer) {
    if (mode === "wrapper134" && message?.stickerMessage && audioFor(message.stickerMessage)) {
      const copy = { ...message };
      delete copy.stickerMessage;
      const result = original.call(this, copy, writer);
      const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(message.stickerMessage).finish());
      const inner = bytesField(STICKER_FIELD, stickerBytes);
      return result.uint32(SOUND_STICKER_TAG).bytes(bytesField(INNER_MESSAGE_FIELD, inner));
    }
    return original.call(this, message, writer);
  };
  patched[MESSAGE_PATCHED] = true;
  Message.encode = patched;
}

export function installSoundStickerPatch(initialMode = mode) {
  setSoundStickerMode(initialMode);
  patchStickerEncode();
  patchMessageEncode();
}
