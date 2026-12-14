// Vercel Serverless Function: Direct ESP32 -> Vercel + Neon Postgres Endpoint (/api/esp)
// Handles raw OV7670 RGB565 BMP repair (2-state Viterbi + 3x3 median + rotate + 2x upscale + PNG),
// Arilo VLM verification, Neon telemetry/photo/log storage, and browser command queue polling.

import { neon } from "@neondatabase/serverless";
import zlib from "node:zlib";

const DEVICE_USERNAME = "__device__";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcInput = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function nowWibTime() {
  const d = new Date(Date.now() + 7 * 3600 * 1000);
  return d.toISOString().slice(11, 19);
}

function getConnUrl() {
  return (process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || "").trim();
}

export function setCorsHeaders(res) {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
}

export async function readRawBody(req) {
  if (Buffer.isBuffer(req?.body)) return req.body;
  if (req?.body instanceof Uint8Array) return Buffer.from(req.body);
  if (typeof req?.body === "string") return Buffer.from(req.body, "binary");
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

async function readJsonBody(req) {
  if (typeof req?.body === "string") {
    const trimmed = req.body.trim();
    return trimmed ? JSON.parse(trimmed) : {};
  }
  if (
    req?.body &&
    typeof req.body === "object" &&
    !Buffer.isBuffer(req.body) &&
    !(req.body instanceof Uint8Array)
  ) {
    return req.body;
  }
  const raw = await readRawBody(req);
  const text = raw.toString("utf8").trim();
  return text ? JSON.parse(text) : {};
}

// ================= OV7670 IMAGE PIPELINE (VITERBI + MEDIAN + ROTATE + UPSCALE + PNG) =================

function beStreamToRgb(stream, w, h) {
  const total = w * h;
  const out = new Uint8Array(total * 3);
  for (let i = 0; i < total; i++) {
    const p = (stream[i * 2] << 8) | stream[i * 2 + 1];
    out[i * 3] = (((p >> 11) & 0x1f) * 255) / 31 | 0;
    out[i * 3 + 1] = (((p >> 5) & 0x3f) * 255) / 63 | 0;
    out[i * 3 + 2] = ((p & 0x1f) * 255) / 31 | 0;
  }
  return out;
}

export function decodeBmpWithPhaseFix(buf) {
  if (!buf || buf.length < 66 || buf[0] !== 0x42 || buf[1] !== 0x4d) {
    throw new Error("Header BMP tidak valid.");
  }

  const offset = buf.readUInt32LE(10);
  const dibSize = buf.readUInt32LE(14);
  const w = buf.readInt32LE(18);
  const hSigned = buf.readInt32LE(22);
  const bits = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);
  const rMask = buf.readUInt32LE(54);
  const gMask = buf.readUInt32LE(58);
  const bMask = buf.readUInt32LE(62);
  const h = Math.abs(hSigned);
  const expectedBytes = w * h * 2;

  if (
    dibSize < 40 ||
    bits !== 16 ||
    compression !== 3 ||
    rMask !== 0xf800 ||
    gMask !== 0x07e0 ||
    bMask !== 0x001f ||
    w <= 0 ||
    h <= 0 ||
    buf.length < offset + expectedBytes
  ) {
    throw new Error("Format BMP bukan RGB565 BI_BITFIELDS yang diharapkan.");
  }

  const pixels = w * h;
  const chrono0 = new Uint8Array(expectedBytes);
  for (let p = 0; p < pixels; p++) {
    // Undo I2SCamera per-pair byte swap to recover chronological OV7670 byte order
    chrono0[p * 2] = buf[offset + p * 2 + 1];
    chrono0[p * 2 + 1] = buf[offset + p * 2];
  }

  const chrono1 = new Uint8Array(expectedBytes);
  chrono1.set(chrono0.subarray(1), 0);
  chrono1[expectedBytes - 1] = chrono0[expectedBytes - 1];

  const rgb0 = beStreamToRgb(chrono0, w, h);
  const rgb1 = beStreamToRgb(chrono1, w, h);

  const blk = w % 4 === 0 ? 4 : 1;
  const nBlocks = (pixels / blk) | 0;
  const c0Blk = new Float64Array(nBlocks);
  const c1Blk = new Float64Array(nBlocks);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const idx = y * w + x;
      const bIdx = (idx / blk) | 0;
      if (x > 0) {
        const pCur = idx * 3;
        const pPrev = (idx - 1) * 3;
        c0Blk[bIdx] +=
          (Math.abs(rgb0[pCur] - rgb0[pPrev]) +
            Math.abs(rgb0[pCur + 1] - rgb0[pPrev + 1]) +
            Math.abs(rgb0[pCur + 2] - rgb0[pPrev + 2])) /
          3.0;
        c1Blk[bIdx] +=
          (Math.abs(rgb1[pCur] - rgb1[pPrev]) +
            Math.abs(rgb1[pCur + 1] - rgb1[pPrev + 1]) +
            Math.abs(rgb1[pCur + 2] - rgb1[pPrev + 2])) /
          3.0;
      }
    }
  }

  const switchCost = 180.0;
  let dp0 = 0.0;
  let dp1 = switchCost;
  const back0 = new Uint8Array(nBlocks);
  const back1 = new Uint8Array(nBlocks);

  for (let i = 0; i < nBlocks; i++) {
    const s00 = dp0;
    const s10 = dp1 + switchCost;
    let ndp0;
    if (s00 <= s10) {
      ndp0 = s00 + c0Blk[i];
      back0[i] = 0;
    } else {
      ndp0 = s10 + c0Blk[i];
      back0[i] = 1;
    }

    const s11 = dp1;
    const s01 = dp0 + switchCost;
    let ndp1;
    if (s11 <= s01) {
      ndp1 = s11 + c1Blk[i];
      back1[i] = 1;
    } else {
      ndp1 = s01 + c1Blk[i];
      back1[i] = 0;
    }

    dp0 = ndp0;
    dp1 = ndp1;
  }

  const phase = new Uint8Array(nBlocks);
  let st = dp0 <= dp1 ? 0 : 1;
  for (let i = nBlocks - 1; i >= 0; i--) {
    phase[i] = st;
    st = st === 0 ? back0[i] : back1[i];
  }

  const fixed = new Uint8Array(pixels * 3);
  let phase1Blocks = 0;
  for (let b = 0; b < nBlocks; b++) {
    const ph = phase[b];
    if (ph === 1) phase1Blocks++;
    const src = ph === 1 ? rgb1 : rgb0;
    const startByte = b * blk * 3;
    fixed.set(src.subarray(startByte, startByte + blk * 3), startByte);
  }

  if (hSigned > 0) {
    const rowBytes = w * 3;
    const tmpRow = new Uint8Array(rowBytes);
    for (let y = 0; y < (h >> 1); y++) {
      const top = y * rowBytes;
      const bot = (h - 1 - y) * rowBytes;
      tmpRow.set(fixed.subarray(top, top + rowBytes));
      fixed.set(fixed.subarray(bot, bot + rowBytes), top);
      fixed.set(tmpRow, bot);
    }
  }

  const repairedPct = Math.round((phase1Blocks / Math.max(1, nBlocks)) * 1000) / 10;
  return { rgb: fixed, width: w, height: h, repairedPct };
}

export function median3x3Rgb(rgb, w, h) {
  const out = new Uint8Array(w * h * 3);
  const win = new Uint8Array(9);

  for (let y = 0; y < h; y++) {
    const y0 = y > 0 ? y - 1 : 0;
    const y2 = y + 1 < h ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const x0 = x > 0 ? x - 1 : 0;
      const x2 = x + 1 < w ? x + 1 : w - 1;
      const dst = (y * w + x) * 3;

      for (let c = 0; c < 3; c++) {
        win[0] = rgb[(y0 * w + x0) * 3 + c];
        win[1] = rgb[(y0 * w + x) * 3 + c];
        win[2] = rgb[(y0 * w + x2) * 3 + c];
        win[3] = rgb[(y * w + x0) * 3 + c];
        win[4] = rgb[dst + c];
        win[5] = rgb[(y * w + x2) * 3 + c];
        win[6] = rgb[(y2 * w + x0) * 3 + c];
        win[7] = rgb[(y2 * w + x) * 3 + c];
        win[8] = rgb[(y2 * w + x2) * 3 + c];

        for (let i = 1; i < 9; i++) {
          const k = win[i];
          let j = i - 1;
          while (j >= 0 && win[j] > k) {
            win[j + 1] = win[j];
            j--;
          }
          win[j + 1] = k;
        }
        out[dst + c] = win[4];
      }
    }
  }
  return out;
}

export function balanceOv7670Tone(rgb, w, h) {
  const n = w * h;
  if (!n) return rgb;
  const hist = new Uint32Array(256);
  let sumLuma = 0;
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const y = (rgb[p] * 77 + rgb[p + 1] * 150 + rgb[p + 2] * 29) >> 8;
    hist[y]++;
    sumLuma += y;
  }
  const meanLuma = sumLuma / n;

  // Find 5th and 95th percentile luminance to detect dark/far or clipped/close frames
  let acc = 0;
  let p05 = 0;
  let p95 = 255;
  const t05 = n * 0.05;
  const t95 = n * 0.95;
  for (let v = 0; v < 256; v++) {
    acc += hist[v];
    if (p05 === 0 && acc >= t05) p05 = v;
    if (acc >= t95) {
      p95 = v;
      break;
    }
  }

  // Adaptive gamma: lift dark distant frames, pull down blown close-up frames
  let gamma = 1.0;
  if (meanLuma < 92) {
    gamma = Math.max(0.56, 0.56 + (meanLuma / 92) * 0.44);
  } else if (meanLuma > 158 || p95 > 236) {
    gamma = Math.min(1.42, 1.0 + Math.max((meanLuma - 150) / 170, (p95 - 228) / 90));
  }

  // Soft saturation restraint so close bright boxes do not show neon color fringing
  const satScale = (meanLuma > 150 || p95 > 232) ? 0.78 : 0.90;
  const lowCut = Math.min(28, Math.max(0, p05 - 6));
  const hiCut = Math.max(210, Math.min(255, p95 + 8));
  const span = Math.max(60, hiCut - lowCut);

  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let x = (v - lowCut) / span;
    if (x < 0) x = 0;
    if (x > 1) x = 1;
    // Apply adaptive gamma + soft highlight shoulder rolloff
    x = Math.pow(x, gamma);
    if (x > 0.82) {
      x = 0.82 + (x - 0.82) * 0.68;
    }
    lut[v] = Math.max(0, Math.min(255, Math.round(x * 255)));
  }

  const out = new Uint8Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = i * 3;
    const r = lut[rgb[p]];
    const g = lut[rgb[p + 1]];
    const b = lut[rgb[p + 2]];
    const y = 0.299 * r + 0.587 * g + 0.114 * b;
    out[p] = Math.max(0, Math.min(255, Math.round(y + (r - y) * satScale)));
    out[p + 1] = Math.max(0, Math.min(255, Math.round(y + (g - y) * satScale)));
    out[p + 2] = Math.max(0, Math.min(255, Math.round(y + (b - y) * satScale)));
  }
  return out;
}

export function computeVisualGrid(rgb, w, h) {
  const gx = 12;
  const gy = 16;
  const nCells = gx * gy;
  const sums = new Float64Array(nCells);
  const cnts = new Uint32Array(nCells);
  for (let y = 0; y < h; y++) {
    const cy = Math.min(gy - 1, Math.floor((y * gy) / h));
    for (let x = 0; x < w; x++) {
      const cx = Math.min(gx - 1, Math.floor((x * gx) / w));
      const p = (y * w + x) * 3;
      const lum = (rgb[p] * 77 + rgb[p + 1] * 150 + rgb[p + 2] * 29) >> 8;
      const idx = cy * gx + cx;
      sums[idx] += lum;
      cnts[idx]++;
    }
  }
  const vals = new Float64Array(nCells);
  let mean = 0;
  for (let i = 0; i < nCells; i++) {
    vals[i] = cnts[i] ? sums[i] / cnts[i] : 0;
    mean += vals[i];
  }
  mean /= nCells;
  const out = Buffer.alloc(nCells);
  for (let i = 0; i < nCells; i++) {
    // Store zero-mean luminance shifted by +128 so lighting shifts do not false-trigger
    out[i] = Math.max(0, Math.min(255, Math.round(vals[i] - mean + 128)));
  }
  return out.toString("base64");
}

export function compareVisualGrid(b64A, b64B) {
  if (!b64A || !b64B) return { mad: 0, changedRatio: 0 };
  const a = Buffer.from(b64A, "base64");
  const b = Buffer.from(b64B, "base64");
  if (!a.length || a.length !== b.length) return { mad: 0, changedRatio: 0 };
  let sumDiff = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    sumDiff += d;
    if (d >= 22) changed++;
  }
  return {
    mad: sumDiff / a.length,
    changedRatio: changed / a.length,
  };
}

export function rotateRgb(rgb, w, h, deg) {
  const rot = (((Number(deg) || 0) % 360) + 360) % 360;
  if (rot === 0) return { rgb, width: w, height: h };

  const out = new Uint8Array(w * h * 3);
  if (rot === 180) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const s = (y * w + x) * 3;
        const d = ((h - 1 - y) * w + (w - 1 - x)) * 3;
        out[d] = rgb[s];
        out[d + 1] = rgb[s + 1];
        out[d + 2] = rgb[s + 2];
      }
    }
    return { rgb: out, width: w, height: h };
  }

  const newW = h;
  const newH = w;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const s = (y * w + x) * 3;
      const dx = rot === 90 ? h - 1 - y : y;
      const dy = rot === 90 ? x : w - 1 - x;
      const d = (dy * newW + dx) * 3;
      out[d] = rgb[s];
      out[d + 1] = rgb[s + 1];
      out[d + 2] = rgb[s + 2];
    }
  }
  return { rgb: out, width: newW, height: newH };
}

export function downscaleHalfRgb(rgb, w, h) {
  const outW = Math.max(1, w >> 1);
  const outH = Math.max(1, h >> 1);
  const out = new Uint8Array(outW * outH * 3);
  for (let y = 0; y < outH; y++) {
    const sy0 = y * 2;
    const sy1 = Math.min(h - 1, sy0 + 1);
    for (let x = 0; x < outW; x++) {
      const sx0 = x * 2;
      const sx1 = Math.min(w - 1, sx0 + 1);
      const p00 = (sy0 * w + sx0) * 3;
      const p10 = (sy0 * w + sx1) * 3;
      const p01 = (sy1 * w + sx0) * 3;
      const p11 = (sy1 * w + sx1) * 3;
      const d = (y * outW + x) * 3;
      out[d] = (rgb[p00] + rgb[p10] + rgb[p01] + rgb[p11]) >> 2;
      out[d + 1] = (rgb[p00 + 1] + rgb[p10 + 1] + rgb[p01 + 1] + rgb[p11 + 1]) >> 2;
      out[d + 2] = (rgb[p00 + 2] + rgb[p10 + 2] + rgb[p01 + 2] + rgb[p11 + 2]) >> 2;
    }
  }
  return { rgb: out, width: outW, height: outH };
}

export function upscale2xRgb(rgb, w, h) {
  const outW = w * 2;
  const outH = h * 2;
  const out = new Uint8Array(outW * outH * 3);

  for (let y = 0; y < outH; y++) {
    const fy = Math.max(0, Math.min(h - 1, (y + 0.5) * 0.5 - 0.5));
    const y0 = fy | 0;
    const y1 = y0 + 1 < h ? y0 + 1 : y0;
    const wy = fy - y0;

    for (let x = 0; x < outW; x++) {
      const fx = Math.max(0, Math.min(w - 1, (x + 0.5) * 0.5 - 0.5));
      const x0 = fx | 0;
      const x1 = x0 + 1 < w ? x0 + 1 : x0;
      const wx = fx - x0;

      const w00 = (1 - wx) * (1 - wy);
      const w10 = wx * (1 - wy);
      const w01 = (1 - wx) * wy;
      const w11 = wx * wy;

      const p00 = (y0 * w + x0) * 3;
      const p10 = (y0 * w + x1) * 3;
      const p01 = (y1 * w + x0) * 3;
      const p11 = (y1 * w + x1) * 3;
      const d = (y * outW + x) * 3;

      out[d] = Math.round(rgb[p00] * w00 + rgb[p10] * w10 + rgb[p01] * w01 + rgb[p11] * w11);
      out[d + 1] = Math.round(rgb[p00 + 1] * w00 + rgb[p10 + 1] * w10 + rgb[p01 + 1] * w01 + rgb[p11 + 1] * w11);
      out[d + 2] = Math.round(rgb[p00 + 2] * w00 + rgb[p10 + 2] * w10 + rgb[p01 + 2] * w01 + rgb[p11 + 2] * w11);
    }
  }
  return { rgb: out, width: outW, height: outH };
}

export function encodePngRgb(rgb, w, h) {
  const rowBytes = w * 3;
  const raw = Buffer.alloc((rowBytes + 1) * h);
  for (let y = 0; y < h; y++) {
    const srcOff = y * rowBytes;
    const dstOff = y * (rowBytes + 1);
    raw[dstOff] = 0; // Filter type 0 (None)
    raw.set(rgb.subarray(srcOff, srcOff + rowBytes), dstOff + 1);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // Bit depth
  ihdr[9] = 2; // Color type: RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", compressed),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ================= NEON SCHEMA & CLOUD VLM HELPERS =================

let espSchemaReady = false;

export async function ensureEspSchema(sql) {
  if (espSchemaReady) return;
  await Promise.all([
    sql`
      CREATE TABLE IF NOT EXISTS pp_esp_state (
        device_id TEXT PRIMARY KEY,
        esp_state TEXT NOT NULL DEFAULT 'STANDBY',
        dist DOUBLE PRECISION NOT NULL DEFAULT 0,
        baseline DOUBLE PRECISION NOT NULL DEFAULT 0,
        delta DOUBLE PRECISION NOT NULL DEFAULT 0,
        trig INTEGER NOT NULL DEFAULT 5,
        echo INTEGER NOT NULL DEFAULT 17,
        sensor_ok BOOLEAN,
        cam_ok BOOLEAN,
        heap_kb INTEGER,
        rssi INTEGER,
        ip_addr TEXT NOT NULL DEFAULT '',
        rotate INTEGER NOT NULL DEFAULT 0,
        repaired_pct DOUBLE PRECISION NOT NULL DEFAULT 0,
        last_photo_id BIGINT NOT NULL DEFAULT 0,
        last_photo_trigger TEXT NOT NULL DEFAULT 'Menunggu snapshot OV7670',
        last_photo_time TEXT NOT NULL DEFAULT '',
        ai_ok BOOLEAN NOT NULL DEFAULT TRUE,
        ai_is_package BOOLEAN,
        ai_confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
        ai_label TEXT NOT NULL DEFAULT 'Menunggu foto',
        ai_reason TEXT NOT NULL DEFAULT 'Cloud Vision AI + Viterbi Repair siap.',
        ai_model TEXT NOT NULL DEFAULT 'deepseek-v4.1-flash',
        ai_latency_ms INTEGER NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS pp_esp_commands (
        id BIGSERIAL PRIMARY KEY,
        device_id TEXT NOT NULL,
        cmd TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        consumed BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS pp_activity_logs (
        id BIGSERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        time_label TEXT NOT NULL,
        title TEXT NOT NULL,
        detail TEXT NOT NULL,
        distance TEXT NOT NULL DEFAULT '-- cm',
        status TEXT NOT NULL DEFAULT 'Info',
        kind TEXT NOT NULL DEFAULT 'detect',
        pill TEXT NOT NULL DEFAULT 'pill-info',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS pp_ai_feedback (
        id BIGSERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        label TEXT NOT NULL,
        is_package BOOLEAN NOT NULL,
        note TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
    sql`
      CREATE TABLE IF NOT EXISTS pp_photos (
        id BIGSERIAL PRIMARY KEY,
        username TEXT NOT NULL,
        trigger_label TEXT NOT NULL DEFAULT '',
        ai_label TEXT NOT NULL DEFAULT '',
        is_package BOOLEAN,
        confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
        reason TEXT NOT NULL DEFAULT '',
        image TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `,
  ]);
  await Promise.all([
    sql`
      CREATE INDEX IF NOT EXISTS idx_pp_esp_cmd_pending
      ON pp_esp_commands (device_id, consumed, created_at)
    `,
    sql`
      ALTER TABLE pp_esp_state
        ADD COLUMN IF NOT EXISTS live_photo_data TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS live_photo_time TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS live_photo_seq INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cloud_lock BOOLEAN NOT NULL DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS cloud_lock_dist DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cloud_last_shift_dist DOUBLE PRECISION NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cloud_auth_until BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cloud_alarm_until BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS pending_photo_kind TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS cloud_live_on BOOLEAN NOT NULL DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS cloud_live_last_ms BIGINT NOT NULL DEFAULT 0,
        ADD COLUMN IF NOT EXISTS cam_ref_grid TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS cloud_lock_source TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS cloud_empty_dist DOUBLE PRECISION NOT NULL DEFAULT 0
    `,
  ]);
  espSchemaReady = true;
}

function fmtDist(dist, baseline, sensorOk) {
  const d = Number(dist || 0);
  const b = Number(baseline || 0);
  if (d <= 0) {
    if (sensorOk === false) return "Cek HC-SR04";
    return b <= 0 ? "Area Terbuka" : "> 400 cm";
  }
  return `${d.toFixed(1)} cm`;
}

function extractAiJson(text) {
  const cleaned = String(text || "")
    .replace(/<think>[\s\S]*?<\/think>/gi, "")
    .trim();
  const fence = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const src = fence ? fence[1].trim() : cleaned;
  const obj = src.match(/\{[\s\S]*\}/);
  let parsed = null;
  if (obj) {
    try {
      parsed = JSON.parse(obj[0]);
    } catch (_) {
      parsed = null;
    }
  }
  if (!parsed) {
    // Recover cleanly if VLM output was truncated mid-reason
    const pkgM = src.match(/"(?:is_package|package_detected)"\s*:\s*(true|false|"true"|"false")/i);
    if (!pkgM) throw new Error(`No JSON object in VLM output: ${src.slice(0, 120)}`);
    const confM = src.match(/"confidence"\s*:\s*([0-9.]+)/i);
    const lblM = src.match(/"label"\s*:\s*"([^"]*)/i);
    const rsnM = src.match(/"reason"\s*:\s*"([^"]*)/i);
    parsed = {
      is_package: pkgM[1].replace(/"/g, "").toLowerCase() === "true",
      confidence: confM ? Number(confM[1]) : 0.75,
      label: lblM ? lblM[1] : "Objek",
      reason: rsnM ? rsnM[1] : "Hasil analisis kamera selesai.",
    };
  }
  const rawPkg = parsed.is_package !== undefined ? parsed.is_package : parsed.package_detected;
  const isPkg =
    typeof rawPkg === "string"
      ? ["true", "1", "yes"].includes(rawPkg.trim().toLowerCase())
      : Boolean(rawPkg);
  const confNum = Number(parsed.confidence ?? 0.85);
  const conf = Number.isFinite(confNum) ? Math.max(0, Math.min(1, confNum)) : 0.85;
  const label = String(parsed.label || parsed.object_type || "Objek").trim() || "Objek";
  const reason = String(parsed.reason || "Analisis selesai.").trim() || "Analisis selesai.";
  return { is_package: isPkg, confidence: conf, label, reason };
}

async function runCloudVlm(dataUrl, memoryItems, sensorCtx = null) {
  const apiKey = (process.env.ARILO_API_KEY || "").trim();
  const baseUrl = (process.env.ARILO_BASE_URL || "https://api.arilo.id/v1").trim().replace(/\/+$/, "");
  const primary = (process.env.ARILO_MODEL || "deepseek-v4.1-flash").trim();

  if (!apiKey) {
    return {
      ok: false,
      is_package: true,
      confidence: 0.5,
      label: "Fail-safe (Tanpa API Key)",
      reason: "ARILO_API_KEY belum dipasang di Vercel Environment Variables (fail-safe: verifikasi paket).",
      model: "fail-safe",
      latency_ms: 0,
    };
  }

  let lessonsBlock = "";
  if (Array.isArray(memoryItems) && memoryItems.length > 0) {
    const lines = memoryItems.slice(0, 4).map(
      (it) => `- ${it.label || "Objek"}=${it.is_package ? "PAKET" : "BUKAN"}`
    );
    lessonsBlock = `\nKoreksi: ${lines.join("; ")}`;
  }

  const prompt =
    "Pemeriksa foto kamera kotak paket rumah. Nilai JUJUR dan OBJEKTIF.\n" +
    "- is_package = true HANYA jika terlihat jelas wujud paket/kiriman (kardus, polymailer, bubble wrap, amplop, kantong/kotak makanan).\n" +
    "- is_package = false jika terlihat area gelap/hitam polos, lantai/meja kosong, pantulan cahaya, dinding, tangan/orang, botol, HP, atau bukan paket." +
    lessonsBlock +
    '\nBalas HANYA JSON 1 baris valid dengan key is_package (bool), confidence (0..1), label (2-3 kata), reason (maks 10 kata bahasa Indonesia).';

  const models = Array.from(new Set([primary, "deepseek-v4.1-flash", "deepseek-flash"])).slice(0, 2);
  const t0 = Date.now();
  const controllers = models.map(() => new AbortController());
  const hardTimeout = setTimeout(() => {
    for (const c of controllers) {
      try { c.abort(); } catch (_) {}
    }
  }, 5800);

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
        temperature: 0.0,
        max_tokens: 180,
        thinking: { type: "disabled" },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: prompt },
              { type: "image_url", image_url: { url: dataUrl } },
            ],
          },
        ],
      }),
    });
    if (!resp.ok) throw new Error(`${model}: HTTP ${resp.status}`);
    const body = await resp.json();
    const choice = body?.choices?.[0];
    let content = choice?.message?.content;
    if (Array.isArray(content)) {
      content = content.map((p) => (p && typeof p === "object" ? p.text || "" : "")).join("");
    }
    if (!String(content || "").trim()) {
      throw new Error(`${model}: empty (${choice?.finish_reason || "none"})`);
    }
    const parsed = extractAiJson(String(content));
    return {
      ok: true,
      is_package: parsed.is_package,
      confidence: parsed.confidence,
      label: parsed.label,
      reason: parsed.reason,
      model,
      latency_ms: Date.now() - t0,
    };
  };

  let lastErr = "";
  try {
    // Race both fast models simultaneously with thinking disabled (~1.0-1.5s latency!)
    const winner = await Promise.any(models.map((m, idx) => callOne(m, idx)));
    clearTimeout(hardTimeout);
    for (const c of controllers) {
      try { c.abort(); } catch (_) {}
    }
    return winner;
  } catch (aggErr) {
    clearTimeout(hardTimeout);
    const errs = aggErr?.errors || [aggErr];
    lastErr = errs.map((e) => String(e?.message || e)).join(" | ");
  }

  return {
    ok: false,
    is_package: true,
    confidence: 0.5,
    label: "Fail-safe",
    reason: `Cloud AI gagal dihubungi (${lastErr.slice(0, 90)}). Mode fail-safe aktif.`,
    model: models[0] || "deepseek-v4.1-flash",
    latency_ms: Date.now() - t0,
  };
}

// ================= CORE REQUEST HANDLER =================

export async function handleEspRequest(req, res, sql) {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const action = String(req.query?.action || "status").trim().toLowerCase();
  const deviceId =
    String(req.query?.device_id || "paketproof-01")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "") || "paketproof-01";

  // Hot paths (status & telemetry) skip DDL roundtrips; handler retries with ensureEspSchema if any table/column is missing
  if (action !== "status" && action !== "telemetry") {
    await ensureEspSchema(sql);
  }

  if (req.method === "GET" && action === "photos") {
    const limit = Math.max(1, Math.min(30, Number(req.query?.limit || 24)));
    const reqUser = String(req.query?.username || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "");
    const rows = reqUser
      ? await sql`
          SELECT id, username, trigger_label, ai_label, is_package, confidence, reason, image, created_at
          FROM pp_photos
          WHERE (username = ${DEVICE_USERNAME} OR username = ${reqUser})
            AND COALESCE(trigger_label, '') NOT IN ('Kamera Live (Wi-Fi)', 'Otomatis setelah kalibrasi ulang')
          ORDER BY id DESC
          LIMIT ${limit}
        `
      : await sql`
          SELECT id, username, trigger_label, ai_label, is_package, confidence, reason, image, created_at
          FROM pp_photos
          WHERE username = ${DEVICE_USERNAME}
            AND COALESCE(trigger_label, '') NOT IN ('Kamera Live (Wi-Fi)', 'Otomatis setelah kalibrasi ulang')
          ORDER BY id DESC
          LIMIT ${limit}
        `;
    const photos = rows.map((r) => {
      const ts = r.created_at ? new Date(new Date(r.created_at).getTime() + 7 * 3600 * 1000) : null;
      const timeWib = ts && !Number.isNaN(ts.getTime())
        ? `${ts.toISOString().slice(11, 19)} WIB · ${ts.toISOString().slice(8, 10)}/${ts.toISOString().slice(5, 7)}`
        : "";
      return {
        id: Number(r.id),
        trigger_label: r.trigger_label || "Foto Kotak",
        ai_label: r.ai_label || "",
        is_package: r.is_package,
        confidence: Number(r.confidence || 0),
        reason: r.reason || "",
        image: r.image || "",
        time_wib: timeWib,
      };
    });
    return res.status(200).json({ ok: true, photos });
  }

  // Ensure a baseline device row exists so config updates before first telemetry work cleanly
  if (req.method === "GET" && action === "status") {
    const sincePhotoId = Number(req.query?.since_photo_id || 0);
    const sinceLiveSeq = Number(req.query?.since_live_seq || 0);
    // Run all 3 reads IN PARALLEL & skip transferring 50KB live_photo_data when unchanged!
    const [[dev], logs, [fbCnt]] = await Promise.all([
      sql`
        SELECT device_id, esp_state, dist, baseline, delta, trig, echo,
               sensor_ok, cam_ok, heap_kb, rssi, ip_addr, rotate, repaired_pct,
               last_photo_id, last_photo_trigger, last_photo_time,
               ai_ok, ai_is_package, ai_confidence, ai_label, ai_reason, ai_model, ai_latency_ms,
               live_photo_seq, live_photo_time, cloud_live_on,
               cloud_lock, cloud_alarm_until, cloud_auth_until, updated_at,
               CASE WHEN COALESCE(live_photo_seq, 0) > 0 AND COALESCE(live_photo_seq, 0) <> ${sinceLiveSeq}
                    THEN live_photo_data ELSE '' END AS live_photo_data
        FROM pp_esp_state
        WHERE device_id = ${deviceId}
        LIMIT 1
      `,
      sql`
        SELECT time_label AS time, title, detail, distance, status, kind, pill
        FROM pp_activity_logs
        WHERE username = ${DEVICE_USERNAME}
        ORDER BY id DESC
        LIMIT 30
      `,
      sql`SELECT COUNT(*)::int AS total FROM pp_ai_feedback`,
    ]);

    if (!dev) {
      return res.status(200).json({
        ok: true,
        data: {
          connected: false,
          mode: "cloud-direct",
          port: "Wi-Fi Direct (Menunggu ESP32)",
          baud: 0,
          esp_state: "STANDBY",
          dist: 0,
          baseline: 0,
          delta: 0,
          trig: 5,
          echo: 17,
          sensor_ok: null,
          cam_ok: null,
          heap_kb: null,
          rssi: null,
          ip_addr: "",
          rotate: 0,
          repaired_pct: 0,
          last_photo_id: 0,
          last_photo_data: "",
          last_photo_time: "",
          last_photo_trigger: "Menunggu snapshot OV7670",
          ai: {
            ok: true,
            analyzing: false,
            is_package: null,
            confidence: 0,
            label: "Menunggu foto",
            reason: "Mode langsung ESP32 -> Vercel + Neon siap.",
            model: process.env.ARILO_MODEL || "deepseek-v4.1-flash",
            provider: process.env.ARILO_BASE_URL || "https://api.arilo.id/v1",
            latency_ms: 0,
          },
          training_samples: fbCnt?.total || 0,
          logs,
        },
      });
    }

    const updatedMs = dev.updated_at ? new Date(dev.updated_at).getTime() : 0;
    const connected = updatedMs > 0 && Date.now() - updatedMs <= 10000;
    const lastPhotoId = Number(dev.last_photo_id || 0);
    const livePhotoSeq = Number(dev.live_photo_seq || 0);
    const nowMs = Date.now();
    const alarmUntil = Number(dev.cloud_alarm_until || 0);
    const authUntil = Number(dev.cloud_auth_until || 0);
    let reportedState = dev.esp_state || "STANDBY";
    if (connected) {
      if (alarmUntil > nowMs) {
        reportedState = "ALARM";
      } else if (dev.cloud_lock) {
        reportedState = authUntil > nowMs ? "AUTHORIZED" : "PROTECTED";
      }
    } else {
      reportedState = "STANDBY";
    }

    let lastPhotoData = "";
    if (lastPhotoId > 0 && lastPhotoId !== sincePhotoId) {
      const [photoRow] = await sql`
        SELECT image FROM pp_photos WHERE id = ${lastPhotoId} LIMIT 1
      `;
      if (photoRow?.image) lastPhotoData = photoRow.image;
    }
    const livePhotoData = livePhotoSeq > 0 && livePhotoSeq !== sinceLiveSeq ? (dev.live_photo_data || "") : "";

    return res.status(200).json({
      ok: true,
      data: {
        connected,
        mode: "cloud-direct",
        port: dev.ip_addr ? `Wi-Fi ${dev.ip_addr}` : "Wi-Fi Direct",
        baud: 0,
        esp_state: reportedState,
        dist: connected ? Number(dev.dist || 0) : 0,
        baseline: connected ? Number(dev.baseline || 0) : 0,
        delta: connected ? Number(dev.delta || 0) : 0,
        trig: Number(dev.trig || 5),
        echo: Number(dev.echo || 17),
        sensor_ok: dev.sensor_ok,
        cam_ok: dev.cam_ok,
        heap_kb: dev.heap_kb,
        rssi: dev.rssi,
        ip_addr: dev.ip_addr || "",
        rotate: Number(dev.rotate || 0),
        repaired_pct: Number(dev.repaired_pct || 0),
        last_telemetry_at: dev.updated_at ? new Date(dev.updated_at).toISOString() : "",
        last_photo_id: lastPhotoId,
        last_photo_data: lastPhotoData,
        last_photo_time: dev.last_photo_time || "",
        live_photo_seq: livePhotoSeq,
        live_photo_data: livePhotoData,
        live_photo_time: dev.live_photo_time || "",
        cloud_live_on: dev.cloud_live_on !== false,
        last_photo_trigger: dev.last_photo_trigger || "Menunggu snapshot OV7670",
        ai: {
          ok: dev.ai_ok !== false,
          analyzing: dev.ai_is_package === null && /^(Menganalisis|Sedang mengecek)/i.test(String(dev.ai_label || "")),
          is_package: dev.ai_is_package,
          confidence: Number(dev.ai_confidence || 0),
          label: dev.ai_label || "Menunggu foto",
          reason: dev.ai_reason || "",
          model: dev.ai_model || "deepseek-v4.1-flash",
          provider: process.env.ARILO_BASE_URL || "https://api.arilo.id/v1",
          latency_ms: Number(dev.ai_latency_ms || 0),
        },
        training_samples: fbCnt?.total || 0,
        logs,
      },
    });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Gunakan POST untuk endpoint ini." });
  }

  if (action === "telemetry") {
    const body = await readJsonBody(req);
    // Fetch state and dequeue pending commands IN PARALLEL (cuts telemetry server latency in half!)
    const [[prev], cmdRows] = await Promise.all([
      sql`
        SELECT esp_state, rotate, cloud_lock, cloud_lock_dist, cloud_last_shift_dist,
               cloud_auth_until, cloud_alarm_until, pending_photo_kind, cloud_live_on,
               cloud_live_last_ms, cam_ref_grid, cloud_lock_source, cloud_empty_dist, updated_at
        FROM pp_esp_state WHERE device_id = ${deviceId} LIMIT 1
      `,
      sql`
        WITH picked AS (
          SELECT id FROM pp_esp_commands
          WHERE device_id = ${deviceId}
            AND consumed = FALSE
            AND created_at >= NOW() - INTERVAL '90 seconds'
          ORDER BY id ASC
          LIMIT 5
        )
        UPDATE pp_esp_commands c
        SET consumed = TRUE
        FROM picked
        WHERE c.id = picked.id
        RETURNING c.cmd
      `,
    ]);
    const rawState = String(body.state || prev?.esp_state || "STANDBY").slice(0, 32);
    const dist = Number(body.dist ?? 0);
    const baseline = Number(body.baseline ?? 0);
    const delta = Number(body.delta ?? 0);
    const trig = Number(body.trig ?? 5);
    const echo = Number(body.echo ?? 17);
    const sensorOk = body.sensor_ok === undefined ? null : Boolean(body.sensor_ok);
    const camOk = body.cam_ok === undefined ? null : Boolean(body.cam_ok);
    const heapKb = body.heap_kb === undefined || body.heap_kb === null ? null : Number(body.heap_kb);
    const rssi = body.rssi === undefined || body.rssi === null ? null : Number(body.rssi);
    const ipAddr = String(body.ip || body.ip_addr || "").slice(0, 64);
    const userCmds = cmdRows.map((r) => String(r.cmd || "").slice(0, 1)).join("");

    // Zero-flash Cloud-Driven Smart Engine (works on already-glued ESP32 firmware!)
    const nowMs = Date.now();
    let cloudLock = Boolean(prev?.cloud_lock);
    let cloudLockDist = Number(prev?.cloud_lock_dist || 0);
    let cloudLastShiftDist = Number(prev?.cloud_last_shift_dist || 0);
    let cloudAuthUntil = Number(prev?.cloud_auth_until || 0);
    let cloudAlarmUntil = Number(prev?.cloud_alarm_until || 0);
    let pendingPhotoKind = String(prev?.pending_photo_kind || "");
    const cloudLiveOn = prev ? prev.cloud_live_on !== false : true;
    let cloudLiveLastMs = Number(prev?.cloud_live_last_ms || 0);
    let cloudLockSource = String(prev?.cloud_lock_source || "");
    let cloudEmptyDist = Number(prev?.cloud_empty_dist || 0);
    let autoCmds = "";
    let effectiveState = rawState;

    if (!cloudLock && rawState !== "PROTECTED" && dist > 2.0 && dist <= 120.0 && dist > cloudEmptyDist) {
      cloudEmptyDist = dist;
    }
    const prevUpdatedMs = prev?.updated_at ? new Date(prev.updated_at).getTime() : 0;
    const isVerifying =
      (rawState === "VERIFYING" || prev?.esp_state === "VERIFYING") &&
      pendingPhotoKind === "A" &&
      (nowMs - prevUpdatedMs < 20000);
    const isRejectedWait = rawState === "REJECTED_WAIT" || prev?.esp_state === "REJECTED_WAIT";
    const effBaseline = Math.max(baseline > 0 ? baseline : 0, cloudEmptyDist > 0 ? cloudEmptyDist : 0);
    const objPresent = dist > 0 && (effBaseline <= 0 ? dist <= 35.0 : (effBaseline - dist) >= 4.0);
    const sensorLocked = cloudLockDist > 0 && (cloudLockSource === "both" || cloudLockSource === "sensor" || cloudLockSource === "");
    const cameraWatchEnabled = cloudLockSource === "camera" || cloudLockSource === "both";
    const isGoneBySensor =
      sensorLocked &&
      (dist <= 0 || dist >= cloudLockDist + 4.0);
    const isGone = isGoneBySensor || rawState === "ALARM";

    if (userCmds.includes("K")) {
      cloudLock = false;
      cloudLockDist = 0;
      cloudLastShiftDist = 0;
      cloudAuthUntil = 0;
      cloudAlarmUntil = 0;
      cloudLockSource = "";
      cloudEmptyDist = (dist > 2.0 && dist <= 120.0) ? dist : 0;
      effectiveState = "STANDBY";
    } else if (cloudAlarmUntil > nowMs) {
      // Kirim 6x 'B' (~2 detik bunyi per poll) agar buzzer bunyi terus 25 dtk tanpa bikin ESP32 putus/macet
      effectiveState = "ALARM";
      autoCmds += "BBBBBB";
    } else if (cloudLock || rawState === "PROTECTED") {
      if (!cloudLock && dist > 0) {
        cloudLock = true;
        cloudLockDist = dist;
        cloudLastShiftDist = dist;
        cloudLockSource = "both";
      }
      if (isGone) {
        if (cloudAuthUntil > nowMs || rawState === "AUTHORIZED") {
          cloudLock = false;
          cloudLockDist = 0;
          cloudLastShiftDist = 0;
          cloudAuthUntil = 0;
          cloudLockSource = "";
          effectiveState = "STANDBY";
          if (!userCmds.includes("C")) {
            pendingPhotoKind = "P";
            autoCmds += "C";
          }
        } else {
          // UNAUTHORIZED REMOVAL -> bunyikan buzzer fisik + foto bukti + sirine web 25 detik!
          cloudAlarmUntil = nowMs + 25000;
          cloudLock = false;
          cloudLockDist = 0;
          cloudLastShiftDist = 0;
          cloudLockSource = "";
          effectiveState = "ALARM";
          pendingPhotoKind = "T";
          autoCmds += "BBBCBBB";
        }
      } else {
        effectiveState = cloudAuthUntil > nowMs ? "AUTHORIZED" : "PROTECTED";
        // Sensor shift check (when parcel is confirmed and not authorized for pickup)
        if (
          cloudAuthUntil <= nowMs &&
          rawState !== "AUTHORIZED" &&
          sensorLocked &&
          dist > 0 &&
          cloudLastShiftDist > 0 &&
          Math.abs(dist - cloudLastShiftDist) >= 4.0 &&
          !userCmds.includes("C")
        ) {
          cloudLastShiftDist = dist;
          cloudAlarmUntil = nowMs + 25000;
          cloudLock = false;
          cloudLockDist = 0;
          cloudLockSource = "";
          effectiveState = "ALARM";
          pendingPhotoKind = "T";
          autoCmds += "BBBCBBB";
        } else if (cameraWatchEnabled && !userCmds && !autoCmds && (nowMs - cloudLiveLastMs >= 5000)) {
          // 45-deg CAMERA WATCH: hanya aktif jika paket dikunci lewat kamera (tidak menghambat kecepatan ultrasonik!)
          cloudLiveLastMs = nowMs;
          pendingPhotoKind = "W";
          autoCmds += "C";
        }
      }
    } else if (objPresent && isRejectedWait) {
      // Benda non-paket masih di kotak: tetap abaikan sampai diambil, jangan spam foto AI
      effectiveState = "REJECTED_WAIT";
    } else if (objPresent && isVerifying) {
      // Menunggu hasil verifikasi AI untuk foto benda baru — jangan kunci/alarm dulu & jangan spam 'C'
      effectiveState = "VERIFYING";
      cloudLock = false;
      cloudLockDist = 0;
      cloudLastShiftDist = 0;
      cloudLockSource = "";
    } else if (objPresent) {
      // ULTRASONIK DETECT DULU (jarak turun >= 4 cm) -> masuk VERIFYING & minta foto AI (BELUM PROTECTED / BELUM ALARM!)
      cloudLock = false;
      cloudLockDist = 0;
      cloudLastShiftDist = 0;
      cloudLockSource = "";
      effectiveState = "VERIFYING";
      if (!userCmds.includes("C")) {
        pendingPhotoKind = "A";
        autoCmds += "C";
      }
    } else {
      effectiveState = "STANDBY";
      if (pendingPhotoKind === "A") pendingPhotoKind = "";
      // Kamera Live hanya memperbarui preview (tidak memicu foto AI sebelum ultrasonik mendeteksi jarak benda)
      if (cloudLiveOn && !userCmds && !autoCmds && (nowMs - cloudLiveLastMs >= 8500)) {
        cloudLiveLastMs = nowMs;
        pendingPhotoKind = "L";
        autoCmds += "C";
      }
    }

    const writePromises = [
      sql`
        INSERT INTO pp_esp_state (
          device_id, esp_state, dist, baseline, delta, trig, echo,
          sensor_ok, cam_ok, heap_kb, rssi, ip_addr,
          cloud_lock, cloud_lock_dist, cloud_last_shift_dist,
          cloud_auth_until, cloud_alarm_until, pending_photo_kind, cloud_live_last_ms,
          cloud_lock_source, cloud_empty_dist, updated_at
        ) VALUES (
          ${deviceId}, ${effectiveState}, ${dist}, ${baseline}, ${delta}, ${trig}, ${echo},
          ${sensorOk}, ${camOk}, ${heapKb}, ${rssi}, ${ipAddr},
          ${cloudLock}, ${cloudLockDist}, ${cloudLastShiftDist},
          ${cloudAuthUntil}, ${cloudAlarmUntil}, ${pendingPhotoKind}, ${cloudLiveLastMs},
          ${cloudLockSource}, ${cloudEmptyDist}, NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          esp_state = EXCLUDED.esp_state,
          dist = EXCLUDED.dist,
          baseline = EXCLUDED.baseline,
          delta = EXCLUDED.delta,
          trig = EXCLUDED.trig,
          echo = EXCLUDED.echo,
          sensor_ok = COALESCE(EXCLUDED.sensor_ok, pp_esp_state.sensor_ok),
          cam_ok = COALESCE(EXCLUDED.cam_ok, pp_esp_state.cam_ok),
          heap_kb = COALESCE(EXCLUDED.heap_kb, pp_esp_state.heap_kb),
          rssi = COALESCE(EXCLUDED.rssi, pp_esp_state.rssi),
          ip_addr = CASE WHEN EXCLUDED.ip_addr <> '' THEN EXCLUDED.ip_addr ELSE pp_esp_state.ip_addr END,
          cloud_lock = EXCLUDED.cloud_lock,
          cloud_lock_dist = EXCLUDED.cloud_lock_dist,
          cloud_last_shift_dist = EXCLUDED.cloud_last_shift_dist,
          cloud_auth_until = EXCLUDED.cloud_auth_until,
          cloud_alarm_until = EXCLUDED.cloud_alarm_until,
          pending_photo_kind = EXCLUDED.pending_photo_kind,
          cloud_live_last_ms = EXCLUDED.cloud_live_last_ms,
          cloud_lock_source = EXCLUDED.cloud_lock_source,
          cloud_empty_dist = EXCLUDED.cloud_empty_dist,
          updated_at = NOW()
      `,
    ];

    if (!prev || prev.esp_state !== effectiveState) {
      const pillMap = {
        STANDBY: ["Kotak Siaga", "Siaga", "detect", "pill-safe"],
        DETECTING: ["Benda Terdeteksi", "Mengecek", "detect", "pill-info"],
        VERIFYING: ["Memotret & Cek Foto", "Cek Foto", "detect", "pill-info"],
        REJECTED_WAIT: ["Bukan Paket (Diabaikan)", "Bukan Paket", "detect", "pill-warn"],
        PROTECTED: ["Paket Masuk & Dijaga", "Dijaga", "detect", "pill-parcel"],
        AUTHORIZED: ["Izin Ambil Aktif", "Diizinkan", "auth", "pill-safe"],
        ALARM: ["Paket Diambil Tanpa Izin!", "Alarm", "alert", "pill-danger"],
      };
      const [titleTxt, stLbl, kind, pill] = pillMap[effectiveState] || [`Status: ${effectiveState}`, effectiveState, "detect", "pill-info"];
      writePromises.push(
        sql`
          INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
          VALUES (
            ${DEVICE_USERNAME},
            ${nowWibTime()},
            ${titleTxt},
            ${`Jarak sensor: ${fmtDist(dist, baseline, sensorOk)} (Wi-Fi).`},
            ${fmtDist(dist, baseline, sensorOk)},
            ${stLbl},
            ${kind},
            ${pill}
          )
        `
      );
    }
    await Promise.all(writePromises);

    const cmds = (userCmds + autoCmds).slice(0, 15);
    const rotate = Number(prev?.rotate || 0);

    return res.status(200).json({ ok: true, cmds, rotate });
  }

  if (action === "photo") {
    const rawBmp = await readRawBody(req);
    const rawTrigger = String(req.query?.trigger || "M").trim().toUpperCase().slice(0, 1) || "M";
    const [dev] = await sql`
      SELECT rotate, dist, baseline, sensor_ok, pending_photo_kind,
             cloud_lock, cloud_auth_until, cam_ref_grid
      FROM pp_esp_state WHERE device_id = ${deviceId} LIMIT 1
    `;
    const pendingKind = String(dev?.pending_photo_kind || "").trim().toUpperCase().slice(0, 1);
    let triggerCode = (rawTrigger === "M" && pendingKind) ? pendingKind : rawTrigger;
    if (pendingKind) {
      await sql`UPDATE pp_esp_state SET pending_photo_kind = '' WHERE device_id = ${deviceId}`;
    }
    const rotateDeg = Number(dev?.rotate || 0);

    let decoded;
    try {
      decoded = decodeBmpWithPhaseFix(rawBmp);
    } catch (err) {
      return res.status(400).json({ ok: false, error: err?.message || String(err) });
    }

    const med = median3x3Rgb(decoded.rgb, decoded.width, decoded.height);
    const balanced = balanceOv7670Tone(med, decoded.width, decoded.height);
    const rotated = rotateRgb(balanced, decoded.width, decoded.height, rotateDeg);
    const currentGrid = computeVisualGrid(rotated.rgb, rotated.width, rotated.height);
    const prevGrid = String(dev?.cam_ref_grid || "");
    const visDiff = compareVisualGrid(currentGrid, prevGrid);
    const compactPngBuf = encodePngRgb(rotated.rgb, rotated.width, rotated.height);
    const liveDataUrl = `data:image/png;base64,${compactPngBuf.toString("base64")}`;
    const tinyAi = downscaleHalfRgb(rotated.rgb, rotated.width, rotated.height);
    const tinyAiPng = encodePngRgb(tinyAi.rgb, tinyAi.width, tinyAi.height);
    const aiDataUrl = `data:image/png;base64,${tinyAiPng.toString("base64")}`;
    const upscaled = upscale2xRgb(rotated.rgb, rotated.width, rotated.height);
    const pngBuf = encodePngRgb(upscaled.rgb, upscaled.width, upscaled.height);
    const dataUrl = `data:image/png;base64,${pngBuf.toString("base64")}`;

    const timeStr = nowWibTime();
    const distStr = fmtDist(dev?.dist, dev?.baseline, dev?.sensor_ok);
    const nowMs = Date.now();
    const authUntil = Number(dev?.cloud_auth_until || 0);

    // 45-deg CAMERA WATCH ('W') while PROTECTED: detect parcel shifted or removed visually!
    if (triggerCode === "W") {
      const movedOrGone = prevGrid && (visDiff.mad >= 15 || visDiff.changedRatio >= 0.22);
      if (!movedOrGone) {
        // Parcel still undisturbed -> just refresh live CCTV preview
        await sql`
          UPDATE pp_esp_state
          SET repaired_pct = ${decoded.repairedPct},
              live_photo_data = ${liveDataUrl},
              live_photo_time = ${timeStr},
              live_photo_seq = COALESCE(live_photo_seq, 0) + 1,
              updated_at = NOW()
          WHERE device_id = ${deviceId}
        `;
        return res.status(200).json({ ok: true, verdict: "W", live: true, mad: Math.round(visDiff.mad) });
      }
      if (authUntil > nowMs) {
        // Authorized pickup detected visually by camera!
        triggerCode = "P";
        await sql`
          UPDATE pp_esp_state
          SET cloud_lock = FALSE, cloud_lock_dist = 0, cloud_last_shift_dist = 0,
              cloud_auth_until = 0, cloud_lock_source = '', cam_ref_grid = ${currentGrid},
              esp_state = 'STANDBY'
          WHERE device_id = ${deviceId}
        `;
      } else {
        // UNAUTHORIZED SHIFT OR REMOVAL DETECTED BY 45-DEG CAMERA -> FIRE BOTH BUZZER + WEB ALARM 25s!
        triggerCode = "T";
        const alarmUntil = nowMs + 25000;
        await sql`
          UPDATE pp_esp_state
          SET cloud_alarm_until = ${alarmUntil}, cloud_lock = FALSE, cloud_lock_dist = 0,
              cloud_last_shift_dist = 0, cloud_lock_source = '', cam_ref_grid = '',
              esp_state = 'ALARM', live_photo_data = ${liveDataUrl}, live_photo_time = ${timeStr},
              live_photo_seq = COALESCE(live_photo_seq, 0) + 1
          WHERE device_id = ${deviceId}
        `;
        await sql`
          INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
          VALUES (${deviceId}, 'B', 'Alarm fisik buzzer (deteksi kamera 45 deg)', FALSE),
                 (${deviceId}, 'B', 'Alarm fisik buzzer', FALSE),
                 (${deviceId}, 'B', 'Alarm fisik buzzer', FALSE),
                 (${deviceId}, 'B', 'Alarm fisik buzzer', FALSE),
                 (${deviceId}, 'B', 'Alarm fisik buzzer', FALSE)
        `;
      }
    }

    // CCTV Live ('L') while STANDBY: pure live preview only! Wait for ultrasonic distance drop before AI photo check.
    if (triggerCode === "L") {
      await sql`
        INSERT INTO pp_esp_state (
          device_id, repaired_pct, live_photo_data, live_photo_time, live_photo_seq,
          cam_ref_grid, updated_at
        ) VALUES (
          ${deviceId}, ${decoded.repairedPct}, ${liveDataUrl}, ${timeStr}, 1,
          ${currentGrid}, NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          repaired_pct = EXCLUDED.repaired_pct,
          live_photo_data = EXCLUDED.live_photo_data,
          live_photo_time = EXCLUDED.live_photo_time,
          live_photo_seq = COALESCE(pp_esp_state.live_photo_seq, 0) + 1,
          cam_ref_grid = CASE WHEN pp_esp_state.cam_ref_grid = '' THEN EXCLUDED.cam_ref_grid ELSE pp_esp_state.cam_ref_grid END,
          updated_at = NOW()
      `;
      return res.status(200).json({ ok: true, verdict: "L", live: true, repaired_pct: decoded.repairedPct });
    }

    const triggerNames = {
      A: "Otomatis saat benda masuk",
      G: "Otomatis saat paket bergeser",
      T: "Bukti saat diambil / digeser tanpa izin",
      P: "Bukti setelah diambil dengan izin",
      K: "Otomatis setelah kalibrasi ulang",
      L: "Kamera Live (Wi-Fi)",
      M: "Diambil manual dari web",
    };
    const trigText = triggerNames[triggerCode] || `Trigger ${triggerCode}`;

    if (triggerCode === "K") {
      // Kalibrasi: simpan baseline visual kosong & perbarui tampilan live, TIDAK masuk ke Riwayat
      await sql`
        INSERT INTO pp_esp_state (
          device_id, esp_state, repaired_pct, live_photo_data, live_photo_time, live_photo_seq,
          cam_ref_grid, cloud_lock, cloud_lock_source, updated_at
        ) VALUES (
          ${deviceId}, 'STANDBY', ${decoded.repairedPct}, ${liveDataUrl}, ${timeStr}, 1,
          ${currentGrid}, FALSE, '', NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          esp_state = 'STANDBY',
          repaired_pct = EXCLUDED.repaired_pct,
          live_photo_data = EXCLUDED.live_photo_data,
          live_photo_time = EXCLUDED.live_photo_time,
          live_photo_seq = COALESCE(pp_esp_state.live_photo_seq, 0) + 1,
          cam_ref_grid = EXCLUDED.cam_ref_grid,
          cloud_lock = FALSE,
          cloud_lock_source = '',
          updated_at = NOW()
      `;
      return res.status(200).json({ ok: true, verdict: "K", live: true, repaired_pct: decoded.repairedPct });
    }

    if (triggerCode === "T" || triggerCode === "P" || triggerCode === "G") {
      const evTitle =
        triggerCode === "T" ? "Bukti Foto Pengambilan Tanpa Izin!" :
        triggerCode === "G" ? "Paket Bergeser di Kotak" :
        "Bukti Foto Pengambilan Sah";
      const evStatus =
        triggerCode === "T" ? "ALARM!" :
        triggerCode === "G" ? "Bergeser" :
        "Diambil Sah";
      const evPill =
        triggerCode === "T" ? "pill-danger" :
        triggerCode === "G" ? "pill-warn" :
        "pill-safe";
      const evKind =
        triggerCode === "T" ? "alert" :
        triggerCode === "P" ? "auth" :
        "detect";
      const forcedState = triggerCode === "T" ? "ALARM" : null;

      const [photoIns] = await sql`
        INSERT INTO pp_photos (username, trigger_label, ai_label, is_package, confidence, reason, image)
        VALUES (${DEVICE_USERNAME}, ${trigText}, ${evTitle}, ${null}, ${1.0}, ${evTitle}, ${dataUrl})
        RETURNING id
      `;
      const photoId = Number(photoIns?.id || 0);

      await sql`
        DELETE FROM pp_photos WHERE username = ${DEVICE_USERNAME}
        AND id NOT IN (SELECT id FROM pp_photos WHERE username = ${DEVICE_USERNAME} ORDER BY id DESC LIMIT 30)
      `;
      await sql`
        INSERT INTO pp_esp_state (
          device_id, esp_state, repaired_pct, last_photo_id, last_photo_trigger, last_photo_time,
          ai_ok, ai_is_package, ai_label, ai_reason, updated_at
        ) VALUES (
          ${deviceId}, ${forcedState || "STANDBY"}, ${decoded.repairedPct}, ${photoId}, ${trigText}, ${timeStr},
          TRUE, ${null}, ${evTitle}, ${evTitle}, NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          esp_state = COALESCE(${forcedState}, pp_esp_state.esp_state),
          repaired_pct = EXCLUDED.repaired_pct,
          last_photo_id = EXCLUDED.last_photo_id,
          last_photo_trigger = EXCLUDED.last_photo_trigger,
          last_photo_time = EXCLUDED.last_photo_time,
          ai_label = EXCLUDED.ai_label,
          ai_reason = EXCLUDED.ai_reason,
          updated_at = NOW()
      `;
      await sql`
        INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
        VALUES (
          ${DEVICE_USERNAME},
          ${timeStr},
          ${evTitle},
          ${`Foto OV7670 via Wi-Fi Direct (Viterbi ${decoded.repairedPct}%).`},
          ${distStr},
          ${evStatus},
          ${evKind},
          ${evPill}
        )
      `;
      return res.status(200).json({
        ok: true,
        verdict: triggerCode === "K" ? "K" : "E",
        evidence_only: true,
        photo_id: photoId,
        repaired_pct: decoded.repairedPct,
      });
    }

    // Phase 1 + Phase 2 Pipelined in Parallel: start Vision AI immediately without waiting for sequential DB writes!
    const pendingLabel = "Sedang mengecek foto...";
    const pendingReason = "Foto baru diterima dari kotak, sedang diperiksa...";
    const qDist = Number(req.query?.dist);
    const qBase = Number(req.query?.baseline);
    const liveDist = Number.isFinite(qDist) && qDist > 0 ? qDist : Number(dev?.dist || 0);
    const liveBase = Number.isFinite(qBase) && qBase >= 0 ? qBase : Number(dev?.baseline || 0);

    const [[photoIns], memRows] = await Promise.all([
      sql`
        INSERT INTO pp_photos (username, trigger_label, ai_label, is_package, confidence, reason, image)
        VALUES (${DEVICE_USERNAME}, ${trigText}, ${pendingLabel}, ${null}, ${0}, ${pendingReason}, ${dataUrl})
        RETURNING id
      `,
      sql`SELECT label, is_package, note FROM pp_ai_feedback ORDER BY id DESC LIMIT 4`,
    ]);
    const photoId = Number(photoIns?.id || 0);

    // Publish image to web AND race Vision AI models IN PARALLEL!
    const [, ai] = await Promise.all([
      sql`
        INSERT INTO pp_esp_state (
          device_id, repaired_pct, last_photo_id, last_photo_trigger, last_photo_time,
          ai_ok, ai_is_package, ai_confidence, ai_label, ai_reason, ai_latency_ms, updated_at
        ) VALUES (
          ${deviceId}, ${decoded.repairedPct}, ${photoId}, ${trigText}, ${timeStr},
          TRUE, ${null}, ${0}, ${pendingLabel}, ${pendingReason}, ${0}, NOW()
        )
        ON CONFLICT (device_id) DO UPDATE SET
          repaired_pct = EXCLUDED.repaired_pct,
          last_photo_id = EXCLUDED.last_photo_id,
          last_photo_trigger = EXCLUDED.last_photo_trigger,
          last_photo_time = EXCLUDED.last_photo_time,
          ai_ok = EXCLUDED.ai_ok,
          ai_is_package = EXCLUDED.ai_is_package,
          ai_confidence = EXCLUDED.ai_confidence,
          ai_label = EXCLUDED.ai_label,
          ai_reason = EXCLUDED.ai_reason,
          ai_latency_ms = EXCLUDED.ai_latency_ms,
          updated_at = NOW()
      `,
      runCloudVlm(aiDataUrl, memRows, { dist: liveDist, baseline: liveBase, triggerCode }),
    ]);

    const hasLiveDist = liveDist > 0;
    const shouldLock = Boolean(ai.is_package && (triggerCode === "A" || triggerCode === "M"));
    const lockSource = shouldLock ? (triggerCode === "A" ? (hasLiveDist ? "sensor" : "camera") : (hasLiveDist ? "both" : "camera")) : "";
    const nextLockDist = shouldLock && hasLiveDist ? Number(liveDist) : 0;
    const nextEspState = shouldLock ? "PROTECTED" : (!ai.is_package && triggerCode === "A" ? "REJECTED_WAIT" : null);
    const verdictChar = ai.is_package ? "V" : "R";
    const confPct = Math.round(ai.confidence * 100);
    const verdictTxt = ai.is_package ? "Paket" : "Bukan Paket";
    const pill = ai.is_package ? "pill-parcel" : "pill-warn";

    // Commit final AI verdict, photo metadata, activity log, and prune old photos ALL IN PARALLEL!
    await Promise.all([
      sql`
        UPDATE pp_photos
        SET ai_label = ${ai.label},
            is_package = ${ai.is_package},
            confidence = ${ai.confidence},
            reason = ${ai.reason}
        WHERE id = ${photoId}
      `,
      sql`
        UPDATE pp_esp_state
        SET ai_ok = ${ai.ok},
            ai_is_package = ${ai.is_package},
            ai_confidence = ${ai.confidence},
            ai_label = ${ai.label},
            ai_reason = ${ai.reason},
            ai_model = ${ai.model},
            ai_latency_ms = ${ai.latency_ms},
            cloud_lock = ${shouldLock},
            cloud_lock_source = ${lockSource},
            cam_ref_grid = ${currentGrid},
            cloud_lock_dist = ${nextLockDist},
            cloud_last_shift_dist = ${nextLockDist},
            pending_photo_kind = '',
            esp_state = COALESCE(${nextEspState}, esp_state),
            updated_at = NOW()
        WHERE device_id = ${deviceId} AND last_photo_id = ${photoId}
      `,
      sql`
        INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
        VALUES (
          ${DEVICE_USERNAME},
          ${timeStr},
          ${`Hasil Foto: ${verdictTxt} (${confPct}%)`},
          ${`${ai.label}: ${ai.reason}`},
          ${distStr},
          ${verdictTxt},
          ${"detect"},
          ${pill}
        )
      `,
      sql`
        DELETE FROM pp_photos WHERE username = ${DEVICE_USERNAME}
        AND id NOT IN (SELECT id FROM pp_photos WHERE username = ${DEVICE_USERNAME} ORDER BY id DESC LIMIT 30)
      `,
    ]);

    return res.status(200).json({
      ok: true,
      verdict: verdictChar,
      is_package: ai.is_package,
      confidence: ai.confidence,
      label: ai.label,
      photo_id: photoId,
      repaired_pct: decoded.repairedPct,
    });
  }

  if (action === "command") {
    const body = await readJsonBody(req);
    const cmd = String(body.cmd || "").trim().toUpperCase().slice(0, 1);
    const note = String(body.note || "").trim();
    if (!["V", "R", "I", "C", "B", "K", "L", "S"].includes(cmd)) {
      return res.status(400).json({ ok: false, message: "Perintah tidak valid (V/R/I/C/B/K/L/S)." });
    }
    if (cmd === "L" || cmd === "S") {
      await sql`
        INSERT INTO pp_esp_state (device_id, cloud_live_on, cloud_live_last_ms, updated_at)
        VALUES (${deviceId}, ${cmd === "L"}, 0, NOW())
        ON CONFLICT (device_id) DO UPDATE SET
          cloud_live_on = EXCLUDED.cloud_live_on,
          cloud_live_last_ms = 0
      `;
      return res.status(200).json({ ok: true, message: cmd === "L" ? "CCTV Live dinyalakan." : "CCTV Live dijeda." });
    }
    if (cmd === "K") {
      await sql`
        UPDATE pp_esp_state
        SET cloud_lock = FALSE, cloud_lock_dist = 0, cloud_last_shift_dist = 0,
            cloud_lock_source = '', cam_ref_grid = '',
            cloud_auth_until = 0, cloud_alarm_until = 0, esp_state = 'STANDBY',
            pending_photo_kind = 'K'
        WHERE device_id = ${deviceId}
      `;
      await sql`
        INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
        VALUES (${deviceId}, 'K', ${note.slice(0, 140)}, FALSE),
               (${deviceId}, 'C', 'Foto otomatis setelah kalibrasi', FALSE)
      `;
    } else if (cmd === "I") {
      const authUntil = Date.now() + 65000;
      await sql`
        UPDATE pp_esp_state
        SET cloud_auth_until = ${authUntil}, cloud_alarm_until = 0, esp_state = 'AUTHORIZED'
        WHERE device_id = ${deviceId}
      `;
      await sql`
        INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
        VALUES (${deviceId}, 'I', ${note.slice(0, 140)}, FALSE)
      `;
    } else if (cmd === "C") {
      await sql`
        UPDATE pp_esp_state SET pending_photo_kind = 'M' WHERE device_id = ${deviceId}
      `;
      await sql`
        INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
        VALUES (${deviceId}, 'C', ${note.slice(0, 140)}, FALSE)
      `;
    } else {
      if (cmd === "V") {
        await sql`UPDATE pp_esp_state SET cloud_lock = TRUE WHERE device_id = ${deviceId}`;
      } else if (cmd === "R") {
        await sql`UPDATE pp_esp_state SET cloud_lock = FALSE, cloud_alarm_until = 0 WHERE device_id = ${deviceId}`;
      }
      await sql`
        INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
        VALUES (${deviceId}, ${cmd}, ${note.slice(0, 140)}, FALSE)
      `;
    }
    if (note) {
      await sql`
        INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
        VALUES (${DEVICE_USERNAME}, ${nowWibTime()}, ${"Perintah Dikirim ke Kotak"}, ${note.slice(0, 260)}, ${"--"}, ${"Dikirim"}, ${"auth"}, ${"pill-info"})
      `;
    }
    return res.status(200).json({ ok: true, message: "Perintah dikirim ke kotak paket." });
  }

  if (action === "config") {
    const body = await readJsonBody(req);
    const rot = ((Number(body.rotate ?? 0) % 360) + 360) % 360;
    if (![0, 90, 180, 270].includes(rot)) {
      return res.status(400).json({ ok: false, error: "rotate harus 0, 90, 180, atau 270." });
    }
    await sql`
      INSERT INTO pp_esp_state (device_id, rotate, updated_at)
      VALUES (${deviceId}, ${rot}, NOW())
      ON CONFLICT (device_id) DO UPDATE SET rotate = EXCLUDED.rotate
    `;
    return res.status(200).json({ ok: true, rotate: rot });
  }

  if (action === "feedback") {
    const body = await readJsonBody(req);
    const isPkg = Boolean(body.is_package ?? true);
    const override = Boolean(body.override_esp ?? true);
    const [dev] = await sql`SELECT ai_label, dist, baseline FROM pp_esp_state WHERE device_id = ${deviceId} LIMIT 1`;
    const aiLabel = String(body.label || dev?.ai_label || "Objek").trim().slice(0, 80);
    const note = String(
      body.note || (isPkg ? "Dikonfirmasi pemilik sebagai paket sah" : "Dikoreksi pemilik sebagai bukan paket")
    )
      .trim()
      .slice(0, 140);
    const uname = String(body.username || DEVICE_USERNAME)
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, "") || DEVICE_USERNAME;

    await sql`
      INSERT INTO pp_ai_feedback (username, label, is_package, note)
      VALUES (${uname}, ${aiLabel}, ${isPkg}, ${note})
    `;
    const [cnt] = await sql`SELECT COUNT(*)::int AS total FROM pp_ai_feedback`;
    const total = Number(cnt?.total || 1);
    const reasonMsg = `Terkalibrasi oleh pemilik (${total} sampel latihan tersimpan).`;

    const fDist = Number(dev?.dist || 0);
    const fHasDist = fDist > 0;
    await sql`
      INSERT INTO pp_esp_state (device_id, ai_is_package, ai_label, ai_reason, updated_at)
      VALUES (${deviceId}, ${isPkg}, ${aiLabel}, ${reasonMsg}, NOW())
      ON CONFLICT (device_id) DO UPDATE SET
        ai_is_package = EXCLUDED.ai_is_package,
        ai_label = EXCLUDED.ai_label,
        ai_reason = EXCLUDED.ai_reason,
        cloud_lock = ${isPkg},
        cloud_lock_source = ${isPkg ? (fHasDist ? "both" : "camera") : ""},
        cloud_lock_dist = ${isPkg && fHasDist ? fDist : 0},
        cloud_last_shift_dist = ${isPkg && fHasDist ? fDist : 0},
        cloud_alarm_until = CASE WHEN ${!isPkg} THEN 0 ELSE pp_esp_state.cloud_alarm_until END,
        esp_state = ${isPkg ? "PROTECTED" : "REJECTED_WAIT"}
    `;
    await sql`
      INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
      VALUES (
        ${DEVICE_USERNAME},
        ${nowWibTime()},
        ${"Kalibrasi AI Disimpan"},
        ${`Objek '${aiLabel}' ditandai ${isPkg ? "PAKET" : "BUKAN PAKET"} -> total ${total} sampel.`},
        ${"--"},
        ${"Dilatih"},
        ${"auth"},
        ${"pill-safe"}
      )
    `;
    if (override) {
      await sql`
        INSERT INTO pp_esp_commands (device_id, cmd, note, consumed)
        VALUES (${deviceId}, ${isPkg ? "V" : "R"}, ${"Koreksi manual pemilik via Cloud"}, FALSE)
      `;
    }
    return res.status(200).json({ ok: true, training_samples: total });
  }

  return res.status(400).json({ ok: false, error: `Aksi /api/esp tidak dikenal: ${action}` });
}

export default async function handler(req, res) {
  setCorsHeaders(res);
  if (req.method === "OPTIONS") {
    return res.status(204).end();
  }

  const connUrl = getConnUrl();
  if (!connUrl) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: "DATABASE_URL Neon belum dipasang di Environment Variables Vercel.",
    });
  }

  try {
    const sql = neon(connUrl);
    try {
      return await handleEspRequest(req, res, sql);
    } catch (innerErr) {
      const code = String(innerErr?.code || "");
      if (code === "42P01" || code === "42703") {
        espSchemaReady = false;
        await ensureEspSchema(sql);
        return await handleEspRequest(req, res, sql);
      }
      throw innerErr;
    }
  } catch (err) {
    return res.status(500).json({ ok: false, error: `Kesalahan /api/esp: ${err?.message || err}` });
  }
}
