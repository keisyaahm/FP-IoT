// Netlify Function: Real Cloud Vision AI Analysis (/api/analyze)
// Runs on Netlify serverless (0% load on ESP32, API key kept strictly server-side via Netlify env vars).

const HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
};

function jsonRes(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: HEADERS });
}

function extractJson(text) {
  const s = String(text || "").trim();
  try { return JSON.parse(s); } catch (_) {}
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try { return JSON.parse(m[0]); } catch (_) {}
  }
  const low = s.toLowerCase();
  const isPkg = ["kardus", "paket", "parcel", "box", "bungkus", "makanan", "kantong", "polymailer"].some(k => low.includes(k));
  return {
    is_package: isPkg,
    confidence: 0.7,
    label: isPkg ? "paket" : "objek asing",
    reason: s.slice(0, 140) || "Analisis teks AI selesai.",
  };
}

export default async (req) => {
  if (req.method !== "POST") {
    return jsonRes({ ok: false, error: "Gunakan POST dengan data foto." }, 405);
  }

  try {
    const body = await req.json();
    let imageDataUrl = String(body.image_base64 || "").trim();
    const memoryItems = Array.isArray(body.memory) ? body.memory.slice(-8) : [];

    if (!imageDataUrl) {
      return jsonRes({ ok: false, error: "Foto belum dikirim." }, 400);
    }
    if (!imageDataUrl.startsWith("data:image/")) {
      imageDataUrl = `data:image/jpeg;base64,${imageDataUrl}`;
    }

    const envKey = (typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get("ARILO_API_KEY") : "") || "";
    const apiKey = String(body.api_key || "").trim() || envKey.trim();
    const baseUrl = ((typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get("ARILO_BASE_URL") : "") || "https://api.arilo.id/v1").replace(/\/+$/, "");
    const primary = ((typeof Netlify !== "undefined" && Netlify.env ? Netlify.env.get("ARILO_MODEL") : "") || "deepseek-v4.1-flash").trim();

    if (!apiKey) {
      return jsonRes({ ok: false, needs_key: true, error: "API Key Cloud AI belum diatur di Netlify / Alat & Koneksi." }, 200);
    }

    let lessonsBlock = "";
    if (memoryItems.length > 0) {
      const lines = memoryItems.map(it => `- '${it.label || "Objek"}' -> ${it.is_package ? "PAKET SAH" : "BUKAN PAKET"} (${it.note || ""})`);
      lessonsBlock = `\n\nRiwayat koreksi pemilik:\n${lines.join("\n")}`;
    }

    const prompt =
      "Kamu adalah sistem AI keamanan kotak paket IoT (PaketProof) yang menganalisis foto kamera kotak " +
      "(termasuk kamera OV7670 resolusi rendah 160x120 yang mungkin buram, overexposed, atau sedikit bergeser). " +
      "Nilai dari bentuk umum, siluet kotak/kantong, kemasan, lakban, atau label resi (jangan mengharapkan teks tajam). " +
      "Tentukan apakah ada PAKET pengiriman (kardus cokelat/putih, polymailer/plastik kurir, bubble wrap, amplop paket, kotak berlabel, ATAU " +
      "pesanan makanan/minuman ojol seperti paper bag resto, kantong kresek berisi kotak makan/mika, kotak nasi/pizza, atau kantong minuman GoFood/GrabFood/ShopeeFood) " +
      "atau BUKAN PAKET (area kosong, hanya tangan tanpa paket, botol minum pribadi, sandal/sepatu, kertas acak, kain, atau objek asing)." +
      lessonsBlock +
      '\n\nBalas HANYA JSON valid tanpa markdown dengan format persis: ' +
      '{"is_package": true/false, "confidence": 0.0-1.0, "label": "nama singkat objek", "reason": "alasan singkat bahasa Indonesia"}';

    const t0 = Date.now();
    const models = Array.from(new Set([primary, "deepseek-v4.1-flash", "glm-5.3-flash"]));
    let lastErr = "";

    for (const model of models) {
      try {
        const resp = await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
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
            max_tokens: 350,
            temperature: 0.1,
          }),
        });

        if (resp.ok) {
          const payload = await resp.json();
          const content = payload?.choices?.[0]?.message?.content || "";
          const parsed = extractJson(content);
          return jsonRes({
            ok: true,
            ai: {
              ok: true,
              is_package: Boolean(parsed.is_package),
              confidence: Number(parsed.confidence ?? 0.85),
              label: String(parsed.label || "Objek"),
              reason: String(parsed.reason || "Analisis selesai."),
              model,
              latency_ms: Date.now() - t0,
            },
          });
        }
        lastErr = `${model}: HTTP ${resp.status}`;
      } catch (e) {
        lastErr = `${model}: ${e.message || e}`;
      }
    }

    return jsonRes({ ok: false, error: `Cloud AI gagal dihubungi (${lastErr}).` }, 502);
  } catch (err) {
    return jsonRes({ ok: false, error: `Gagal memproses foto: ${err.message || err}` }, 500);
  }
};

export const config = {
  path: "/api/analyze",
};
