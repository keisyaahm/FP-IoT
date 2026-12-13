// Vercel Serverless Function: Cloud Vision AI Package & Food Verification (/api/analyze)

function extractJson(text) {
  const s = String(text || "").trim();
  try { return JSON.parse(s); } catch (_) {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch (_) {}
  }
  const low = s.toLowerCase();
  const isPkg = ["kardus", "paket", "parcel", "box", "bungkus", "makanan", "kantong", "polymailer"].some((k) => low.includes(k));
  return {
    is_package: isPkg,
    confidence: 0.7,
    label: isPkg ? "paket" : "objek asing",
    reason: s.slice(0, 140) || "Analisis teks AI selesai.",
  };
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Gunakan POST dengan data foto." });
  }

  try {
    const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
    let imageDataUrl = String(body.image_base64 || "").trim();
    const memoryItems = Array.isArray(body.memory) ? body.memory.slice(-8) : [];

    if (!imageDataUrl) return res.status(400).json({ ok: false, error: "Foto belum dikirim." });
    if (!imageDataUrl.startsWith("data:image/")) {
      imageDataUrl = `data:image/jpeg;base64,${imageDataUrl}`;
    }

    const apiKey = String(body.api_key || "").trim() || (process.env.ARILO_API_KEY || "").trim();
    const baseUrl = (process.env.ARILO_BASE_URL || "https://api.arilo.id/v1").replace(/\/+$/, "");
    const primary = (process.env.ARILO_MODEL || "deepseek-v4.1-flash").trim();

    if (!apiKey) {
      return res.status(200).json({ ok: false, needs_key: true, error: "API Key Cloud AI belum diatur di Vercel / Alat & Koneksi." });
    }

    let lessonsBlock = "";
    if (memoryItems.length > 0) {
      const lines = memoryItems.map((it) => `- '${it.label || "Objek"}' -> ${it.is_package ? "PAKET SAH" : "BUKAN PAKET"} (${it.note || ""})`);
      lessonsBlock = `\n\nRiwayat koreksi pemilik:\n${lines.join("\n")}`;
    }

    const prompt =
      "Pemeriksa foto kamera kotak paket rumah. Nilai JUJUR dan OBJEKTIF.\n" +
      "- is_package = true HANYA jika terlihat jelas wujud paket/kiriman (kardus, polymailer, bubble wrap, amplop, kantong/kotak makanan).\n" +
      "- is_package = false jika terlihat area gelap/hitam polos, lantai/meja kosong, pantulan cahaya, dinding, tangan/orang, botol, HP, atau bukan paket." +
      lessonsBlock +
      '\nBalas HANYA JSON 1 baris valid dengan key is_package (bool), confidence (0..1), label (2-3 kata), reason (maks 10 kata bahasa Indonesia).';

    const t0 = Date.now();
    const models = Array.from(new Set([primary, "deepseek-v4.1-flash", "deepseek-flash"])).slice(0, 2);
    const controllers = models.map(() => new AbortController());
    const hardTimeout = setTimeout(() => {
      for (const c of controllers) {
        try { c.abort(); } catch (_) {}
      }
    }, 6000);

    const callOne = async (model, idx) => {
      const resp = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal: controllers[idx].signal,
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          messages: [{
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: imageDataUrl } },
            ],
          }],
          max_tokens: 180,
          temperature: 0.0,
          thinking: { type: "disabled" },
        }),
      });
      if (!resp.ok) throw new Error(`${model}: HTTP ${resp.status}`);
      const payload = await resp.json();
      const content = payload?.choices?.[0]?.message?.content || "";
      if (!String(content).trim()) throw new Error(`${model}: empty`);
      const parsed = extractJson(content);
      return {
        ok: true,
        is_package: Boolean(parsed.is_package),
        confidence: Number(parsed.confidence ?? 0.85),
        label: String(parsed.label || "Objek"),
        reason: String(parsed.reason || "Analisis selesai."),
        model,
        latency_ms: Date.now() - t0,
      };
    };

    try {
      const ai = await Promise.any(models.map((m, idx) => callOne(m, idx)));
      clearTimeout(hardTimeout);
      for (const c of controllers) {
        try { c.abort(); } catch (_) {}
      }
      return res.status(200).json({ ok: true, ai });
    } catch (aggErr) {
      clearTimeout(hardTimeout);
      const errs = aggErr?.errors || [aggErr];
      const lastErr = errs.map((e) => String(e?.message || e)).join(" | ");
      return res.status(502).json({ ok: false, error: `Cloud AI gagal dihubungi (${lastErr}).` });
    }
  } catch (err) {
    return res.status(500).json({ ok: false, error: `Gagal memproses foto: ${err.message || err}` });
  }
}
