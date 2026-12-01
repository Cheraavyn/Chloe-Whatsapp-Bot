# Chloe Bot

Bot WhatsApp ber-prefix `.` dengan Baileys. Fitur pemrosesan lokal memakai Sharp dan FFmpeg. Bot menerima perintah dari semua chat yang dapat menghubunginya; batasi atau matikan bot bila tidak ingin layanan dipakai publik.

## Fitur dan perintah

| Perintah | Cara pakai |
| --- | --- |
| `.sticker` atau `.s` | Kirim gambar dengan caption perintah atau balas gambar/video. Metadata paket menampilkan nama “Stiker punya Chloe” di detail sticker; tidak ada tulisan yang ditempel pada gambar. Video dipotong menjadi maksimal 6 detik. |
| `.toimg` | Balas sticker untuk mengubahnya menjadi gambar PNG. Untuk sticker animasi, frame pertama yang digunakan. |
| `.enhance` atau `.hd` | Balas gambar untuk menajamkan dan membatasi sisi panjang hingga 2048 px, dengan pembesaran maksimal 2x. Ini bukan peningkatan resolusi berbasis AI. |
| `.blur` | Balas gambar untuk memberi efek blur. |
| `.mirror` | Balas gambar untuk mencerminkan secara horizontal. |
| `.rotate [90\|180\|270]` | Balas gambar untuk memutar searah jarum jam. Jika sudut tidak ditulis, default-nya 90 derajat. |
| `.compress` | Balas gambar untuk mengubahnya ke WebP kualitas 70 dengan sisi maksimal 1920 px. Ukuran hasil bergantung pada gambar sumber. |
| `.togif` | Balas video untuk membuat file GIF, maksimal 15 detik. |
| `.tomp4` | Balas GIF/video untuk mengubahnya menjadi MP4, maksimal 30 detik. |
| `.removebg` | Balas gambar untuk menghapus latar belakang. Memerlukan API key remove.bg. |
| `.imagine <deskripsi>` | Membuat gambar dengan Replicate. Memerlukan token API dan penggunaan dapat dikenai biaya. |
| `.anime` | Balas gambar untuk mengubahnya ke gaya anime melalui model Replicate. Memerlukan token API dan penggunaan dapat dikenai biaya. |
| `.ttp <teks>` | Membuat sticker teks dengan nama paket “Stiker punya Chloe” di metadata detail sticker. |
| `.brat <teks>` | Membuat sticker teks lowercase hitam dengan `Arial Narrow` regular (tanpa bold), memenuhi lebar latar putih, dan sedikit blur. Maksimal 3 baris. |
| `.dl <link>` | Mengunduh video YouTube, SoundCloud, TikTok, Twitter/X, Facebook, atau Instagram. Resolusi setinggi sumber dengan batas 50 MB. |
| `.dla <link>` | Mengunduh audio dari link tersebut menjadi MP3 128 kbps. |
| `.info <link>` | Menampilkan judul, uploader, durasi, resolusi terbaik, dan perkiraan ukuran tanpa mengunduh. |
| `.sa` | Balas video bersuara untuk membuat stiker animasi yang ikut memutar audio. Audio diambil maksimal 10 detik. |
| `.help` | Menampilkan daftar perintah. |

Perintah `.sticker`, `.toimg`, `.enhance`, `.blur`, `.mirror`, `.rotate`, `.compress`, `.togif`, `.tomp4`, `.ttp`, `.brat`, dan `.sa` diproses lokal tanpa API key. Media masukan dibatasi hingga 8 MB. Video/GIF dan hasil pemrosesan dibatasi agar penggunaan memori dan ukuran kiriman tetap terkendali. Perintah `.removebg`, `.imagine`, dan `.anime` tetap memerlukan layanan API eksternal.

Perintah `.sa` mengubah video yang dibalas menjadi WebP animasi 512×512 di bawah 500 KB dengan audio Ogg/Opus dari video tersebut. Stiker mendapat metadata paket yang sama seperti stiker lain: nama `Stiker punya Chloe` dan publisher `Chloe Bot`. Format stiker bersuara belum dikenal Baileys 6.7.24, jadi bot mempatch encoder protobuf saat mengirim. Mode default `field26`; jika suara tidak muncul di WhatsApp, ganti `SOUND_STICKER_MODE=wrapper134` pada `.env` lalu restart. Ini format tidak resmi dan bisa berubah setelah WhatsApp atau Baileys diperbarui.

Command berbayar `.removebg`, `.imagine`, dan `.anime` hanya bisa dipakai nomor yang tercantum di `OWNER_NUMBER`. Jika `OWNER_NUMBER` kosong, ketiga command itu diblokir untuk semua orang. Command lain, termasuk `.dl`, `.dla`, `.info`, dan `.sa`, tetap terbuka.

Perintah `.dl` dan `.dla` memakai `yt-dlp` dan `ffmpeg` yang terpasang lokal, jadi tidak memerlukan API key. Batas ukurannya 50 MB melalui `DOWNLOAD_MAX_MB`, terpisah dari batas media 8 MB di atas. Instagram story, Facebook, dan sebagian konten lain butuh file `cookies.txt` lewat `COOKIES_PATH`. Hasil video tanpa watermark bergantung pada file asli dari platform, bukan penghapusan watermark paksa.

Nama paket disimpan di metadata WebP sticker, bukan dicetak di artwork. Tampilan detailnya bergantung pada versi WhatsApp yang menerima sticker.

## Jalankan lokal

1. Pasang Node.js 20 atau lebih baru.
2. Dari folder proyek, jalankan `npm install`.
3. Salin `.env.example` menjadi `.env`, lalu isi API key yang diperlukan. Jangan unggah `.env` atau folder `sessions/` ke repositori.
4. Jalankan `npm start`.
5. Untuk QR, pindai QR yang muncul di terminal dari menu **Perangkat tertaut** WhatsApp. Alternatifnya, isi `PAIRING_NUMBER` dengan nomor internasional tanpa tanda `+`, lalu masukkan kode pairing yang tercetak di log.
6. Ketik `.help` dari chat WhatsApp untuk memeriksa bot.

Variabel tambahan: `OWNER_NUMBER` (nomor owner tanpa `+`, untuk command berbayar), `SOUND_STICKER_MODE` (`field26` atau `wrapper134`), `SOUND_STICKER_SECONDS` (default 10), `DOWNLOAD_MAX_MB` (default 50), `DOWNLOAD_TIMEOUT_MS` (default 120000), dan `COOKIES_PATH` (opsional). Restart bot setelah mengubah `.env`.

## Deploy di Enzonic

Gunakan **panel server Node.js generic**, bukan Enzonic Deploy (Git/serverless), karena bot WhatsApp membutuhkan proses WebSocket yang hidup terus.

1. Buat server dengan runtime **Node.js 22** (20 juga didukung). FFmpeg dan `yt-dlp` diunduh saat `npm install`; Sharp memasang binary Linux yang sesuai.
2. Set variabel egg **User Uploaded Files / `USER_UPLOAD` = `true`** jika mengunggah lewat SFTP atau file manager. Tanpa ini egg akan mencoba clone Git repo kosong dan install gagal.
3. Set **Main file = `index.js`**.
4. Set **Startup command**:
   ```bash
   if [ ! -d node_modules ]; then npm install; fi; npm start
   ```
   Ini membuat `npm install` hanya dijalankan sekali, bukan setiap restart.
5. Set **Startup detection string** = `Chloe Bot siap`. Tanpa ini panel dapat menampilkan status "starting" terus karena teks bawaan egg adalah `change this text 1`.
6. Tambahkan variabel di bagian environment variables panel. Jangan mengunggah `.env` atau membagikan log pairing ke orang lain:
   ```text
   PREFIX=.
   LOG_LEVEL=info
   AUTH_DIR=./sessions
   PAIRING_NUMBER=6287882075283
   OWNER_NUMBER=6287882075283
   SOUND_STICKER_MODE=field26
   SOUND_STICKER_SECONDS=10
   DOWNLOAD_MAX_MB=50
   DOWNLOAD_TIMEOUT_MS=120000
   NODE_OPTIONS=--max-old-space-size=320
   ```
   Isi juga `REMOVE_BG_API_KEY`, `REPLICATE_API_TOKEN`, `REPLICATE_IMAGE_MODEL`, dan `REPLICATE_ANIME_MODEL` jika memakai command berbayar. `COOKIES_PATH` hanya diperlukan untuk IG story, Facebook, atau konten yang butuh login. Ganti nomor contoh di atas dengan nomor WhatsApp yang sebenarnya.
7. Upload via SFTP/file manager ke root server (`/home/container`): `index.js`, `lib/`, `package.json`, `package-lock.json`, `.env.example`, dan `README.md`. Jangan upload `node_modules/`, `sessions/`, `temp/`, atau `.env`.
8. Start server. Console akan menampilkan `Chloe Bot siap`, lalu kode pairing setelah beberapa detik. Masukkan kode tersebut di WhatsApp melalui **Perangkat tertaut** → **Taut dengan nomor telepon**. Tunggu log `Chloe Bot terhubung.`
9. Simpan backup folder `sessions/` lewat panel atau SFTP. Setelah restart, bot harus langsung terhubung tanpa pairing ulang.
10. Uji `.help`, `.info <link>`, `.dla`, `.dl`, `.sa`, dan command owner. Periksa bahwa folder `temp/` kembali kosong setelah proses selesai.

Catatan untuk paket free 512 MB / 50% CPU: `NODE_OPTIONS=--max-old-space-size=320` membatasi heap Node agar tidak OOM saat FFmpeg, yt-dlp, dan Sharp berjalan. Beban terberat ada pada `.dl` 50 MB dan `.sa`. Jika server sering restart, turunkan `DOWNLOAD_MAX_MB=30` lewat environment panel; tidak perlu mengubah kode. Matikan bot lokal sebelum memakai sesi di server, karena dua proses aktif dengan nomor sama akan saling mengganti sesi. Jika WhatsApp logout, bot berhenti mencoba reconnect sampai pairing ulang.

Jika panel tidak menyediakan Node.js 20+, proses panjang, atau penyimpanan persisten, tanyakan dukungan tersebut kepada Enzonic sebelum deploy. Jangan mengandalkan sesi WhatsApp yang hanya tersimpan di disk sementara.

## API eksternal dan privasi

- `REMOVE_BG_API_KEY`: kunci API dari remove.bg.
- `REPLICATE_API_TOKEN`: token API Replicate. Model dapat diubah lewat `REPLICATE_IMAGE_MODEL` dan `REPLICATE_ANIME_MODEL`.
- Gambar yang dikirim ke `.removebg` atau `.anime` dikirim ke penyedia tersebut untuk diproses. Prompt `.imagine` juga dikirim ke Replicate. Tinjau ketentuan, privasi, dan biaya penyedia sebelum mengaktifkannya.
- Fitur `.sticker`, `.toimg`, `.enhance`, `.blur`, `.mirror`, `.rotate`, `.compress`, `.togif`, `.tomp4`, dan `.ttp` diproses pada server bot.

## Pemeriksaan

Jalankan `npm test` dan `npm run check` sebelum deploy.
