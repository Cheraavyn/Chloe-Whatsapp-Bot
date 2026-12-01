import assert from "node:assert/strict";
import test from "node:test";
import { DownloadError, parseUrl, pickFormat, probeUrl, summarizeInfo } from "../lib/downloader.js";

test("parseUrl menerima platform yang didukung", () => {
  assert.match(parseUrl("https://www.tiktok.com/@user/video/123"), /^https:\/\/www\.tiktok\.com\//);
  assert.match(parseUrl("https://youtu.be/abc"), /youtu\.be/);
  assert.match(parseUrl("https://vm.tiktok.com/Zabc/"), /vm\.tiktok\.com/);
});

test("parseUrl menolak link di luar daftar", () => {
  assert.throws(() => parseUrl("https://example.com/video"), DownloadError);
  assert.throws(() => parseUrl("bukan-link"), DownloadError);
  assert.throws(() => parseUrl("ftp://youtube.com/x"), DownloadError);
});

test("probeUrl menolak host di luar daftar sebelum memanggil yt-dlp", async () => {
  await assert.rejects(() => probeUrl("https://example.com/video"), DownloadError);
  await assert.rejects(() => probeUrl(""), DownloadError);
});

test("pickFormat mengambil resolusi tertinggi yang masuk batas ukuran", () => {
  const info = {
    duration: 100,
    formats: [
      { format_id: "v1080", url: "v", vcodec: "h264", acodec: "none", height: 1080, tbr: 5000 },
      { format_id: "v720", url: "v", vcodec: "h264", acodec: "none", height: 720, tbr: 2000 },
      { format_id: "audio", url: "a", vcodec: "none", acodec: "mp4a", abr: 128 },
    ],
  };

  const chosen = pickFormat(info, 30 * 1024 * 1024);
  assert.equal(chosen.selector, "v720+audio");
  assert.equal(chosen.height, 720);
  assert.equal(pickFormat(info, 100 * 1024 * 1024).height, 1080);
});

test("summarizeInfo menangani sumber audio saja", () => {
  const summary = summarizeInfo({
    duration: 200,
    uploader: "Artis",
    formats: [{ format_id: "a", url: "a", vcodec: "none", acodec: "mp3", abr: 128 }],
  });
  assert.equal(summary.bestHeight, 0);
  assert.equal(summary.uploader, "Artis");
  assert.equal(summary.duration, 200);
  assert.equal(summary.estimateMb, null);
});
