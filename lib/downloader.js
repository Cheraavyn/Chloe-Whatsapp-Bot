import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpegPath from 'ffmpeg-static'
import youtubeDl from 'youtube-dl-exec'

const runFfmpeg = promisify(execFile)
const TEMP_DIR = path.join(process.cwd(), 'temp')
const MAX_MB = Math.max(1, Number(process.env.DOWNLOAD_MAX_MB ?? 50))
const MAX_BYTES = MAX_MB * 1024 * 1024
const TIMEOUT = Math.max(1000, Number(process.env.DOWNLOAD_TIMEOUT_MS ?? 120000))
const COOKIES = process.env.COOKIES_PATH?.trim() || null
const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp'])

const HOSTS = [
  'youtube.com',
  'youtu.be',
  'soundcloud.com',
  'tiktok.com',
  'twitter.com',
  'x.com',
  'facebook.com',
  'fb.watch',
  'instagram.com'
]

export class DownloadError extends Error {}

export function parseUrl(input) {
  const value = typeof input === 'string' ? input.trim() : ''
  let url
  try {
    url = new URL(value)
  } catch {
    throw new DownloadError('Link tidak valid. Kirim URL yang diawali http:// atau https://')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new DownloadError('Link tidak valid. Kirim URL yang diawali http:// atau https://')
  }

  const host = url.hostname.replace(/^www\./, '').toLowerCase()
  const supported = HOSTS.some((item) => host === item || host.endsWith(`.${item}`))
  if (!supported) {
    throw new DownloadError('Platform ini belum didukung. Yang didukung: YouTube, SoundCloud, TikTok, Twitter/X, Facebook, Instagram.')
  }
  return url.toString()
}

function baseFlags() {
  return {
    noPlaylist: true,
    noWarnings: true,
    ffmpegLocation: ffmpegPath,
    ...(COOKIES ? { cookies: COOKIES } : {})
  }
}

function estimateBytes(format, duration) {
  const known = format.filesize ?? format.filesize_approx
  if (known) return known
  const bitrate = format.tbr || format.abr
  if (bitrate && duration) return (bitrate * 1000 * duration) / 8
  return null
}

export function pickFormat(info, maxBytes = MAX_BYTES) {
  const duration = info.duration || 0
  const audio = (info.formats || [])
    .filter((format) => format.url && format.vcodec === 'none' && format.acodec !== 'none')
    .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0))[0]

  const candidates = []
  for (const video of info.formats || []) {
    if (!video.url || video.vcodec === 'none' || !video.height) continue

    let parts
    if (video.acodec === 'none') {
      if (!audio) continue
      parts = [video, audio]
    } else {
      parts = [video]
    }

    const sizes = parts.map((part) => estimateBytes(part, duration))
    const size = sizes.every((value) => value !== null) ? sizes.reduce((a, b) => a + b, 0) : null
    candidates.push({
      selector: parts.map((part) => part.format_id).join('+'),
      height: video.height,
      bitrate: parts.reduce((sum, part) => sum + (part.tbr || part.abr || 0), 0),
      size
    })
  }

  candidates.sort((a, b) => b.height - a.height || b.bitrate - a.bitrate)
  const chosen = candidates.find((candidate) => candidate.size !== null && candidate.size <= maxBytes) || candidates[0]
  if (!chosen) throw new DownloadError('Format video tidak ditemukan untuk link ini.')
  return chosen
}

function friendly(error) {
  if (error instanceof DownloadError) return error
  const raw = `${error.stderr || error.message || ''}`
  const text = raw.toLowerCase()
  const lastLine = raw.split('\n').map((line) => line.trim()).filter(Boolean).pop() || 'Gagal mengunduh.'

  if (text.includes('unsupported url')) return new DownloadError('Link ini belum didukung oleh yt-dlp.')
  if (text.includes('sign in') || text.includes('login') || text.includes('cookie') || text.includes('private')) {
    return new DownloadError('Konten ini butuh login. Isi COOKIES_PATH di .env dengan file cookies.txt.')
  }
  if (text.includes('video unavailable')) return new DownloadError('Video tidak tersedia atau sudah dihapus.')
  if (text.includes('timed out') || text.includes('etimedout')) return new DownloadError('Download timeout. Coba lagi nanti.')
  return new DownloadError(`Gagal mengunduh: ${lastLine.slice(0, 160)}`)
}

async function fetchFile(url, mode, info, produced) {
  const id = randomUUID()
  await mkdir(TEMP_DIR, { recursive: true })
  const template = path.join(TEMP_DIR, `${id}.%(ext)s`)
  let chosen = null

  if (mode === 'audio') {
    await youtubeDl(url, {
      ...baseFlags(),
      format: 'bestaudio/best',
      extractAudio: true,
      audioFormat: 'mp3',
      audioQuality: '128K',
      output: template
    }, { timeout: TIMEOUT, killSignal: 'SIGKILL' })
  } else {
    chosen = pickFormat(info)
    await youtubeDl(url, {
      ...baseFlags(),
      format: chosen.selector,
      mergeOutputFormat: 'mp4',
      output: template
    }, { timeout: TIMEOUT, killSignal: 'SIGKILL' })
  }

  const names = (await readdir(TEMP_DIR)).filter((name) => name.startsWith(`${id}.`))
  if (!names.length) throw new DownloadError('File hasil download tidak ditemukan.')

  const files = await Promise.all(names.map((name) => {
    const file = path.join(TEMP_DIR, name)
    return stat(file).then((details) => ({ file, size: details.size }))
  }))
  files.sort((a, b) => b.size - a.size)
  produced.push(...files.map((item) => item.file))

  return {
    file: files[0].file,
    ext: path.extname(files[0].file).slice(1).toLowerCase(),
    height: chosen?.height || 0
  }
}

async function shrinkVideo(file, sourceHeight, duration, produced) {
  const ladder = [...new Set([sourceHeight, 1080, 720, 480].filter((height) => height > 0 && height <= sourceHeight))]
    .sort((a, b) => b - a)
  const bitrate = Math.max(250, Math.floor((MAX_BYTES * 8 * 0.9) / (Math.max(duration, 10) * 1000)) - 128)

  for (const height of ladder) {
    const out = file.replace(/\.[^.]+$/, `.${height}.mp4`)
    await runFfmpeg(ffmpegPath, [
      '-y', '-i', file,
      '-vf', `scale=-2:${height}`,
      '-c:v', 'libx264', '-preset', 'veryfast', '-b:v', `${bitrate}k`,
      '-c:a', 'aac', '-b:a', '96k',
      '-movflags', '+faststart', out
    ], { maxBuffer: 8 * 1024 * 1024 })
    produced.push(out)
    if ((await stat(out)).size <= MAX_BYTES) return { file: out, ext: 'mp4', height }
  }

  throw new DownloadError(`Video masih lebih dari ${MAX_MB} MB setelah dikompres.`)
}

async function shrinkAudio(file, produced) {
  const out = file.replace(/\.[^.]+$/, '.64k.mp3')
  await runFfmpeg(ffmpegPath, ['-y', '-i', file, '-vn', '-c:a', 'libmp3lame', '-b:a', '64k', out], {
    maxBuffer: 8 * 1024 * 1024
  })
  produced.push(out)
  if ((await stat(out)).size > MAX_BYTES) throw new DownloadError(`Audio masih lebih dari ${MAX_MB} MB.`)
  return { file: out, ext: 'mp3' }
}

export async function probeUrl(input) {
  const url = parseUrl(input)
  try {
    const info = await youtubeDl(url, {
      ...baseFlags(),
      dumpSingleJson: true,
      skipDownload: true
    }, { timeout: Math.min(TIMEOUT, 30000), killSignal: 'SIGKILL' })
    return { url, info }
  } catch (error) {
    throw friendly(error)
  }
}

export function summarizeInfo(info) {
  const bestHeight = (info.formats || []).reduce((max, format) => Math.max(max, format.height || 0), 0)
  let estimate = null
  try {
    estimate = pickFormat(info)
  } catch {
    estimate = null
  }
  return {
    uploader: info.uploader || info.channel || info.artist || '',
    duration: info.duration || 0,
    bestHeight,
    estimateMb: estimate?.size ? estimate.size / 1024 / 1024 : null
  }
}

export async function download(input, mode = 'video') {
  const produced = []

  try {
    const { url, info } = await probeUrl(input)

    const fetched = await fetchFile(url, mode, info, produced)
    let { file, ext, height } = fetched
    const size = (await stat(file)).size

    if (size > MAX_BYTES) {
      if (mode === 'video' && !IMAGE_EXT.has(ext)) {
        const shrunk = await shrinkVideo(file, height, info.duration || 0, produced)
        file = shrunk.file
        ext = shrunk.ext
        height = shrunk.height
      } else if (ext === 'mp3') {
        const shrunk = await shrinkAudio(file, produced)
        file = shrunk.file
        ext = shrunk.ext
      } else {
        throw new DownloadError(`Ukuran ${(size / 1024 / 1024).toFixed(1)} MB melebihi batas ${MAX_MB} MB.`)
      }
    }

    return {
      file,
      ext,
      height,
      title: info.title || 'media',
      duration: info.duration || 0,
      maxMb: MAX_MB,
      cleanup: async () => {
        await Promise.all(produced.map((item) => unlink(item).catch(() => {})))
      }
    }
  } catch (error) {
    await Promise.all(produced.map((item) => unlink(item).catch(() => {})))
    throw friendly(error)
  }
}
