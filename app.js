// PaketProof V2.1: Complete 5-State Controller + 3D Twin + Alarm Mute 60s + T+ Session Log
// shortcut: uses local in-browser simulation for MQTT/ACK; replace requestAuthorization() with fetch('/api/device/01/authorize') or Node-RED WebSocket when hardware is connected.

const sessionStart = Date.now();

const DEMO_ACTIVITIES = [
  { time: '10:20:05', title: 'Paket Tiba', detail: 'HC-SR04 (<30 cm stabil 3 dtk) & OV7670 mengambil foto otomatis.', distance: '12.5 cm', status: 'Aman', kind: 'detect', pill: 'pill-parcel' },
  { time: '09:05:12', title: 'Perangkat Terhubung', detail: 'Sensor HC-SR04, Kamera OV7670, dan buzzer siap memantau.', distance: '40.0 cm', status: 'Daring', kind: 'auth', pill: 'pill-info' },
  { time: '09:00:00', title: 'Sistem Diaktifkan', detail: 'ESP32, sensor ultrasonik, dan Kamera OV7670 siap digunakan.', distance: '40.0 cm', status: 'Siaga', kind: 'detect', pill: 'pill-safe' }
];

const DEMO_NOTIFICATIONS = [
  { id: 1, time: '10:20:05', title: 'Paket Terdeteksi (Menunggu Diambil)', detail: 'OV7670 mengambil foto bukti kedatangan. Pengambilan tanpa izin memicu alarm.', level: 'pill-parcel', label: 'Terlindungi', unread: true },
  { id: 2, time: '09:00:00', title: 'Perangkat Terhubung', detail: 'Sensor HC-SR04, Kamera OV7670, dan buzzer siap digunakan.', level: 'pill-info', label: 'Daring', unread: false }
];

const state = {
  view: 'dashboard',
  online: false,
  hardwareConnected: false,
  packagePresent: false,
  foreignObject: false,
  distanceCm: null,
  // 5 states: STANDBY | PROTECTION_MODE | AUTHORIZED_PICKUP | ALARM_TRIGGERED | ALARM_MUTED
  systemState: 'STANDBY',
  alarmActive: false,
  alarmMuted: false,
  muteRemaining: 0,
  authStatus: 'IDLE', // IDLE | PENDING | AUTHORIZED | FAILED
  selectedDuration: 60,
  authRemaining: 0,
  commandCounter: 1,
  lastCommandId: null,
  lastPhotoTime: '--:--:--',
  lastPhotoTrigger: 'Belum ada foto diambil',
  realPhotoUrl: null,
  aiLabel: '',
  aiConfidence: 0,
  aiAnalyzing: false,
  aiIsPackage: null,
  activityFilter: 'all',
  activities: [],
  notifications: []
};

window.ppLoadAccountMode = function (isDemo) {
  window.__ppIsDemo = Boolean(isDemo);
  stopAuthTimer();
  stopMuteTimer();
  alertDismissed = false;
  state.alarmActive = false;
  state.alarmMuted = false;
  state.authStatus = 'IDLE';
  state.foreignObject = false;
  state.realPhotoUrl = null;
  state.aiLabel = '';
  state.aiConfidence = 0;
  state.aiAnalyzing = false;
  state.aiIsPackage = null;

  if (isDemo) {
    state.online = true;
    state.hardwareConnected = true;
    state.packagePresent = true;
    state.distanceCm = 18.5;
    state.systemState = 'PROTECTION_MODE';
    state.lastPhotoTime = '10:20:05';
    state.lastPhotoTrigger = 'Otomatis saat paket tiba (Data Demo)';
    state.activities = DEMO_ACTIVITIES.map(x => Object.assign({}, x));
    state.notifications = DEMO_NOTIFICATIONS.map(x => Object.assign({}, x));
  } else {
    state.online = false;
    state.hardwareConnected = false;
    state.packagePresent = false;
    state.distanceCm = null;
    state.systemState = 'STANDBY';
    state.lastPhotoTime = '--:--:--';
    state.lastPhotoTrigger = 'Belum ada foto diambil';
    state.activities = [];
    state.notifications = [];
    if (window.__ppNeonReady && typeof window.__ppNeonCall === 'function' && window.__ppCurrentUsername) {
      window.__ppNeonCall('get_logs', { username: window.__ppCurrentUsername }).then(res => {
        if (res.data && res.data.ok && Array.isArray(res.data.logs)) {
          state.activities = res.data.logs;
          render();
        }
      });
    }
  }
  const reasonEl = document.getElementById('ai-reason-line');
  if (reasonEl) {
    reasonEl.textContent = isDemo
      ? 'Contoh hasil pengecekan AI untuk akun demo. Klik Uji Foto atau sambungkan ESP32 untuk foto asli.'
      : 'Alat ESP32 belum terhubung. Sambungkan alat di menu Alat & Koneksi, atau klik Uji Foto Galeri untuk tes AI langsung.';
  }
  render();
};

const TITLES = {
  dashboard: ['Beranda', 'Kondisi kotak paket hari ini.'],
  packages: ['Paket & Peta', 'Lacak paket olshop, pesanan makanan, dan posisi di peta gratis'],
  twin3d: ['Kotak 3D (Wall-45)', 'Model 3D interaktif casing putih PETG, kamera 45 derajat, dan sensor jarak'],
  activity: ['Riwayat Kejadian', 'Catatan waktu paket datang, izin ambil, dan alarm'],
  authorize: ['Izin Ambil Paket', 'Masukkan PIN agar alarm diam sementara saat paket diambil'],
  notifications: ['Pemberitahuan', 'Info terbaru dari kotak paket Anda'],
  settings: ['Alat & Koneksi', 'Sambungkan ESP32, cek sensor jarak, kamera, dan Cloud AI']
};

function timeGreeting() {
  const h = new Date().getHours();
  if (h < 11) return 'Selamat pagi,';
  if (h < 15) return 'Selamat siang,';
  if (h < 18) return 'Selamat sore,';
  return 'Selamat malam,';
}

const SIZE_LABELS = {
  Kecil: 'Kecil (10 - 15 cm)',
  Sedang: 'Sedang (20 - 25 cm)',
  Besar: 'Besar (25 - 30 cm)'
};

let selectedSize = 'Sedang';
let pinBuffer = '1234';
let twinExpanded = false;

let twin = null;
let authInterval = null;
let muteInterval = null;
let toastTimer = null;

function nowTime() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

const ALERT_ICONS = {
  info: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12" stroke-linecap="round"/><circle cx="12" cy="8" r="1.3" fill="currentColor" stroke="none"/></svg>',
  error: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="13" stroke-linecap="round"/><circle cx="12" cy="16.5" r="1.3" fill="currentColor" stroke="none"/></svg>',
  success: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>'
};

const PIXEL_FACES = {
  great: '<svg width="42" height="42" viewBox="0 0 12 12" shape-rendering="crispEdges"><rect x="3" y="1" width="6" height="10" fill="#4ADE80"/><rect x="2" y="2" width="8" height="8" fill="#4ADE80"/><rect x="1" y="3" width="10" height="6" fill="#4ADE80"/><rect x="4" y="4" width="1" height="1.5" fill="#182032"/><rect x="7" y="4" width="1" height="1.5" fill="#182032"/><rect x="3" y="7" width="1" height="1" fill="#182032"/><rect x="4" y="8" width="4" height="1" fill="#182032"/><rect x="8" y="7" width="1" height="1" fill="#182032"/></svg>',
  ok: '<svg width="42" height="42" viewBox="0 0 12 12" shape-rendering="crispEdges"><rect x="3" y="1" width="6" height="10" fill="#3B82F6"/><rect x="2" y="2" width="8" height="8" fill="#3B82F6"/><rect x="1" y="3" width="10" height="6" fill="#3B82F6"/><rect x="4" y="4" width="1" height="1.5" fill="#182032"/><rect x="7" y="4" width="1" height="1.5" fill="#182032"/><rect x="4" y="7.5" width="4" height="1" fill="#182032"/></svg>',
  alert: '<svg width="42" height="42" viewBox="0 0 12 12" shape-rendering="crispEdges"><rect x="3" y="1" width="6" height="10" fill="#EF4444"/><rect x="2" y="2" width="8" height="8" fill="#EF4444"/><rect x="1" y="3" width="10" height="6" fill="#EF4444"/><rect x="4" y="4" width="1" height="1.5" fill="#182032"/><rect x="7" y="4" width="1" height="1.5" fill="#182032"/><rect x="4" y="7" width="4" height="1" fill="#182032"/><rect x="3" y="8" width="1" height="1" fill="#182032"/><rect x="8" y="8" width="1" height="1" fill="#182032"/></svg>'
};

let alertDismissed = false;

function showToast(msg, variant = 'info') {
  const el = document.getElementById('toast');
  el.className = `toast toast-${variant} show`;
  document.getElementById('toast-icon').innerHTML = ALERT_ICONS[variant] || ALERT_ICONS.info;
  document.getElementById('toast-msg').textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
}

function triggerCameraFlash() {
  const flash = document.getElementById('cam-flash');
  if (!flash) return;
  flash.classList.add('active');
  requestAnimationFrame(() => {
    setTimeout(() => flash.classList.remove('active'), 40);
  });
}

function captureOv7670Snapshot(triggerReason) {
  state.lastPhotoTime = nowTime();
  state.lastPhotoTrigger = triggerReason;
  triggerCameraFlash();
}

function renderOv7670Preview() {
  const clockEl = document.getElementById('cam-clock');
  if (clockEl) clockEl.textContent = state.lastPhotoTime === '--:--:--' ? 'SIAGA' : `${state.lastPhotoTime} WIB`;
  const trigEl = document.getElementById('cam-last-trigger');
  if (trigEl) {
    trigEl.textContent = state.lastPhotoTime === '--:--:--'
      ? 'Belum ada foto diambil. Sambungkan ESP32 atau klik Uji Foto dari Galeri / HP.'
      : `Difoto pukul ${state.lastPhotoTime} WIB · Pemicu: ${state.lastPhotoTrigger}`;
  }
  const detEl = document.getElementById('cam-detect-label');
  const stateEl = document.getElementById('cam-state-label');
  const sceneEl = document.getElementById('cam-scene-svg');
  if (!sceneEl) return;

  if (stateEl) {
    if (state.alarmActive || state.alarmMuted) {
      stateEl.textContent = 'ALARM';
      stateEl.style.color = '#FCA5A5';
    } else if (state.authStatus === 'AUTHORIZED') {
      stateEl.textContent = 'IZIN AKTIF';
      stateEl.style.color = '#4ADE80';
    } else if (state.packagePresent) {
      stateEl.textContent = 'PROTEKSI';
      stateEl.style.color = '#7DD3FC';
    } else {
      stateEl.textContent = 'SIAGA';
      stateEl.style.color = '#CBD5E1';
    }
  }

  if (state.realPhotoUrl) {
    const pct = state.aiConfidence ? Math.round(state.aiConfidence * 100) : 96;
    const lbl = state.aiLabel || (state.packagePresent ? 'Paket' : 'Objek');
    let bboxCls = state.authStatus === 'AUTHORIZED' ? 'cam-bbox authorized' : 'cam-bbox';
    let bboxStyle = '';
    let tagTxt = '';

    if (state.aiAnalyzing) {
      detEl.textContent = 'Cloud AI: Menganalisis foto baru...';
      tagTxt = 'MENGANALISIS AI...';
      bboxStyle = 'border-color:#38BDF8;';
    } else if (state.aiIsPackage === null) {
      detEl.textContent = `Kamera OV7670: ${lbl}`;
      tagTxt = state.alarmActive ? 'BUKTI ALARM' : 'BUKTI FOTO';
      bboxStyle = state.alarmActive ? 'border-color:#EF4444;' : 'border-color:#38BDF8;';
    } else {
      detEl.textContent = `Cloud AI: ${lbl} (${pct}%)`;
      const notPkg = (typeof state.aiIsPackage === 'boolean') ? !state.aiIsPackage : (!state.packagePresent || state.foreignObject);
      tagTxt = notPkg ? `BUKAN PAKET ${pct}%` : `PAKET ${pct}%`;
      if (notPkg) bboxStyle = 'border-color:#F59E0B;';
    }

    sceneEl.innerHTML = `
      <img src="${state.realPhotoUrl}" alt="Foto asli kamera OV7670" class="cam-photo" />
      <div class="${bboxCls}" style="${bboxStyle}">
        <span class="cam-bbox-tag mono">${tagTxt}</span>
      </div>`;
  } else if (state.foreignObject) {
    detEl.textContent = 'Cloud AI: Objek Asing / Bukan Paket (91%)';
    if (stateEl) { stateEl.textContent = 'REJECTED_WAIT'; stateEl.style.color = '#FCD34D'; }
    sceneEl.innerHTML = `
      <div class="cam-empty-state" style="background:#1E293B;">
        <div class="cam-empty-frame mono" style="border-color:#F59E0B; color:#FDE68A;">BUKAN PAKET (91%) · DIABAIKAN</div>
      </div>`;
  } else if (state.packagePresent) {
    detEl.textContent = 'Cloud AI: Paket Terkonfirmasi (96%)';
    const bboxCls = state.authStatus === 'AUTHORIZED' ? 'cam-bbox authorized' : 'cam-bbox';
    sceneEl.innerHTML = `
      <img src="assets/cam-parcel.jpg" alt="Foto snapshot paket dari kamera OV7670" class="cam-photo" />
      <div class="${bboxCls}">
        <span class="cam-bbox-tag mono">CLOUD AI PAKET 96%</span>
      </div>`;
  } else {
    detEl.textContent = state.alarmActive ? 'OV7670: Bukti Pengambilan Tanpa Izin!' : 'OV7670: Area Kosong (Siaga)';
    sceneEl.innerHTML = `
      <div class="cam-empty-state ${state.alarmActive ? 'alarm' : ''}">
        <div class="cam-empty-frame mono">${state.alarmActive ? 'OBJEK HILANG TANPA IZIN' : 'AREA KOSONG · SIAGA'}</div>
      </div>`;
  }
}

function renderAlertAndStepper() {
  const card = document.getElementById('pixel-status-card');
  const face = document.getElementById('pixel-face-slot');
  const title = document.getElementById('pixel-title');
  const sub = document.getElementById('pixel-sub');
  if (card && !alertDismissed) {
    card.style.display = 'flex';
    if (state.alarmActive) {
      card.className = 'pixel-status ps-alert';
      face.innerHTML = PIXEL_FACES.alert;
      title.textContent = 'Peringatan! Paket Diambil Tanpa Izin';
      sub.textContent = 'Alarm di kotak berbunyi dan kamera menyimpan foto bukti.';
    } else if (state.alarmMuted) {
      card.className = 'pixel-status ps-alert';
      face.innerHTML = PIXEL_FACES.alert;
      title.textContent = `Alarm Dibisukan Sementara (${state.muteRemaining} dtk)`;
      sub.textContent = 'Tekan Reset / Siaga kalau kondisi sudah aman.';
    } else if (state.authStatus === 'AUTHORIZED') {
      card.className = 'pixel-status ps-great';
      face.innerHTML = PIXEL_FACES.great;
      title.textContent = `Silakan Ambil Paket (${state.authRemaining} dtk tersisa)`;
      sub.textContent = 'Alarm mati sementara. Paket aman diambil sekarang.';
    } else if (state.foreignObject) {
      card.className = 'pixel-status ps-ok';
      face.innerHTML = PIXEL_FACES.ok;
      title.textContent = 'Benda di Kotak Bukan Paket';
      sub.textContent = 'Kamera AI mendeteksi benda biasa, jadi penjagaan tidak dinyalakan agar tidak bunyi palsu.';
    } else if (state.packagePresent) {
      card.className = 'pixel-status ps-ok';
      face.innerHTML = PIXEL_FACES.ok;
      title.textContent = 'Paket Aman di Dalam Kotak';
      sub.textContent = 'Kamera dan sensor sudah memastikan ada paket. Alarm berbunyi kalau diambil tanpa izin.';
    } else {
      card.className = 'pixel-status ps-great';
      face.innerHTML = PIXEL_FACES.great;
      title.textContent = 'Kotak Sedang Kosong';
      sub.textContent = 'Alat siaga menunggu kurir menaruh paket berikutnya.';
    }
  }

  renderOv7670Preview();

  // Render 4-step vertical package timeline
  const stepPill = document.getElementById('stepper-pill');
  const steps = [
    {
      title: 'Paket Tiba',
      sub: state.packagePresent ? 'Terdeteksi stabil oleh HC-SR04 (12.5 cm)' : 'Menunggu paket diletakkan di area 30x30 cm',
      cls: state.packagePresent || state.alarmActive || state.alarmMuted ? 'done' : 'current',
      tag: state.packagePresent ? 'Selesai' : 'Siaga'
    },
    {
      title: 'Mode Proteksi Aktif',
      sub: 'Sensor mengunci keberadaan paket dan buzzer siaga lokal',
      cls: state.alarmActive || state.alarmMuted ? 'done' : state.authStatus === 'AUTHORIZED' ? 'done' : state.packagePresent ? 'current' : '',
      tag: state.packagePresent ? 'Aktif' : 'Menunggu'
    },
    {
      title: 'Otorisasi Pemilik (ACK)',
      sub: state.authStatus === 'AUTHORIZED' ? `Izin aktif ${state.authRemaining} detik (${state.lastCommandId})` : 'Memerlukan verifikasi PIN pemilik sebelum diambil',
      cls: state.authStatus === 'AUTHORIZED' ? 'current' : '',
      tag: state.authStatus === 'AUTHORIZED' ? 'ON' : 'OFF'
    },
    {
      title: state.alarmActive || state.alarmMuted ? 'Peringatan Tanpa Otorisasi' : 'Paket Diambil Sah',
      sub: state.alarmActive || state.alarmMuted ? 'Buzzer dipicu lokal oleh ESP32 (reset untuk siaga)' : 'Buzzer tetap senyap saat diambil dalam jendela izin',
      cls: state.alarmActive || state.alarmMuted ? 'danger' : '',
      tag: state.alarmActive ? 'Alarm' : state.alarmMuted ? 'Senyap' : 'Berikutnya'
    }
  ];

  const activeIdx = state.alarmActive || state.alarmMuted ? 4 : state.authStatus === 'AUTHORIZED' ? 3 : state.packagePresent ? 2 : 1;
  stepPill.textContent = `Tahap ${activeIdx} / 4`;
  stepPill.className = `pill ${state.alarmActive || state.alarmMuted ? 'pill-danger' : state.authStatus === 'AUTHORIZED' ? 'pill-safe' : 'pill-info'}`;

  document.getElementById('package-stepper').innerHTML = steps.map(s => `
    <div class="step-row ${s.cls}">
      <div class="step-track"><div class="step-dot"></div><div class="step-line"></div></div>
      <div>
        <div class="row-title">${s.title}</div>
        <div class="row-sub">${s.sub}</div>
      </div>
      <span class="pill ${s.cls === 'danger' ? 'pill-danger' : s.cls === 'done' ? 'pill-safe' : s.cls === 'current' ? 'pill-info' : 'pill-parcel'}">${s.tag}</span>
    </div>
  `).join('');
}

function addLog(title, detail, status, kind, pill) {
  const entry = {
    time: nowTime(),
    title,
    detail,
    distance: typeof state.distanceCm === 'number' ? `${state.distanceCm.toFixed(1)} cm` : '-- cm',
    status,
    kind,
    pill
  };
  state.activities.unshift(entry);
  if (window.__ppNeonReady && !window.__ppIsDemo && typeof window.__ppNeonCall === 'function' && window.__ppCurrentUsername) {
    window.__ppNeonCall('add_log', Object.assign({ username: window.__ppCurrentUsername }, entry)).catch(() => {});
  }
}

function addNotif(title, detail, level, label) {
  state.notifications.unshift({ id: Date.now(), time: nowTime(), title, detail, level, label, unread: true });
}

function stopAuthTimer() {
  if (authInterval) { clearInterval(authInterval); authInterval = null; }
  state.authRemaining = 0;
}

function stopMuteTimer() {
  if (muteInterval) { clearInterval(muteInterval); muteInterval = null; }
  state.muteRemaining = 0;
}

function getProtectionText() {
  if (!state.hardwareConnected) return 'OFF (BELUM TERHUBUNG)';
  if (state.systemState === 'STANDBY') return 'SIAGA';
  if (state.systemState === 'AUTHORIZED_PICKUP') return 'DIIZINKAN';
  return 'AKTIF';
}

function switchView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === `view-${name}`));
  document.querySelectorAll('[data-view]').forEach(b => b.classList.toggle('active', b.dataset.view === name));
  const [h, s] = TITLES[name] || TITLES.dashboard;
  const kicker = document.getElementById('greeting-kicker');
  const userName = window.__ppUserName || 'Keisya';
  if (name === 'dashboard') {
    if (kicker) { kicker.style.display = 'block'; kicker.textContent = timeGreeting(); }
    document.getElementById('topbar-title').textContent = userName;
    document.getElementById('topbar-sub').innerHTML = `${s} Penjagaan: <strong id="top-prot-label">${getProtectionText()}</strong>`;
  } else {
    if (kicker) kicker.style.display = 'none';
    document.getElementById('topbar-title').textContent = h;
    document.getElementById('topbar-sub').textContent = s;
  }
  const twinWrapEl = document.getElementById('twin-wrap');
  const beranda3dHost = document.getElementById('beranda-3d-host');
  const full3dHost = document.getElementById('full-3d-host');
  if (twinWrapEl) {
    if (name === 'twin3d' && full3dHost) {
      full3dHost.appendChild(twinWrapEl);
      twinWrapEl.classList.add('twin-wrap-full');
    } else if (name === 'dashboard' && beranda3dHost) {
      beranda3dHost.appendChild(twinWrapEl);
      twinWrapEl.classList.remove('twin-wrap-full');
    }
  }
  window.scrollTo({ top: 0, behavior: 'instant' });
  if ((name === 'dashboard' || name === 'twin3d') && twin) {
    requestAnimationFrame(() => twin.resize());
    setTimeout(() => twin.resize(), 60);
  }
  if (name === 'packages' && typeof window.ppTrackerRefresh === 'function') setTimeout(() => window.ppTrackerRefresh(), 50);
}

function updateGauge() {
  const arc = document.getElementById('gauge-arc');
  const needle = document.getElementById('gauge-needle');
  const val = document.getElementById('gauge-value');
  const sub = document.getElementById('gauge-sub');
  const totalLen = 301.6;
  let ratio = 0.1;
  let stroke = '#3062DC';

  if (state.alarmActive) {
    ratio = 1.0;
    stroke = '#DC2626';
    val.textContent = 'ALARM AKTIF';
    sub.textContent = 'Reset alarm sebelum memulai sesi pengambilan baru.';
  } else if (state.alarmMuted) {
    ratio = Math.max(0.08, state.muteRemaining / 60);
    stroke = '#B45309';
    val.textContent = `Senyap ${state.muteRemaining} dtk`;
    sub.textContent = 'Membisukan alarm tidak memberikan otorisasi pengambilan.';
  } else if (state.authStatus === 'AUTHORIZED') {
    ratio = Math.max(0.05, state.authRemaining / state.selectedDuration);
    stroke = '#15803D';
    val.textContent = `Izin ${state.authRemaining} dtk`;
    sub.textContent = 'Klik lagi untuk membatalkan izin. Izin berakhir otomatis setelah durasi habis.';
  } else if (state.authStatus === 'PENDING') {
    ratio = 0.5;
    stroke = '#B45309';
    val.textContent = 'Menunggu ACK';
    sub.textContent = `Mengirim command ${state.lastCommandId} ke ESP32...`;
  } else if (state.authStatus === 'FAILED') {
    ratio = 0.15;
    stroke = '#DC2626';
    val.textContent = 'Gagal ACK';
    sub.textContent = 'Perangkat offline atau belum ada paket. Periksa koneksi.';
  } else if (state.packagePresent) {
    ratio = 0.72;
    stroke = '#3062DC';
    val.textContent = 'Terlindungi';
    sub.textContent = 'Aktifkan izin sebelum mengambil paket.';
  } else {
    ratio = 0.12;
    stroke = '#94A3B8';
    val.textContent = 'Siaga';
    sub.textContent = 'Belum ada paket. Otorisasi tersedia setelah paket terdeteksi.';
  }

  arc.style.stroke = stroke;
  arc.setAttribute('stroke-dashoffset', (totalLen * (1 - ratio)).toFixed(1));
  needle.setAttribute('transform', `rotate(${(-90 + ratio * 180).toFixed(1)} 120 120)`);
}

function render() {
  const prot = getProtectionText();
  const topProt = document.getElementById('top-prot-label');
  if (topProt) topProt.textContent = prot;

  // Topbar device status & disconnected ESP32 onboarding visibility
  const dp = document.getElementById('device-pill');
  const isConn = Boolean(state.hardwareConnected && state.online);
  dp.classList.toggle('offline', !isConn);
  document.getElementById('device-pill-text').textContent = isConn
    ? (window.__ppIsDemo ? 'Kotak Demo · Aktif' : 'ESP32 · Terhubung')
    : 'Alat Belum Terhubung';

  const guideCard = document.getElementById('connect-guide-card');
  if (guideCard) guideCard.style.display = isConn ? 'none' : 'flex';
  const authConnAlert = document.getElementById('auth-connect-alert');
  if (authConnAlert) authConnAlert.style.display = isConn ? 'none' : 'flex';

  const camHud = document.getElementById('twin-cam-hud');
  if (camHud) {
    camHud.textContent = !isConn ? 'Wall-45 · Menunggu ESP32' :
      state.alarmActive ? 'Wall-45 · BUKTI ALARM' :
      state.foreignObject ? 'Wall-45 · BUKAN PAKET' :
      state.packagePresent ? 'Wall-45 · CLOUD AI PAKET' : 'Wall-45 · OV7670 (45°)';
  }

  const unread = state.notifications.filter(n => n.unread).length;
  const badge = document.getElementById('notif-badge');
  badge.textContent = unread;
  badge.classList.toggle('hidden', unread === 0);

  // Sync 3D Digital Twin
  if (twin) {
    twin.updateDeviceState({
      packagePresent: state.packagePresent,
      foreignObject: state.foreignObject,
      authorized: state.authStatus === 'AUTHORIZED',
      alarm: state.alarmActive,
      online: isConn
    });
  }
  const distText = !isConn
    ? '-- cm'
    : (typeof state.distanceCm === 'number' && state.distanceCm > 0)
      ? `${state.distanceCm.toFixed(1)} cm`
      : (state.openAirLabel || 'Area Terbuka');
  document.getElementById('twin-dist-hud').textContent = isConn
    ? `HC-SR04 (90°): ${distText}`
    : 'ESP32 Belum Terhubung';

  // Hero Card (5 States)
  const hero = document.getElementById('hero-card');
  hero.classList.toggle('alarm-mode', state.alarmActive || state.alarmMuted);
  const chip = document.getElementById('hero-chip');
  const title = document.getElementById('hero-title');
  const desc = document.getElementById('hero-desc');
  const pBtn = document.getElementById('hero-primary-btn');
  const mBtn = document.getElementById('hero-mute-btn');
  mBtn.style.display = (state.alarmActive || state.alarmMuted) ? 'inline-flex' : 'none';

  if (state.alarmActive) {
    chip.textContent = 'ALARM';
    title.textContent = 'PERINGATAN: PAKET DIPINDAHKAN TANPA IZIN!';
    desc.textContent = 'Pergerakan tidak sah terdeteksi. Reset untuk kembali ke siaga.';
    pBtn.textContent = 'Reset Alarm / Standby';
    mBtn.textContent = 'Bisukan 60 dtk';
  } else if (state.alarmMuted) {
    chip.textContent = `ALARM SENYAP (${state.muteRemaining} dtk)`;
    title.textContent = 'Alarm Dibisukan';
    desc.textContent = 'Alarm dibisukan sementara. Peringatan tetap aktif sampai direset.';
    pBtn.textContent = 'Reset Alarm / Standby';
    mBtn.textContent = 'Aktifkan Buzzer';
  } else if (state.authStatus === 'AUTHORIZED') {
    chip.textContent = `IZIN ${state.authRemaining} DETIK`;
    title.textContent = 'Otorisasi Diberikan (Buzzer Muted 60s)';
    desc.textContent = 'Ambil paket dalam 60 detik. Perlindungan kembali otomatis saat izin berakhir.';
    pBtn.textContent = 'Batalkan Izin';
  } else if (state.packagePresent) {
    chip.textContent = 'TERLINDUNGI';
    title.textContent = 'Paket Terdeteksi (Menunggu Diambil)';
    desc.textContent = 'Paket terlindungi. Pengambilan tanpa izin akan memicu alarm.';
    pBtn.textContent = 'Izinkan Pengambilan Paket';
  } else {
    chip.textContent = 'SIAGA';
    title.textContent = 'Belum Ada Paket';
    desc.textContent = 'Sistem siap. Simulasikan kedatangan untuk memulai perlindungan.';
    pBtn.textContent = 'Simulasi Paket Datang';
  }

  // 4 Stat Tiles
  const pkgPill = document.getElementById('tile-pkg-pill');
  const pkgVal = document.getElementById('tile-pkg-val');
  if (!isConn) {
    pkgPill.className = 'pill pill-warn'; pkgPill.textContent = 'OFFLINE'; pkgVal.textContent = 'Belum Terhubung';
  } else if (state.alarmActive) {
    pkgPill.className = 'pill pill-danger'; pkgPill.textContent = 'ALARM'; pkgVal.textContent = 'Tanpa Izin';
  } else if (state.alarmMuted) {
    pkgPill.className = 'pill pill-warn'; pkgPill.textContent = 'SENYAP 60s'; pkgVal.textContent = 'Alarm Senyap';
  } else if (state.authStatus === 'AUTHORIZED') {
    pkgPill.className = 'pill pill-safe'; pkgPill.textContent = 'IZIN 60s'; pkgVal.textContent = 'Otorisasi Aktif';
  } else if (state.packagePresent) {
    pkgPill.className = 'pill pill-parcel'; pkgPill.textContent = 'TERLINDUNGI'; pkgVal.textContent = 'Paket Terdeteksi';
  } else {
    pkgPill.className = 'pill pill-info'; pkgPill.textContent = 'SIAGA'; pkgVal.textContent = 'Belum Ada Paket';
  }

  document.getElementById('tile-dist-val').textContent = distText;

  const alPill = document.getElementById('tile-alarm-pill');
  const alIcon = document.getElementById('tile-alarm-icon');
  const alVal = document.getElementById('tile-alarm-val');
  if (state.alarmActive) {
    alPill.className = 'pill pill-danger'; alPill.textContent = 'ALARM';
    alIcon.className = 'stat-icon danger'; alVal.textContent = 'Berbunyi';
  } else if (state.alarmMuted) {
    alPill.className = 'pill pill-warn'; alPill.textContent = 'OFF';
    alIcon.className = 'stat-icon kraft'; alVal.textContent = `Senyap ${state.muteRemaining}s`;
  } else if (state.authStatus === 'AUTHORIZED') {
    alPill.className = 'pill pill-safe'; alPill.textContent = 'OFF';
    alIcon.className = 'stat-icon safe'; alVal.textContent = `Senyap ${state.authRemaining}s`;
  } else {
    alPill.className = 'pill pill-safe'; alPill.textContent = 'OFF';
    alIcon.className = 'stat-icon safe'; alVal.textContent = 'Siaga';
  }

  const protPill = document.getElementById('tile-prot-pill');
  protPill.className = `pill ${prot === 'ACTIVE' ? 'pill-info' : prot === 'STANDBY' ? 'pill-safe' : 'pill-warn'}`;
  protPill.textContent = prot;
  document.getElementById('tile-prot-val').textContent = prot;

  // Gauge + Otorisasi Toggle Button (solid single color, ON/OFF)
  updateGauge();
  const isAuthOn = state.authStatus === 'AUTHORIZED';
  const authBlocked = !state.packagePresent || state.alarmActive || state.alarmMuted || state.authStatus === 'PENDING';

  const authBadgeText = state.alarmActive || state.alarmMuted ? 'ALARM AKTIF' :
    isAuthOn ? `DIIZINKAN · ${state.authRemaining} DTK` :
    state.authStatus === 'PENDING' ? 'MENUNGGU ACK' : 'BELUM DIIZINKAN';
  const authBadgeCls = state.alarmActive || state.alarmMuted ? 'pill-danger' :
    isAuthOn ? 'pill-safe' :
    state.authStatus === 'PENDING' ? 'pill-warn' : 'pill-info';

  for (const id of ['quick-auth-pill', 'auth-state-pill']) {
    const el = document.getElementById(id);
    el.className = `pill ${authBadgeCls}`;
    el.textContent = authBadgeText;
  }

  for (const [btnId, lblId, tagId] of [
    ['quick-auth-btn', 'quick-auth-btn-label', 'quick-auth-tag'],
    ['page-auth-btn', 'page-auth-btn-label', 'page-auth-tag']
  ]) {
    const b = document.getElementById(btnId);
    b.disabled = !isAuthOn && authBlocked;
    b.classList.toggle('btn-active-on', isAuthOn);
    b.classList.toggle('btn-primary', !isAuthOn);
    document.getElementById(lblId).textContent = 'Izinkan Pengambilan Paket';
    document.getElementById(tagId).textContent = isAuthOn ? 'ON' : 'OFF';
  }

  // Kontrol Alarm Card
  const acPill = document.getElementById('alarm-ctrl-pill');
  const acNote = document.getElementById('alarm-ctrl-note');
  const muteBtn = document.getElementById('ctrl-mute-btn');
  if (state.alarmActive) {
    acPill.className = 'pill pill-danger'; acPill.textContent = 'ALARM AKTIF';
    acNote.textContent = 'Alarm sedang berbunyi. Bisukan sementara selama 60 detik atau reset ke siaga.';
    muteBtn.disabled = false;
    muteBtn.className = 'btn btn-warn';
    muteBtn.textContent = 'Bisukan 60 dtk';
  } else if (state.alarmMuted) {
    acPill.className = 'pill pill-warn'; acPill.textContent = `SENYAP ${state.muteRemaining} DTK`;
    acNote.textContent = 'Mode senyap berakhir otomatis setelah 60 detik. Membisukan alarm tidak memberi otorisasi.';
    muteBtn.disabled = false;
    muteBtn.className = 'btn btn-danger';
    muteBtn.textContent = 'Aktifkan Buzzer';
  } else {
    acPill.className = 'pill pill-safe'; acPill.textContent = 'SIAGA';
    acNote.textContent = 'Bisukan tersedia saat alarm aktif. Mode senyap berakhir otomatis setelah 60 detik.';
    muteBtn.disabled = true;
    muteBtn.className = 'btn btn-secondary';
    muteBtn.textContent = 'Bisukan 60 dtk';
  }

  // Duration buttons sync
  document.querySelectorAll('.dur-btn').forEach(b => {
    b.classList.toggle('selected', Number(b.dataset.sec) === state.selectedDuration);
  });

  // 4-Column Activity Log Table
  const renderTable = items => items.length === 0
    ? `<tr><td colspan="4" style="text-align:center; padding:18px 8px; color:var(--ink-secondary);">Belum ada catatan kejadian. Data akan muncul saat paket masuk, foto diambil, atau alarm dites.</td></tr>`
    : items.map(i => `
    <tr>
      <td class="mono" style="font-size:12px; color:var(--ink-secondary); white-space:nowrap;">${i.time}</td>
      <td>
        <div class="row-title">${i.title}</div>
        <div class="row-sub">${i.detail}</div>
      </td>
      <td class="mono" style="font-size:12px; white-space:nowrap;">${i.distance}</td>
      <td><span class="pill ${i.pill}">${i.status}</span></td>
    </tr>
  `).join('');

  document.getElementById('recent-activity-table').innerHTML = renderTable(state.activities.slice(0, 4));
  const filtered = state.activityFilter === 'all' ? state.activities : state.activities.filter(a => a.kind === state.activityFilter);
  document.getElementById('full-activity-table').innerHTML = renderTable(filtered);

  // Notifications
  document.getElementById('notif-list').innerHTML = state.notifications.length === 0
    ? `<div style="padding:18px 4px; color:var(--ink-secondary); font-size:13.5px;">Belum ada pemberitahuan.</div>`
    : state.notifications.map(n => `
    <div class="list-row">
      <div class="row-time">${n.time}</div>
      <div>
        <div class="row-title">${n.unread ? '● ' : ''}${n.title}</div>
        <div class="row-sub">${n.detail}</div>
      </div>
      <span class="pill ${n.level}">${n.label}</span>
    </div>
  `).join('');

  // Authorize Page banner
  document.getElementById('auth-detail-banner').textContent =
    state.alarmActive || state.alarmMuted ? 'Reset alarm sebelum memulai sesi pengambilan baru.' :
    isAuthOn ? `Izin aktif (${state.authRemaining} detik). Klik tombol Izinkan Pengambilan Paket lagi untuk membatalkan.` :
    !state.packagePresent ? 'Belum ada paket. Otorisasi tersedia setelah paket terdeteksi.' :
    `Aktifkan izin sebelum mengambil paket (durasi terpilih: ${state.selectedDuration} detik).`;

  // Settings / Telemetri Page
  const sc = document.getElementById('set-conn-pill');
  sc.className = `pill ${isConn ? 'pill-safe' : 'pill-warn'}`;
  sc.textContent = isConn ? 'Terhubung' : 'Belum Terhubung';
  if (!window.__ppBridgeManaged) {
    document.getElementById('set-wifi').textContent = isConn ? 'Mode Simulasi Web (Aktif)' : 'Belum Terhubung (Jalankan start_paketproof.bat)';
    document.getElementById('set-mqtt').textContent = 'api.arilo.id (deepseek-v4.1-flash)';
  }
  document.getElementById('set-dist').textContent = isConn ? distText : '-- cm (ESP32 belum terhubung)';
  document.getElementById('set-prot').textContent = prot;
  document.getElementById('set-buzzer').textContent = !isConn ? 'Nonaktif (Belum terhubung)' : state.alarmActive ? 'ACTIVE / ALARM (Berbunyi)' : state.alarmMuted ? `OFF (Senyap ${state.muteRemaining}s)` : 'OFF (Siaga)';
  document.getElementById('set-state').textContent = isConn ? state.systemState : 'DISCONNECTED';
  document.getElementById('test-buzzer-btn').disabled = false;

  renderAlertAndStepper();

  // Render My Packages cards (clean empty state for non-demo accounts when box is empty)
  const pkgGrid = document.getElementById('my-packages-grid');
  const pkgCountPill = document.getElementById('pkg-count-pill');
  if (pkgGrid) {
    const pkgs = [];
    if (state.packagePresent || state.alarmActive || state.alarmMuted) {
      pkgs.push({
        name: `Paket Aktif (Kardus / Makanan ${selectedSize})`,
        meta: state.packagePresent ? `Terdeteksi (${typeof state.distanceCm === 'number' ? state.distanceCm.toFixed(1) + ' cm' : 'sensor aktif'}) · Area kotak` : 'Diangkat dari kotak',
        status: state.alarmActive ? 'Alarm' : state.authStatus === 'AUTHORIZED' ? `Izin ${state.authRemaining}s` : state.packagePresent ? 'Terlindungi' : 'Selesai',
        pill: state.alarmActive ? 'pill-danger' : state.authStatus === 'AUTHORIZED' ? 'pill-safe' : state.packagePresent ? 'pill-parcel' : 'pill-info'
      });
    }
    if (window.__ppIsDemo) {
      pkgs.push({
        name: 'Paket Demo #00 (Selesai Diambil)',
        meta: '09:05 WIB · Pengambilan terotorisasi (Contoh Demo)',
        status: 'Aman',
        pill: 'pill-safe'
      });
    }
    if (pkgCountPill) pkgCountPill.textContent = `${pkgs.length} Paket`;
    const pkgActName = document.getElementById('pkg-active-name');
    if (pkgActName) {
      pkgActName.textContent = state.packagePresent ? `Paket Terdeteksi (${selectedSize})` : 'Belum ada paket';
    }
    pkgGrid.innerHTML = pkgs.length === 0
      ? `<div class="pkg-card"><div class="row-sub">Belum ada paket di dalam kotak hari ini.</div></div>`
      : pkgs.map(p => `
      <div class="pkg-card">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <strong style="font-size:14px;">${p.name}</strong>
          <span class="pill ${p.pill}">${p.status}</span>
        </div>
        <div class="row-sub">${p.meta}</div>
      </div>
    `).join('');
  }
}

// Otorisasi Toggle (ON -> cancel, OFF -> modal -> PENDING -> ACK -> AUTHORIZED)
function handleAuthToggle() {
  if (state.authStatus === 'AUTHORIZED') {
    stopAuthTimer();
    state.authStatus = 'IDLE';
    if (state.packagePresent) state.systemState = 'PROTECTION_MODE';
    addLog('Otorisasi Dibatalkan', 'Perlindungan diaktifkan kembali.', 'Dibatalkan', 'auth', 'pill-warn');
    showToast('Izin pengambilan dibatalkan.');
    render();
    return;
  }
  if (!state.packagePresent || state.alarmActive || state.alarmMuted) {
    showToast('Otorisasi hanya tersedia saat paket terdeteksi dan alarm nonaktif.');
    return;
  }
  document.getElementById('modal-desc').textContent =
    `Izin akan aktif selama ${state.selectedDuration} detik setelah ESP32 menerima command dan membalas ACK ACCEPTED.`;
  document.getElementById('confirm-modal').classList.add('open');
}

function requestAuthorization() {
  const cmdId = `CMD-${String(state.commandCounter++).padStart(3, '0')}`;
  state.lastCommandId = cmdId;
  state.authStatus = 'PENDING';
  render();

  setTimeout(() => {
    if (!state.online || !state.packagePresent) {
      state.authStatus = 'FAILED';
      addLog('Otorisasi Gagal', `Tidak ada balasan ACK untuk ${cmdId}.`, 'Gagal', 'alert', 'pill-danger');
      showToast('Error Alert: Tidak ada balasan ACK dari ESP32.', 'error');
      render();
      return;
    }
    state.authStatus = 'AUTHORIZED';
    state.systemState = 'AUTHORIZED_PICKUP';
    state.authRemaining = state.selectedDuration;
    addLog('Otorisasi Diberikan', `Buzzer senyap ${state.selectedDuration} detik (${cmdId}).`, 'Diizinkan', 'auth', 'pill-safe');
    addNotif('Otorisasi Diberikan', `Ambil paket dalam ${state.selectedDuration} detik (${cmdId}).`, 'pill-safe', 'Izin');
    showToast(`Success Alert: ACK diterima! Izin aktif ${state.selectedDuration} detik.`, 'success');
    render();

    stopAuthTimer();
    state.authRemaining = state.selectedDuration;
    authInterval = setInterval(() => {
      state.authRemaining -= 1;
      if (state.authRemaining <= 0) {
        stopAuthTimer();
        state.authStatus = 'IDLE';
        if (state.packagePresent) state.systemState = 'PROTECTION_MODE';
        addLog('Izin Berakhir Otomatis', 'Perlindungan kembali aktif di ESP32.', 'Terlindungi', 'auth', 'pill-info');
        showToast('Durasi izin berakhir. Perlindungan kembali aktif.');
      }
      render();
    }, 1000);
  }, 650);
}

// Alarm Mute 60s / Unmute / Reset
function toggleMuteAlarm() {
  if (state.alarmActive) {
    state.alarmActive = false;
    state.alarmMuted = true;
    state.systemState = 'ALARM_MUTED';
    state.muteRemaining = 60;
    addLog('Alarm Dibisukan', 'Mode senyap 60 detik. Peringatan tetap aktif.', 'Senyap 60s', 'alert', 'pill-warn');
    showToast('Alarm dibisukan sementara selama 60 detik.');
    render();

    stopMuteTimer();
    state.muteRemaining = 60;
    muteInterval = setInterval(() => {
      state.muteRemaining -= 1;
      if (state.muteRemaining <= 0) {
        stopMuteTimer();
        if (state.alarmMuted) {
          state.alarmMuted = false;
          state.alarmActive = true;
          state.systemState = 'ALARM_TRIGGERED';
          addLog('Mode Senyap Berakhir', 'Buzzer aktif kembali otomatis setelah 60 detik.', 'Alarm', 'alert', 'pill-danger');
          showToast('Mode senyap 60 detik berakhir. Buzzer berbunyi kembali!');
        }
      }
      render();
    }, 1000);
  } else if (state.alarmMuted) {
    stopMuteTimer();
    state.alarmMuted = false;
    state.alarmActive = true;
    state.systemState = 'ALARM_TRIGGERED';
    addLog('Buzzer Diaktifkan Kembali', 'Pemilik membatalkan mode senyap.', 'Alarm', 'alert', 'pill-danger');
    showToast('Buzzer diaktifkan kembali.');
    render();
  }
}

function resetAlarm() {
  stopMuteTimer();
  stopAuthTimer();
  state.alarmActive = false;
  state.alarmMuted = false;
  state.authStatus = 'IDLE';
  state.systemState = state.packagePresent ? 'PROTECTION_MODE' : 'STANDBY';
  addLog('Reset Alarm / Standby', 'Sistem kembali ke kondisi normal. Riwayat tetap tersimpan.', 'Siaga', 'auth', 'pill-info');
  showToast('Sistem direset ke mode siaga.');
  render();
}

// Device Simulations
function simulateArrive() {
  alertDismissed = false;
  state.online = true;
  state.hardwareConnected = true;
  stopAuthTimer();
  stopMuteTimer();
  state.packagePresent = true;
  state.foreignObject = false;
  state.distanceCm = 18.5;
  state.alarmActive = false;
  state.alarmMuted = false;
  state.authStatus = 'IDLE';
  state.systemState = 'PROTECTION_MODE';
  captureOv7670Snapshot('Otomatis saat paket tiba (Cloud AI: PAKET)');
  addLog('Paket Tiba (PROTECTED)', 'HC-SR04 deteksi 18.5 cm & Cloud Vision AI verifikasi paket (96%).', 'Terlindungi', 'detect', 'pill-parcel');
  addNotif('Paket Terdeteksi', 'Cloud Vision AI verifikasi paket sah. Mode PROTECTED aktif.', 'pill-parcel', 'Terlindungi');
  showToast('Info Alert: Paket tiba (18.5 cm). Cloud AI konfirmasi PAKET -> PROTECTED.', 'info');
  render();
}

function simulateForeignObject() {
  alertDismissed = false;
  state.online = true;
  state.hardwareConnected = true;
  stopAuthTimer();
  stopMuteTimer();
  state.packagePresent = false;
  state.foreignObject = true;
  state.distanceCm = 24.0;
  state.alarmActive = false;
  state.alarmMuted = false;
  state.authStatus = 'IDLE';
  state.systemState = 'STANDBY';
  captureOv7670Snapshot('Otomatis: Objek Asing / Bukan Paket (91%)');
  addLog('Objek Asing (REJECTED_WAIT)', 'HC-SR04 deteksi 24.0 cm, Cloud Vision AI mendeteksi bukan paket (diabaikan).', 'Diabaikan', 'detect', 'pill-warn');
  addNotif('Objek Asing Terdeteksi', 'Bukan paket (91%). Mode REJECTED_WAIT mencegah alarm palsu.', 'pill-warn', 'Bukan Paket');
  showToast('Info Alert: Cloud AI mendeteksi Objek Asing (91%). REJECTED_WAIT (anti false alarm).', 'info');
  render();
}

function simulatePickup() {
  alertDismissed = false;
  if (state.foreignObject) {
    state.foreignObject = false;
    state.distanceCm = 45.0;
    state.systemState = 'STANDBY';
    addLog('Objek Asing Diangkat', 'Benda non-paket dikeluarkan dari box tanpa alarm.', 'Siaga', 'detect', 'pill-info');
    showToast('Info Alert: Objek asing dikeluarkan. Box kosong (45.0 cm).', 'info');
    render();
    return;
  }
  if (!state.packagePresent) { showToast('Info Alert: Belum ada paket di kotak.', 'info'); return; }
  state.packagePresent = false;
  state.distanceCm = 45.0;
  if (state.authStatus === 'AUTHORIZED') {
    stopAuthTimer();
    state.authStatus = 'IDLE';
    state.systemState = 'STANDBY';
    captureOv7670Snapshot('Otomatis setelah pengambilan sah');
    addLog('Pengambilan Terotorisasi', `Paket diambil sah dalam jendela ${state.lastCommandId}.`, 'Aman', 'auth', 'pill-safe');
    addNotif('Paket Diambil dengan Izin', 'Buzzer tetap senyap dan sistem kembali siaga.', 'pill-safe', 'Aman');
    showToast('Success Alert: Paket diambil secara sah. Sistem kembali siaga.', 'success');
  } else {
    stopMuteTimer();
    state.alarmActive = true;
    state.alarmMuted = false;
    state.systemState = 'ALARM_TRIGGERED';
    playBuzzerSound(2400, 700, 2);
    captureOv7670Snapshot('Otomatis saat alarm aktif (bukti)');
    addLog('Paket Dipindahkan Tanpa Izin', 'Tidak ada izin aktif. Buzzer menyala & OV7670 memotret bukti.', 'Alarm', 'alert', 'pill-danger');
    addNotif('PERINGATAN: Paket Dipindahkan Tanpa Izin!', 'Buzzer aktif lokal di ESP32 & OV7670 menyimpan foto bukti.', 'pill-danger', 'Alarm');
    showToast('Error Alert: Paket dipindahkan tanpa izin! Buzzer aktif & foto bukti diambil.', 'error');
  }
  render();
}

function toggleOffline() {
  state.online = !state.online;
  if (!state.online) {
    addLog('Koneksi Terputus', 'Perangkat luring. Alarm lokal tetap berjalan.', 'Luring', 'alert', 'pill-danger');
    addNotif('Perangkat Luring', 'Wi-Fi/MQTT terputus. Alarm lokal ESP32 tetap aktif.', 'pill-danger', 'Luring');
    showToast('Simulasi: perangkat luring.');
  } else {
    addLog('Perangkat Terhubung', 'Koneksi sensor dan MQTT kembali stabil.', 'Daring', 'auth', 'pill-safe');
    showToast('Simulasi: perangkat kembali daring.');
  }
  render();
}

// Mount 3D Digital Twin safely (WebGL error can NEVER break sidebar or buttons!)
try {
  twin = window.createPaketProof3D(document.getElementById('twin-3d-mount'));
} catch (err) {
  console.warn('WebGL 3D tidak tersedia:', err);
  twin = null;
}

// Bulletproof Delegated Navigation (Sidebar, Akses Cepat, Mobile Nav, Drawer)
document.addEventListener('click', (e) => {
  const navBtn = e.target.closest('[data-view]');
  if (navBtn) {
    switchView(navBtn.dataset.view);
    return;
  }
  const jumpBtn = e.target.closest('[data-jump]');
  if (jumpBtn) {
    switchView(jumpBtn.dataset.jump);
    return;
  }
  const drawerBtn = e.target.closest('[data-drawer-view]');
  if (drawerBtn) {
    const dr = document.getElementById('profile-drawer');
    if (dr) dr.classList.remove('open');
    switchView(drawerBtn.dataset.drawerView);
    return;
  }
  const foodCard = e.target.closest('#quick-food-jump');
  if (foodCard) {
    switchView('packages');
    const typeSel = document.getElementById('tf-type');
    if (typeSel) {
      typeSel.value = 'makanan';
      typeSel.dispatchEvent(new Event('change'));
    }
  }
});

const guideSimBtn = document.getElementById('btn-guide-sim');
if (guideSimBtn) {
  guideSimBtn.addEventListener('click', () => {
    simulateArrive();
  });
}

// Event Bindings
document.querySelectorAll('[data-cam]').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('[data-cam]').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    if (twin) twin.setView(btn.dataset.cam);
  });
});

document.getElementById('btn-xray').addEventListener('click', (e) => {
  if (!twin) return;
  const isXray = twin.toggleXray();
  e.target.textContent = isXray ? 'Tutup Casing' : 'Lihat Isi';
  e.target.classList.toggle('active', isXray);
});

document.getElementById('btn-zoom-in').addEventListener('click', () => {
  if (twin) twin.zoomIn();
});
document.getElementById('btn-zoom-out').addEventListener('click', () => {
  if (twin) twin.zoomOut();
});
function setTwinExpanded(expanded) {
  twinExpanded = expanded;
  const wrap = document.getElementById('twin-wrap');
  const btn = document.getElementById('btn-expand-3d');
  wrap.classList.toggle('twin-expanded', twinExpanded);
  btn.textContent = twinExpanded ? 'Kecilkan 3D' : 'Perbesar 3D';
  btn.classList.toggle('active', twinExpanded);
  requestAnimationFrame(() => { if (twin) twin.resize(); });
  setTimeout(() => { if (twin) twin.resize(); }, 80);
}

document.getElementById('btn-expand-3d').addEventListener('click', () => {
  setTwinExpanded(!twinExpanded);
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && twinExpanded) setTwinExpanded(false);
});

document.getElementById('btn-snap-cam').addEventListener('click', () => {
  captureOv7670Snapshot('Manual oleh pemilik');
  addLog('Foto OV7670 Diambil', `Snapshot manual QQVGA 160x120 BMP: ${state.packagePresent ? 'Paket terkonfirmasi' : 'Kotak kosong'}.`, 'Kamera', 'detect', 'pill-info');
  showToast('Info Alert: Snapshot manual OV7670 (160x120 BMP) berhasil diambil.', 'info');
  render();
});

// (Navigation bindings handled via delegated listener above)

document.getElementById('hero-primary-btn').addEventListener('click', () => {
  if (state.alarmActive || state.alarmMuted) resetAlarm();
  else if (!state.packagePresent) simulateArrive();
  else handleAuthToggle();
});
document.getElementById('hero-mute-btn').addEventListener('click', toggleMuteAlarm);

document.querySelectorAll('.dur-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.selectedDuration = Number(btn.dataset.sec);
    render();
  });
});

const modal = document.getElementById('confirm-modal');
document.getElementById('quick-auth-btn').addEventListener('click', handleAuthToggle);
document.getElementById('page-auth-btn').addEventListener('click', handleAuthToggle);
document.getElementById('modal-cancel').addEventListener('click', () => modal.classList.remove('open'));
document.getElementById('modal-confirm').addEventListener('click', () => {
  const pin = ['pin-1','pin-2','pin-3','pin-4'].map(id => document.getElementById(id).value).join('');
  const expectedPin = window.__ppUserPin || '1234';
  if (pin.length !== 4 || !/^\d{4}$/.test(pin) || pin !== expectedPin) {
    showToast(`PIN belum cocok. Masukkan 4 angka PIN akun Anda (${expectedPin === '1234' ? 'demo: 1234' : 'sesuai profil'}).`, 'error');
    return;
  }
  alertDismissed = false;
  modal.classList.remove('open');
  requestAuthorization();
});

document.getElementById('pixel-dismiss-btn').addEventListener('click', () => {
  alertDismissed = true;
  document.getElementById('pixel-status-card').style.display = 'none';
});
document.getElementById('toast-close').addEventListener('click', () => {
  document.getElementById('toast').classList.remove('show');
});

document.getElementById('ctrl-reset-btn').addEventListener('click', resetAlarm);
document.getElementById('ctrl-mute-btn').addEventListener('click', toggleMuteAlarm);
document.getElementById('reset-alarm-btn').addEventListener('click', resetAlarm);

document.querySelectorAll('#activity-filters .chip').forEach(ch => {
  ch.addEventListener('click', () => {
    document.querySelectorAll('#activity-filters .chip').forEach(c => c.classList.remove('active'));
    ch.classList.add('active');
    state.activityFilter = ch.dataset.filter;
    render();
  });
});

document.getElementById('mark-read-btn').addEventListener('click', () => {
  state.notifications.forEach(n => { n.unread = false; });
  render();
  showToast('Semua notifikasi ditandai dibaca.');
});
function playBuzzerSound(freq = 2200, durMs = 350, pulses = 1) {
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    for (let i = 0; i < pulses; i++) {
      const start = ctx.currentTime + i * ((durMs + 140) / 1000);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'square';
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.08, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durMs / 1000);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + durMs / 1000);
    }
  } catch (_) {}
}

document.getElementById('test-buzzer-btn').addEventListener('click', () => {
  playBuzzerSound(2300, 650, 1);
  addLog('Tes Alarm', 'Bunyi alarm 1 detik berhasil dites.', 'Tes', 'auth', 'pill-info');
  showToast('Alarm berbunyi (tes 1 detik berhasil).', 'success');
  render();
});

// Dedicated Kotak 3D page simulation buttons
const t3Arrive = document.getElementById('twin3d-sim-arrive');
const t3Foreign = document.getElementById('twin3d-sim-foreign');
const t3Pickup = document.getElementById('twin3d-sim-pickup');
const t3Reset = document.getElementById('twin3d-sim-reset');
if (t3Arrive) t3Arrive.addEventListener('click', simulateArrive);
if (t3Foreign) t3Foreign.addEventListener('click', simulateForeignObject);
if (t3Pickup) t3Pickup.addEventListener('click', simulatePickup);
if (t3Reset) t3Reset.addEventListener('click', resetAlarm);

// (Quick Food Card jump handled by delegated navigation listener above)

// Top Search Bar -> Filter & Focus in Paket & Peta
const topSearchForm = document.getElementById('top-search-form');
if (topSearchForm) {
  topSearchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = (document.getElementById('top-search-input').value || '').trim();
    if (typeof window.ppTrackerSearch === 'function') {
      window.ppTrackerSearch(q);
    } else {
      switchView('packages');
    }
  });
}
document.getElementById('sim-arrive').addEventListener('click', simulateArrive);
document.getElementById('sim-foreign').addEventListener('click', simulateForeignObject);
document.getElementById('sim-pickup').addEventListener('click', simulatePickup);
document.getElementById('sim-offline').addEventListener('click', toggleOffline);

function syncPinInputs() {
  for (let i = 0; i < 4; i++) {
    document.getElementById(`pin-${i + 1}`).value = pinBuffer[i] || '';
  }
}

document.querySelectorAll('#pin-keypad .key-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const k = btn.dataset.key;
    if (k === 'C') pinBuffer = '';
    else if (k === 'DEL') pinBuffer = pinBuffer.slice(0, -1);
    else if (pinBuffer.length < 4) pinBuffer += k;
    syncPinInputs();
  });
});

document.querySelectorAll('#size-group .size-pill').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#size-group .size-pill').forEach(b => b.classList.remove('selected'));
    btn.classList.add('selected');
    selectedSize = btn.dataset.size;
    document.getElementById('selected-size-label').textContent = SIZE_LABELS[selectedSize] || selectedSize;
    render();
  });
});

document.getElementById('pkg-auth-btn').addEventListener('click', handleAuthToggle);

const drawer = document.getElementById('profile-drawer');
document.getElementById('open-drawer-btn').addEventListener('click', () => drawer.classList.add('open'));
document.getElementById('close-drawer-btn').addEventListener('click', () => drawer.classList.remove('open'));
drawer.addEventListener('click', (e) => { if (e.target === drawer) drawer.classList.remove('open'); });
// (Drawer view navigation handled by delegated listener above)
document.getElementById('drawer-pin-btn').addEventListener('click', () => {
  drawer.classList.remove('open');
  handleAuthToggle();
});

render();
