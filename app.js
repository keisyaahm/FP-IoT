// PaketProof V2.1: Complete 5-State Controller + 3D Twin + Alarm Mute 60s + T+ Session Log
// shortcut: uses local in-browser simulation for MQTT/ACK; replace requestAuthorization() with fetch('/api/device/01/authorize') or Node-RED WebSocket when hardware is connected.

const sessionStart = Date.now();

const DEMO_ACTIVITIES = [
  { time: '10:20:05', title: 'Paket Tiba', detail: 'Sensor mendeteksi paket masuk dan kamera langsung memotret bukti.', distance: '18.5 cm', status: 'Dijaga', kind: 'detect', pill: 'pill-parcel' },
  { time: '09:05:12', title: 'Alat Terhubung', detail: 'Kamera, sensor jarak, dan alarm kotak siap memantau.', distance: '40.0 cm', status: 'Aktif', kind: 'auth', pill: 'pill-info' },
  { time: '09:00:00', title: 'Kotak Siaga', detail: 'Alat menyala dan mulai memantau area kotak.', distance: '40.0 cm', status: 'Siaga', kind: 'detect', pill: 'pill-safe' }
];

const DEMO_NOTIFICATIONS = [
  { id: 1, time: '10:20:05', title: 'Ada Paket Baru di Kotak', detail: 'Foto paket sudah tersimpan. Beri izin dulu sebelum mengambilnya.', level: 'pill-parcel', label: 'Dijaga', unread: true },
  { id: 2, time: '09:00:00', title: 'Kotak Paket Aktif', detail: 'Alat sudah terhubung dan siap menjaga kiriman Anda.', level: 'pill-info', label: 'Aktif', unread: false }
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
      ? 'Contoh hasil pengecekan foto untuk akun demo. Klik Cek Foto dari HP untuk mencoba foto Anda sendiri.'
      : 'Kotak belum tersambung. Nyalakan alat di dekat Wi-Fi, atau klik Cek Foto dari HP untuk mengetes foto.';
  }
  render();
};

const TITLES = {
  dashboard: ['Beranda', 'Kondisi kotak paket hari ini.'],
  packages: ['Lacak Paket', 'Pantau posisi paket belanja dan pesanan makanan di peta.'],
  twin3d: ['Model 3D', 'Bentuk casing 3D kotak paket ukuran 114 x 88 x 46 mm.'],
  activity: ['Riwayat', 'Catatan paket masuk, izin ambil, dan bunyi alarm.'],
  notifications: ['Pemberitahuan', 'Kabar terbaru dari kotak paket Anda.'],
  settings: ['Pengaturan Alat', 'Cek kondisi koneksi, sensor jarak, kamera, dan alarm kotak.']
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
      ? 'Belum ada foto. Tekan Ambil Foto atau pilih foto dari HP.'
      : `Diambil pukul ${state.lastPhotoTime} WIB · ${state.lastPhotoTrigger}`;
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
      stateEl.textContent = 'DIIZINKAN';
      stateEl.style.color = '#4ADE80';
    } else if (state.packagePresent) {
      stateEl.textContent = 'DIJAGA';
      stateEl.style.color = '#7DD3FC';
    } else {
      stateEl.textContent = 'SIAGA';
      stateEl.style.color = '#CBD5E1';
    }
  }

  if (state.realPhotoUrl) {
    const pct = state.aiConfidence ? Math.round(state.aiConfidence * 100) : 96;
    const lbl = state.aiLabel || (state.packagePresent ? 'Paket' : 'Benda lain');
    let bboxCls = state.authStatus === 'AUTHORIZED' ? 'cam-bbox authorized' : 'cam-bbox';
    let bboxStyle = '';
    let tagTxt = '';

    if (state.aiAnalyzing) {
      detEl.textContent = 'Sedang mengecek isi foto...';
      tagTxt = 'MENGECEK FOTO...';
      bboxStyle = 'border-color:#38BDF8;';
    } else if (state.aiIsPackage === null) {
      detEl.textContent = `Foto kotak: ${lbl}`;
      tagTxt = state.alarmActive ? 'FOTO ALARM' : 'FOTO KOTAK';
      bboxStyle = state.alarmActive ? 'border-color:#EF4444;' : 'border-color:#38BDF8;';
    } else {
      detEl.textContent = `Terdeteksi: ${lbl} (${pct}%)`;
      const notPkg = (typeof state.aiIsPackage === 'boolean') ? !state.aiIsPackage : (!state.packagePresent || state.foreignObject);
      tagTxt = notPkg ? `BUKAN PAKET ${pct}%` : `PAKET ${pct}%`;
      if (notPkg) bboxStyle = 'border-color:#F59E0B;';
    }

    sceneEl.innerHTML = `
      <img src="${state.realPhotoUrl}" alt="Foto terbaru kotak paket" class="cam-photo" />
      <div class="${bboxCls}" style="${bboxStyle}">
        <span class="cam-bbox-tag mono">${tagTxt}</span>
      </div>`;
  } else if (state.foreignObject) {
    detEl.textContent = 'Benda di kotak bukan paket (diabaikan)';
    if (stateEl) { stateEl.textContent = 'DIABAIKAN'; stateEl.style.color = '#FCD34D'; }
    sceneEl.innerHTML = `
      <div class="cam-empty-state" style="background:#1E293B;">
        <div class="cam-empty-frame mono" style="border-color:#F59E0B; color:#FDE68A;">BUKAN PAKET · DIABAIKAN</div>
      </div>`;
  } else if (state.packagePresent) {
    detEl.textContent = 'Paket terdeteksi di dalam kotak (96%)';
    const bboxCls = state.authStatus === 'AUTHORIZED' ? 'cam-bbox authorized' : 'cam-bbox';
    sceneEl.innerHTML = `
      <img src="assets/cam-parcel.jpg" alt="Foto paket di kotak" class="cam-photo" />
      <div class="${bboxCls}">
        <span class="cam-bbox-tag mono">PAKET AMAN 96%</span>
      </div>`;
  } else {
    detEl.textContent = state.alarmActive ? 'Paket diangkat tanpa izin!' : 'Area kotak masih kosong';
    sceneEl.innerHTML = `
      <div class="cam-empty-state ${state.alarmActive ? 'alarm' : ''}">
        <div class="cam-empty-frame mono">${state.alarmActive ? 'PAKET DIAMBIL TANPA IZIN' : 'KOTAK KOSONG · SIAGA'}</div>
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
      card.className = 'pixel-status ps-alert clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.alert;
      if (title) title.textContent = 'Ada yang mengambil paket tanpa izin!';
      if (sub) sub.textContent = 'Alarm kotak berbunyi dan kamera menyimpan foto bukti.';
    } else if (state.alarmMuted) {
      card.className = 'pixel-status ps-alert clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.alert;
      if (title) title.textContent = `Alarm didiamkan sementara (${state.muteRemaining} detik)`;
      if (sub) sub.textContent = 'Tekan Reset kalau keadaan sudah aman.';
    } else if (state.authStatus === 'AUTHORIZED') {
      card.className = 'pixel-status ps-great clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.great;
      if (title) title.textContent = `Silakan ambil paket (${state.authRemaining} detik tersisa)`;
      if (sub) sub.textContent = 'Alarm mati sementara agar paket bisa diambil dengan tenang.';
    } else if (state.foreignObject) {
      card.className = 'pixel-status ps-ok clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.ok;
      if (title) title.textContent = 'Benda di kotak bukan paket';
      if (sub) sub.textContent = 'Kamera mengenali benda biasa, jadi alarm tidak dinyalakan.';
    } else if (state.packagePresent) {
      card.className = 'pixel-status ps-ok clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.ok;
      if (title) title.textContent = 'Paket aman di dalam kotak';
      if (sub) sub.textContent = 'Alarm akan berbunyi kalau paket diangkat tanpa izin.';
    } else {
      card.className = 'pixel-status ps-great clean-status-bar';
      if (face) face.innerHTML = PIXEL_FACES.great;
      if (title) title.textContent = 'Kotak sedang kosong';
      if (sub) sub.textContent = 'Alat siaga menunggu paket berikutnya datang.';
    }
  }

  renderOv7670Preview();

  const stepEl = document.getElementById('package-stepper');
  if (!stepEl) return;
  const stepPill = document.getElementById('stepper-pill');
  const steps = [
    {
      title: 'Paket Tiba',
      sub: state.packagePresent ? 'Paket sudah terdeteksi di dalam kotak' : 'Menunggu paket diletakkan',
      cls: state.packagePresent || state.alarmActive || state.alarmMuted ? 'done' : 'current',
      tag: state.packagePresent ? 'Selesai' : 'Siaga'
    },
    {
      title: 'Sedang Dijaga',
      sub: 'Alarm siaga bila paket diangkat tanpa izin',
      cls: state.alarmActive || state.alarmMuted ? 'done' : state.authStatus === 'AUTHORIZED' ? 'done' : state.packagePresent ? 'current' : '',
      tag: state.packagePresent ? 'Aktif' : 'Menunggu'
    },
    {
      title: 'Izin Ambil',
      sub: state.authStatus === 'AUTHORIZED' ? `Izin aktif ${state.authRemaining} detik` : 'Masukkan PIN sebelum mengambil paket',
      cls: state.authStatus === 'AUTHORIZED' ? 'current' : '',
      tag: state.authStatus === 'AUTHORIZED' ? 'ON' : 'OFF'
    },
    {
      title: state.alarmActive || state.alarmMuted ? 'Diambil Tanpa Izin' : 'Paket Diambil Aman',
      sub: state.alarmActive || state.alarmMuted ? 'Alarm berbunyi (tekan Reset untuk menghentikan)' : 'Alarm tetap diam saat diambil dengan izin',
      cls: state.alarmActive || state.alarmMuted ? 'danger' : '',
      tag: state.alarmActive ? 'Alarm' : state.alarmMuted ? 'Diam' : 'Berikutnya'
    }
  ];

  const activeIdx = state.alarmActive || state.alarmMuted ? 4 : state.authStatus === 'AUTHORIZED' ? 3 : state.packagePresent ? 2 : 1;
  if (stepPill) {
    stepPill.textContent = `Tahap ${activeIdx} / 4`;
    stepPill.className = `pill ${state.alarmActive || state.alarmMuted ? 'pill-danger' : state.authStatus === 'AUTHORIZED' ? 'pill-safe' : 'pill-info'}`;
  }
  stepEl.innerHTML = steps.map(s => `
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

const BASE_DOC_TITLE = document.title;
let titleFlashTimer = null;

function setTitleAlert(active, text) {
  if (titleFlashTimer) { clearInterval(titleFlashTimer); titleFlashTimer = null; }
  if (!active) {
    document.title = BASE_DOC_TITLE;
    return;
  }
  let flip = false;
  document.title = text;
  titleFlashTimer = setInterval(() => {
    flip = !flip;
    document.title = flip ? BASE_DOC_TITLE : text;
  }, 900);
}

window.ppNotifyUser = function (title, body, urgent = false) {
  if (urgent) {
    startWebAlarmSiren(25000);
    if (navigator.vibrate) {
      try { navigator.vibrate([450, 150, 450, 150, 450, 150, 600]); } catch (_) {}
    }
    setTitleAlert(true, `⚠️ ${title}`);
  }
  if ('Notification' in window && Notification.permission === 'granted') {
    try {
      const n = new Notification(title, {
        body,
        icon: 'assets/favicon.svg',
        tag: urgent ? 'paketproof-alarm' : 'paketproof-info',
        renotify: urgent,
        requireInteraction: urgent
      });
      n.onclick = () => { try { window.focus(); n.close(); } catch (_) {} };
    } catch (_) {}
  }
};

function syncNotifPermissionBtn() {
  const btn = document.getElementById('btn-enable-notif');
  if (!btn) return;
  if (!('Notification' in window) || Notification.permission === 'granted') {
    btn.style.display = 'none';
  } else if (Notification.permission === 'denied') {
    btn.style.display = 'none';
  } else {
    btn.style.display = 'inline-flex';
  }
}

function addNotif(title, detail, level, label) {
  state.notifications.unshift({ id: Date.now(), time: nowTime(), title, detail, level, label, unread: true });
  const urgent = (level === 'pill-danger');
  window.ppNotifyUser(title, detail, urgent);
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
  if (!state.hardwareConnected) return 'Belum Terhubung';
  if (state.systemState === 'STANDBY') return 'Siaga';
  if (state.systemState === 'AUTHORIZED_PICKUP') return 'Diizinkan';
  return 'Aktif';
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
    val.textContent = 'Alarm Bunyi';
    sub.textContent = 'Tekan Reset kalau keadaan sudah aman.';
  } else if (state.alarmMuted) {
    ratio = Math.max(0.08, state.muteRemaining / 60);
    stroke = '#B45309';
    val.textContent = `Diam ${state.muteRemaining} dtk`;
    sub.textContent = 'Alarm diam sementara. Tekan Reset kalau sudah aman.';
  } else if (state.authStatus === 'AUTHORIZED') {
    ratio = Math.max(0.05, state.authRemaining / state.selectedDuration);
    stroke = '#15803D';
    val.textContent = `Izin ${state.authRemaining} dtk`;
    sub.textContent = 'Silakan ambil paket sekarang. Tekan lagi jika ingin batal.';
  } else if (state.authStatus === 'PENDING') {
    ratio = 0.5;
    stroke = '#B45309';
    val.textContent = 'Mengirim...';
    sub.textContent = 'Sedang mengirim izin ke kotak paket...';
  } else if (state.authStatus === 'FAILED') {
    ratio = 0.15;
    stroke = '#DC2626';
    val.textContent = 'Gagal';
    sub.textContent = 'Kotak belum merespons. Cek apakah alat sudah menyala.';
  } else if (state.packagePresent) {
    ratio = 0.72;
    stroke = '#3062DC';
    val.textContent = 'Dijaga';
    sub.textContent = 'Tekan tombol di bawah sebelum mengambil paket.';
  } else {
    ratio = 0.12;
    stroke = '#94A3B8';
    val.textContent = 'Siaga';
    sub.textContent = 'Tombol aktif begitu ada paket di kotak.';
  }

  arc.style.stroke = stroke;
  arc.setAttribute('stroke-dashoffset', (totalLen * (1 - ratio)).toFixed(1));
  needle.setAttribute('transform', `rotate(${(-90 + ratio * 180).toFixed(1)} 120 120)`);
}

function render() {
  const prot = getProtectionText();
  const topProt = document.getElementById('top-prot-label');
  if (topProt) topProt.textContent = prot;

  const dp = document.getElementById('device-pill');
  const isConn = Boolean(state.hardwareConnected && state.online);
  if (dp) dp.classList.toggle('offline', !isConn);
  const dpTxt = document.getElementById('device-pill-text');
  if (dpTxt) {
    dpTxt.textContent = isConn
      ? (window.__ppIsDemo ? 'Mode Demo' : 'Alat Terhubung')
      : 'Belum Terhubung';
  }

  const guideCard = document.getElementById('connect-guide-card');
  if (guideCard) guideCard.style.display = isConn ? 'none' : 'flex';
  const authConnAlert = document.getElementById('auth-connect-alert');
  if (authConnAlert) authConnAlert.style.display = isConn ? 'none' : 'flex';

  const camHud = document.getElementById('twin-cam-hud');
  if (camHud) {
    camHud.textContent = !isConn ? 'Kamera 45° · Sensor 90°' :
      state.alarmActive ? 'Alarm Bunyi' :
      state.foreignObject ? 'Bukan Paket' :
      state.packagePresent ? 'Paket Dijaga' : 'Kotak Siaga';
  }

  const unread = state.notifications.filter(n => n.unread).length;
  const badge = document.getElementById('notif-badge');
  if (badge) {
    badge.textContent = unread;
    badge.classList.toggle('hidden', unread === 0);
  }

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
      : (state.openAirLabel || 'Area Kosong');
  const distHud = document.getElementById('twin-dist-hud');
  if (distHud) distHud.textContent = isConn ? `Jarak: ${distText}` : 'Alat Belum Terhubung';

  // Optional Hero Card (if present)
  const hero = document.getElementById('hero-card');
  if (hero) {
    hero.classList.toggle('alarm-mode', state.alarmActive || state.alarmMuted);
    const chip = document.getElementById('hero-chip');
    const title = document.getElementById('hero-title');
    const desc = document.getElementById('hero-desc');
    const pBtn = document.getElementById('hero-primary-btn');
    const mBtn = document.getElementById('hero-mute-btn');
    if (mBtn) mBtn.style.display = (state.alarmActive || state.alarmMuted) ? 'inline-flex' : 'none';
    if (chip && title && desc && pBtn) {
      if (state.alarmActive) {
        chip.textContent = 'ALARM';
        title.textContent = 'Paket Diambil Tanpa Izin!';
        desc.textContent = 'Alarm berbunyi. Tekan Reset untuk kembali siaga.';
        pBtn.textContent = 'Reset Alarm';
        if (mBtn) mBtn.textContent = 'Diamkan 60 dtk';
      } else if (state.alarmMuted) {
        chip.textContent = `DIAM ${state.muteRemaining} DTK`;
        title.textContent = 'Alarm Didiamkan';
        desc.textContent = 'Alarm diam sementara. Tekan Reset kalau sudah aman.';
        pBtn.textContent = 'Reset Alarm';
        if (mBtn) mBtn.textContent = 'Bunyikan Lagi';
      } else if (state.authStatus === 'AUTHORIZED') {
        chip.textContent = `IZIN ${state.authRemaining} DTK`;
        title.textContent = 'Izin Ambil Aktif';
        desc.textContent = 'Silakan ambil paket sebelum waktu habis.';
        pBtn.textContent = 'Batalkan Izin';
      } else if (state.packagePresent) {
        chip.textContent = 'DIJAGA';
        title.textContent = 'Ada Paket di Kotak';
        desc.textContent = 'Alarm akan bunyi jika diambil tanpa izin.';
        pBtn.textContent = 'Izinkan Ambil Paket';
      } else {
        chip.textContent = 'SIAGA';
        title.textContent = 'Kotak Kosong';
        desc.textContent = 'Alat siap memantau paket yang masuk.';
        pBtn.textContent = 'Coba Simulasi';
      }
    }
  }

  // 3 Stat Tiles
  const pkgPill = document.getElementById('tile-pkg-pill');
  const pkgVal = document.getElementById('tile-pkg-val');
  if (pkgPill && pkgVal) {
    if (!isConn) {
      pkgPill.className = 'pill pill-warn'; pkgPill.textContent = 'OFFLINE'; pkgVal.textContent = 'Belum Terhubung';
    } else if (state.alarmActive) {
      pkgPill.className = 'pill pill-danger'; pkgPill.textContent = 'ALARM'; pkgVal.textContent = 'Tanpa Izin';
    } else if (state.alarmMuted) {
      pkgPill.className = 'pill pill-warn'; pkgPill.textContent = 'DIAM'; pkgVal.textContent = 'Alarm Diam';
    } else if (state.authStatus === 'AUTHORIZED') {
      pkgPill.className = 'pill pill-safe'; pkgPill.textContent = 'DIIZINKAN'; pkgVal.textContent = 'Boleh Diambil';
    } else if (state.packagePresent) {
      pkgPill.className = 'pill pill-parcel'; pkgPill.textContent = 'DIJAGA'; pkgVal.textContent = 'Ada Paket';
    } else {
      pkgPill.className = 'pill pill-info'; pkgPill.textContent = 'SIAGA'; pkgVal.textContent = 'Kosong';
    }
  }

  const distTile = document.getElementById('tile-dist-val');
  if (distTile) distTile.textContent = distText;

  const alPill = document.getElementById('tile-alarm-pill');
  const alIcon = document.getElementById('tile-alarm-icon');
  const alVal = document.getElementById('tile-alarm-val');
  if (alPill && alIcon && alVal) {
    if (state.alarmActive) {
      alPill.className = 'pill pill-danger'; alPill.textContent = 'BUNYI';
      alIcon.className = 'stat-icon danger'; alVal.textContent = 'Berbunyi';
    } else if (state.alarmMuted) {
      alPill.className = 'pill pill-warn'; alPill.textContent = 'DIAM';
      alIcon.className = 'stat-icon kraft'; alVal.textContent = `Diam ${state.muteRemaining} dtk`;
    } else if (state.authStatus === 'AUTHORIZED') {
      alPill.className = 'pill pill-safe'; alPill.textContent = 'DIAM';
      alIcon.className = 'stat-icon safe'; alVal.textContent = `Izin ${state.authRemaining} dtk`;
    } else {
      alPill.className = 'pill pill-safe'; alPill.textContent = 'DIAM';
      alIcon.className = 'stat-icon safe'; alVal.textContent = 'Siaga';
    }
  }

  const protPill = document.getElementById('tile-prot-pill');
  if (protPill) {
    protPill.className = `pill ${prot === 'Aktif' ? 'pill-info' : prot === 'Siaga' ? 'pill-safe' : 'pill-warn'}`;
    protPill.textContent = prot;
  }
  const protVal = document.getElementById('tile-prot-val');
  if (protVal) protVal.textContent = prot;

  // Gauge + Izin Ambil Toggle Button
  updateGauge();
  const isAuthOn = state.authStatus === 'AUTHORIZED';
  const authBlocked = !isConn || !state.packagePresent || state.alarmActive || state.alarmMuted || state.authStatus === 'PENDING';

  const authBadgeText = state.alarmActive || state.alarmMuted ? 'ALARM BUNYI' :
    isAuthOn ? `DIIZINKAN · ${state.authRemaining} DTK` :
    state.authStatus === 'PENDING' ? 'MENGIRIM...' : 'BELUM DIIZINKAN';
  const authBadgeCls = state.alarmActive || state.alarmMuted ? 'pill-danger' :
    isAuthOn ? 'pill-safe' :
    state.authStatus === 'PENDING' ? 'pill-warn' : 'pill-info';

  for (const id of ['quick-auth-pill', 'auth-state-pill']) {
    const el = document.getElementById(id);
    if (!el) continue;
    el.className = `pill ${authBadgeCls}`;
    el.textContent = authBadgeText;
  }

  for (const [btnId, lblId, tagId] of [
    ['quick-auth-btn', 'quick-auth-btn-label', 'quick-auth-tag'],
    ['page-auth-btn', 'page-auth-btn-label', 'page-auth-tag']
  ]) {
    const b = document.getElementById(btnId);
    if (!b) continue;
    b.disabled = !isAuthOn && authBlocked;
    b.classList.toggle('btn-active-on', isAuthOn);
    b.classList.toggle('btn-primary', !isAuthOn);
    const l = document.getElementById(lblId);
    const t = document.getElementById(tagId);
    if (l) l.textContent = isAuthOn ? 'Batalkan Izin' : 'Izinkan Ambil Paket';
    if (t) t.textContent = isAuthOn ? 'ON' : 'OFF';
  }

  // Kontrol Alarm Card
  const acPill = document.getElementById('alarm-ctrl-pill');
  const acNote = document.getElementById('alarm-ctrl-note');
  const muteBtn = document.getElementById('ctrl-mute-btn');
  if (acPill && acNote && muteBtn) {
    if (state.alarmActive) {
      acPill.className = 'pill pill-danger'; acPill.textContent = 'BUNYI';
      acNote.textContent = 'Alarm sedang berbunyi. Diamkan 60 detik atau tekan Reset.';
      muteBtn.disabled = false;
      muteBtn.className = 'btn btn-warn';
      muteBtn.textContent = 'Diamkan 60 dtk';
    } else if (state.alarmMuted) {
      acPill.className = 'pill pill-warn'; acPill.textContent = `DIAM ${state.muteRemaining} DTK`;
      acNote.textContent = 'Alarm diam sementara. Tekan Reset kalau sudah aman.';
      muteBtn.disabled = false;
      muteBtn.className = 'btn btn-danger';
      muteBtn.textContent = 'Bunyikan Lagi';
    } else {
      acPill.className = 'pill pill-safe'; acPill.textContent = 'DIAM';
      acNote.textContent = 'Alarm berbunyi kalau ada yang mengambil paket tanpa izin.';
      muteBtn.disabled = true;
      muteBtn.className = 'btn btn-secondary';
      muteBtn.textContent = 'Diamkan 60 dtk';
    }
  }

  // Duration buttons sync + disable when auth cannot be toggled
  document.querySelectorAll('.dur-btn').forEach(b => {
    b.classList.toggle('selected', Number(b.dataset.sec) === state.selectedDuration);
    b.disabled = !isAuthOn && authBlocked;
  });

  // 4-Column Activity Log Table
  const renderTable = items => items.length === 0
    ? `<tr><td colspan="4" style="text-align:center; padding:18px 8px; color:var(--ink-secondary);">Belum ada catatan kejadian hari ini.</td></tr>`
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

  const recTbl = document.getElementById('recent-activity-table');
  if (recTbl) recTbl.innerHTML = renderTable(state.activities.slice(0, 4));

  // Unified Activity + Captured Photos Table in Riwayat tab
  const fullTbl = document.getElementById('full-activity-table');
  if (fullTbl) {
    const photos = Array.isArray(window.__ppPhotoHistory) ? window.__ppPhotoHistory : [];
    const parseSec = t => {
      const m = String(t || '').match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
      if (!m) return -1;
      return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3] || 0);
    };
    const usedPhotoIds = new Set();
    const merged = state.activities.map(row => {
      const rSec = parseSec(row.time);
      const isPhotoEvent = /Hasil Foto|Bukti Foto|Paket Bergeser/i.test(String(row.title || ''));
      let matched = null;
      if (isPhotoEvent && photos.length) {
        for (const p of photos) {
          if (usedPhotoIds.has(p.id)) continue;
          const pSec = parseSec(p.time_wib);
          if (rSec >= 0 && pSec >= 0 && Math.abs(rSec - pSec) <= 8) {
            matched = p;
            usedPhotoIds.add(p.id);
            break;
          }
        }
      }
      return Object.assign({}, row, { photo: matched });
    });

    // Append any older captured photos from Neon that aren't in the top 30 text logs
    for (const p of photos) {
      if (usedPhotoIds.has(p.id)) continue;
      const trig = String(p.trigger_label || 'Foto Kotak');
      let kind = 'detect';
      let pill = 'pill-info';
      let stLbl = 'Foto';
      if (/tanpa izin|alarm/i.test(trig) || /tanpa izin/i.test(p.ai_label || '')) {
        kind = 'alert'; pill = 'pill-danger'; stLbl = 'Alarm!';
      } else if (/bergeser/i.test(trig)) {
        kind = 'detect'; pill = 'pill-warn'; stLbl = 'Bergeser';
      } else if (/dengan izin/i.test(trig)) {
        kind = 'auth'; pill = 'pill-safe'; stLbl = 'Diambil Sah';
      } else if (p.is_package === true) {
        kind = 'detect'; pill = 'pill-parcel'; stLbl = 'Paket';
      } else if (p.is_package === false) {
        kind = 'detect'; pill = 'pill-warn'; stLbl = 'Bukan Paket';
      }
      const pct = p.confidence > 0 && p.confidence <= 1 && p.is_package !== null
        ? ` (${Math.round(p.confidence * 100)}%)` : '';
      merged.push({
        time: (p.time_wib || '').split(' ')[0] || '--:--',
        title: `${trig}${pct}`,
        detail: p.reason || p.ai_label || 'Foto bukti dari kotak PaketProof.',
        distance: '--',
        status: stLbl,
        kind,
        pill,
        photo: p
      });
    }

    const filtered = state.activityFilter === 'all'
      ? merged
      : state.activityFilter === 'photo'
        ? merged.filter(a => Boolean(a.photo))
        : merged.filter(a => a.kind === state.activityFilter);

    fullTbl.innerHTML = filtered.length === 0
      ? `<tr><td colspan="5" style="text-align:center; padding:22px 8px; color:var(--ink-secondary);">Belum ada catatan kejadian pada filter ini.</td></tr>`
      : filtered.map(i => {
          const photoCell = i.photo
            ? `<div class="act-thumb-wrap">
                 <button type="button" class="act-thumb-btn" data-lb-photo-id="${i.photo.id}" title="Klik untuk perbesar foto">
                   <img src="${i.photo.image}" alt="Foto bukti" loading="lazy" />
                 </button>
                 <button type="button" class="act-thumb-dl" data-dl-photo-id="${i.photo.id}" title="Unduh foto">Unduh</button>
               </div>`
            : `<span class="act-no-photo">-</span>`;
          return `
            <tr>
              <td>${photoCell}</td>
              <td class="mono" style="font-size:12px; color:var(--ink-secondary); white-space:nowrap;">${i.time}</td>
              <td>
                <div class="row-title">${i.title}</div>
                <div class="row-sub">${i.detail}</div>
              </td>
              <td class="mono" style="font-size:12px; white-space:nowrap;">${i.distance}</td>
              <td><span class="pill ${i.pill}">${i.status}</span></td>
            </tr>`;
        }).join('');

    fullTbl.querySelectorAll('[data-lb-photo-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = Number(btn.dataset.lbPhotoId);
        const item = photos.find(x => Number(x.id) === pid);
        if (item && typeof window.__ppOpenPhotoLightbox === 'function') {
          window.__ppOpenPhotoLightbox(item);
        }
      });
    });
    fullTbl.querySelectorAll('[data-dl-photo-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = Number(btn.dataset.dlPhotoId);
        const item = photos.find(x => Number(x.id) === pid);
        if (item && typeof window.__ppDownloadHistoryPhoto === 'function') {
          window.__ppDownloadHistoryPhoto(item);
        }
      });
    });
  }

  // Notifications
  const notifList = document.getElementById('notif-list');
  if (notifList) {
    notifList.innerHTML = state.notifications.length === 0
      ? `<div style="padding:18px 4px; color:var(--ink-secondary); font-size:13.5px;">Belum ada pemberitahuan baru.</div>`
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
  }

  // Optional Authorize Page banner
  const authBanner = document.getElementById('auth-detail-banner');
  if (authBanner) {
    authBanner.textContent =
      state.alarmActive || state.alarmMuted ? 'Tekan Reset dulu sebelum memulai pengambilan baru.' :
      isAuthOn ? `Izin aktif (${state.authRemaining} detik). Tekan tombol lagi untuk membatalkan.` :
      !state.packagePresent ? 'Belum ada paket di dalam kotak.' :
      `Tekan tombol di bawah sebelum mengambil paket (${state.selectedDuration} detik).`;
  }

  // Settings Page
  const sc = document.getElementById('set-conn-pill');
  if (sc) {
    sc.className = `pill ${isConn ? 'pill-safe' : 'pill-warn'}`;
    sc.textContent = isConn ? 'Terhubung' : 'Belum Terhubung';
  }
  const sw = document.getElementById('set-wifi');
  if (sw && !window.__ppBridgeManaged) {
    sw.textContent = isConn ? 'Mode Simulasi Web' : 'Menunggu Wi-Fi atau kabel USB';
  }
  const sd = document.getElementById('set-dist');
  if (sd) sd.textContent = isConn ? distText : '-- cm';
  const sp = document.getElementById('set-prot');
  if (sp) sp.textContent = prot;
  const sb = document.getElementById('set-buzzer');
  if (sb) {
    sb.textContent = !isConn ? 'Belum terhubung' :
      state.alarmActive ? 'Sedang Berbunyi' :
      state.alarmMuted ? `Diam sementara (${state.muteRemaining} dtk)` : 'Diam (Siaga)';
  }
  const ss = document.getElementById('set-state');
  if (ss) ss.textContent = isConn ? prot : 'Belum Terhubung';
  const tb = document.getElementById('test-buzzer-btn');
  if (tb) {
    tb.disabled = !isConn;
    tb.title = isConn ? 'Bunyikan tes buzzer pada alat' : 'Hubungkan kotak paket dulu untuk mengetes buzzer';
  }

  // Smart Disabled States: disable buttons that should not be pressed yet
  const snapBtn = document.getElementById('btn-snap-cam');
  if (snapBtn) {
    snapBtn.disabled = !isConn || state.aiAnalyzing;
    snapBtn.title = !isConn ? 'Hubungkan kotak paket dulu untuk mengambil foto' :
      state.aiAnalyzing ? 'Sedang mengambil & memeriksa foto...' : 'Ambil foto baru dari kamera kotak';
  }
  const liveBtn = document.getElementById('btn-live-cam');
  if (liveBtn) {
    const liveOn = state.liveCamOn !== false;
    liveBtn.disabled = !isConn;
    liveBtn.textContent = isConn ? (liveOn ? '● CCTV Live: ON' : 'CCTV Live: Jeda') : 'CCTV Live: OFF';
    liveBtn.classList.toggle('btn-active-on', Boolean(isConn && liveOn));
    liveBtn.classList.toggle('btn-secondary', !(isConn && liveOn));
    liveBtn.title = isConn
      ? 'Kamera otomatis menyala terus layaknya CCTV. Klik untuk jeda/lanjutkan.'
      : 'Hubungkan kotak paket dulu untuk melihat CCTV Live';
  }
  const hasVerifiablePhoto = Boolean(state.realPhotoUrl || state.packagePresent || state.foreignObject);
  const trPkg = document.getElementById('btn-train-pkg');
  const trNon = document.getElementById('btn-train-nonpkg');
  if (trPkg) trPkg.disabled = !hasVerifiablePhoto || state.aiAnalyzing;
  if (trNon) trNon.disabled = !hasVerifiablePhoto || state.aiAnalyzing;

  const canDownload = Boolean(state.realPhotoUrl || state.packagePresent);
  const dlBtn = document.getElementById('btn-download-photo');
  if (dlBtn) {
    dlBtn.disabled = !canDownload;
  }
  const quickRotBtn = document.getElementById('btn-quick-rotate');
  if (quickRotBtn) {
    quickRotBtn.disabled = !canDownload;
  }
  const rotSel = document.getElementById('cam-rotate-select');
  if (rotSel) {
    rotSel.disabled = !isConn && !canDownload;
  }

  const resetBtn = document.getElementById('ctrl-reset-btn');
  if (resetBtn) {
    const canReset = Boolean(state.alarmActive || state.alarmMuted || state.authStatus === 'AUTHORIZED' || state.packagePresent || state.foreignObject);
    resetBtn.disabled = !canReset;
  }
  const calBtn = document.getElementById('reset-alarm-btn');
  if (calBtn) {
    calBtn.disabled = !isConn;
    calBtn.title = isConn ? 'Kalibrasi ulang jarak kotak kosong & otomatis ambil foto baru' : 'Hubungkan kotak paket dulu untuk kalibrasi ulang';
  }

  const markReadBtn = document.getElementById('mark-read-btn');
  if (markReadBtn) markReadBtn.disabled = unread === 0;

  if (!state.alarmActive || state.alarmMuted) {
    setTitleAlert(false);
    stopWebAlarmSiren();
  } else if (!sirenTimer) {
    startWebAlarmSiren(25000);
    setTitleAlert(true, '⚠️ Paket Bergeser / Diambil Tanpa Izin!');
  }
  syncNotifPermissionBtn();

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

// Izin Ambil Toggle
function handleAuthToggle() {
  if (state.authStatus === 'AUTHORIZED') {
    stopAuthTimer();
    state.authStatus = 'IDLE';
    if (state.packagePresent) state.systemState = 'PROTECTION_MODE';
    addLog('Izin Dibatalkan', 'Penjagaan kotak kembali aktif.', 'Dibatalkan', 'auth', 'pill-warn');
    showToast('Izin ambil paket dibatalkan.');
    render();
    return;
  }
  if (!state.packagePresent || state.alarmActive || state.alarmMuted) {
    showToast('Izin ambil hanya aktif saat ada paket dan alarm tidak berbunyi.');
    return;
  }
  const md = document.getElementById('modal-desc');
  if (md) md.textContent = `Masukkan 4 angka PIN agar alarm diam selama ${state.selectedDuration} detik saat Anda mengambil paket.`;
  const cm = document.getElementById('confirm-modal');
  if (cm) cm.classList.add('open');
}

function requestAuthorization() {
  const cmdId = `CMD-${String(state.commandCounter++).padStart(3, '0')}`;
  state.lastCommandId = cmdId;
  state.authStatus = 'PENDING';
  render();

  setTimeout(() => {
    if (!state.online || !state.packagePresent) {
      state.authStatus = 'FAILED';
      addLog('Izin Gagal', 'Kotak paket belum merespons.', 'Gagal', 'alert', 'pill-danger');
      showToast('Kotak belum merespons. Pastikan alat sudah terhubung.', 'error');
      render();
      return;
    }
    state.authStatus = 'AUTHORIZED';
    state.systemState = 'AUTHORIZED_PICKUP';
    state.authRemaining = state.selectedDuration;
    addLog('Izin Ambil Aktif', `Alarm diam selama ${state.selectedDuration} detik.`, 'Diizinkan', 'auth', 'pill-safe');
    addNotif('Izin Ambil Aktif', `Silakan ambil paket dalam ${state.selectedDuration} detik.`, 'pill-safe', 'Izin');
    showToast(`Izin aktif selama ${state.selectedDuration} detik. Silakan ambil paket.`, 'success');
    render();

    stopAuthTimer();
    state.authRemaining = state.selectedDuration;
    authInterval = setInterval(() => {
      state.authRemaining -= 1;
      if (state.authRemaining <= 0) {
        stopAuthTimer();
        state.authStatus = 'IDLE';
        if (state.packagePresent) state.systemState = 'PROTECTION_MODE';
        addLog('Waktu Izin Habis', 'Penjagaan kotak aktif kembali.', 'Dijaga', 'auth', 'pill-info');
        showToast('Waktu izin habis. Penjagaan aktif kembali.');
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
    addLog('Alarm Didiamkan', 'Alarm diam selama 60 detik.', 'Diam', 'alert', 'pill-warn');
    showToast('Alarm didiamkan sementara selama 60 detik.');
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
          addLog('Alarm Bunyi Lagi', 'Waktu diam 60 detik sudah habis.', 'Alarm', 'alert', 'pill-danger');
          showToast('Waktu diam habis. Alarm berbunyi kembali.');
        }
      }
      render();
    }, 1000);
  } else if (state.alarmMuted) {
    stopMuteTimer();
    state.alarmMuted = false;
    state.alarmActive = true;
    state.systemState = 'ALARM_TRIGGERED';
    addLog('Alarm Dinyalakan', 'Alarm diaktifkan kembali.', 'Alarm', 'alert', 'pill-danger');
    showToast('Alarm dinyalakan kembali.');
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
  addLog('Kotak Direset', 'Alarm berhenti dan kotak kembali siaga.', 'Siaga', 'auth', 'pill-info');
  showToast('Kotak kembali ke mode siaga.');
  render();
}

// Simulasi Uji Coba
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
  captureOv7670Snapshot('Otomatis saat paket tiba');
  addLog('Paket Tiba', 'Sensor mendeteksi paket (18.5 cm) dan kamera memotret bukti.', 'Dijaga', 'detect', 'pill-parcel');
  addNotif('Ada Paket Baru', 'Paket sudah masuk dan sedang dijaga.', 'pill-parcel', 'Dijaga');
  showToast('Simulasi: paket tiba di kotak dan langsung dijaga.', 'info');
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
  captureOv7670Snapshot('Benda biasa (bukan paket)');
  addLog('Bukan Paket', 'Kamera mendeteksi benda biasa, jadi alarm tidak dinyalakan.', 'Diabaikan', 'detect', 'pill-warn');
  addNotif('Benda Biasa di Kotak', 'Bukan paket, jadi penjagaan tidak dinyalakan.', 'pill-warn', 'Diabaikan');
  showToast('Simulasi: terdeteksi benda biasa (bukan paket).', 'info');
  render();
}

function simulatePickup() {
  alertDismissed = false;
  if (state.foreignObject) {
    state.foreignObject = false;
    state.distanceCm = 45.0;
    state.systemState = 'STANDBY';
    addLog('Benda Diambil', 'Benda biasa sudah keluar dari kotak.', 'Siaga', 'detect', 'pill-info');
    showToast('Kotak kembali kosong.', 'info');
    render();
    return;
  }
  if (!state.packagePresent) { showToast('Belum ada paket di dalam kotak.', 'info'); return; }
  state.packagePresent = false;
  state.distanceCm = 45.0;
  if (state.authStatus === 'AUTHORIZED') {
    stopAuthTimer();
    state.authStatus = 'IDLE';
    state.systemState = 'STANDBY';
    captureOv7670Snapshot('Setelah paket diambil dengan izin');
    addLog('Paket Diambil', 'Paket diambil dengan izin pemilik.', 'Aman', 'auth', 'pill-safe');
    addNotif('Paket Sudah Diambil', 'Pengambilan aman, alarm tetap diam.', 'pill-safe', 'Aman');
    showToast('Paket berhasil diambil dengan aman.', 'success');
  } else {
    stopMuteTimer();
    state.alarmActive = true;
    state.alarmMuted = false;
    state.systemState = 'ALARM_TRIGGERED';
    playBuzzerSound(2400, 700, 2);
    captureOv7670Snapshot('Foto bukti saat alarm bunyi');
    addLog('Diambil Tanpa Izin', 'Alarm berbunyi dan kamera menyimpan foto bukti.', 'Alarm', 'alert', 'pill-danger');
    addNotif('Paket Diambil Tanpa Izin!', 'Alarm kotak berbunyi dan foto bukti sudah disimpan.', 'pill-danger', 'Alarm');
    showToast('Peringatan: paket diambil tanpa izin! Alarm berbunyi.', 'error');
  }
  render();
}

function toggleOffline() {
  state.online = !state.online;
  if (!state.online) {
    addLog('Koneksi Putus', 'Koneksi terputus. Alarm di kotak tetap bekerja.', 'Terputus', 'alert', 'pill-danger');
    addNotif('Koneksi Alat Terputus', 'Cek listrik atau Wi-Fi kotak paket.', 'pill-danger', 'Terputus');
    showToast('Simulasi: koneksi alat terputus.');
  } else {
    addLog('Alat Terhubung', 'Kotak paket terhubung kembali.', 'Aktif', 'auth', 'pill-safe');
    showToast('Simulasi: alat terhubung kembali.');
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

const btnXray = document.getElementById('btn-xray');
if (btnXray) {
  btnXray.addEventListener('click', (e) => {
    if (!twin) return;
    const isXray = twin.toggleXray();
    e.target.textContent = isXray ? 'Tutup Casing' : 'Lihat Isi';
    e.target.classList.toggle('active', isXray);
  });
}

const btnZoomIn = document.getElementById('btn-zoom-in');
if (btnZoomIn) btnZoomIn.addEventListener('click', () => { if (twin) twin.zoomIn(); });
const btnZoomOut = document.getElementById('btn-zoom-out');
if (btnZoomOut) btnZoomOut.addEventListener('click', () => { if (twin) twin.zoomOut(); });

function setTwinExpanded(expanded) {
  twinExpanded = expanded;
  const wrap = document.getElementById('twin-wrap');
  const btn = document.getElementById('btn-expand-3d');
  if (wrap) wrap.classList.toggle('twin-expanded', twinExpanded);
  if (btn) {
    btn.textContent = twinExpanded ? 'Kecilkan' : 'Layar Penuh';
    btn.classList.toggle('active', twinExpanded);
  }
  requestAnimationFrame(() => { if (twin) twin.resize(); });
  setTimeout(() => { if (twin) twin.resize(); }, 80);
}

const btnExpand3d = document.getElementById('btn-expand-3d');
if (btnExpand3d) btnExpand3d.addEventListener('click', () => setTwinExpanded(!twinExpanded));

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && twinExpanded) setTwinExpanded(false);
});

const btnSnapCam = document.getElementById('btn-snap-cam');
if (btnSnapCam) {
  btnSnapCam.addEventListener('click', () => {
    captureOv7670Snapshot('Diambil manual');
    addLog('Foto Diambil', state.packagePresent ? 'Foto kotak diambil (ada paket).' : 'Foto kotak diambil (kosong).', 'Kamera', 'detect', 'pill-info');
    showToast('Permintaan foto dikirim ke kamera kotak.', 'info');
    render();
  });
}

// Quick 90-deg portrait/orientation rotate directly on camera preview (synced with Pengaturan Alat & Cloud)
let previewExtraRot = 0;
const btnQuickRot = document.getElementById('btn-quick-rotate');
if (btnQuickRot) {
  btnQuickRot.addEventListener('click', () => {
    const sel = document.getElementById('cam-rotate-select');
    const cur = sel ? Number(sel.value || 0) : 0;
    const next = (cur + 90) % 360;
    previewExtraRot = (previewExtraRot + 90) % 360;
    if (sel) {
      sel.value = String(next);
      sel.dispatchEvent(new Event('change'));
    }
    const img = document.querySelector('#cam-scene-svg .cam-photo');
    if (img) {
      img.style.transform = previewExtraRot ? `rotate(${previewExtraRot}deg)` : '';
    }
    showToast(`Arah foto diatur ke ${next}°.`, 'info');
  });
}

const heroPrimaryBtn = document.getElementById('hero-primary-btn');
if (heroPrimaryBtn) {
  heroPrimaryBtn.addEventListener('click', () => {
    if (state.alarmActive || state.alarmMuted) resetAlarm();
    else if (!state.packagePresent) simulateArrive();
    else handleAuthToggle();
  });
}
const heroMuteBtn = document.getElementById('hero-mute-btn');
if (heroMuteBtn) heroMuteBtn.addEventListener('click', toggleMuteAlarm);

document.querySelectorAll('.dur-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    state.selectedDuration = Number(btn.dataset.sec);
    render();
  });
});

const modal = document.getElementById('confirm-modal');
const quickAuthBtn = document.getElementById('quick-auth-btn');
if (quickAuthBtn) quickAuthBtn.addEventListener('click', handleAuthToggle);
const pageAuthBtn = document.getElementById('page-auth-btn');
if (pageAuthBtn) pageAuthBtn.addEventListener('click', handleAuthToggle);
const modalCancel = document.getElementById('modal-cancel');
if (modalCancel && modal) modalCancel.addEventListener('click', () => modal.classList.remove('open'));
const modalConfirm = document.getElementById('modal-confirm');
if (modalConfirm && modal) {
  modalConfirm.addEventListener('click', () => {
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
}

const pixelDismiss = document.getElementById('pixel-dismiss-btn');
if (pixelDismiss) {
  pixelDismiss.addEventListener('click', () => {
    alertDismissed = true;
    const psc = document.getElementById('pixel-status-card');
    if (psc) psc.style.display = 'none';
  });
}
const toastClose = document.getElementById('toast-close');
if (toastClose) toastClose.addEventListener('click', () => document.getElementById('toast').classList.remove('show'));

const ctrlReset = document.getElementById('ctrl-reset-btn');
if (ctrlReset) ctrlReset.addEventListener('click', resetAlarm);
const ctrlMute = document.getElementById('ctrl-mute-btn');
if (ctrlMute) ctrlMute.addEventListener('click', toggleMuteAlarm);
const resetAlarmBtn = document.getElementById('reset-alarm-btn');
if (resetAlarmBtn) resetAlarmBtn.addEventListener('click', resetAlarm);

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
let sirenTimer = null;
let sirenStopTimeout = null;
let sharedAudioCtx = null;

function getAudioCtx() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!sharedAudioCtx) sharedAudioCtx = new AC();
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}
['pointerdown', 'keydown'].forEach(ev => {
  window.addEventListener(ev, () => {
    const c = getAudioCtx();
    if (c && c.state === 'suspended') c.resume().catch(() => {});
  }, { passive: true });
});

function playBuzzerSound(freq = 2600, durMs = 450, pulses = 1, volume = 0.85) {
  try {
    const ctx = getAudioCtx();
    if (!ctx) return;
    for (let i = 0; i < pulses; i++) {
      const start = ctx.currentTime + i * ((durMs + 110) / 1000);
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(i % 2 === 0 ? freq : Math.max(1400, freq - 700), start);
      gain.gain.setValueAtTime(volume, start);
      gain.gain.setValueAtTime(volume, start + (durMs * 0.82) / 1000);
      gain.gain.exponentialRampToValueAtTime(0.001, start + durMs / 1000);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + durMs / 1000);
    }
  } catch (_) {}
}

function stopWebAlarmSiren() {
  if (sirenTimer) { clearInterval(sirenTimer); sirenTimer = null; }
  if (sirenStopTimeout) { clearTimeout(sirenStopTimeout); sirenStopTimeout = null; }
}

function startWebAlarmSiren(durationMs = 25000) {
  stopWebAlarmSiren();
  playBuzzerSound(2900, 320, 3, 0.88);
  sirenTimer = setInterval(() => {
    if (!state.alarmActive) {
      stopWebAlarmSiren();
      return;
    }
    playBuzzerSound(2900, 320, 3, 0.88);
  }, 1350);
  sirenStopTimeout = setTimeout(stopWebAlarmSiren, durationMs);
}

// Download current camera photo directly as PNG/JPG
const btnDownloadPhoto = document.getElementById('btn-download-photo');
if (btnDownloadPhoto) {
  btnDownloadPhoto.addEventListener('click', () => {
    const imgEl = document.querySelector('#cam-scene-svg img.cam-photo');
    const src = state.realPhotoUrl || (imgEl && imgEl.src) || '';
    if (!src) {
      showToast('Belum ada foto untuk diunduh.', 'info');
      return;
    }
    const stamp = new Date().toISOString().replace(/[:T-]/g, '').slice(0, 14);
    const a = document.createElement('a');
    a.href = src;
    a.download = `paketproof_${stamp}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    showToast('Foto sedang diunduh.', 'success');
  });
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
    const el = document.getElementById(`pin-${i + 1}`);
    if (el) el.value = pinBuffer[i] || '';
  }
  const mc = document.getElementById('modal-confirm');
  if (mc) mc.disabled = pinBuffer.length !== 4;
}

const btnEnableNotif = document.getElementById('btn-enable-notif');
if (btnEnableNotif) {
  btnEnableNotif.addEventListener('click', async () => {
    if (!('Notification' in window)) return;
    try {
      const perm = await Notification.requestPermission();
      syncNotifPermissionBtn();
      if (perm === 'granted') {
        showToast('Notifikasi aktif! Anda akan diberi kabar otomatis bila paket tiba atau diambil tanpa izin.', 'success');
        window.ppNotifyUser('Notifikasi PaketProof Aktif', 'Anda akan langsung diberi tahu saat paket tiba atau diambil tanpa izin.', false);
      } else {
        showToast('Izin notifikasi belum diaktifkan di browser.', 'info');
      }
    } catch (_) {}
  });
}
syncNotifPermissionBtn();
syncPinInputs();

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

const pkgAuthBtn = document.getElementById('pkg-auth-btn');
if (pkgAuthBtn) pkgAuthBtn.addEventListener('click', handleAuthToggle);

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
