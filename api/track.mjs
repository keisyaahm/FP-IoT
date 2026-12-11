// Vercel Serverless Function: Free OpenStreetMap Geocode + BinderByte Resi Tracking (/api/track)

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  try {
    const body = req.method === "POST"
      ? (typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {}))
      : {};

    const action = String(body.action || req.query?.action || "track").trim().toLowerCase();
    const courier = String(body.courier || req.query?.courier || "").trim().toLowerCase();
    const awb = String(body.awb || req.query?.awb || "").trim();
    const userKey = String(body.key || req.query?.key || "").trim();
    const q = String(body.q || req.query?.q || "").trim();

    if (action === "geocode") {
      if (!q) return res.status(400).json({ ok: false, error: "Nama kota atau tempat kosong." });
      const nomUrl = `https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=id&q=${encodeURIComponent(q)}`;
      const r = await fetch(nomUrl, {
        headers: {
          "User-Agent": "PaketProof-IoT-Dashboard/1.0",
          "Accept-Language": "id,en",
        },
      });
      if (!r.ok) return res.status(502).json({ ok: false, error: `Pencarian peta gagal (HTTP ${r.status}).` });
      const arr = await r.json();
      if (!Array.isArray(arr) || arr.length === 0) {
        return res.status(404).json({ ok: false, error: "Lokasi tidak ditemukan di OpenStreetMap." });
      }
      return res.status(200).json({
        ok: true,
        lat: Number(arr[0].lat),
        lng: Number(arr[0].lon),
        display_name: arr[0].display_name || q,
      });
    }

    const apiKey = userKey || (process.env.BINDERBYTE_API_KEY || "").trim();
    if (!apiKey) {
      return res.status(200).json({
        ok: false,
        needs_key: true,
        error: "Masukkan API Key gratis BinderByte 1x di pengaturan bawah peta, atau klik Cek Resi Resmi.",
      });
    }
    if (!courier || !awb) {
      return res.status(400).json({ ok: false, error: "Pilih kurir dan isi nomor resi dulu." });
    }

    const bbUrl = `https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(apiKey)}&courier=${encodeURIComponent(courier)}&awb=${encodeURIComponent(awb)}`;
    const resp = await fetch(bbUrl);
    const payload = await resp.json();

    if (!resp.ok || payload.status !== 200) {
      return res.status(200).json({
        ok: false,
        error: payload.message || "Nomor resi tidak ditemukan atau kurir belum cocok.",
      });
    }

    const data = payload.data || {};
    const summary = data.summary || {};
    const detail = data.detail || {};
    const history = Array.isArray(data.history) ? data.history : [];
    const latest = history[0] || {};

    return res.status(200).json({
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
    return res.status(500).json({ ok: false, error: `Gagal memproses pelacakan: ${err.message || err}` });
  }
}
