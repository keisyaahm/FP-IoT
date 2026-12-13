# AGENTS.md - PaketProof IoT Smart Parcel Box

Dokumentasi arsitektur aktif, aturan pengembangan untuk agen/tim, dan catatan lengkap semua perubahan pada **13 Desember 2026**.

## 1. Arsitektur Sistem Aktif

- **Website Production:** `https://paketproof.vercel.app` (Repository: `keisyaahm/FP-IoT`, branch `main`, auto-deploy Vercel)
- **Hardware Fisik:** ESP32-WROOM-32 + PCB 5x7 cm + Sensor Ultrasonik HC-SR04 (GPIO 5/17, menghadap lurus 90° ke bawah) + Kamera OV7670 Non-FIFO (miring 45° ke depan) + Active Buzzer (GPIO 18) dalam casing 3D Print PETG (`132 x 94 x 46 mm`).
- **Komunikasi:** **Wi-Fi HTTP/HTTPS REST API** langsung dari ESP32 ke Vercel Serverless (`/api/esp`). **TIDAK memakai MQTT / MQTT Broker.**
- **Database:** **Neon PostgreSQL** (`@neondatabase/serverless`) menyimpan akun user, status perangkat (`pp_esp_state`), antrean perintah (`pp_esp_commands`), log aktivitas (`pp_activity_logs`), galeri foto (`pp_photos`), koreksi AI (`pp_ai_feedback`), dan daftar resi paket.
- **Vision AI:** Arilo API (`https://api.arilo.id/v1`, model `deepseek-v4.1-flash` dengan fallback `deepseek-flash`, `max_tokens: 700`, `timeout: 9000 ms`).
- **Lacak Resi Kurir:** BinderByte API lewat `/api/track` (`BINDERBYTE_API_KEY` disimpan sebagai Production Secret di Vercel, tidak pernah diinput user di UI).

### Catatan Penting: Casing Sudah Terlem (Zero-Flash Cloud Engine)
- Tutup casing 3D print sudah dilem sehingga tombol fisik `BOOT` ESP32 tidak bisa ditekan untuk flash ulang tanpa membongkar casing.
- Firmware yang terpasang di dalam ESP32 saat ini tetap kompatibel penuh karena semua fitur baru (CCTV Live, deteksi paket masuk/geser/hilang, foto kalibrasi, alarm buzzer 25 detik) sudah dikendalikan langsung dari **Cloud-Driven Engine** di `api/esp.mjs` menggunakan perintah standar ESP32 (`V`, `R`, `I`, `C`, `B`, `K`).
- Kabel USB-C pada ESP32 **hanya untuk daya listrik 5V** (bisa langsung dicolok ke charger HP atau powerbank, tidak perlu laptop).

---

## 2. Daftar Lengkap Perubahan Hari Ini (13 Desember 2026)

### A. Tampilan Web, UX & Responsif Mobile
1. **Penyederhanaan & Humanisasi UI (`31cb4a9`):** Memangkas tombol/teks berlebihan, merapikan sidebar menjadi 5 menu inti (`Beranda`, `Lacak Paket`, `Model 3D`, `Riwayat`, `Pengaturan Alat`), menghilangkan search bar atas dan form input API key dari tampilan user, serta menulis ulang seluruh copy agar mudah dipahami semua kalangan.
2. **Layout Kamera Portrait 3:4 & Rotasi Cepat (`fcdc6fd`, `09fdbec`, `c52ee64`):** Memperbesar preview kamera OV7670 ke rasio `3:4` portrait (`350x467 px` desktop, `330x440 px` mobile), menambahkan tombol `Putar 90°` langsung di kartu kamera, dan menambahkan tombol `Unduh Foto`.
3. **Navigasi Mobile 5 Tab & Responsif (`09fdbec`, `315a641`):** Memperbaiki layout mobile (`390x844`) agar nol horizontal overflow dan bottom nav 5 tab terbagi rata full-width (`grid-template-columns: repeat(5, minmax(0, 1fr))`).
4. **Smart Disabled States (`09fdbec`, `7df04ff`):** Semua tombol aksi (`Masuk`, `Daftar`, `Ambil Foto`, `CCTV Live`, `Unduh Foto`, `Putar 90°`, `Ini Paket`, `Bukan Paket`, `Izinkan Ambil Paket`, pilihan durasi, `Reset`, `Kalibrasi Ulang`, `Tes Suara Alarm`, tombol USB Serial) otomatis *disabled* saat syaratnya belum terpenuhi atau alat belum terhubung.
5. **Notifikasi & Sirine Web 25 Detik (`09fdbec`, `c52ee64`):** Menambahkan OS Web Notification, getar HP, kedip judul tab, dan sirine dual-tone Web Audio berdurasi 25 detik saat alarm aktif.
6. **CCTV Live di Beranda (`b62f180`, `3ec5d0a`):** Menambahkan tombol `● CCTV Live: ON / Jeda` dengan pembaruan frame mulus lewat kolom terpisah `live_photo_data` + `live_photo_seq` tanpa kilatan shutter dan tanpa memenuhi Riwayat.
7. **Tabel Riwayat Gabungan `Catatan Kejadian & Foto` (`7080760`, `e3d2e36`):** Menggabungkan galeri foto tertangkap langsung ke dalam tabel `Catatan Kejadian` (`FOTO | JAM | KEJADIAN | JARAK | STATUS`), lengkap dengan filter **`Dengan Foto`**, popup lightbox perbesar foto, dan tombol **Unduh** di tiap baris. Hanya menyimpan foto penting (paket masuk, bergeser, diambil/hilang, dan foto manual).
8. **Fix Bug Status Nyangkut `Alat Terhubung` Saat Dicabut (`b8c56f0`):** Mereset `state.online`, `state.hardwareConnected`, `state.distanceCm`, `state.alarmActive`, dan `state.packagePresent` segera saat ESP32 putus/dicabut, mempercepat deteksi offline di API jadi `10 detik`, dan mempercepat polling web jadi `500 ms`.

### B. Cloud Backend, Vision AI & Lacak Resi (`api/esp.mjs`, `api/track.mjs`)
1. **BinderByte API Key di Server (`09fdbec`):** Memindahkan `BINDERBYTE_API_KEY` ke Vercel Production Environment Variables dan memverifikasi endpoint `/api/track`.
2. **Humanisasi Log & Tone Balancing OV7670 (`1e0ff34`, `7df04ff`):** Menambahkan `balanceOv7670Tone()` di `api/esp.mjs` (mengangkat area gelap pada objek jauh dan meredam highlight putih/oversaturasi pada objek dekat).
3. **Zero-Flash Cloud-Driven Engine (`7692bee`, `56f860a`):** Menambahkan kolom state cloud pada `pp_esp_state` (`cloud_lock`, `cloud_lock_dist`, `cloud_last_shift_dist`, `cloud_auth_until`, `cloud_alarm_until`, `pending_photo_kind`, `cloud_live_on`, `cloud_live_last_ms`) agar ESP32 yang sudah terlem otomatis mendukung:
   - Auto-capture saat paket masuk (`A`), paket bergeser `>= 2,5 cm` (`G`), paket diambil tanpa izin (`T`), diambil sah (`P`), kalibrasi (`K`), dan CCTV Live (`L`).
   - Alarm fisik berulang (`6x B` per poll selama 25 detik) agar buzzer fisik terus berbunyi tanpa membuat ESP32 putus koneksi.
   - Pencegahan false lock saat tombol `Ambil Foto` ditekan pada lantai kosong.
4. **Perbaikan Akurasi & Truncation Vision AI (`22bbae9`, `e978cf3`, `f5b30ae`):**
   - Menambahkan parser pemulihan JSON parsial di `extractAiJson`.
   - Menaikkan `max_tokens` dari `180` menjadi **`700`** (mengatasi `finish_reason=length` dari model thinking `deepseek-v4.1-flash`) dan menambahkan fallback `deepseek-flash`.
   - Mengganti prompt menjadi objektif & jujur (terverifikasi pada 2 foto asli OV7670: kardus paket -> `Paket 90%`, lantai gelap kosong -> `Bukan Paket 86%` dalam `2,5 detik`).
   - Memberi jeda `8 detik` pada CCTV Live cloud agar pembacaan jarak ultrasonik tiap `3 detik` tidak pernah macet.

### C. Firmware ESP32 (`firmware/FP/` & `d:\SMT 3\IOT\FP\`)
*(Sudah disinkronkan ke `d:\SMT 3\IOT\FP\`, `d:\SMT 3\IOT\FP.ino`, dan `firmware/FP/`, serta lulus kompilasi ESP32 Core 2.0.17 tanpa error. Siap dipakai jika casing suatu saat dibuka untuk di-flash ulang.)*
1. **Sinkronisasi Repo Tim (`c46f57b`):** Menyelaraskan 11 file sketch dari `RAVEN-031/IoT-FP` dan mempercepat `STABIL_MS = 120 ms`, `HILANG_DEBOUNCE_MS = 100 ms`, `ALARM_DURASI_MS = 25000 ms`.
2. **Kalibrasi Kamera OV7670 (`7df04ff`):** Menambahkan kurva Gamma S-Curve OmniVision (`0x7a..0x89`), Histogram AEC/AGC (`HAECC1..7`), batas AGC `8x`, kontras lembut (`0x36`), saturasi `-1`, dan 5 frame warmup settle sebelum jepretan.
3. **Deteksi Anti-Gagal, Paket Geser, Auto-Foto Kalibrasi & CCTV Live (`b62f180`, `3ec5d0a`, `22bbae9`, `e978cf3`):** Menambahkan pengunci `jarakPaketAwal`, deteksi geser `>= 2,0 cm`, guard kalibrasi `< 10 cm`, pengiriman `dist` & `baseline` di URL upload foto, mode `liveStreamOn` default aktif, serta driver buzzer dual-mode (`100% DC HIGH` + `2800 Hz PWM`) untuk Active maupun Passive Buzzer.

### D. Asset 3D, Dashboard SVG & Infografis (`d:\SMT 3\IOT\PaketProof-Wall45-STL\`)
1. **Render 3D Studio Casing Lama Asli (`132 x 94 x 46 mm`, transparan `2000x1700`):**
   - `paketproof_lama_3d_terpasang.png` & `.svg`
   - `paketproof_lama_3d_exploded.png` & `.svg`
2. **Mockup Dashboard Web Asli (Font Plus Jakarta Sans + JetBrains Mono + Foto Asli OV7670):**
   - `paketproof_dashboard_asli.svg` (editable vector) & `paketproof_dashboard_asli.png`
   - `paketproof_ss_dashboard_real.png` (screenshot langsung dari HTML/CSS live web)
3. **Poster Infografis Revisi A3 (`3000x4240`):**
   - `paketproof_infografis_revisi.png` & `.svg` (bebas istilah MQTT, pakai 3D casing lama + dashboard asli + grafik 29,92% akurat + kotak `7. Spesifikasi & Hasil Uji` menggantikan Referensi).
4. **Edit Gambar Bersih:** `delivery_calendar_no_hyper.png` (menghapus logo Hyper Port tanpa bekas).

---

## 3. Aturan Penting untuk Agen & Pengembangan Selanjutnya

1. **Jangan Tulis MQTT di Kode atau Dokumentasi:** Proyek ini 100% memakai **Wi-Fi HTTP/HTTPS REST API** (`/api/esp`) + **Vercel Serverless** + **Neon PostgreSQL**.
2. **Jaga Kompatibilitas Zero-Flash:** Selama casing masih terlem, semua fitur baru di `api/esp.mjs` wajib bekerja hanya dengan 6 perintah yang sudah ada di firmware ESP32 (`V`, `R`, `I`, `C`, `B`, `K`).
3. **Jangan Turunkan `max_tokens` VLM di Bawah `600`:** `deepseek-v4.1-flash` pada Arilo menggunakan token thinking internal sebelum output JSON; `max_tokens < 400` akan memicu `finish_reason=length`.
4. **Jangan Persempit Jeda CCTV Live Cloud di Bawah `7 detik`:** Terlalu sering mengirim perintah `C` ke firmware lama akan memblokir polling jarak ultrasonik (`3 detik`) di ESP32.
5. **Verifikasi Sebelum Push:** Selalu jalankan `node --check api/esp.mjs app.js bridge.js` sebelum push ke `main` (Vercel auto-deploy terhubung langsung ke branch `main`).
