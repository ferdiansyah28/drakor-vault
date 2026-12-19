# DrakorVault — Arsip K-Drama & Film Pribadi (AsianWiki Live)

Website interaktif untuk menyimpan, memfilter, menilai, dan menambah koleksi drakor & film Korea kapan pun — **terhubung langsung ke [AsianWiki](https://asianwiki.com)** untuk menarik poster, sinopsis, tahun, network, episode, sutradara, pemain, dan rating secara otomatis.

Siap dijalankan secara **lokal** (`start.bat`) maupun **online di Vercel**!

## Struktur Proyek

```
drakor-vault/
├── public/                 # Frontend statis + 190 poster & database awal
│   ├── index.html
│   ├── styles.css
│   ├── app.js              # Mendukung Mode Lokal & Mode Vercel otomatis
│   ├── favicon.svg
│   ├── data/dramas.json    # 191 judul bawaan (190 tersinkron AsianWiki)
│   └── posters/            # 190 poster resmi dari AsianWiki
├── api/                    # Vercel Serverless Functions (live AsianWiki)
│   ├── _asianwiki.js       # Helper scraper & parser AsianWiki (Node ESM)
│   ├── asianwiki/
│   │   ├── search.js       # POST /api/asianwiki/search
│   │   └── fetch.js        # POST /api/asianwiki/fetch
│   ├── poster-proxy.js     # GET /api/poster-proxy?url=...
│   └── health.js           # GET /api/health
├── server.py               # Server lokal Python (simpan permanen ke JSON & posters/)
├── asianwiki.py            # Scraper AsianWiki lokal (via curl.exe)
├── start.bat               # Peluncur cepat Windows
├── vercel.json             # Konfigurasi Vercel
└── package.json            # Konfigurasi ESM untuk Vercel API
```

## Cara Menjalankan Lokal

1. Klik dua kali **`start.bat`** (atau jalankan `python server.py --port 8765`).
2. Buka `http://127.0.0.1:8765`.
3. Semua perubahan & poster baru otomatis tersimpan di `public/data/dramas.json` dan `public/posters/`.

## Cara Push ke GitHub & Deploy ke Vercel

1. Buat repository baru di GitHub (misal: `drakor-vault`, biarkan kosong tanpa README).
2. Buka terminal di folder proyek `drakor-vault`, lalu jalankan:
   ```bash
   git init -b main
   git add .
   git commit -m "Initial commit: DrakorVault"
   git remote add origin https://github.com/USERNAME_KAMU/drakor-vault.git
   git push -u origin main
   ```
3. Buka [vercel.com](https://vercel.com), login dengan GitHub, klik **Add New → Project**, pilih repo `drakor-vault`.
4. Di pengaturan Vercel:
   - **Framework Preset:** `Other`
   - **Output Directory:** `public` (otomatis terbaca dari `vercel.json`)
   - **Build Command:** kosongkan saja
5. Klik **Deploy** — selesai! Website langsung online di `https://drakor-vault.vercel.app`.

### Catatan Mode Vercel
- 191 judul + 190 poster bawaan langsung tampil cepat lewat CDN Vercel.
- Semua tambahan drakor baru, rating, favorit, rewatch, status, dan catatan di Vercel tersimpan otomatis di `localStorage` browser kamu. Gunakan tombol **Export Backup JSON** / **Import Backup JSON** di popup `AsianWiki` untuk pindah device atau menyimpan cadangan.
- Live auto-fill AsianWiki di Vercel berjalan lewat Serverless Functions (`api/`). Jika sewaktu-waktu server cloud dibatasi oleh Cloudflare AsianWiki, kamu tetap bisa menambah poster/sinopsis manual atau menambahkannya lewat `start.bat` lokal lalu push `public/data/dramas.json` + `public/posters/` ke GitHub (Vercel akan otomatis redeploy).

## Shortcut Keyboard

- `/` — fokus ke kolom pencarian
- `N` — buka form Tambah Drakor (AsianWiki Auto-Fill)
- `Esc` — tutup modal
