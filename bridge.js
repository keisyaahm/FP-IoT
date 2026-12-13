// PaketProof Bridge Client: Neon Postgres Auth + USB Serial (FP.ino) + Cloud Vision AI + Edit Profile
(function () {
  const USERS_STORE_KEY = 'pp_users_store_v1';
  const LOCAL_MEM_KEY = 'pp_ai_memory_v1';
  const ARILO_KEY_STORAGE = 'pp_arilo_key';

  const DEMO_USERS = {
    keisya: { pass: 'paketproof123', name: 'Keisya (Demo)', role: 'Akun Demo · Kamar Kos 01', pin: '1234', avatar: '' }
  };

  function getUsersStore() {
    let custom = {};
    try {
      const raw = JSON.parse(localStorage.getItem(USERS_STORE_KEY) || '{}');
      if (raw && typeof raw === 'object') custom = raw;
    } catch (_) {}
    return Object.assign({}, DEMO_USERS, custom);
  }

  function saveUserToStore(username, rec) {
    let custom = {};
    try {
      const raw = JSON.parse(localStorage.getItem(USERS_STORE_KEY) || '{}');
      if (raw && typeof raw === 'object') custom = raw;
    } catch (_) {}
    custom[username] = rec;
    try { localStorage.setItem(USERS_STORE_KEY, JSON.stringify(custom)); } catch (_) {}
  }

  let authToken = sessionStorage.getItem('pp_token') || '';
  let currentUser = null;
  try { currentUser = JSON.parse(sessionStorage.getItem('pp_user') || 'null'); } catch (_) {}

  let apiBase = '';
  let backendAvailable = false;
  let neonAvailable = false;
  let serialConnected = false;
  let cloudEspOnline = false;
  let pollTimer = null;
  let cloudPollTimer = null;
  let lastPhotoSeen = '';
  let lastCloudPhotoId = 0;
  let lastLiveSeq = 0;
  let lastNotifiedEspState = '';
  let wasLiveBefore = false;

  const loginOverlay = document.getElementById('login-overlay');
  const loginForm = document.getElementById('login-form');
  const regForm = document.getElementById('register-form');
  const loginErr = document.getElementById('login-error');
  const userIn = document.getElementById('login-username');
  const passIn = document.getElementById('login-password');

  function apiUrl(path) {
    return `${apiBase}${path}`;
  }

  function authHeaders() {
    const h = { 'Content-Type': 'application/json' };
    if (authToken) h['Authorization'] = `Bearer ${authToken}`;
    return h;
  }

  async function neonCall(action, payload = {}) {
    try {
      const r = await fetch('/api/db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ action }, payload))
      });
      const j = await r.json();
      if (j && j.configured === false) {
        neonAvailable = false;
        window.__ppNeonReady = false;
      }
      return { status: r.status, data: j };
    } catch (_) {
      return { status: 0, data: null };
    }
  }
  window.__ppNeonCall = neonCall;

  async function detectNeon() {
    const dbEl = document.getElementById('set-db-status');
    try {
      const r = await fetch('/api/db?action=health', { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok && j.db === 'neon') {
          neonAvailable = true;
          window.__ppNeonReady = true;
          if (dbEl) {
            dbEl.textContent = 'Terhubung (Neon Postgres)';
            dbEl.style.color = '#16A34A';
          }
          return true;
        }
      }
    } catch (_) {}
    neonAvailable = false;
    window.__ppNeonReady = false;
    if (dbEl) {
      dbEl.textContent = 'Belum diset (isi DATABASE_URL di Vercel)';
      dbEl.style.color = '#B45309';
    }
    return false;
  }

  function renderAvatarEl(el, name, avatarUrl) {
    if (!el) return;
    const initials = (name || 'PP').trim().slice(0, 2).toUpperCase();
    if (avatarUrl) {
      el.innerHTML = `<img src="${avatarUrl}" alt="${initials}" />`;
    } else {
      el.textContent = initials;
    }
  }

  function applyUserUI(user) {
    if (!user) return;
    window.__ppUserName = user.name || 'Keisya';
    window.__ppUserPin = user.pin || '1234';
    ['topbar-avatar', 'sb-avatar'].forEach(id => {
      renderAvatarEl(document.getElementById(id), user.name, user.avatar);
    });
    const lbl = document.getElementById('topbar-user-label');
    const dn = document.getElementById('drawer-user-name');
    const dr = document.getElementById('drawer-user-role');
    const sbn = document.getElementById('sb-user-name');
    const sbr = document.getElementById('sb-user-role');
    if (lbl) lbl.textContent = user.name;
    if (dn) dn.textContent = user.name;
    if (dr) dr.textContent = user.role || 'Pemilik';
    if (sbn) sbn.textContent = user.name;
    if (sbr) sbr.textContent = user.role || 'Pemilik';
    if (typeof switchView === 'function' && typeof state !== 'undefined') switchView(state.view);
  }

  async function probeBase(base) {
    try {
      const r = await fetch(`${base}/api/health`, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        if (j && j.service === 'paketproof-bridge') return true;
      }
    } catch (_) {}
    return false;
  }

  async function detectBackend() {
    backendAvailable = false;
    apiBase = '';
    if (await probeBase('')) {
      backendAvailable = true;
      apiBase = '';
    } else if (location.hostname !== 'localhost' && location.hostname !== '127.0.0.1' && await probeBase('http://localhost:5000')) {
      backendAvailable = true;
      apiBase = 'http://localhost:5000';
    }
    if (backendAvailable) window.__ppBridgeManaged = true;
    window.__ppBridgeApi = {
      isAvailable: () => backendAvailable,
      url: (p) => apiUrl(p),
      headers: () => authHeaders()
    };
    const wifiEl = document.getElementById('set-wifi');
    if (wifiEl) {
      wifiEl.textContent = backendAvailable
        ? `Bridge Laptop Aktif (${apiBase || location.host})`
        : 'Belum Terhubung (Jalankan start_paketproof.bat)';
    }
  }

  async function handleLoginSubmit(e) {
    e.preventDefault();
    loginErr.classList.remove('show');
    const username = (userIn.value || '').trim().toLowerCase();
    const password = passIn.value || '';

    // 1. Laptop bridge login if active
    if (backendAvailable) {
      try {
        const r = await fetch(apiUrl('/api/login'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        });
        const j = await r.json();
        if (r.ok && j.ok) {
          authToken = j.token;
          currentUser = j.user;
          sessionStorage.setItem('pp_token', authToken);
          sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
          finishLogin();
          return;
        }
      } catch (_) {
        backendAvailable = false;
      }
    }

    // 2. Neon Postgres cloud login (for real cross-device accounts)
    if (neonAvailable && username !== 'keisya') {
      const res = await neonCall('login', { username, password });
      if (res.data && res.data.ok && res.data.user) {
        authToken = 'neon-session-' + username;
        currentUser = res.data.user;
        sessionStorage.setItem('pp_token', authToken);
        sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
        finishLogin();
        return;
      }
      if (res.status === 401) {
        loginErr.textContent = (res.data && res.data.error) || 'Nama pengguna atau kata sandi salah.';
        loginErr.classList.add('show');
        return;
      }
    }

    // 3. Local / Demo fallback
    const users = getUsersStore();
    const rec = users[username];
    if (!rec || rec.pass !== password) {
      loginErr.textContent = 'Username atau kata sandi salah (demo: keisya / paketproof123, atau daftar akun baru).';
      loginErr.classList.add('show');
      return;
    }
    authToken = 'local-session-' + username;
    currentUser = { username, name: rec.name, role: rec.role, pin: rec.pin || '1234', avatar: rec.avatar || '' };
    sessionStorage.setItem('pp_token', authToken);
    sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
    finishLogin();
  }

  async function handleRegisterSubmit(e) {
    e.preventDefault();
    loginErr.classList.remove('show');
    const name = (document.getElementById('reg-name').value || '').trim();
    const username = (document.getElementById('reg-username').value || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const pin = (document.getElementById('reg-pin').value || '1234').trim();
    const role = (document.getElementById('reg-role').value || 'Pemilik · Rumah').trim();
    const password = document.getElementById('reg-password').value || '';

    if (name.length < 2) { loginErr.textContent = 'Isi nama lengkap minimal 2 huruf.'; loginErr.classList.add('show'); return; }
    if (username.length < 3) { loginErr.textContent = 'Nama pengguna minimal 3 huruf atau angka (tanpa spasi).'; loginErr.classList.add('show'); return; }
    if (!/^\d{4}$/.test(pin)) { loginErr.textContent = 'PIN izin ambil harus tepat 4 angka (contoh: 1234).'; loginErr.classList.add('show'); return; }
    if (password.length < 6) { loginErr.textContent = 'Kata sandi minimal 6 karakter.'; loginErr.classList.add('show'); return; }

    // 1. Register into Neon Postgres when connected
    if (neonAvailable) {
      const res = await neonCall('register', { username, password, name, role, pin });
      if (res.data && res.data.ok && res.data.user) {
        saveUserToStore(username, { pass: password, name, role, pin, avatar: '' });
        authToken = 'neon-session-' + username;
        currentUser = res.data.user;
        sessionStorage.setItem('pp_token', authToken);
        sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
        if (regForm) regForm.reset();
        finishLogin();
        return;
      }
      if (res.status === 409 || res.status === 400) {
        loginErr.textContent = (res.data && res.data.error) || 'Pendaftaran gagal.';
        loginErr.classList.add('show');
        return;
      }
    }

    // 2. Laptop bridge register if active
    if (backendAvailable) {
      try {
        const r = await fetch(apiUrl('/api/register'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password, name, role, pin })
        });
        const j = await r.json();
        if (r.ok && j.ok) {
          saveUserToStore(username, { pass: password, name, role, pin, avatar: '' });
          authToken = j.token;
          currentUser = j.user;
          sessionStorage.setItem('pp_token', authToken);
          sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
          if (regForm) regForm.reset();
          finishLogin();
          return;
        }
      } catch (_) {}
    }

    // 3. Local browser fallback
    const users = getUsersStore();
    if (users[username]) {
      loginErr.textContent = `Nama pengguna "${username}" sudah dipakai. Coba nama lain.`;
      loginErr.classList.add('show');
      return;
    }
    saveUserToStore(username, { pass: password, name, role, pin, avatar: '' });
    authToken = 'local-session-' + username;
    currentUser = { username, name, role, pin, avatar: '' };
    sessionStorage.setItem('pp_token', authToken);
    sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
    if (regForm) regForm.reset();
    finishLogin();
  }

  function finishLogin() {
    const isDemo = (currentUser && currentUser.username === 'keisya');
    window.__ppCurrentUsername = currentUser ? currentUser.username : 'guest';
    if (typeof window.ppLoadAccountMode === 'function') {
      window.ppLoadAccountMode(isDemo);
    }
    if (typeof window.ppTrackerSetUser === 'function') {
      window.ppTrackerSetUser(currentUser ? currentUser.username : 'guest', isDemo);
    }
    applyUserUI(currentUser);
    loginOverlay.classList.add('hidden');
    if (typeof showToast === 'function') {
      showToast(`Selamat datang, ${currentUser.name}!`, 'success');
    }
    if (neonAvailable && !isDemo && currentUser && currentUser.username) {
      neonCall('get_photos', { username: currentUser.username, limit: 1 }).then(res => {
        const p = res.data && res.data.ok && res.data.photos && res.data.photos[0];
        if (p && typeof state !== 'undefined' && !state.realPhotoUrl) {
          state.realPhotoUrl = p.image;
          state.lastPhotoTrigger = p.trigger_label || 'Foto tersimpan';
          state.lastPhotoTime = new Date(p.created_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
          state.aiLabel = p.ai_label || 'Objek';
          state.aiConfidence = Number(p.confidence || 0.9);
          if (p.is_package === true) { state.packagePresent = true; state.foreignObject = false; }
          if (p.is_package === false) { state.packagePresent = false; state.foreignObject = true; }
          if (typeof render === 'function') render();
        }
      });
      neonCall('get_feedback', { username: currentUser.username }).then(res => {
        if (res.data && res.data.ok && Array.isArray(res.data.items)) {
          const n = res.data.items.length;
          const tc = document.getElementById('ai-train-count');
          const st = document.getElementById('set-train-samples');
          if (tc) tc.textContent = `Koreksi pemilik tersimpan (Neon): ${n} contoh`;
          if (st) st.textContent = `${n} contoh (Neon)`;
        }
      });
    }
    if (backendAvailable) {
      refreshPorts();
      startPolling();
    } else if (neonAvailable) {
      startCloudEspPolling();
      if (typeof loadPhotoHistory === 'function') loadPhotoHistory();
    }
  }

  async function handleLogout() {
    if (backendAvailable && authToken) {
      fetch(apiUrl('/api/logout'), { method: 'POST', headers: authHeaders() }).catch(() => {});
    }
    authToken = '';
    currentUser = null;
    window.__ppCurrentUsername = '';
    sessionStorage.removeItem('pp_token');
    sessionStorage.removeItem('pp_user');
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (cloudPollTimer) { clearInterval(cloudPollTimer); cloudPollTimer = null; }
    cloudEspOnline = false;
    const dr = document.getElementById('profile-drawer');
    if (dr) dr.classList.remove('open');
    if (typeof setAuthMode === 'function') setAuthMode('login');
    loginOverlay.classList.remove('hidden');
    passIn.value = '';
  }

  async function refreshPorts() {
    if (!backendAvailable || !authToken) return;
    try {
      const r = await fetch(apiUrl('/api/ports'), { headers: authHeaders() });
      const j = await r.json();
      const sel = document.getElementById('serial-port-select');
      if (!sel || !j.ok) return;
      sel.innerHTML = '<option value="">Auto-detect USB ESP32</option>';
      (j.ports || []).forEach(p => {
        const opt = document.createElement('option');
        opt.value = p.device;
        opt.textContent = `${p.device} (${p.description})`;
        sel.appendChild(opt);
      });
    } catch (_) {}
  }

  function mapEspStateToUI(data) {
    const isCloudMode = (data.mode === 'cloud-direct');
    const isLive = Boolean(data.connected);
    if (isCloudMode) {
      cloudEspOnline = isLive;
      if (cloudEspOnline) window.__ppBridgeManaged = true;
    } else {
      serialConnected = isLive;
    }

    const btnConn = document.getElementById('btn-connect-serial');
    const btnRefPorts = document.getElementById('btn-refresh-ports');
    const portSel = document.getElementById('serial-port-select');
    if (btnConn) btnConn.disabled = !backendAvailable;
    if (btnRefPorts) btnRefPorts.disabled = !backendAvailable;
    if (portSel) portSel.disabled = !backendAvailable;
    const serInfo = document.getElementById('set-serial-info');
    const setWifi = document.getElementById('set-wifi');
    const pillTxt = document.getElementById('device-pill-text');
    const sbSum = document.getElementById('sb-conn-summary');

    if (isCloudMode) {
      if (setWifi && !backendAvailable) {
        setWifi.textContent = cloudEspOnline
          ? 'Terhubung lewat Wi-Fi'
          : 'Menunggu alat tersambung ke Wi-Fi';
      }
      if (serInfo && !backendAvailable) {
        serInfo.textContent = cloudEspOnline
          ? `Wi-Fi (${data.ip_addr || 'Aktif'})`
          : 'Belum terhubung';
      }
      if (pillTxt && !backendAvailable) {
        pillTxt.textContent = cloudEspOnline ? 'Terhubung (Wi-Fi)' : 'Belum Terhubung';
      }
    } else {
      if (btnConn) btnConn.textContent = serialConnected ? 'Putuskan' : 'Hubungkan';
      if (serInfo) serInfo.textContent = serialConnected ? `${data.port} (Terhubung)` : 'Belum terhubung';
      if (pillTxt && backendAvailable) {
        pillTxt.textContent = serialConnected ? 'Terhubung (USB)' : 'Belum Terhubung';
      }
    }

    const ai = data.ai || {};
    const modelEl = document.getElementById('ai-model-pill');
    const reasonEl = document.getElementById('ai-reason-line');
    const trEl = document.getElementById('ai-train-count');
    const setTr = document.getElementById('set-train-samples');
    const setAi = document.getElementById('set-mqtt');
    const setPins = document.getElementById('set-us-pins');
    const setMqtt = document.getElementById('set-mqtt-broker');
    const setCam = document.getElementById('set-cam');
    const rotSel = document.getElementById('cam-rotate-select');
    if (setPins) {
      const okSuffix = data.sensor_ok === false ? ' (Cek Kabel)' : (data.sensor_ok === true ? ' (Aktif)' : '');
      setPins.textContent = `TRIG GPIO ${data.trig || 5} / ECHO GPIO ${data.echo || 17}${okSuffix}`;
    }
    if (setMqtt) {
      setMqtt.textContent = isCloudMode
        ? 'Vercel HTTPS + Neon Postgres (Direct)'
        : `broker.hivemq.com (${data.mqtt_status || 'ready'})`;
    }
    if (setCam) {
      const camStatus = data.cam_ok === false ? ' · Cek Kabel OV7670' : (data.repaired_pct ? ` · Repair ${data.repaired_pct}%` : ' · Viterbi Repair');
      const heapNote = data.heap_kb ? ` · RAM Lega ${data.heap_kb} KB` : '';
      setCam.textContent = `OV7670 (45°${camStatus}${heapNote})`;
    }
    if (rotSel && typeof data.rotate === 'number' && document.activeElement !== rotSel) {
      rotSel.value = String(data.rotate);
    }
    if (modelEl && ai.model) modelEl.textContent = `${ai.model} · Viterbi`;
    if (setAi && ai.model) setAi.textContent = `api.arilo.id (${ai.model})`;
    if (reasonEl && ai.reason) {
      if (ai.analyzing) {
        reasonEl.textContent = 'Sedang mengecek isi foto...';
      } else {
        const pct = ai.confidence ? ` (${Math.round(ai.confidence * 100)}%)` : '';
        reasonEl.textContent = `${ai.label || 'Hasil cek'}${pct}: ${ai.reason}`;
      }
    }
    const samples = data.training_samples || 0;
    if (trEl) trEl.textContent = `${samples} koreksi tersimpan`;
    if (setTr) setTr.textContent = `${samples} contoh`;

    const es = data.esp_state || 'STANDBY';
    if (isCloudMode) {
      if (data.last_photo_id && data.last_photo_id !== lastCloudPhotoId && data.last_photo_data) {
        lastCloudPhotoId = data.last_photo_id;
        state.realPhotoUrl = data.last_photo_data;
        state.lastPhotoTime = data.last_photo_time || nowTime();
        state.lastPhotoTrigger = data.last_photo_trigger || 'Snapshot OV7670 (Wi-Fi)';
        if (typeof triggerCameraFlash === 'function') triggerCameraFlash();
        if (typeof loadPhotoHistory === 'function') loadPhotoHistory();
      } else if (data.live_photo_seq && data.live_photo_seq !== lastLiveSeq && data.live_photo_data) {
        lastLiveSeq = data.live_photo_seq;
        if (state.liveCamOn !== false) {
          state.realPhotoUrl = data.live_photo_data;
          state.lastPhotoTime = data.live_photo_time || nowTime();
          if (!state.lastPhotoTrigger || state.lastPhotoTrigger === 'Menunggu snapshot OV7670') {
            state.lastPhotoTrigger = 'Kamera CCTV Live (Wi-Fi)';
          }
        }
      }
    } else if (data.last_photo_url && data.last_photo_url !== lastPhotoSeen) {
      lastPhotoSeen = data.last_photo_url;
      state.realPhotoUrl = `${apiUrl(data.last_photo_url)}?t=${Date.now()}`;
      state.lastPhotoTime = data.last_photo_time || nowTime();
      state.lastPhotoTrigger = data.last_photo_trigger || 'Snapshot OV7670';
      if (typeof triggerCameraFlash === 'function') triggerCameraFlash();
    }

    if (state.realPhotoUrl || data.last_photo_id || data.last_photo_url) {
      const analyzing = Boolean(ai.analyzing);
      state.aiAnalyzing = analyzing;
      state.aiIsPackage = typeof ai.is_package === 'boolean' ? ai.is_package : null;
      state.aiLabel = ai.label || (analyzing ? 'Menganalisis AI...' : 'Objek');
      state.aiConfidence = analyzing ? 0 : (ai.confidence || 0.9);
      if (!analyzing && es !== 'ALARM') {
        if (ai.is_package === false) {
          state.foreignObject = true;
          state.packagePresent = false;
        } else if (ai.is_package === true) {
          state.foreignObject = false;
          state.packagePresent = true;
        }
      }
    }

    if (isLive) {
      state.online = true;
      state.hardwareConnected = true;
      if (typeof data.dist === 'number' && data.dist > 0) {
        state.distanceCm = data.dist;
        state.openAirLabel = '';
      } else {
        state.distanceCm = null;
        state.openAirLabel = data.sensor_ok === false ? 'Cek HC-SR04' : 'Area Terbuka';
      }
      if (es === 'PROTECTED') {
        state.systemState = 'PROTECTION_MODE';
        state.packagePresent = true;
        state.foreignObject = false;
        state.alarmActive = false;
        state.authStatus = 'IDLE';
      } else if (es === 'AUTHORIZED') {
        state.systemState = 'AUTHORIZED_PICKUP';
        state.packagePresent = true;
        state.foreignObject = false;
        state.alarmActive = false;
        state.authStatus = 'AUTHORIZED';
      } else if (es === 'ALARM') {
        state.systemState = 'ALARM_TRIGGERED';
        state.alarmActive = true;
        state.packagePresent = false;
      } else if (es === 'REJECTED_WAIT') {
        state.systemState = 'STANDBY';
        state.foreignObject = true;
        state.packagePresent = false;
        state.alarmActive = false;
      } else if (es === 'STANDBY') {
        state.systemState = 'STANDBY';
        state.packagePresent = false;
        state.foreignObject = false;
        state.alarmActive = false;
        state.authStatus = 'IDLE';
      }
      if (Array.isArray(data.logs) && data.logs.length > 0) {
        state.activities = data.logs;
      }

      // Live push notification when real ESP32 state transitions (paket hilang/alarm atau paket masuk)
      if (lastNotifiedEspState && lastNotifiedEspState !== es) {
        if (es === 'ALARM' && typeof addNotif === 'function') {
          addNotif('Paket Diambil Tanpa Izin!', 'Alarm di kotak berbunyi dan kamera menyimpan foto bukti.', 'pill-danger', 'Alarm');
        } else if (es === 'PROTECTED' && typeof addNotif === 'function') {
          addNotif('Ada Paket Baru di Kotak', 'Kamera sudah memotret dan kotak mulai menjaga paket Anda.', 'pill-parcel', 'Dijaga');
        }
      }
      lastNotifiedEspState = es;
      wasLiveBefore = true;
    } else if (wasLiveBefore) {
      wasLiveBefore = false;
      if (typeof addNotif === 'function') {
        addNotif('Koneksi Kotak Terputus', 'Alat tidak merespons. Cek listrik atau Wi-Fi kotak paket Anda.', 'pill-danger', 'Terputus');
      }
    }
    if (typeof render === 'function') render();
  }

  async function pollStatus() {
    if (!backendAvailable || !authToken) return;
    try {
      const r = await fetch(apiUrl('/api/status'), { headers: authHeaders(), cache: 'no-store' });
      if (r.status === 401) { handleLogout(); return; }
      const j = await r.json();
      if (j.ok && j.data) mapEspStateToUI(j.data);
    } catch (_) {}
  }

  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollStatus();
    pollTimer = setInterval(pollStatus, 1300);
  }

  async function pollCloudEspStatus() {
    if (backendAvailable || !neonAvailable || !authToken) return;
    try {
      const r = await fetch(`/api/esp?action=status&since_photo_id=${lastCloudPhotoId}&since_live_seq=${lastLiveSeq}`, { cache: 'no-store' });
      const j = await r.json();
      if (j.ok && j.data) mapEspStateToUI(j.data);
    } catch (_) {}
  }

  function startCloudEspPolling() {
    if (cloudPollTimer) clearInterval(cloudPollTimer);
    pollCloudEspStatus();
    cloudPollTimer = setInterval(pollCloudEspStatus, 750);
  }

  async function sendEspCommand(cmd, note) {
    if (backendAvailable && serialConnected) {
      try {
        const r = await fetch(apiUrl('/api/command'), {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ cmd, note })
        });
        const j = await r.json();
        if (typeof showToast === 'function') showToast(j.message || `Perintah ${cmd} dikirim.`, j.ok ? 'success' : 'error');
        pollStatus();
        return j.ok;
      } catch (_) {
        return false;
      }
    }
    if (!backendAvailable && neonAvailable) {
      try {
        const r = await fetch('/api/esp?action=command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cmd, note })
        });
        const j = await r.json();
        if (typeof showToast === 'function') showToast(j.message || `Perintah ${cmd} dikirim ke Cloud.`, j.ok ? 'success' : 'error');
        pollCloudEspStatus();
        return Boolean(j.ok);
      } catch (_) {
        return false;
      }
    }
    return false;
  }

  function loadLocalMemory() {
    try {
      const a = JSON.parse(localStorage.getItem(LOCAL_MEM_KEY) || '[]');
      return Array.isArray(a) ? a : [];
    } catch (_) { return []; }
  }

  function saveLocalMemory(arr) {
    try { localStorage.setItem(LOCAL_MEM_KEY, JSON.stringify(arr.slice(-20))); } catch (_) {}
  }

  function refreshLocalMemCount() {
    if (backendAvailable || neonAvailable) return;
    const n = loadLocalMemory().length;
    const tc = document.getElementById('ai-train-count');
    const st = document.getElementById('set-train-samples');
    if (tc) tc.textContent = `${n} koreksi tersimpan`;
    if (st) st.textContent = `${n} contoh`;
  }

  function savePhotoToNeon(dataUrl, ai) {
    if (!neonAvailable || !currentUser || !currentUser.username || currentUser.username === 'keisya') return;
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, 400 / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * scale);
      c.height = Math.round(img.height * scale);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      neonCall('add_photo', {
        username: currentUser.username,
        trigger: 'Foto diunggah dari galeri',
        label: ai.label || '',
        is_package: ai.is_package,
        confidence: ai.confidence || 0,
        reason: ai.reason || '',
        image: c.toDataURL('image/jpeg', 0.72)
      });
    };
    img.src = dataUrl;
  }

  function applyAiVerdictToUI(ai, previewDataUrl) {
    if (previewDataUrl) savePhotoToNeon(previewDataUrl, ai);
    if (typeof state === 'undefined') return;
    if (previewDataUrl) state.realPhotoUrl = previewDataUrl;
    state.aiLabel = ai.label || (ai.is_package ? 'Paket' : 'Bukan Paket');
    state.aiConfidence = Number(ai.confidence || 0.85);
    state.aiAnalyzing = false;
    state.aiIsPackage = Boolean(ai.is_package);
    state.packagePresent = Boolean(ai.is_package);
    state.foreignObject = !ai.is_package;
    state.systemState = ai.is_package ? 'PROTECTION_MODE' : 'STANDBY';
    if (typeof captureOv7670Snapshot === 'function') {
      captureOv7670Snapshot(`Cek AI (${ai.model || 'Visual'}): ${ai.is_package ? 'PAKET' : 'BUKAN PAKET'}`);
    }
    const reasonEl = document.getElementById('ai-reason-line');
    const modelPill = document.getElementById('ai-model-pill');
    if (reasonEl) reasonEl.textContent = ai.reason || 'Analisis foto selesai.';
    if (modelPill && ai.model) modelPill.textContent = `${ai.model} · 0% di ESP32`;
    if (typeof addLog === 'function') {
      addLog(
        ai.is_package ? 'Foto Terverifikasi: Paket' : 'Foto: Bukan Paket',
        `${state.aiLabel} (${Math.round(state.aiConfidence * 100)}%) - ${ai.reason || ''}`,
        ai.is_package ? 'Terlindungi' : 'Diabaikan',
        'detect',
        ai.is_package ? 'pill-parcel' : 'pill-warn'
      );
    }
    if (typeof render === 'function') render();
  }

  function runLocalCanvasFallback(dataUrl) {
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = 64; c.height = 48;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0, 64, 48);
        const px = ctx.getImageData(0, 0, 64, 48).data;
        let warmBox = 0, bright = 0, centerEdge = 0;
        const total = 64 * 48;
        for (let i = 0; i < px.length; i += 4) {
          const r = px[i], g = px[i + 1], b = px[i + 2];
          if (r > 120 && g > 85 && b < 140 && r > b + 20) warmBox++;
          if (r > 205 && g > 205 && b > 205) bright++;
          if (i >= 4 && Math.abs(r - px[i - 4]) > 28) centerEdge++;
        }
        const warmRatio = warmBox / total;
        const brightRatio = bright / total;
        const edgeRatio = centerEdge / total;
        const isPkg = (warmRatio > 0.14 || brightRatio > 0.18) && edgeRatio > 0.06;
        const conf = isPkg ? Math.min(0.92, 0.72 + warmRatio * 0.4) : 0.78;
        resolve({
          is_package: isPkg,
          confidence: conf,
          label: isPkg ? (warmRatio > 0.14 ? 'Kardus / Kantong Paket' : 'Bungkus Berlabel') : 'Objek Non-Paket',
          reason: isPkg
            ? 'Analisis visual web mendeteksi warna kemasan kardus/kantong dan kontras bentuk paket. Isi Arilo Key di Alat & Koneksi untuk Cloud Vision penuh.'
            : 'Analisis visual web tidak melihat siluet kardus atau kantong paket yang jelas (dianggap objek biasa agar bebas alarm palsu).',
          model: 'Analisis Visual Web'
        });
      };
      img.onerror = () => resolve({ is_package: true, confidence: 0.75, label: 'Foto Paket', reason: 'Foto berhasil ditampilkan di kamera kotak.', model: 'Visual Web' });
      img.src = dataUrl;
    });
  }

  async function sendTrainingFeedback(isPkg) {
    const labelNow = (typeof state !== 'undefined' && state.aiLabel) ? state.aiLabel : (isPkg ? 'Paket' : 'Objek Asing');
    const mem = loadLocalMemory();
    mem.push({ label: labelNow, is_package: isPkg, note: isPkg ? 'Konfirmasi pemilik' : 'Ditolak pemilik', time: new Date().toLocaleTimeString('id-ID') });
    saveLocalMemory(mem);
    refreshLocalMemCount();

    if (typeof state !== 'undefined') {
      state.packagePresent = isPkg;
      state.foreignObject = !isPkg;
      state.systemState = isPkg ? 'PROTECTION_MODE' : 'STANDBY';
      if (typeof addLog === 'function') {
        addLog('Koreksi AI Pemilik', `Foto ditandai sebagai ${isPkg ? 'PAKET SAH' : 'BUKAN PAKET'}.`, isPkg ? 'Paket' : 'Diabaikan', 'auth', isPkg ? 'pill-safe' : 'pill-warn');
      }
      if (typeof render === 'function') render();
    }

    if (backendAvailable) {
      try {
        const r = await fetch(apiUrl('/api/ai/feedback'), {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ is_package: isPkg, override_esp: true })
        });
        const j = await r.json();
        if (j.ok) {
          if (typeof showToast === 'function') showToast(`Koreksi AI tersimpan (${j.training_samples} contoh): ${isPkg ? 'PAKET SAH' : 'BUKAN PAKET'}.`, 'success');
          pollStatus();
          return;
        }
      } catch (_) {}
    } else if (neonAvailable) {
      try {
        const r = await fetch('/api/esp?action=feedback', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            is_package: isPkg,
            label: labelNow,
            username: (currentUser && currentUser.username) ? currentUser.username : '__device__',
            override_esp: true
          })
        });
        const j = await r.json();
        if (j.ok) {
          const tc = document.getElementById('ai-train-count');
          const st = document.getElementById('set-train-samples');
          if (tc) tc.textContent = `Koreksi pemilik tersimpan (Neon): ${j.training_samples} contoh`;
          if (st) st.textContent = `${j.training_samples} contoh (Neon)`;
          if (typeof showToast === 'function') showToast('Koreksi tersimpan.', 'success');
          pollCloudEspStatus();
          return;
        }
      } catch (_) {}
    }

    if (neonAvailable && currentUser && currentUser.username && currentUser.username !== 'keisya') {
      const nr = await neonCall('add_feedback', {
        username: currentUser.username,
        label: labelNow,
        is_package: isPkg,
        note: isPkg ? 'Konfirmasi pemilik' : 'Ditolak pemilik'
      });
      if (nr.data && nr.data.ok) {
        const tc = document.getElementById('ai-train-count');
        const st = document.getElementById('set-train-samples');
        if (tc) tc.textContent = `Koreksi pemilik tersimpan (Neon): ${nr.data.total} contoh`;
        if (st) st.textContent = `${nr.data.total} contoh (Neon)`;
      }
    }

    if (typeof showToast === 'function') {
      showToast(`Koreksi tersimpan: ditandai ${isPkg ? 'PAKET SAH' : 'BUKAN PAKET'}.`, 'success');
    }
  }

  async function runCloudAiUpload(file) {
    if (typeof showToast === 'function') showToast('Memeriksa foto yang dipilih...', 'info');
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = reader.result;
      if (typeof state !== 'undefined') {
        state.realPhotoUrl = dataUrl;
        if (typeof render === 'function') render();
      }

      if (backendAvailable) {
        try {
          const r = await fetch(apiUrl('/api/ai/test-image'), {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ image_base64: dataUrl })
          });
          const j = await r.json();
          if (j.ok && j.ai) {
            applyAiVerdictToUI(j.ai, dataUrl);
            if (typeof showToast === 'function') showToast(`Cloud AI (${j.ai.model}): ${j.ai.is_package ? 'PAKET SAH' : 'BUKAN PAKET'} - ${j.ai.label}`, j.ai.is_package ? 'success' : 'info');
            pollStatus();
            return;
          }
        } catch (_) {}
      }

      try {
        const savedArilo = (localStorage.getItem(ARILO_KEY_STORAGE) || '').trim();
        const r = await fetch('/api/analyze', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image_base64: dataUrl, memory: loadLocalMemory(), api_key: savedArilo })
        });
        if (r.ok) {
          const j = await r.json();
          if (j.ok && j.ai) {
            applyAiVerdictToUI(j.ai, dataUrl);
            if (typeof showToast === 'function') showToast(`Cloud AI (${j.ai.model}): ${j.ai.is_package ? 'PAKET SAH' : 'BUKAN PAKET'} - ${j.ai.label}`, j.ai.is_package ? 'success' : 'info');
            return;
          }
        }
      } catch (_) {}

      const localAi = await runLocalCanvasFallback(dataUrl);
      applyAiVerdictToUI(localAi, dataUrl);
      if (typeof showToast === 'function') {
        showToast(`Hasil cek foto: ${localAi.label} (${Math.round(localAi.confidence * 100)}%).`, localAi.is_package ? 'success' : 'info');
      }
    };
    reader.readAsDataURL(file);
  }

  // Wire UI Events (Login, Register Tabs & Edit Profile)
  if (loginForm) loginForm.addEventListener('submit', handleLoginSubmit);
  if (regForm) regForm.addEventListener('submit', handleRegisterSubmit);

  const tabLogin = document.getElementById('tab-auth-login');
  const tabReg = document.getElementById('tab-auth-register');
  const authHeading = document.getElementById('auth-heading');
  const authLead = document.getElementById('auth-lead');
  function setAuthMode(mode) {
    if (!loginForm || !regForm) return;
    loginErr.classList.remove('show');
    const isReg = mode === 'register';
    loginForm.style.display = isReg ? 'none' : 'block';
    regForm.style.display = isReg ? 'block' : 'none';
    if (tabLogin) tabLogin.classList.toggle('active', !isReg);
    if (tabReg) tabReg.classList.toggle('active', isReg);
    if (authHeading) authHeading.textContent = isReg ? 'Daftar Akun Baru' : 'Masuk ke Akun Anda';
    if (authLead) {
      authLead.textContent = isReg
        ? 'Buat akun pribadi dengan PIN 4 angka Anda sendiri dalam 15 detik.'
        : 'Lihat foto kotak paket, lacak kiriman di peta gratis, dan beri izin pengambilan dari satu tempat.';
    }
  }
  if (tabLogin) tabLogin.addEventListener('click', () => setAuthMode('login'));
  if (tabReg) tabReg.addEventListener('click', () => setAuthMode('register'));

  // Edit Profile Modal
  const profModal = document.getElementById('profile-modal');
  const profForm = document.getElementById('profile-form');
  const profPreview = document.getElementById('prof-avatar-preview');
  const profFile = document.getElementById('prof-avatar-file');
  const profClear = document.getElementById('prof-avatar-clear');
  let draftAvatar = '';

  function openProfileModal() {
    if (!profModal || !currentUser) return;
    draftAvatar = currentUser.avatar || '';
    document.getElementById('prof-name').value = currentUser.name || '';
    document.getElementById('prof-role').value = currentUser.role || '';
    document.getElementById('prof-pin').value = currentUser.pin || '1234';
    document.getElementById('prof-pass').value = '';
    renderAvatarEl(profPreview, currentUser.name, draftAvatar);
    const dr = document.getElementById('profile-drawer');
    if (dr) dr.classList.remove('open');
    profModal.classList.add('open');
  }

  function closeProfileModal() {
    if (profModal) profModal.classList.remove('open');
  }

  ['btn-open-profile-modal', 'drawer-edit-profile-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', openProfileModal);
  });
  ['prof-close-btn', 'prof-cancel-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', closeProfileModal);
  });
  if (profModal) profModal.addEventListener('click', (e) => { if (e.target === profModal) closeProfileModal(); });

  if (profFile) {
    profFile.addEventListener('change', () => {
      const f = profFile.files && profFile.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const c = document.createElement('canvas');
          c.width = 160; c.height = 160;
          const ctx = c.getContext('2d');
          const s = Math.min(img.width, img.height);
          ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 160, 160);
          draftAvatar = c.toDataURL('image/jpeg', 0.82);
          renderAvatarEl(profPreview, document.getElementById('prof-name').value || currentUser.name, draftAvatar);
        };
        img.src = reader.result;
      };
      reader.readAsDataURL(f);
      profFile.value = '';
    });
  }

  if (profClear) {
    profClear.addEventListener('click', () => {
      draftAvatar = '';
      renderAvatarEl(profPreview, document.getElementById('prof-name').value || currentUser.name, '');
    });
  }

  if (profForm) {
    profForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!currentUser) return;
      const newName = (document.getElementById('prof-name').value || '').trim();
      const newRole = (document.getElementById('prof-role').value || '').trim() || 'Pemilik';
      const newPin = (document.getElementById('prof-pin').value || '').trim();
      const newPass = document.getElementById('prof-pass').value || '';

      if (newName.length < 2) { if (typeof showToast === 'function') showToast('Nama lengkap minimal 2 huruf.', 'error'); return; }
      if (!/^\d{4}$/.test(newPin)) { if (typeof showToast === 'function') showToast('PIN harus 4 angka.', 'error'); return; }
      if (newPass && newPass.length < 6) { if (typeof showToast === 'function') showToast('Kata sandi baru minimal 6 karakter.', 'error'); return; }

      const uname = currentUser.username || 'keisya';
      const users = getUsersStore();
      const existing = users[uname] || { pass: 'paketproof123' };
      saveUserToStore(uname, { pass: newPass || existing.pass, name: newName, role: newRole, pin: newPin, avatar: draftAvatar });

      currentUser = { username: uname, name: newName, role: newRole, pin: newPin, avatar: draftAvatar };
      sessionStorage.setItem('pp_user', JSON.stringify(currentUser));
      applyUserUI(currentUser);

      if (neonAvailable && uname !== 'keisya') {
        neonCall('update_profile', { username: uname, name: newName, role: newRole, pin: newPin, avatar: draftAvatar, password: newPass || '' }).catch(() => {});
      }
      if (backendAvailable) {
        fetch(apiUrl('/api/profile'), {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ name: newName, role: newRole, pin: newPin, password: newPass || undefined })
        }).catch(() => {});
      }

      closeProfileModal();
      if (typeof showToast === 'function') showToast('Profil akun berhasil diperbarui!', 'success');
    });
  }

  // Disabled state validation for Login, Register, and Edit Profile forms
  function syncAuthFormButtons() {
    const lBtn = document.getElementById('login-submit-btn');
    if (lBtn) {
      const ok = Boolean((userIn && userIn.value.trim().length >= 2) && (passIn && passIn.value.length >= 1));
      lBtn.disabled = !ok;
    }
    const rBtn = document.getElementById('reg-submit-btn');
    if (rBtn) {
      const rn = document.getElementById('reg-name');
      const ru = document.getElementById('reg-username');
      const rp = document.getElementById('reg-pin');
      const rpw = document.getElementById('reg-password');
      const ok = Boolean(
        rn && rn.value.trim().length >= 2 &&
        ru && ru.value.trim().length >= 3 &&
        rp && /^\d{4}$/.test(rp.value.trim()) &&
        rpw && rpw.value.length >= 6
      );
      rBtn.disabled = !ok;
    }
    const pBtn = document.getElementById('prof-save-btn');
    if (pBtn) {
      const pn = document.getElementById('prof-name');
      const pp = document.getElementById('prof-pin');
      const ok = Boolean(pn && pn.value.trim().length >= 2 && pp && /^\d{4}$/.test(pp.value.trim()));
      pBtn.disabled = !ok;
    }
  }
  ['login-username', 'login-password', 'reg-name', 'reg-username', 'reg-pin', 'reg-password', 'prof-name', 'prof-pin'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', syncAuthFormButtons);
  });
  syncAuthFormButtons();

  const demoBtn = document.getElementById('login-demo-btn');
  if (demoBtn) {
    demoBtn.addEventListener('click', () => {
      userIn.value = 'keisya';
      passIn.value = 'paketproof123';
      syncAuthFormButtons();
      if (loginForm) loginForm.requestSubmit();
    });
  }
  const logoutBtn = document.getElementById('drawer-logout-btn');
  if (logoutBtn) logoutBtn.addEventListener('click', handleLogout);
  const sbLogoutBtn = document.getElementById('sb-logout-btn');
  if (sbLogoutBtn) sbLogoutBtn.addEventListener('click', handleLogout);

  const ariloIn = document.getElementById('arilo-key-input');
  const ariloSave = document.getElementById('btn-save-arilo-key');
  if (ariloIn) ariloIn.value = localStorage.getItem(ARILO_KEY_STORAGE) || '';
  if (ariloSave && ariloIn) {
    ariloSave.addEventListener('click', () => {
      localStorage.setItem(ARILO_KEY_STORAGE, (ariloIn.value || '').trim());
      if (typeof showToast === 'function') showToast('API Key Cloud Vision AI tersimpan di browser.', 'success');
    });
  }

  const btnRefreshPorts = document.getElementById('btn-refresh-ports');
  if (btnRefreshPorts) btnRefreshPorts.addEventListener('click', refreshPorts);

  const btnConnectSerial = document.getElementById('btn-connect-serial');
  if (btnConnectSerial) {
    btnConnectSerial.addEventListener('click', async () => {
      if (!backendAvailable) {
        if (typeof showToast === 'function') showToast('Jalankan start_paketproof.bat dulu di laptop.', 'error');
        return;
      }
      if (serialConnected) {
        await fetch(apiUrl('/api/serial/disconnect'), { method: 'POST', headers: authHeaders() });
        pollStatus();
        return;
      }
      const sel = document.getElementById('serial-port-select');
      const port = sel ? sel.value : '';
      const r = await fetch(apiUrl('/api/serial/connect'), {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ port })
      });
      const j = await r.json();
      if (typeof showToast === 'function') showToast(j.message || 'Status serial diperbarui.', j.ok ? 'success' : 'error');
      pollStatus();
    });
  }

  const origModalConfirm = document.getElementById('modal-confirm');
  if (origModalConfirm) {
    origModalConfirm.addEventListener('click', () => {
      if (serialConnected || cloudEspOnline) sendEspCommand('I', 'Otorisasi PIN pemilik 60 detik');
    });
  }

  const btnSnap = document.getElementById('btn-snap-cam');
  if (btnSnap) {
    btnSnap.addEventListener('click', () => {
      if (serialConnected || cloudEspOnline) sendEspCommand('C', 'Jepret foto manual OV7670');
    });
  }

  const btnLive = document.getElementById('btn-live-cam');
  if (btnLive) {
    btnLive.addEventListener('click', () => {
      if (!(serialConnected || cloudEspOnline)) return;
      state.liveCamOn = (state.liveCamOn === false) ? true : false;
      if (state.liveCamOn) {
        sendEspCommand('L', 'Mode Live CCTV kamera OV7670 dinyalakan');
      } else {
        sendEspCommand('S', 'Mode Live CCTV kamera dijeda');
      }
      if (typeof render === 'function') render();
    });
  }

  ['ctrl-reset-btn', 'reset-alarm-btn'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('click', () => {
      if (serialConnected || cloudEspOnline) {
        const msg = id === 'reset-alarm-btn'
          ? 'Kalibrasi ulang baseline & perbarui tampilan live'
          : 'Reset alarm & kalibrasi ulang kotak';
        sendEspCommand('K', msg);
        if (typeof render === 'function') render();
      }
    });
  });

  const btnTestBuzzer = document.getElementById('test-buzzer-btn');
  if (btnTestBuzzer) {
    btnTestBuzzer.addEventListener('click', () => {
      if (serialConnected || cloudEspOnline) sendEspCommand('B', 'Tes bunyi buzzer fisik GPIO 18');
    });
  }

  const rotSelect = document.getElementById('cam-rotate-select');
  if (rotSelect) {
    rotSelect.addEventListener('change', async () => {
      const rot = Number(rotSelect.value || 0);
      if (backendAvailable) {
        try {
          await fetch(apiUrl('/api/config'), {
            method: 'POST',
            headers: authHeaders(),
            body: JSON.stringify({ rotate: rot })
          });
          if (typeof showToast === 'function') showToast(`Rotasi foto OV7670 diatur ke ${rot} derajat.`, 'success');
        } catch (_) {}
      } else if (neonAvailable) {
        try {
          await fetch('/api/esp?action=config', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ rotate: rot })
          });
          if (typeof showToast === 'function') showToast(`Rotasi foto OV7670 (Cloud) diatur ke ${rot} derajat.`, 'success');
        } catch (_) {}
      }
    });
  }

  const btnTrainPkg = document.getElementById('btn-train-pkg');
  if (btnTrainPkg) btnTrainPkg.addEventListener('click', () => sendTrainingFeedback(true));
  const btnTrainNon = document.getElementById('btn-train-nonpkg');
  if (btnTrainNon) btnTrainNon.addEventListener('click', () => sendTrainingFeedback(false));

  const btnTestAi = document.getElementById('btn-test-ai');
  const fileIn = document.getElementById('ai-upload-input');
  if (btnTestAi && fileIn) {
    btnTestAi.addEventListener('click', () => fileIn.click());
    fileIn.addEventListener('change', () => {
      if (fileIn.files && fileIn.files[0]) {
        runCloudAiUpload(fileIn.files[0]);
        fileIn.value = '';
      }
    });
  }

  refreshLocalMemCount();

  // ================= RIWAYAT GALERI FOTO TERTANGKAP =================
  let photoHistoryItems = [];
  function escHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function openPhotoLightbox(item) {
    const prev = document.getElementById('pp-photo-lightbox');
    if (prev) prev.remove();
    const wrap = document.createElement('div');
    wrap.id = 'pp-photo-lightbox';
    wrap.className = 'photo-lightbox';
    wrap.innerHTML = `
      <div class="photo-lightbox-box">
        <img src="${item.image}" alt="${escHtml(item.trigger_label)}" />
        <div class="photo-lightbox-cap">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
            <strong style="font-size:14.5px; color:#182032;">${escHtml(item.trigger_label)}</strong>
            <span class="mono" style="font-size:11.5px; color:#64748B;">${escHtml(item.time_wib)}</span>
          </div>
          <div style="font-size:12.5px; color:#475569;">${escHtml(item.reason || item.ai_label || 'Foto bukti dari kotak PaketProof.')}</div>
          <div style="display:flex; gap:8px; margin-top:6px;">
            <button type="button" class="btn btn-primary" id="lb-dl-btn" style="flex:1; padding:8px 12px; font-size:12.5px;">Unduh Foto</button>
            <button type="button" class="btn btn-secondary" id="lb-close-btn" style="padding:8px 14px; font-size:12.5px;">Tutup</button>
          </div>
        </div>
      </div>`;
    wrap.addEventListener('click', (e) => { if (e.target === wrap) wrap.remove(); });
    document.body.appendChild(wrap);
    const closeBtn = document.getElementById('lb-close-btn');
    if (closeBtn) closeBtn.onclick = () => wrap.remove();
    const dlBtn = document.getElementById('lb-dl-btn');
    if (dlBtn) dlBtn.onclick = () => downloadHistoryPhoto(item);
  }
  function downloadHistoryPhoto(item) {
    if (!item || !item.image) return;
    const a = document.createElement('a');
    a.href = item.image;
    a.download = `paketproof-foto-${item.id || Date.now()}.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }
  function renderPhotoHistory() {
    const grid = document.getElementById('photo-history-grid');
    const cnt = document.getElementById('photo-history-count');
    if (!grid) return;
    if (cnt) cnt.textContent = `${photoHistoryItems.length} foto`;
    if (!photoHistoryItems.length) {
      grid.innerHTML = '<div class="photo-history-empty">Belum ada foto tertangkap. Foto otomatis muncul di sini saat paket masuk, bergeser, atau diambil.</div>';
      return;
    }
    grid.innerHTML = photoHistoryItems.map((item, idx) => {
      const trig = String(item.trigger_label || '');
      let pillCls = 'pill-info';
      let pillTxt = 'Siaga';
      if (/tanpa izin|alarm/i.test(trig) || /tanpa izin/i.test(item.ai_label || '')) {
        pillCls = 'pill-danger'; pillTxt = 'Alarm!';
      } else if (/bergeser/i.test(trig)) {
        pillCls = 'pill-warn'; pillTxt = 'Bergeser';
      } else if (/dengan izin/i.test(trig)) {
        pillCls = 'pill-safe'; pillTxt = 'Diambil Sah';
      } else if (/kalibrasi/i.test(trig)) {
        pillCls = 'pill-info'; pillTxt = 'Kalibrasi';
      } else if (item.is_package === true) {
        pillCls = 'pill-safe'; pillTxt = 'Paket';
      } else if (item.is_package === false) {
        pillCls = 'pill-warn'; pillTxt = 'Bukan Paket';
      }
      const pct = item.confidence > 0 && item.confidence <= 1 && item.is_package !== null
        ? ` (${Math.round(item.confidence * 100)}%)` : '';
      return `
        <article class="photo-hist-card">
          <div class="photo-hist-thumb" data-photo-idx="${idx}" title="Klik untuk perbesar foto">
            <img src="${item.image}" alt="${escHtml(trig)}" loading="lazy" />
            <span class="pill ${pillCls} photo-hist-badge">${pillTxt}</span>
          </div>
          <div class="photo-hist-body">
            <div class="photo-hist-title">${escHtml(trig)}</div>
            <div class="photo-hist-meta">${escHtml((item.ai_label || 'Foto kotak') + pct)}</div>
            <div class="photo-hist-foot">
              <span class="photo-hist-time mono">${escHtml(item.time_wib || '')}</span>
              <button type="button" class="photo-hist-dl" data-dl-idx="${idx}">Unduh</button>
            </div>
          </div>
        </article>`;
    }).join('');
    grid.querySelectorAll('[data-photo-idx]').forEach(el => {
      el.addEventListener('click', () => {
        const it = photoHistoryItems[Number(el.dataset.photoIdx)];
        if (it) openPhotoLightbox(it);
      });
    });
    grid.querySelectorAll('[data-dl-idx]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        const it = photoHistoryItems[Number(el.dataset.dlIdx)];
        if (it) downloadHistoryPhoto(it);
      });
    });
  }
  async function loadPhotoHistory() {
    if (!neonAvailable) return;
    try {
      const uname = currentUser && currentUser.username ? `&username=${encodeURIComponent(currentUser.username)}` : '';
      const r = await fetch(`/api/esp?action=photos&limit=24${uname}`, { cache: 'no-store' });
      const j = await r.json();
      if (j && j.ok && Array.isArray(j.photos)) {
        photoHistoryItems = j.photos;
        renderPhotoHistory();
      }
    } catch (_) {}
  }
  window.__ppLoadPhotoHistory = loadPhotoHistory;

  const btnRefPhotos = document.getElementById('btn-refresh-photos');
  if (btnRefPhotos) {
    btnRefPhotos.addEventListener('click', async () => {
      btnRefPhotos.disabled = true;
      btnRefPhotos.textContent = 'Memuat...';
      await loadPhotoHistory();
      btnRefPhotos.disabled = false;
      btnRefPhotos.textContent = 'Muat Ulang';
    });
  }
  document.querySelectorAll('[data-view="activity"], [data-drawer-view="activity"], [data-jump="activity"]').forEach(el => {
    el.addEventListener('click', () => { loadPhotoHistory(); });
  });

  // Boot check (detect both local laptop bridge and Neon Postgres cloud DB)
  (async function boot() {
    await Promise.all([detectBackend(), detectNeon()]);
    if (authToken && currentUser) {
      if (backendAvailable) {
        try {
          const r = await fetch(apiUrl('/api/me'), { headers: authHeaders() });
          if (r.ok) { finishLogin(); loadPhotoHistory(); return; }
        } catch (_) {}
        authToken = '';
        sessionStorage.removeItem('pp_token');
      } else {
        finishLogin();
        loadPhotoHistory();
      }
    }
  })();
})();
