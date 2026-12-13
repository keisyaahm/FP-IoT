// PaketProof Free All-in-One Tracking Map (OpenStreetMap + Leaflet + Free BinderByte Live Resi + Nominatim Geocode)
(function () {
  const STORAGE_KEY = 'pp_tracked_parcels_v2';
  const BB_KEY_STORAGE = 'pp_binderbyte_key';

  const CITY_COORDS = {
    jakarta:     { label: 'Jakarta',                   lat: -6.2088, lng: 106.8456 },
    tangerang:   { label: 'Tangerang',                 lat: -6.1783, lng: 106.6319 },
    bekasi:      { label: 'Bekasi',                    lat: -6.2383, lng: 106.9756 },
    depok:       { label: 'Depok',                     lat: -6.4025, lng: 106.7942 },
    bogor:       { label: 'Bogor',                     lat: -6.5971, lng: 106.8060 },
    bandung:     { label: 'Bandung',                   lat: -6.9175, lng: 107.6191 },
    cirebon:     { label: 'Cirebon',                   lat: -6.7320, lng: 108.5523 },
    semarang:    { label: 'Semarang',                  lat: -6.9667, lng: 110.4167 },
    yogyakarta:  { label: 'Yogyakarta',                lat: -7.7956, lng: 110.3695 },
    jogja:       { label: 'Yogyakarta',                lat: -7.7956, lng: 110.3695 },
    solo:        { label: 'Solo',                      lat: -7.5755, lng: 110.8243 },
    surakarta:   { label: 'Surakarta',                 lat: -7.5755, lng: 110.8243 },
    madiun:      { label: 'Madiun',                    lat: -7.6298, lng: 111.5239 },
    kediri:      { label: 'Kediri',                    lat: -7.8480, lng: 112.0178 },
    malang:      { label: 'Malang',                    lat: -7.9666, lng: 112.6326 },
    gresik:      { label: 'Gresik',                    lat: -7.1566, lng: 112.6555 },
    sidoarjo:    { label: 'Sidoarjo',                  lat: -7.4478, lng: 112.7183 },
    denpasar:    { label: 'Denpasar',                  lat: -8.6705, lng: 115.2126 },
    bali:        { label: 'Bali',                      lat: -8.6705, lng: 115.2126 },
    medan:       { label: 'Medan',                     lat: 3.5952,  lng: 98.6722 },
    palembang:   { label: 'Palembang',                 lat: -2.9761, lng: 104.7754 },
    makassar:    { label: 'Makassar',                  lat: -5.1477, lng: 119.4327 },
    sby_barat:   { label: 'Surabaya Barat',            lat: -7.2892, lng: 112.6758 },
    gubeng:      { label: 'Surabaya Pusat (Gubeng)',   lat: -7.2653, lng: 112.7520 },
    mulyosari:   { label: 'Surabaya Timur (Mulyosari)',lat: -7.2660, lng: 112.7960 },
    mulyorejo:   { label: 'Surabaya Timur (Mulyorejo)',lat: -7.2660, lng: 112.7850 },
    rungkut:     { label: 'Surabaya (Rungkut)',        lat: -7.3210, lng: 112.7685 },
    sukolilo:    { label: 'Surabaya (Sukolilo)',       lat: -7.2824, lng: 112.7949 },
    surabaya:    { label: 'Surabaya',                  lat: -7.2575, lng: 112.7521 }
  };

  const HUB_SBY = { label: 'Gudang Sortir Surabaya (Rungkut)', lat: -7.3210, lng: 112.7685 };
  const DEST_BOX = { label: 'Kotak PaketProof (Sukolilo, ITS Surabaya)', lat: -7.2824, lng: 112.7949 };

  const COURIER_LABELS = {
    spx: 'Shopee Express (SPX)',
    jne: 'JNE',
    jnt: 'J&T Express',
    sicepat: 'SiCepat',
    anteraja: 'Anteraja',
    ninja: 'Ninja Xpress',
    ide: 'ID Express',
    pos: 'Pos Indonesia',
    gofood: 'GoFood',
    grabfood: 'GrabFood',
    shopeefood: 'ShopeeFood'
  };

  const STAGE_META = {
    1: { label: 'Dikirim dari Asal', pill: 'pill-info',   desc: 'Kurir menerima kiriman di titik asal.' },
    2: { label: 'Gudang Sortir',     pill: 'pill-warn',   desc: 'Kiriman sedang diproses di gudang sortir.' },
    3: { label: 'Diantar Kurir',     pill: 'pill-parcel', desc: 'Kurir sedang menuju alamat Kotak PaketProof.' },
    4: { label: 'Tiba di Kotak',     pill: 'pill-safe',   desc: 'Kiriman sudah masuk dan dijaga Kotak PaketProof.' }
  };

  const DEFAULT_PARCELS = [
    {
      id: 'pkg-demo-1',
      name: 'Sepatu Olahraga (Shopee)',
      type: 'paket',
      courier: 'spx',
      awb: 'SPXID049281726',
      originLabel: 'Jakarta',
      originLat: -6.2088,
      originLng: 106.8456,
      liveLat: null,
      liveLng: null,
      livePlace: '',
      shareUrl: '',
      stage: 3,
      note: 'Kurir menuju Sukolilo, Surabaya',
      history: []
    },
    {
      id: 'pkg-demo-2',
      name: 'Ayam Bakar & Es Teh (GoFood)',
      type: 'makanan',
      courier: 'gofood',
      awb: 'GF-88210',
      originLabel: 'Surabaya Pusat, Gubeng',
      originLat: -7.2653,
      originLng: 112.7520,
      liveLat: null,
      liveLng: null,
      livePlace: '',
      shareUrl: '',
      stage: 4,
      note: 'Sudah ditaruh di Kotak PaketProof',
      history: []
    }
  ];

  let activeUserKey = 'guest';
  let activeIsDemo = false;
  let parcels = [];
  let selectedId = null;
  let map = null;
  let routeLayer = null;

  function storageKeyForUser() {
    return `${STORAGE_KEY}_${activeUserKey}`;
  }

  function loadParcels() {
    try {
      const raw = localStorage.getItem(storageKeyForUser());
      if (raw !== null) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {}
    return activeIsDemo ? DEFAULT_PARCELS.map(x => Object.assign({}, x)) : [];
  }

  function saveParcels(changedParcel, deletedId) {
    try { localStorage.setItem(storageKeyForUser(), JSON.stringify(parcels)); } catch (_) {}
    if (window.__ppNeonReady && !activeIsDemo && typeof window.__ppNeonCall === 'function' && activeUserKey !== 'guest') {
      if (deletedId) {
        window.__ppNeonCall('delete_parcel', { username: activeUserKey, id: deletedId }).catch(() => {});
      } else if (changedParcel) {
        window.__ppNeonCall('upsert_parcel', { username: activeUserKey, parcel: changedParcel }).catch(() => {});
      }
    }
  }

  window.ppTrackerSetUser = function (username, isDemo) {
    activeUserKey = String(username || 'guest').toLowerCase().replace(/[^a-z0-9_]/g, '') || 'guest';
    activeIsDemo = Boolean(isDemo);
    parcels = loadParcels();
    selectedId = parcels[0] ? parcels[0].id : null;
    renderUI();
    if (map) renderMapForParcel(getSelected());

    if (window.__ppNeonReady && !activeIsDemo && typeof window.__ppNeonCall === 'function' && activeUserKey !== 'guest') {
      window.__ppNeonCall('get_parcels', { username: activeUserKey }).then(res => {
        if (res.data && res.data.ok && Array.isArray(res.data.parcels)) {
          parcels = res.data.parcels;
          selectedId = parcels[0] ? parcels[0].id : null;
          try { localStorage.setItem(storageKeyForUser(), JSON.stringify(parcels)); } catch (_) {}
          renderUI();
          if (map) renderMapForParcel(getSelected());
        }
      });
    }
  };

  function getSavedBbKey() {
    try { return (localStorage.getItem(BB_KEY_STORAGE) || '').trim(); } catch (_) { return ''; }
  }

  function saveBbKey(val) {
    try { localStorage.setItem(BB_KEY_STORAGE, (val || '').trim()); } catch (_) {}
  }

  function getTrackEndpoint() {
    const api = window.__ppBridgeApi;
    if (api && api.isAvailable()) return api.url('/api/track');
    return '/api/track';
  }

  function findKnownCityCoord(text) {
    const lower = String(text || '').toLowerCase();
    for (const key of Object.keys(CITY_COORDS)) {
      if (lower.includes(key)) return CITY_COORDS[key];
    }
    return null;
  }

  async function geocodePlaceFree(query) {
    const known = findKnownCityCoord(query);
    // If query is specific (like a restaurant or street), try live free OpenStreetMap Nominatim first
    const looksSpecific = String(query || '').trim().split(/\s+/).length >= 2;
    if (known && !looksSpecific) return known;

    try {
      const qFull = String(query).toLowerCase().includes('indonesia') ? query : `${query}, Indonesia`;
      const r = await fetch(`${getTrackEndpoint()}?action=geocode&q=${encodeURIComponent(qFull)}`);
      if (r.ok) {
        const j = await r.json();
        if (j && j.ok && typeof j.lat === 'number' && typeof j.lng === 'number') {
          return { label: query, lat: j.lat, lng: j.lng };
        }
      }
    } catch (_) {}

    return known || CITY_COORDS.jakarta;
  }

  function autoDetectCourierFromAwb(awb) {
    const v = String(awb || '').trim().toUpperCase();
    if (!v) return null;
    if (v.startsWith('SPX')) return 'spx';
    if (v.startsWith('JP') || v.startsWith('JX') || v.startsWith('JD')) return 'jnt';
    if (v.startsWith('1000') && v.length >= 12) return 'anteraja';
    if (v.startsWith('NLID')) return 'ninja';
    if (v.startsWith('IDE')) return 'ide';
    if (v.startsWith('00') && /^\d{12,}$/.test(v)) return 'sicepat';
    if (v.startsWith('GF-') || v.startsWith('F-')) return 'gofood';
    if (v.startsWith('GF') && v.length <= 10) return 'gofood';
    return null;
  }

  function getSelected() {
    return parcels.find(p => p.id === selectedId) || parcels[0] || null;
  }

  function makePinIcon(letter, bg) {
    return L.divIcon({
      className: '',
      html: `<div class="pp-map-pin" style="background:${bg};">${letter}</div>`,
      iconSize: [30, 30],
      iconAnchor: [15, 15],
      popupAnchor: [0, -14]
    });
  }

  function lerpCoord(a, b, t) {
    return [a.lat + (b.lat - a.lat) * t, a.lng + (b.lng - a.lng) * t];
  }

  function ensureMap() {
    const el = document.getElementById('tracking-map');
    if (!el || typeof L === 'undefined') return false;
    if (!map) {
      map = L.map(el, { zoomControl: true, scrollWheelZoom: false }).setView([DEST_BOX.lat, DEST_BOX.lng], 12);
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 18,
        attribution: '&copy; OpenStreetMap'
      }).addTo(map);
      routeLayer = L.layerGroup().addTo(map);
    }
    return true;
  }

  function renderMapForParcel(p) {
    if (!ensureMap()) return;
    routeLayer.clearLayers();

    if (!p) {
      L.marker([DEST_BOX.lat, DEST_BOX.lng], { icon: makePinIcon('P', '#1668FF') })
        .bindPopup(`<strong>${DEST_BOX.label}</strong><br>Lokasi kotak paket Anda.`)
        .addTo(routeLayer)
        .openPopup();
      map.setView([DEST_BOX.lat, DEST_BOX.lng], 13);
      return;
    }

    const origin = {
      label: p.originLabel || 'Jakarta',
      lat: typeof p.originLat === 'number' ? p.originLat : -6.2088,
      lng: typeof p.originLng === 'number' ? p.originLng : 106.8456
    };

    const distDeg = Math.hypot(origin.lat - DEST_BOX.lat, origin.lng - DEST_BOX.lng);
    const isLocal = p.type === 'makanan' || distDeg < 0.35;
    const hasRealLivePos = typeof p.liveLat === 'number' && typeof p.liveLng === 'number';

    const waypoints = isLocal
      ? [[origin.lat, origin.lng], [DEST_BOX.lat, DEST_BOX.lng]]
      : (hasRealLivePos
          ? [[origin.lat, origin.lng], [p.liveLat, p.liveLng], [DEST_BOX.lat, DEST_BOX.lng]]
          : [[origin.lat, origin.lng], [HUB_SBY.lat, HUB_SBY.lng], [DEST_BOX.lat, DEST_BOX.lng]]);

    let courierPos = [origin.lat, origin.lng];
    let doneCoords = [waypoints[0]];

    if (p.stage >= 4) {
      courierPos = [DEST_BOX.lat, DEST_BOX.lng];
      doneCoords = waypoints;
    } else if (hasRealLivePos) {
      courierPos = [p.liveLat, p.liveLng];
      doneCoords = [[origin.lat, origin.lng], courierPos];
    } else if (p.stage === 1) {
      courierPos = isLocal ? lerpCoord(origin, DEST_BOX, 0.15) : lerpCoord(origin, HUB_SBY, 0.15);
      doneCoords = [waypoints[0], courierPos];
    } else if (p.stage === 2) {
      courierPos = isLocal ? lerpCoord(origin, DEST_BOX, 0.45) : [HUB_SBY.lat, HUB_SBY.lng];
      doneCoords = isLocal ? [waypoints[0], courierPos] : [waypoints[0], waypoints[1]];
    } else {
      courierPos = isLocal ? lerpCoord(origin, DEST_BOX, 0.78) : lerpCoord(HUB_SBY, DEST_BOX, 0.65);
      doneCoords = isLocal ? [waypoints[0], courierPos] : [waypoints[0], waypoints[1], courierPos];
    }

    L.polyline(waypoints, { color: '#94A3B8', weight: 3.5, dashArray: '7, 7', opacity: 0.85 }).addTo(routeLayer);
    L.polyline(doneCoords, { color: '#3062DC', weight: 4.5, opacity: 0.95 }).addTo(routeLayer);

    L.marker([origin.lat, origin.lng], { icon: makePinIcon('A', '#475569') })
      .bindPopup(`<strong>Titik Asal</strong><br>${escapeHtml(origin.label)}`)
      .addTo(routeLayer);

    if (!isLocal && !hasRealLivePos) {
      L.marker([HUB_SBY.lat, HUB_SBY.lng], { icon: makePinIcon('G', '#D97706') })
        .bindPopup(`<strong>${HUB_SBY.label}</strong>`)
        .addTo(routeLayer);
    }

    L.marker([DEST_BOX.lat, DEST_BOX.lng], { icon: makePinIcon('P', '#15803D') })
      .bindPopup(`<strong>${DEST_BOX.label}</strong><br>Tujuan akhir kiriman Anda.`)
      .addTo(routeLayer);

    if (p.stage < 4) {
      const st = STAGE_META[p.stage] || STAGE_META[1];
      const placeTxt = p.livePlace ? `<br>Lokasi resi: <b>${escapeHtml(p.livePlace)}</b>` : '';
      L.marker(courierPos, { icon: makePinIcon('K', '#3062DC'), zIndexOffset: 500 })
        .bindPopup(`<strong>${escapeHtml(p.name)}</strong><br>${st.label}${placeTxt}<br><small>${escapeHtml(p.note || st.desc)}</small>`)
        .addTo(routeLayer)
        .openPopup();
    }

    const bounds = L.latLngBounds(waypoints);
    map.fitBounds(bounds, { padding: [36, 36], maxZoom: 14 });
  }

  function escapeHtml(s) {
    return String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function syncBbKeyUI() {
    const key = getSavedBbKey();
    const st = document.getElementById('bb-key-status');
    const inp = document.getElementById('bb-key-input');
    if (st) {
      st.textContent = key ? 'Aktif' : 'Belum Diisi';
      st.className = `pill ${key ? 'pill-safe' : 'pill-info'}`;
    }
    if (inp && key && !inp.value) inp.value = key;
  }

  function renderUI() {
    syncBbKeyUI();
    const p = getSelected();
    const countEl = document.getElementById('track-count-pill');
    if (countEl) countEl.textContent = `${parcels.length} Kiriman`;

    const nameEl = document.getElementById('track-sel-name');
    const metaEl = document.getElementById('track-sel-meta');
    const pillEl = document.getElementById('track-sel-stage-pill');
    const shareBtn = document.getElementById('btn-open-share');
    const histBox = document.getElementById('track-history-box');
    const histList = document.getElementById('track-history-list');

    if (p) {
      const st = STAGE_META[p.stage] || STAGE_META[1];
      const courierName = COURIER_LABELS[p.courier] || String(p.courier || '').toUpperCase();
      if (nameEl) nameEl.textContent = p.name;
      if (metaEl) metaEl.textContent = `${courierName} · ${p.awb} · ${p.originLabel || 'Asal'} ke Surabaya`;
      if (pillEl) {
        pillEl.className = `pill ${st.pill}`;
        pillEl.textContent = st.label;
      }

      document.querySelectorAll('#track-stage-row .stage-btn').forEach(btn => {
        const s = Number(btn.dataset.stage);
        btn.disabled = false;
        btn.classList.toggle('active', s === p.stage);
        btn.classList.toggle('done', s < p.stage);
      });

      const syncBtn = document.getElementById('btn-sync-api');
      const cekBtn = document.getElementById('btn-cek-resi');
      const arrBtn = document.getElementById('btn-mark-arrived');
      if (syncBtn && !syncBtn.dataset.loading) syncBtn.disabled = false;
      if (cekBtn) cekBtn.disabled = false;
      if (arrBtn) arrBtn.disabled = p.stage >= 4;

      if (shareBtn) {
        shareBtn.style.display = p.shareUrl ? 'inline-flex' : 'none';
      }

      if (histBox && histList) {
        if (Array.isArray(p.history) && p.history.length > 0) {
          histBox.style.display = 'block';
          histList.innerHTML = p.history.map(h => `
            <div class="th-row">
              <span class="th-dot"></span>
              <div>
                <div class="th-desc">${escapeHtml(h.desc || '-')}</div>
                <div class="th-date mono">${escapeHtml(h.date || '')}${h.location ? ' · ' + escapeHtml(h.location) : ''}</div>
              </div>
            </div>
          `).join('');
        } else {
          histBox.style.display = 'none';
        }
      }
    } else {
      if (nameEl) nameEl.textContent = 'Belum ada kiriman dilacak';
      if (metaEl) metaEl.textContent = 'Tambahkan paket olshop atau pesanan makanan di form kanan.';
      if (pillEl) {
        pillEl.className = 'pill pill-info';
        pillEl.textContent = 'Kosong';
      }
      document.querySelectorAll('#track-stage-row .stage-btn').forEach(btn => {
        btn.disabled = true;
        btn.classList.remove('active', 'done');
      });
      const syncBtn = document.getElementById('btn-sync-api');
      const cekBtn = document.getElementById('btn-cek-resi');
      const arrBtn = document.getElementById('btn-mark-arrived');
      if (syncBtn) syncBtn.disabled = true;
      if (cekBtn) cekBtn.disabled = true;
      if (arrBtn) arrBtn.disabled = true;
      if (shareBtn) shareBtn.style.display = 'none';
      if (histBox) histBox.style.display = 'none';
    }

    const listEl = document.getElementById('tracked-parcel-list');
    if (listEl) {
      if (parcels.length === 0) {
        listEl.innerHTML = `<div class="track-item" style="cursor:default;"><div class="track-item-sub">Belum ada kiriman aktif. Isi form di bawah untuk mulai melacak paket atau makanan di peta.</div></div>`;
      } else {
        listEl.innerHTML = parcels.map(item => {
          const st = STAGE_META[item.stage] || STAGE_META[1];
          const typeLabel = item.type === 'makanan' ? 'Makanan' : 'Olshop';
          const typePill = item.type === 'makanan' ? 'pill-warn' : 'pill-info';
          return `
            <div class="track-item ${item.id === (p && p.id) ? 'selected' : ''}" data-track-id="${escapeHtml(item.id)}">
              <div class="track-item-top">
                <span class="track-item-name">${escapeHtml(item.name)}</span>
                <span class="pill ${st.pill}">${st.label}</span>
              </div>
              <div class="track-item-sub mono">${escapeHtml((COURIER_LABELS[item.courier] || item.courier).split(' ')[0])} · ${escapeHtml(item.awb)} · ${escapeHtml(item.originLabel || 'Indonesia')}</div>
              <div class="track-item-foot">
                <span class="pill ${typePill}">${typeLabel}</span>
                <button type="button" class="track-del-btn" data-del-id="${escapeHtml(item.id)}">Hapus</button>
              </div>
            </div>
          `;
        }).join('');

        listEl.querySelectorAll('.track-item').forEach(card => {
          card.addEventListener('click', (e) => {
            if (e.target.closest('.track-del-btn')) return;
            selectedId = card.dataset.trackId;
            renderUI();
            renderMapForParcel(getSelected());
          });
        });

        listEl.querySelectorAll('.track-del-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const id = btn.dataset.delId;
            parcels = parcels.filter(x => x.id !== id);
            if (selectedId === id) selectedId = parcels[0] ? parcels[0].id : null;
            saveParcels(null, id);
            renderUI();
            renderMapForParcel(getSelected());
          });
        });
      }
    }

    // Also render compact illustrated cards in Beranda right scenic panel
    const scenicList = document.getElementById('scenic-trip-list');
    if (scenicList) {
      if (parcels.length === 0) {
        scenicList.innerHTML = `<div class="scenic-trip-card" style="cursor:default;"><div class="scenic-trip-meta" style="margin:0;">Belum ada kiriman aktif. Klik <strong>Lihat Peta</strong> untuk menambah paket atau makanan.</div></div>`;
      } else {
        scenicList.innerHTML = parcels.slice(0, 3).map(item => {
          const st = STAGE_META[item.stage] || STAGE_META[1];
          const thumb = item.type === 'makanan' ? 'assets/vec-food.svg' : 'assets/vec-parcel.svg';
          return `
            <button type="button" class="scenic-trip-card" data-scenic-id="${escapeHtml(item.id)}">
              <img src="${thumb}" alt="" class="scenic-trip-thumb" />
              <div style="min-width:0; flex:1;">
                <div class="scenic-trip-title">${escapeHtml(item.name)}</div>
                <div class="scenic-trip-meta">${st.label} · ${escapeHtml(item.originLabel || 'Indonesia')}</div>
              </div>
            </button>
          `;
        }).join('');

        scenicList.querySelectorAll('.scenic-trip-card').forEach(btn => {
          btn.addEventListener('click', () => {
            selectedId = btn.dataset.scenicId;
            if (typeof switchView === 'function') switchView('packages');
            renderUI();
            renderMapForParcel(getSelected());
          });
        });
      }
    }
  }

  const DEMO_AWBS = new Set(['SPXID0492184421', 'JP9928172635', 'GF-882910']);

  async function triggerIncomingParcelAutomation(parcel) {
    if (!parcel || parcel._incomingNotified) return;
    parcel._incomingNotified = true;

    const note = `CCTV Live aktif otomatis: ${parcel.name} (${parcel.awb}) sedang diantar kurir`;
    if (typeof state !== 'undefined') state.liveCamOn = true;

    let cmdSent = false;
    try {
      if (typeof window.__ppSendEspCommand === 'function') {
        cmdSent = await window.__ppSendEspCommand('L', note, true);
      }
      if (!cmdSent) {
        const r = await fetch('/api/esp?action=command', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cmd: 'L', note })
        });
        const j = await r.json().catch(() => ({}));
        cmdSent = Boolean(r.ok && j.ok);
      }
    } catch (_) {}

    if (typeof playBuzzerSound === 'function') {
      playBuzzerSound(1320, 110, 2, 0.35);
    }
    if (typeof addNotif === 'function') {
      addNotif(
        'Paket Mau Datang!',
        `${parcel.name} (${parcel.awb}) sedang diantar kurir. CCTV Live kotak otomatis dinyalakan.`,
        'pill-parcel',
        'Segera Tiba'
      );
    }
    if (typeof addLog === 'function') {
      addLog(
        'Paket Mau Datang · CCTV Live ON',
        `${parcel.name} sedang diantar kurir. Kamera kotak otomatis memantau live.`,
        'Live ON',
        'detect',
        'pill-info'
      );
    }
    if (typeof showToast === 'function') {
      showToast(`Paket "${parcel.name}" mau datang! Notifikasi terkirim & CCTV Live otomatis ON.`, 'success');
    }
    if (typeof render === 'function') render();
  }

  function mapStatusTextToStage(text) {
    const t = String(text || '').toLowerCase();
    if (t.includes('delivered') || t.includes('terkirim') || t.includes('diterima') || t.includes('selesai')) return 4;
    if (t.includes('kurir') || t.includes('delivery') || t.includes('antar') || t.includes('sukolilo') || t.includes('with delivery')) return 3;
    if (t.includes('sortir') || t.includes('hub') || t.includes('surabaya') || t.includes('transit') || t.includes('gudang') || t.includes('dc')) return 2;
    return 1;
  }

  async function syncWithApi(targetParcel = null, silent = false) {
    const p = targetParcel || getSelected();
    if (!p) return;
    const noteEl = document.getElementById('track-api-note');
    const syncBtn = document.getElementById('btn-sync-api');

    if (['gofood', 'grabfood', 'shopeefood'].includes(p.courier)) {
      if (!silent) {
        if (p.shareUrl) {
          window.open(p.shareUrl, '_blank', 'noopener');
        } else if (typeof showToast === 'function') {
          showToast('Untuk ojol, tempel link Share Lacak dari GoFood/GrabFood saat menambah pesanan, atau klik tahap di atas.', 'info');
        }
      }
      return;
    }

    if (!silent && syncBtn) {
      syncBtn.dataset.loading = '1';
      syncBtn.disabled = true;
      syncBtn.textContent = 'Memperbarui...';
    }

    try {
      const r = await fetch(getTrackEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ courier: p.courier, awb: p.awb })
      });
      const j = await r.json();

      if (!r.ok || !j.ok) {
        if (!silent) {
          if (noteEl) noteEl.textContent = (j && j.error) || 'Status resi belum ditemukan. Coba cek lewat tombol Buka Web Kurir.';
          if (typeof showToast === 'function') showToast((j && j.error) || 'Resi belum ditemukan. Coba tombol Buka Web Kurir.', 'info');
        }
        return;
      }

      const fullText = `${j.status || ''} ${j.last_desc || ''} ${j.last_location || ''}`;
      const nextStage = mapStatusTextToStage(fullText);
      p.stage = nextStage;
      p.note = j.last_desc || j.status || p.note;
      p.history = Array.isArray(j.history) ? j.history : [];

      // Geocode real origin and latest hub/city from courier history on OpenStreetMap!
      if (j.origin) {
        const oc = await geocodePlaceFree(j.origin);
        p.originLabel = j.origin;
        p.originLat = oc.lat;
        p.originLng = oc.lng;
      }
      const locCandidate = j.last_location || j.last_desc || '';
      const knownCity = findKnownCityCoord(locCandidate);
      if (knownCity) {
        p.liveLat = knownCity.lat;
        p.liveLng = knownCity.lng;
        p.livePlace = knownCity.label;
      } else if (j.last_location) {
        const lc = await geocodePlaceFree(j.last_location);
        p.liveLat = lc.lat;
        p.liveLng = lc.lng;
        p.livePlace = j.last_location;
      }

      saveParcels(p);
      renderUI();
      if (getSelected() && getSelected().id === p.id) renderMapForParcel(p);

      if (nextStage === 3) {
        await triggerIncomingParcelAutomation(p);
        if (!silent && noteEl) noteEl.textContent = `Paket sedang diantar kurir! Notifikasi terkirim & CCTV Live otomatis dinyalakan.`;
      } else if (!silent) {
        if (noteEl) noteEl.textContent = `Resi asli diperbarui (${j.status || 'OK'}): ${j.last_desc || 'Posisi terbaru tampil di peta.'}`;
        if (typeof showToast === 'function') showToast('Posisi resi asli berhasil diperbarui di peta!', 'success');
      }
    } catch (_) {
      if (!silent) {
        if (noteEl) noteEl.textContent = 'Belum bisa terhubung ke endpoint lacak. Klik Cek Resi Resmi (Gratis) untuk langsung melihat status.';
        if (typeof showToast === 'function') showToast('Gagal menghubungi layanan lacak. Coba tombol Cek Resi Resmi.', 'error');
      }
    } finally {
      if (!silent && syncBtn) {
        delete syncBtn.dataset.loading;
        syncBtn.disabled = !getSelected();
        syncBtn.textContent = 'Perbarui Status';
      }
    }
  }

  function bindEvents() {
    const awbInput = document.getElementById('tf-awb');
    const courierSelect = document.getElementById('tf-courier');
    const typeSelect = document.getElementById('tf-type');
    const originInput = document.getElementById('tf-origin');

    if (awbInput && courierSelect) {
      awbInput.addEventListener('input', () => {
        const detected = autoDetectCourierFromAwb(awbInput.value);
        if (detected) courierSelect.value = detected;
      });
    }

    if (typeSelect && courierSelect && originInput) {
      typeSelect.addEventListener('change', () => {
        if (typeSelect.value === 'makanan') {
          if (!['gofood', 'grabfood', 'shopeefood'].includes(courierSelect.value)) courierSelect.value = 'gofood';
          if (originInput.value === 'Jakarta') originInput.value = 'Surabaya Pusat, Gubeng';
        } else {
          if (['gofood', 'grabfood', 'shopeefood'].includes(courierSelect.value)) courierSelect.value = 'spx';
          if (originInput.value.toLowerCase().includes('surabaya')) originInput.value = 'Jakarta';
        }
      });
    }

    document.querySelectorAll('#track-stage-row .stage-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const p = getSelected();
        if (!p) return;
        const nextStage = Number(btn.dataset.stage);
        p.stage = nextStage;
        if (nextStage < 3) p._incomingNotified = false;
        saveParcels(p);
        renderUI();
        renderMapForParcel(p);
        if (nextStage === 3) {
          triggerIncomingParcelAutomation(p);
        }
      });
    });

    const btnCek = document.getElementById('btn-cek-resi');
    if (btnCek) {
      btnCek.addEventListener('click', () => {
        const p = getSelected();
        if (!p) return;
        const url = `https://cekresi.com/?noresi=${encodeURIComponent(p.awb)}`;
        window.open(url, '_blank', 'noopener');
      });
    }

    const btnShare = document.getElementById('btn-open-share');
    if (btnShare) {
      btnShare.addEventListener('click', () => {
        const p = getSelected();
        if (p && p.shareUrl) window.open(p.shareUrl, '_blank', 'noopener');
      });
    }

    const btnApi = document.getElementById('btn-sync-api');
    if (btnApi) btnApi.addEventListener('click', () => syncWithApi());

    const btnSaveKey = document.getElementById('btn-save-bb-key');
    if (btnSaveKey) {
      btnSaveKey.addEventListener('click', () => {
        const val = (document.getElementById('bb-key-input').value || '').trim();
        saveBbKey(val);
        syncBbKeyUI();
        if (typeof showToast === 'function') {
          showToast(val ? 'API Key gratis BinderByte tersimpan di browser Anda.' : 'API Key dihapus.', 'success');
        }
      });
    }

    const btnArrived = document.getElementById('btn-mark-arrived');
    if (btnArrived) {
      btnArrived.addEventListener('click', () => {
        const p = getSelected();
        if (!p) return;
        p.stage = 4;
        p.note = 'Sudah tiba dan dijaga Kotak PaketProof';
        saveParcels(p);
        renderUI();
        renderMapForParcel(p);
        if (typeof showToast === 'function') showToast(`${p.name} ditandai sudah tiba di Kotak PaketProof.`, 'success');
      });
    }

    const form = document.getElementById('track-add-form');
    const nameIn = document.getElementById('tf-name');
    const submitBtn = document.getElementById('track-add-submit');
    function syncTrackFormBtn() {
      if (!submitBtn) return;
      const ok = Boolean((nameIn && nameIn.value.trim().length >= 2) && (awbInput && awbInput.value.trim().length >= 3));
      submitBtn.disabled = !ok;
    }
    if (nameIn) nameIn.addEventListener('input', syncTrackFormBtn);
    if (awbInput) awbInput.addEventListener('input', syncTrackFormBtn);
    syncTrackFormBtn();

    if (form) {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = (document.getElementById('tf-name').value || '').trim();
        const type = document.getElementById('tf-type').value;
        const courier = document.getElementById('tf-courier').value;
        const awb = (document.getElementById('tf-awb').value || '').trim();
        const originText = (document.getElementById('tf-origin').value || 'Jakarta').trim();
        const shareUrl = (document.getElementById('tf-share-url').value || '').trim();
        if (!name || !awb) return;

        const coord = await geocodePlaceFree(originText);
        const newItem = {
          id: `pkg-${Date.now()}`,
          name,
          type,
          courier,
          awb,
          originLabel: originText,
          originLat: coord.lat,
          originLng: coord.lng,
          liveLat: null,
          liveLng: null,
          livePlace: '',
          shareUrl,
          stage: type === 'makanan' ? 3 : 2,
          note: type === 'makanan' ? `Diambil dari ${originText}` : `Dikirim dari ${originText}`,
          history: []
        };
        parcels.unshift(newItem);
        selectedId = newItem.id;
        saveParcels(newItem);
        form.reset();
        document.getElementById('tf-origin').value = 'Jakarta';
        syncTrackFormBtn();
        renderUI();
        renderMapForParcel(newItem);
        if (typeof showToast === 'function') showToast(`"${name}" ditambahkan ke daftar.`, 'success');

        // Automatically fetch live tracking from server-configured BinderByte for courier parcels,
        // or trigger incoming parcel alert + CCTV Live ON immediately for food/ojol (stage 3).
        if (!['gofood', 'grabfood', 'shopeefood'].includes(courier)) {
          syncWithApi(newItem, false);
        } else if (newItem.stage === 3) {
          triggerIncomingParcelAutomation(newItem);
        }
      });
    }
  }

  window.ppTrackerSearch = function (query) {
    const q = String(query || '').trim().toLowerCase();
    if (typeof switchView === 'function') switchView('packages');
    if (q) {
      const hit = parcels.find(item =>
        `${item.name} ${item.awb} ${item.courier} ${item.originLabel} ${item.type}`.toLowerCase().includes(q)
      );
      if (hit) {
        selectedId = hit.id;
        renderUI();
        renderMapForParcel(hit);
        if (typeof showToast === 'function') showToast(`Menampilkan "${hit.name}" di peta.`, 'success');
      } else if (typeof showToast === 'function') {
        showToast(`"${query}" belum ada di daftar. Anda bisa langsung menambahkannya di form kanan.`, 'info');
        const nameIn = document.getElementById('tf-name');
        if (nameIn) nameIn.value = query;
      }
    }
  };

  window.ppTrackerRefresh = function () {
    renderUI();
    if (ensureMap()) {
      map.invalidateSize();
      renderMapForParcel(getSelected());
      setTimeout(() => {
        if (map) {
          map.invalidateSize();
          renderMapForParcel(getSelected());
        }
      }, 150);
    }
  };

  async function pollActiveParcelsForIncoming() {
    if (document.hidden) return;
    const shell = document.getElementById('app-shell');
    if (shell && shell.style.display === 'none') return;
    const candidates = parcels.filter(item =>
      item &&
      item.stage < 3 &&
      !item._incomingNotified &&
      item.awb &&
      !DEMO_AWBS.has(String(item.awb).trim()) &&
      !['gofood', 'grabfood', 'shopeefood'].includes(item.courier)
    );
    for (const item of candidates.slice(0, 3)) {
      await syncWithApi(item, true);
    }
  }
  setInterval(pollActiveParcelsForIncoming, 90000);

  renderUI();
  bindEvents();
})();
