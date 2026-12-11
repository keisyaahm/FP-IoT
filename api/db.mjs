// Vercel Serverless Function: Neon Postgres Cloud Storage (/api/db)
// Uses @neondatabase/serverless HTTP driver (best practice for Vercel Serverless Functions)

import { neon } from "@neondatabase/serverless";
import crypto from "node:crypto";

function hashPassword(raw) {
  return crypto.createHash("sha256").update(`paketproof-salt::${String(raw || "")}`).digest("hex");
}

function getConnUrl() {
  return (process.env.DATABASE_URL || process.env.NEON_DATABASE_URL || process.env.POSTGRES_URL || "").trim();
}

let schemaReady = false;

async function ensureSchema(sql) {
  if (schemaReady) return;
  await sql`
    CREATE TABLE IF NOT EXISTS pp_users (
      username TEXT PRIMARY KEY,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'Pemilik · Rumah',
      pin TEXT NOT NULL DEFAULT '1234',
      avatar TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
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
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS pp_tracked_parcels (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      name TEXT NOT NULL,
      type TEXT NOT NULL DEFAULT 'paket',
      courier TEXT NOT NULL DEFAULT 'spx',
      awb TEXT NOT NULL,
      origin_label TEXT NOT NULL DEFAULT 'Jakarta',
      origin_lat DOUBLE PRECISION,
      origin_lng DOUBLE PRECISION,
      live_lat DOUBLE PRECISION,
      live_lng DOUBLE PRECISION,
      live_place TEXT NOT NULL DEFAULT '',
      share_url TEXT NOT NULL DEFAULT '',
      stage INTEGER NOT NULL DEFAULT 1,
      note TEXT NOT NULL DEFAULT '',
      history_json JSONB NOT NULL DEFAULT '[]'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
    CREATE TABLE IF NOT EXISTS pp_ai_feedback (
      id BIGSERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      label TEXT NOT NULL,
      is_package BOOLEAN NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;
  await sql`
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
  `;
  schemaReady = true;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  const connUrl = getConnUrl();
  if (!connUrl) {
    return res.status(200).json({
      ok: false,
      configured: false,
      error: "DATABASE_URL Neon belum dipasang di Environment Variables Vercel.",
    });
  }

  let sql;
  try {
    sql = neon(connUrl);
    await ensureSchema(sql);
  } catch (err) {
    return res.status(502).json({ ok: false, configured: true, error: `Gagal koneksi Neon: ${err.message || err}` });
  }

  if (req.method === "GET") {
    const action = String(req.query?.action || "health").trim().toLowerCase();
    if (action === "health") {
      const [row] = await sql`SELECT NOW() AS server_time`;
      return res.status(200).json({ ok: true, configured: true, db: "neon", server_time: row?.server_time });
    }
    return res.status(400).json({ ok: false, error: "Gunakan POST untuk aksi data." });
  }

  if (req.method !== "POST") {
    return res.status(405).json({ ok: false, error: "Method tidak didukung." });
  }

  const body = typeof req.body === "string" ? JSON.parse(req.body || "{}") : (req.body || {});
  const action = String(body.action || "").trim().toLowerCase();
  const cleanUser = (u) => String(u || "").trim().toLowerCase().replace(/[^a-z0-9_]/g, "");

  try {
    if (action === "register") {
      const username = cleanUser(body.username);
      const password = String(body.password || "");
      const name = String(body.name || "").trim();
      const role = String(body.role || "Pemilik · Rumah").trim() || "Pemilik · Rumah";
      const pin = String(body.pin || "1234").trim();

      if (username.length < 3 || password.length < 6 || name.length < 2 || !/^\d{4}$/.test(pin)) {
        return res.status(400).json({ ok: false, error: "Isi nama (min 2), username (min 3), sandi (min 6), dan PIN 4 angka." });
      }
      const existing = await sql`SELECT username FROM pp_users WHERE username = ${username} LIMIT 1`;
      if (existing.length > 0) {
        return res.status(409).json({ ok: false, error: `Nama pengguna "${username}" sudah terdaftar.` });
      }
      await sql`
        INSERT INTO pp_users (username, password_hash, name, role, pin, avatar)
        VALUES (${username}, ${hashPassword(password)}, ${name}, ${role}, ${pin}, '')
      `;
      return res.status(201).json({ ok: true, user: { username, name, role, pin, avatar: "" } });
    }

    if (action === "login") {
      const username = cleanUser(body.username);
      const password = String(body.password || "");
      const rows = await sql`
        SELECT username, password_hash, name, role, pin, avatar
        FROM pp_users WHERE username = ${username} LIMIT 1
      `;
      if (rows.length === 0 || rows[0].password_hash !== hashPassword(password)) {
        return res.status(401).json({ ok: false, error: "Nama pengguna atau kata sandi belum cocok." });
      }
      const u = rows[0];
      return res.status(200).json({
        ok: true,
        user: { username: u.username, name: u.name, role: u.role, pin: u.pin, avatar: u.avatar || "" },
      });
    }

    if (action === "update_profile") {
      const username = cleanUser(body.username);
      const name = String(body.name || "").trim();
      const role = String(body.role || "Pemilik").trim();
      const pin = String(body.pin || "1234").trim();
      const avatar = String(body.avatar || "");
      const newPass = String(body.password || "");

      if (!username || name.length < 2 || !/^\d{4}$/.test(pin)) {
        return res.status(400).json({ ok: false, error: "Data profil tidak valid." });
      }
      if (newPass && newPass.length >= 6) {
        await sql`
          UPDATE pp_users
          SET name = ${name}, role = ${role}, pin = ${pin}, avatar = ${avatar}, password_hash = ${hashPassword(newPass)}, updated_at = NOW()
          WHERE username = ${username}
        `;
      } else {
        await sql`
          UPDATE pp_users
          SET name = ${name}, role = ${role}, pin = ${pin}, avatar = ${avatar}, updated_at = NOW()
          WHERE username = ${username}
        `;
      }
      return res.status(200).json({ ok: true, user: { username, name, role, pin, avatar } });
    }

    if (action === "get_logs") {
      const username = cleanUser(body.username);
      if (!username) return res.status(200).json({ ok: true, logs: [] });
      const rows = await sql`
        SELECT time_label AS time, title, detail, distance, status, kind, pill, created_at
        FROM pp_activity_logs
        WHERE username = ${username}
        ORDER BY created_at DESC, id DESC
        LIMIT 50
      `;
      return res.status(200).json({ ok: true, logs: rows });
    }

    if (action === "add_log") {
      const username = cleanUser(body.username);
      if (!username) return res.status(400).json({ ok: false, error: "Username kosong." });
      await sql`
        INSERT INTO pp_activity_logs (username, time_label, title, detail, distance, status, kind, pill)
        VALUES (
          ${username},
          ${String(body.time || "").slice(0, 20)},
          ${String(body.title || "Kejadian").slice(0, 120)},
          ${String(body.detail || "").slice(0, 300)},
          ${String(body.distance || "-- cm").slice(0, 30)},
          ${String(body.status || "Info").slice(0, 40)},
          ${String(body.kind || "detect").slice(0, 20)},
          ${String(body.pill || "pill-info").slice(0, 30)}
        )
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === "get_parcels") {
      const username = cleanUser(body.username);
      if (!username) return res.status(200).json({ ok: true, parcels: [] });
      const rows = await sql`
        SELECT id, name, type, courier, awb, origin_label, origin_lat, origin_lng,
               live_lat, live_lng, live_place, share_url, stage, note, history_json
        FROM pp_tracked_parcels
        WHERE username = ${username}
        ORDER BY updated_at DESC
        LIMIT 40
      `;
      const parcels = rows.map((r) => ({
        id: r.id,
        name: r.name,
        type: r.type,
        courier: r.courier,
        awb: r.awb,
        originLabel: r.origin_label,
        originLat: r.origin_lat,
        originLng: r.origin_lng,
        liveLat: r.live_lat,
        liveLng: r.live_lng,
        livePlace: r.live_place || "",
        shareUrl: r.share_url || "",
        stage: Number(r.stage || 1),
        note: r.note || "",
        history: Array.isArray(r.history_json) ? r.history_json : [],
      }));
      return res.status(200).json({ ok: true, parcels });
    }

    if (action === "upsert_parcel") {
      const username = cleanUser(body.username);
      const p = body.parcel;
      if (!username || !p || !p.id) return res.status(400).json({ ok: false, error: "Data kiriman tidak lengkap." });
      const histStr = JSON.stringify(Array.isArray(p.history) ? p.history.slice(0, 12) : []);
      await sql`
        INSERT INTO pp_tracked_parcels (
          id, username, name, type, courier, awb, origin_label, origin_lat, origin_lng,
          live_lat, live_lng, live_place, share_url, stage, note, history_json, updated_at
        ) VALUES (
          ${String(p.id)}, ${username}, ${String(p.name || "")}, ${String(p.type || "paket")},
          ${String(p.courier || "spx")}, ${String(p.awb || "")}, ${String(p.originLabel || "Jakarta")},
          ${p.originLat ?? null}, ${p.originLng ?? null}, ${p.liveLat ?? null}, ${p.liveLng ?? null},
          ${String(p.livePlace || "")}, ${String(p.shareUrl || "")}, ${Number(p.stage || 1)},
          ${String(p.note || "")}, ${histStr}::jsonb, NOW()
        )
        ON CONFLICT (id) DO UPDATE SET
          name = EXCLUDED.name, type = EXCLUDED.type, courier = EXCLUDED.courier, awb = EXCLUDED.awb,
          origin_label = EXCLUDED.origin_label, origin_lat = EXCLUDED.origin_lat, origin_lng = EXCLUDED.origin_lng,
          live_lat = EXCLUDED.live_lat, live_lng = EXCLUDED.live_lng, live_place = EXCLUDED.live_place,
          share_url = EXCLUDED.share_url, stage = EXCLUDED.stage, note = EXCLUDED.note,
          history_json = EXCLUDED.history_json, updated_at = NOW()
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === "delete_parcel") {
      const username = cleanUser(body.username);
      const id = String(body.id || "");
      if (!username || !id) return res.status(400).json({ ok: false, error: "ID kiriman kosong." });
      await sql`DELETE FROM pp_tracked_parcels WHERE id = ${id} AND username = ${username}`;
      return res.status(200).json({ ok: true });
    }

    if (action === "get_feedback") {
      const username = cleanUser(body.username);
      if (!username) return res.status(200).json({ ok: true, items: [] });
      const rows = await sql`
        SELECT label, is_package, note, created_at
        FROM pp_ai_feedback
        WHERE username = ${username}
        ORDER BY created_at DESC
        LIMIT 20
      `;
      return res.status(200).json({ ok: true, items: rows });
    }

    if (action === "add_feedback") {
      const username = cleanUser(body.username);
      if (!username) return res.status(400).json({ ok: false, error: "Username kosong." });
      await sql`
        INSERT INTO pp_ai_feedback (username, label, is_package, note)
        VALUES (${username}, ${String(body.label || "Objek").slice(0, 80)}, ${Boolean(body.is_package)}, ${String(body.note || "").slice(0, 140)})
      `;
      const [cnt] = await sql`SELECT COUNT(*)::int AS total FROM pp_ai_feedback WHERE username = ${username}`;
      return res.status(200).json({ ok: true, total: cnt?.total || 1 });
    }

    if (action === "add_photo") {
      const username = cleanUser(body.username);
      const image = String(body.image || "");
      if (!username || !image.startsWith("data:image/") || image.length > 900000) {
        return res.status(400).json({ ok: false, error: "Foto tidak valid atau terlalu besar." });
      }
      await sql`
        INSERT INTO pp_photos (username, trigger_label, ai_label, is_package, confidence, reason, image)
        VALUES (
          ${username},
          ${String(body.trigger || "").slice(0, 120)},
          ${String(body.label || "").slice(0, 80)},
          ${body.is_package === null || body.is_package === undefined ? null : Boolean(body.is_package)},
          ${Number(body.confidence || 0)},
          ${String(body.reason || "").slice(0, 300)},
          ${image}
        )
      `;
      await sql`
        DELETE FROM pp_photos WHERE username = ${username}
        AND id NOT IN (SELECT id FROM pp_photos WHERE username = ${username} ORDER BY id DESC LIMIT 30)
      `;
      return res.status(200).json({ ok: true });
    }

    if (action === "get_photos") {
      const username = cleanUser(body.username);
      if (!username) return res.status(200).json({ ok: true, photos: [] });
      const limit = Math.min(Math.max(Number(body.limit || 1), 1), 12);
      const rows = await sql`
        SELECT id, trigger_label, ai_label, is_package, confidence, reason, image, created_at
        FROM pp_photos WHERE username = ${username}
        ORDER BY id DESC LIMIT ${limit}
      `;
      return res.status(200).json({ ok: true, photos: rows });
    }

    return res.status(400).json({ ok: false, error: `Aksi tidak dikenal: ${action}` });
  } catch (err) {
    return res.status(500).json({ ok: false, error: `Kesalahan database Neon: ${err.message || err}` });
  }
}
