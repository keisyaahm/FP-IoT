// Netlify Function (100% Free Tier): Live Resi Tracking Proxy (BinderByte) + Free OpenStreetMap Nominatim Geocoding
// Serves at /api/track on https://paketproof.netlify.app/api/track

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    let action = (url.searchParams.get("action") || "track").trim().toLowerCase();
    let courier = (url.searchParams.get("courier") || "").trim().toLowerCase();
    let awb = (url.searchParams.get("awb") || "").trim();
    let userKey = (url.searchParams.get("key") || "").trim();
    let q = (url.searchParams.get("q") || "").trim();

    if (req.method === "POST") {
      try {
        const body = await req.json();
        if (body.action) action = String(body.action).trim().toLowerCase();
        if (body.courier) courier = String(body.courier).trim().toLowerCase();
        if (body.awb) awb = String(body.awb).trim();
        if (body.key) userKey = String(body.key).trim();
        if (body.q) q = String(body.q).trim();
      } catch (_) {}
    }

    // 1. Free OpenStreetMap Nominatim Geocode (city / hub / restaurant name -> lat, lng)
    if (action === "geocode") {
      if (!q) return jsonRes({ ok: false, error: "Nama kota atau tempat kosong." }, 400);
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=id&q=${encodeURIComponent(q)}`;
      const r = await fetch(nomUrl, {
        headers: {
          "User-Agent": "PaketProof-IoT-Dashboard/1.0 (https://paketproof.netlify.app)",
          "Accept-Language": "id,en",
        },
      });
      if (!r.ok) return jsonRes({ ok: false, error: `Pencarian peta gagal (HTTP ${r.status}).` }, 502);
      const arr = await r.json();
      if (!Array.isArray(arr) || arr.length === 0) {
        return jsonRes({ ok: false, error: "Lokasi tidak ditemukan di OpenStreetMap." }, 404);
      }
      return jsonRes({
        ok: true,
        lat: Number(arr[0].lat),
        lng: Number(arr[0].lon),
        display_name: arr[0].display_name || q,
      });
    }

    // 2. Live Indonesian Courier Tracking (BinderByte Free Tier)
    const serverKey = (typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get("BINDERBYTE_API_KEY") : "") || "";
    const apiKey = userKey || serverKey.trim();

    if (!apiKey) {
      return jsonRes({
        ok: false,
        needs_key: true,
        error: "Masukkan API Key gratis BinderByte 1x di pengaturan bawah peta, atau klik Cek Resi Resmi.",
      });
    }

    if (!courier || !awb) {
      return jsonRes({ ok: false, error: "Pilih kurir dan isi nomor resi dulu." }, 400);
    }

    const bbUrl = `https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(apiKey)}&courier=${encodeURIComponent(courier)}&awb=${encodeURIComponent(awb)}`;
    const resp = await fetch(bbUrl);
    const payload = await resp.json();

    if (!resp.ok || payload.status !== 200) {
      return jsonRes({
        ok: false,
        error: payload.message || "Nomor resi tidak ditemukan atau kurir belum cocok.",
      });
    }

    const data = payload.data || {};
    const summary = data.summary || {};
    const detail = data.detail || {};
    const history = Array.isArray(data.history) ? data.history : [];
    const latest = history[0] || {};

    return jsonRes({
      ok: true,
      courier: summary.courier || courier,
      awb: summary.awb || awb,
      status: summary.status || "",
      date: summary.date || "",
      origin: detail.origin || "",
      destination: detail.destination || "",
      last_desc: latest.desc || "",
      last_date: latest.date || "",
      last_location: latest.location || "",
      history: history.slice(0, 10),
    });
  } catch (err) {
    return jsonRes({ ok: false, error: `Gagal memproses pelacakan: ${err.message || err}` }, 500);
  }
};

export const config = {
  path: "/api/track",
};
