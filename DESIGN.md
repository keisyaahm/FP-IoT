# Graphic Standards Manual (GSM) & Design System: PaketProof

Dokumen ini menjadi acuan warna, tipografi, komponen, dan aturan UI/UX untuk seluruh tim **PaketProof** (Web Dashboard, Figma, Node-RED Dashboard 2.0, dan materi presentasi).

## 1. Karakter Visual Produk

PaketProof adalah sistem pemantauan dan otorisasi pengambilan paket untuk penghuni kos dan mahasiswa. Visual produk diturunkan langsung dari bentuk perangkat fisiknya:
- **Modul dinding putih matte** dengan **pancaran sensor ultrasonik biru** (terpasang 40 cm di atas area paket).
- **Kardus paket cokelat hangat** (30 x 30 cm, tinggi 20-25 cm).
- **Nuansa antarmuka:** tenang, rapi, mudah dipahami dalam sekali lirik, bukan panel teknisi penuh angka mentah.

## 2. Palet Warna Resmi (Color Tokens)

### Warna Utama (Brand & Surface)
| Token | Hex | Peran Penggunaan |
| :--- | :--- | :--- |
| `--brand-navy` | `#27346F` | Identitas utama, logo, tombol utama, item navigasi aktif |
| `--brand-blue` | `#3062DC` | Aksen sensor & interaksi (focus ring, link, status terhubung, highlight) |
| `--brand-tint` | `#EEF3FD` | Latar sorotan ringan, pill navigasi aktif, kotak informasi |
| `--surface-canvas` | `#F6F8FC` | Latar utama halaman (dinding bersih) |
| `--surface-card` | `#FFFFFF` | Permukaan panel konten, sidebar, dan modal |
| `--border-subtle` | `#E2E8F0` | Garis pemisah tipis 1px (menggantikan bayangan berat) |

### Warna Khas Produk (Parcel Accent)
| Token | Hex | Peran Penggunaan |
| :--- | :--- | :--- |
| `--parcel-kraft` | `#B4692E` | Aksen ikon paket & status *Paket Terdeteksi* (ciri khas kardus PaketProof) |
| `--parcel-tint` | `#FDF4EC` | Latar lembut untuk indikator paket berada di kotak |

### Warna Teks (Kontras WCAG AA+)
| Token | Hex | Peran Penggunaan |
| :--- | :--- | :--- |
| `--ink-primary` | `#182032` | Judul halaman, status utama, isi konten penting |
| `--ink-secondary` | `#556070` | Deskripsi, keterangan waktu, label sekunder |
| `--ink-muted` | `#8491A3` | Teks pendukung, placeholder, teks non-aktif |

### Warna Semantik (Khusus Status Nyata)
| Status | Teks / Ikon | Latar Lembut | Kapan Dipakai |
| :--- | :--- | :--- | :--- |
| **Aman / Aktif** | `#15803D` | `#ECFDF5` | Device Online, Izin Aktif (`AUTHORIZED`), Pengambilan Sah |
| **Menunggu / Perhatian** | `#B45309` | `#FFFBEB` | Menunggu ACK (`PENDING`), Alarm Dibisukan (`ALARM_MUTED`) |
| **Bahaya / Peringatan** | `#DC2626` | `#FEF2F2` | Pengambilan Tanpa Otorisasi (`ALARM_TRIGGERED`), Command Gagal (`FAILED`), Offline |

### Aturan Ketat Penggunaan Warna
1. **Proporsi 75 / 20 / 5:** 75% netral (`#F6F8FC` & `#FFFFFF`), 20% identitas (`#27346F` & `#3062DC`), 5% aksen paket/semantik.
2. **Jangan jadikan semua notifikasi merah.** Merah hanya untuk insiden keamanan (`UNAUTHORIZED_REMOVAL`), kegagalan command, atau perangkat offline.
3. **Satu warna untuk satu makna** di seluruh halaman, Figma, dan presentasi.

## 3. Tipografi

- **Font Utama:** `Plus Jakarta Sans` (fallback: `Inter`, `system-ui`, `sans-serif`)
- **Font Teknis (terbatas):** `JetBrains Mono` hanya untuk `device_id`, `command_id`, dan nama topic MQTT di halaman Pengaturan.

| Skala | Ukuran | Berat | Line Height | Penggunaan |
| :--- | :---: | :---: | :---: | :--- |
| Page Title | 24px | 700 (Bold) | 1.25 | Judul halaman utama |
| Status Hero | 28px | 700 (Bold) | 1.2 | Status utama paket di Dashboard |
| Section Title | 16px | 600 (SemiBold) | 1.35 | Judul blok konten |
| Body | 14px | 400 (Regular) | 1.55 | Deskripsi & baris riwayat |
| Label / UI | 13px | 500 (Medium) | 1.3 | Navigasi, tombol, label form |
| Caption | 12px | 500 (Medium) | 1.3 | Waktu kejadian & metadata |

## 4. Layout, Jarak & Responsivitas

- **Desktop Frame:** `1440 x 1024 px` (Sidebar tetap kiri `248px`, konten utama `max-width: 1120px`, padding `32px`).
- **Mobile Frame:** `390 x 844 px` (Header ringkas di atas + bottom navigation bar 5 menu tetap di bawah).
- **Radius konsisten:** `14px` untuk panel utama, `10px` untuk tombol & input, `999px` untuk status pill.
- **Anti Nested Card:** Jangan menumpuk kartu di dalam kartu yang sama-sama ber-border dan berbayangan. Gunakan garis pemisah tipis (`1px solid #E2E8F0`) untuk daftar item di dalam satu panel.

## 5. Struktur 5 Halaman Utama

1. **Dashboard:** Menjawab 3 pertanyaan pemilik dalam 3 detik (status paket, status otorisasi, status perangkat) + tombol cepat *Berikan Izin Pengambilan* + 3 aktivitas terbaru. Jarak sensor tidak dijadikan fokus utama.
2. **Aktivitas Paket:** Daftar kronologis kejadian (`Paket terdeteksi`, `Izin diberikan`, `Paket diambil`, `Aktivitas pengambilan tanpa otorisasi`) dengan filter status.
3. **Otorisasi Pengambilan:** Pemilih durasi (`30 detik`, `60 detik`, `120 detik`), dialog konfirmasi, dan 4 state nyata: `IDLE`, `PENDING` (menunggu ACK), `AUTHORIZED` (countdown berjalan), dan `FAILED`.
4. **Notifikasi:** Daftar pemberitahuan dengan kode urgensi berbeda sesuai jenis event MQTT.
5. **Pengaturan Perangkat:** Identitas `paketproof-01`, status Wi-Fi/MQTT/sensor, pembacaan jarak teknis, status buzzer, serta tombol *Tes Buzzer* dan *Bisukan Alarm*.

## 6. Aturan Copywriting & Batasan Sistem

- Gunakan kalimat aktif dan jelas (*"Berikan Izin Pengambilan"*, *"Konfirmasi Izin"*, *"Bisukan Alarm"*).
- **Hindari tuduhan identitas** seperti *"Kurir mencuri paket"*. Sensor HC-SR04 hanya mendeteksi jarak fisik, sehingga label wajib memakai **"Aktivitas pengambilan tanpa otorisasi"**.
- Tidak ada tanda em dash di seluruh antarmuka.
