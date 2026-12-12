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
   Buka `http://localhost:8080`; API tersedia di `http://localhost:8080/api/health`. Dari perangkat lain yang terhubung ke jaringan Wi-Fi/hotspot yang sama, buka `http://<IP-komputer>:8080` (cari alamat IPv4 komputer dengan `ipconfig`, bukan `localhost`). Jika tidak bisa tersambung, izinkan Docker Desktop atau port TCP 8080 pada Windows Firewall untuk jaringan **Private**. Image aplikasi dibangun dari kode terkini. Setelah mengubah kode, hentikan (`Ctrl+C`) dan jalankan ulang `npm run dev` untuk membangun image baru.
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

Buka `http://localhost:8080`. Dari perangkat lain di jaringan yang sama, buka `http://<IP-komputer>:8080`; jika gagal, izinkan Docker Desktop atau port TCP 8080 pada Windows Firewall untuk jaringan **Private**. Image otomatis menerapkan migrasi Prisma saat startup. Docker Compose menyimpan database dan foto di volume persisten. Perintah `docker compose --env-file backend/.env down` tidak menghapus volume; **jangan gunakan `down -v` kecuali memang ingin menghapus semua data**.

## Deployment publik: Vercel + Neon + Supabase

Deployment memakai dua project Vercel pada repository ini: frontend Vite di `sipes-unand/frontend` dan Express API di `sipes-unand/backend`. Neon menyimpan PostgreSQL; Supabase Storage menyimpan foto. Express diekspor sebagai Vercel Function. Timer lokal 15 detik hanya berjalan di server persisten; pada Vercel, pemeriksaan batas waktu berjalan saat endpoint operasional dipanggil. Foto maksimal 4 MB agar sesuai batas request serverless.

1. **Siapkan Neon.** Buat project PostgreSQL. Gunakan pooled connection string dengan SSL sebagai `DATABASE_URL` runtime. Untuk migrasi, gunakan connection string direct (bukan pooled) dengan `npm run prisma:deploy`; jangan simpan URL atau password di Git.
2. **Siapkan Supabase Storage.** Buat bucket publik bernama `sipes-uploads`, izinkan MIME `image/jpeg`, `image/png`, dan `image/webp`, serta batasi ukuran objek hingga 4 MB. Bucket publik berarti foto dapat dilihat siapa pun yang memiliki URL. Salin Project URL dan service-role key; key rahasia hanya disimpan pada project API, jangan di frontend.
3. **Deploy API di Vercel.** Buat project dari repository dan atur Root Directory `sipes-unand/backend`. Vercel mendeteksi Express dari `src/index.js`; Build Command `npm run build`. Atur environment:
   - `DATABASE_URL`: Neon pooled connection string.
   - `JWT_SECRET`: nilai acak minimal 32 karakter; buat dengan `node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))"`.
   - `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_STORAGE_BUCKET=sipes-uploads`.
   - `FRONTEND_ORIGIN`: origin frontend Vercel setelah project frontend dibuat, misalnya `https://sipes-web.vercel.app`.
   - `VAPID_PUBLIC_KEY` dan `VAPID_PRIVATE_KEY`: pasangan yang sama dan tetap untuk push notification; private key hanya di environment API. `VAPID_SUBJECT`: alamat `mailto:` kontak aktif.
4. **Deploy frontend di Vercel.** Buat project kedua dari repository dengan Root Directory `sipes-unand/frontend`, framework Vite, Build Command `npm run build`, dan Output Directory `dist`. Atur `VITE_API_URL` ke origin project API, misalnya `https://sipes-api.vercel.app` tanpa garis miring akhir. Setelah mengetahui domain frontend, isi `FRONTEND_ORIGIN` pada API lalu redeploy API.
5. **Migrasi dan seed database.** Jalankan `npm run prisma:deploy` dari folder backend menggunakan Neon direct URL, kemudian `node src/prisma/seed.js` untuk data referensi dan admin awal. Perintah seed hanya untuk database kosong. Data lokal dan foto lama tidak otomatis dipindahkan ke Neon/Supabase; buat dan verifikasi backup serta rencana migrasi sebelum memakai data operasional.
6. **Uji deployment.** Periksa `https://sipes-api.vercel.app/api/health`, login dari domain frontend, lalu uji laporan, unggahan foto, pemilihan rute, penugasan, dan bukti pembuangan. Pastikan tidak ada service-role key di bundle frontend.

Jangan gunakan service-role key di frontend atau membagikan secret. Preview deployment Vercel dengan origin berbeda tidak diizinkan oleh CORS kecuali origin tersebut ditambahkan ke `FRONTEND_ORIGIN`.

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
- **Profil pengguna:** setiap pengguna dapat mengubah nama dan kontak, mengganti kata sandi, serta mengunggah foto profil JPG, PNG, atau WebP hingga 4 MB. Pengguna juga dapat menghapus akunnya dengan konfirmasi kata sandi.

Sebelum laporan, perubahan profil/foto, penghapusan akun, pendaftaran atau keputusan akses pengguna, dan perubahan status penugasan dikirim, aplikasi meminta konfirmasi. Pilih **Batal** untuk kembali tanpa menyimpan perubahan.

Izinkan akses kamera dan lokasi pada peramban saat diminta. Kamera tersedia melalui `localhost` atau HTTPS. Foto dibatasi 4 MB dan dikelompokkan menurut jenis dan bulan. Pada deployment Docker, foto disimpan di volume persisten; pada deployment Vercel, foto disimpan di Supabase Storage. Peta satelit memakai Esri World Imagery, peta jalan memakai OpenStreetMap, dan analisis serta garis rute jalan memakai layanan OSRM; semuanya membutuhkan koneksi internet. Peta dan rute penugasan tampil di halaman detail setelah penugasan dipilih. Gunakan pemilih layer di pojok kanan atas peta untuk beralih antara tampilan satelit dan peta jalan.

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

Lokasi pembuangan dikelola langsung pada tabel `LOKASI_PEMBUANGAN` di database, bukan dari UI admin. Setiap lokasi menyimpan nama, koordinat latitude/longitude, status aktif, dan radius geofence. Sistem membandingkan total jarak jalan dari titik awal kampus, seluruh titik penjemputan, hingga setiap lokasi aktif, lalu menyimpan tujuan terpendek pada penugasan. Koordinat dan radius tujuan disimpan sebagai snapshot agar peta serta validasi GPS sopir tetap konsisten walaupun data lokasi kemudian diubah.

```dotenv
AUTO_ASSIGNMENT_LOAD_PERCENT=80
AUTO_ASSIGNMENT_CLUSTER_RADIUS_METERS=750
```

Penugasan mengutamakan laporan Mendesak, mengelompokkan gedung dalam radius yang dikonfigurasi, dan tidak melampaui kapasitas bentor. Nilai `OFFICIAL_DISPOSAL_NAME`, `OFFICIAL_DISPOSAL_LATITUDE`, `OFFICIAL_DISPOSAL_LONGITUDE`, dan `OFFICIAL_DISPOSAL_RADIUS_METERS` hanya menjadi fallback untuk database lama yang belum memiliki tabel lokasi pembuangan. Gedung A–J dan lokasi PPST awal menggunakan koordinat referensi SIPES.

## Teknologi

- React, TypeScript, Vite, Leaflet / Esri World Imagery / OpenStreetMap
- Express, Prisma, PostgreSQL, Docker Compose, Caddy, JWT
