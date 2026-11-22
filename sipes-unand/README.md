# SIPES UNAND

## Menjalankan aplikasi lokal

Persyaratan: Node.js/npm dan Docker Desktop dengan Docker Compose aktif.

1. Jika `backend\.env` belum ada, salin template:

   ```powershell
   Copy-Item .env.example backend\.env
   ```
   Isi `JWT_SECRET`, `POSTGRES_PASSWORD`, dan `APP_DB_PASSWORD` dengan nilai acak yang berbeda. Buat tiap nilai dengan:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"
   ```
2. Buat skema PostgreSQL dan data demo. Data yang sudah ada tidak dihapus; akun runtime disiapkan terpisah dari akun bootstrap:

   ```powershell
   npm run setup:db
   ```
   Untuk database lokal yang sudah diinisialisasi, jalankan ulang `npm run setup:db` agar kapasitas armada diperbarui menjadi 20 kantong; seed mempertahankan data operasional.
3. Jalankan aplikasi dalam Docker:

   ```powershell
   npm run dev
   ```
   Buka `http://localhost:8080`; API tersedia di `http://localhost:8080/api/health`. Image aplikasi dibangun dari kode terkini. Setelah mengubah kode, hentikan (`Ctrl+C`) dan jalankan ulang `npm run dev` untuk membangun image baru.
   Jika build menampilkan `EIDLETIMEOUT` saat `npm ci`, tahap instalasi dependency sekarang memakai cache npm dan retry dengan timeout lebih panjang. Jalankan ulang `npm run dev`; bila masih gagal, periksa koneksi internet Docker Desktop ke `registry.npmjs.org:443`.
4. Hentikan layanan dengan `Ctrl+C`. Data PostgreSQL dan foto tetap tersimpan di volume Docker. `npm run db:down` hanya menghentikan PostgreSQL.

Untuk memindahkan database SQLite lain yang sudah berisi data, mulai PostgreSQL dan terapkan migrasi dahulu:

```powershell
npm run db:up
npm run deploy:local
docker compose --env-file backend/.env run --rm --no-deps -v "D:\path\ke\dev.db:/data/dev.db:ro" app node src/prisma/migrate-sqlite.js --source /data/dev.db
```

Ganti path dengan lokasi file SQLite sumber. Importer menyalin seluruh record dalam satu transaksi hanya jika PostgreSQL masih kosong; file SQLite sumber tidak diubah. Jangan jalankan seed sebelum impor.

## Menguji image deployment lokal

Untuk menjalankan image produksi di latar belakang:

```powershell
npm run deploy:local
```

Buka `http://localhost:8080`. Image otomatis menerapkan migrasi Prisma saat startup. Docker Compose menyimpan database dan foto di volume persisten. Perintah `docker compose --env-file backend/.env down` tidak menghapus volume; **jangan gunakan `down -v` kecuali memang ingin menghapus semua data**.

## Deployment publik: Vercel + Render + Neon

Arsitektur ini menempatkan frontend pada Vercel, backend Express pada Render, PostgreSQL pada Neon, dan berkas unggahan pada persistent disk Render. Backend tetap berjalan sebagai layanan persisten sehingga batas waktu penugasan dan berkas foto tidak bergantung pada filesystem sementara atau siklus hidup fungsi serverless. Aplikasi berada di subfolder `sipes-unand` pada repository; Blueprint Render tersedia di `sipes-unand/render.yaml`.

1. **Siapkan Neon.** Buat project dan database PostgreSQL. Salin connection string direct (bukan pooled) dengan SSL aktif; simpan sebagai `DATABASE_URL` di Render dan jangan masukkan ke Git.
2. **Deploy frontend di Vercel.** Import repository, atur Root Directory ke `sipes-unand/frontend`, framework preset Vite, build command `npm run build`, dan output directory `dist`. Atur `VITE_API_URL` ke URL publik backend Render (contoh template ada di `sipes-unand/frontend/.env.example`). Vercel memberi hostname HTTPS seperti `nama-proyek.vercel.app`; catat origin tersebut tanpa path maupun garis miring di akhir.
3. **Buat backend Render.** Buat Blueprint dari repository dan pilih file `sipes-unand/render.yaml`. Blueprint menyiapkan Docker Web Service, health check, dan persistent disk 1 GB untuk foto. Persistent disk memerlukan paket Render berbayar. Masukkan environment variables rahasia saat diminta:
   - `DATABASE_URL`: direct connection string Neon.
   - `JWT_SECRET`: nilai acak minimal 32 karakter; buat dengan `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`.
   - `FRONTEND_ORIGIN`: origin Vercel, misalnya `https://nama-proyek.vercel.app`.
   - `VAPID_PUBLIC_KEY` dan `VAPID_PRIVATE_KEY`: pasangan VAPID yang sama dan tetap untuk aplikasi. Private key hanya disimpan di environment Render; jangan masukkan ke Git atau Vercel.
   - `VAPID_SUBJECT`: `mailto:` diikuti email kontak aktif, misalnya `mailto:admin@unand.ac.id`. Email pribadi juga dapat digunakan.
   - `INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_PASSWORD` (minimal 16 karakter), `INITIAL_ADMIN_NAME`, dan `INITIAL_ADMIN_PHONE`: kredensial bootstrap admin; gunakan password unik.
4. **Seed pertama kali.** Setelah Render berstatus healthy dan migrasi otomatis selesai, buka Shell untuk service `sipes-api` dan jalankan `node src/prisma/seed.js`. Perintah ini mengisi referensi gedung/armada dan membuat admin awal pada database kosong. Setelah berhasil, hapus keempat variabel `INITIAL_ADMIN_*` dari environment Render agar password bootstrap tidak tertinggal.
5. **Hubungkan frontend ke API.** Di Vercel Project Settings → Environment Variables, set `VITE_API_URL` ke URL publik Render, misalnya `https://sipes-api.onrender.com` (tanpa garis miring akhir), lalu redeploy. Foto profil dan bukti akan dimuat dari host API ini.
6. **Uji sebelum operasional.** Buka URL Vercel, login dengan admin awal, daftarkan akun sopir beserta armadanya dan setujui pendaftaran tersebut. Login dari perangkat HTTPS dan aktifkan **Notifikasi tugas**. Pastikan izin browser diberikan. Uji satu laporan hingga notifikasi diterima; uji juga unggah foto dan pastikan foto tetap tersedia setelah service Render di-restart.

Gunakan origin production Vercel di `FRONTEND_ORIGIN`; preview deployment Vercel yang berasal dari origin lain tidak diizinkan oleh CORS. Jika memakai domain sendiri, hubungkan di Vercel lalu perbarui `FRONTEND_ORIGIN` di Render ke origin domain HTTPS tersebut. Jangan membuka database Neon langsung ke publik, jangan membagikan secret di chat, dan siapkan backup database serta persistent disk sebelum data operasional dimasukkan.

## Deployment publik di VPS

Konfigurasi sudah menyiapkan PostgreSQL, backend, frontend hasil build, volume foto persisten, dan Caddy untuk HTTPS otomatis. Untuk dipublikasikan, gunakan VPS dengan Docker Compose, arahkan DNS domain ke IP VPS, dan izinkan koneksi masuk pada port 80/443.

Di server, buat `backend/.env` dari `.env.example`, lalu isi `POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, dan `JWT_SECRET` dengan nilai acak yang berbeda. Buat secret dengan `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`; format base64url aman dipakai di URL koneksi. `POSTGRES_USER` adalah akun bootstrap PostgreSQL dan tidak dipakai aplikasi; aplikasi memakai akun terpisah `APP_DB_USER` tanpa hak superuser. Isi juga `APP_DOMAIN=domain-anda` dan `BASE_URL=https://domain-anda`. Jangan gunakan kredensial demo atau database lokal untuk server publik. Arahkan DNS domain ke IP server dan izinkan port 80/443.

Jalankan database terlebih dahulu. Pada database baru, skrip otomatis membuat akun runtime dengan hak minimum. Untuk volume PostgreSQL yang sudah ada, jalankan skrip provisioning satu kali sebelum menyalakan aplikasi; skrip ini tidak menghapus atau mengubah record aplikasi:

```sh
docker compose --env-file backend/.env up -d db
docker compose --env-file backend/.env exec db sh /docker-entrypoint-initdb.d/01-app-user.sh
docker compose --env-file backend/.env up -d --build app
```

`JWT_SECRET` wajib minimal 32 karakter dan placeholder ditolak saat startup. Mengganti secret saat aplikasi sudah berjalan membatalkan semua token/sesi aktif; setelah rotasi, pengguna perlu login kembali. Simpan file `.env` hanya di server dan batasi aksesnya.

Untuk database baru, isi sementara `INITIAL_ADMIN_USERNAME`, `INITIAL_ADMIN_PASSWORD` (minimal 16 karakter), `INITIAL_ADMIN_NAME`, dan `INITIAL_ADMIN_PHONE` di `backend/.env`, lalu buat akun admin sebelum membuka akses publik:

```sh
docker compose --env-file backend/.env run --rm --no-deps app node src/prisma/seed.js
```

Seed production hanya membuat akun admin tersebut; akun demo lokal tidak dibuat. Hapus nilai bootstrap dari file setelah akun berhasil dibuat, lalu aktifkan Caddy:

```sh
docker compose --env-file backend/.env --profile public up -d caddy
```

Caddy akan meminta dan memperbarui sertifikat HTTPS. Jika memakai database yang sudah berisi data, pastikan tidak ada akun demo atau kata sandi bawaan sebelum mengaktifkan akses publik.

Pastikan backup PostgreSQL dan volume foto dilakukan terpisah dan diuji sebelum operasional. Jangan deploy database SQLite pengembangan beserta akun demo ke server publik.

## Akun demo lokal

| Peran | Username | Password |
| --- | --- | --- |
| Admin | `admin` | `admin123` |
| Petugas gedung | `petugas` | `petugas123` |
| Sopir bentor | `driver` | `driver123` |

## Alur operasional

- **Petugas gedung:** buat laporan dengan gedung, jumlah kantong, kondisi, dan catatan. Foto laporan opsional; laporan baru masuk status **Menunggu Akumulasi**.
- **Akumulasi otomatis:** laporan FIFO digabungkan hingga mencapai 80% kapasitas bentor yang tersedia (maksimal 20 kantong), tanpa melebihi kapasitas. Sistem mengurutkan titik jemput berdasarkan analisis lintasan jalan OSRM. Saat sopir mengambil tugas, urutan rute dioptimalkan kembali dari posisi GPS sopir menuju titik pembuangan resmi.
- **Sopir bentor:** saat mendaftar, sopir mengisi data armada yang terhubung ke akunnya. Setelah mengambil tugas, selesaikan perjalanan, konfirmasi jumlah aktual dan foto di setiap gedung, lalu kirim bukti pembuangan di PPST UNAND dalam waktu maksimal 3 jam. Jika batas waktu habis, tugas ditandai terlambat, sopir dan armada dilepas, lalu tugas tersedia kembali untuk diambil sopir.
- **Admin:** kelola (tambah, lihat, ubah, dan hapus) data armada serta pengguna; pantau laporan, rute, posisi GPS sopir, bukti pengambilan, dan bukti pembuangan. Penghapusan akun menganonimkan identitas agar riwayat operasional tetap tersimpan.
- **Penugasan:** tampil sebagai daftar ringkas. Peta, rute, dan informasi lengkap hanya dimuat setelah penugasan dipilih.
- **Profil pengguna:** setiap pengguna dapat mengubah nama dan kontak, mengganti kata sandi, serta mengunggah foto profil JPG, PNG, atau WebP hingga 8 MB. Pengguna juga dapat menghapus akunnya dengan konfirmasi kata sandi.

Sebelum laporan, perubahan profil/foto, penghapusan akun, pendaftaran atau keputusan akses pengguna, dan perubahan status penugasan dikirim, aplikasi meminta konfirmasi. Pilih **Batal** untuk kembali tanpa menyimpan perubahan.

Izinkan akses kamera dan lokasi pada peramban saat diminta. Kamera tersedia melalui `localhost` atau HTTPS. Foto dibatasi 8 MB, dikelompokkan menurut jenis dan bulan, dan disimpan di volume persisten Docker. Peta satelit memakai Esri World Imagery, peta jalan memakai OpenStreetMap, dan analisis serta garis rute jalan memakai layanan OSRM; semuanya membutuhkan koneksi internet. Peta dan rute penugasan tampil di halaman detail setelah penugasan dipilih. Gunakan pemilih layer di pojok kanan atas peta untuk beralih antara tampilan satelit dan peta jalan.

Pilihan gedung dan titik peta diambil dari tabel gedung. Data seed memuat Gedung Perkuliahan A–J; pastikan nama dan koordinat resmi sudah benar sebelum operasional agar laporan dan rute memakai lokasi yang sesuai.

## Notifikasi penugasan untuk sopir bentor

Sopir dapat mengaktifkan **Notifikasi tugas** dari aplikasi pada ponsel. Saat laporan yang terkumpul membentuk penugasan baru, SIPES mengirim notifikasi ke perangkat sopir yang sudah berlangganan; notifikasi dapat diterima ketika aplikasi tidak sedang terbuka. Notifikasi hanya dikirim setelah pengguna mengizinkan notifikasi pada browser.

Untuk mengaktifkannya di server:

1. Jalankan `npx web-push generate-vapid-keys` dari folder `backend`, lalu simpan nilai public dan private key ke `VAPID_PUBLIC_KEY` dan `VAPID_PRIVATE_KEY` di `backend\.env`. Simpan private key sebagai rahasia dan gunakan pasangan kunci yang sama selama aplikasi berjalan.
2. Pastikan `VAPID_SUBJECT` berisi alamat kontak yang dapat dihubungi, misalnya `mailto:admin@unand.ac.id`.
3. Jalankan `npm run setup:db` untuk menerapkan migrasi database.
4. Jalankan kembali aplikasi dan buka melalui HTTPS. `localhost` juga diizinkan untuk uji lokal.
5. Login sebagai sopir bentor di ponsel, tekan **Aktifkan notifikasi tugas**, lalu izinkan notifikasi pada browser.

Di iPhone/iPad, web push tersedia pada iOS/iPadOS 16.4 atau lebih baru untuk aplikasi web yang sudah ditambahkan ke Layar Utama. Notifikasi push memerlukan koneksi internet dan dapat ditahan oleh pengaturan hemat baterai atau izin browser.

Sebelum sopir dapat menyelesaikan perjalanan, isi koordinat PPST UNAND yang benar pada `backend\.env`:

```dotenv
AUTO_ASSIGNMENT_LOAD_PERCENT=80
OFFICIAL_DISPOSAL_NAME="PPST UNAND"
OFFICIAL_DISPOSAL_LATITUDE=-0.915703
OFFICIAL_DISPOSAL_LONGITUDE=100.463788
OFFICIAL_DISPOSAL_RADIUS_METERS=100
```

Gedung A–J dan PPST UNAND menggunakan koordinat yang telah dikonfirmasi untuk SIPES.

## Teknologi

- React, TypeScript, Vite, Leaflet / Esri World Imagery / OpenStreetMap
- Express, Prisma, PostgreSQL, Docker Compose, Caddy, JWT
