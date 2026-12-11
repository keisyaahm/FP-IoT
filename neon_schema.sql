-- Skema Database Neon Postgres untuk PaketProof
-- Catatan: Tabel ini juga dibuat otomatis saat /api/db pertama kali dipanggil.

CREATE TABLE IF NOT EXISTS pp_users (
  username TEXT PRIMARY KEY,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'Pemilik · Rumah',
  pin TEXT NOT NULL DEFAULT '1234',
  avatar TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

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
);

CREATE INDEX IF NOT EXISTS idx_pp_logs_user_time ON pp_activity_logs (username, created_at DESC);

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
);

CREATE INDEX IF NOT EXISTS idx_pp_parcels_user ON pp_tracked_parcels (username, updated_at DESC);

CREATE TABLE IF NOT EXISTS pp_ai_feedback (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  label TEXT NOT NULL,
  is_package BOOLEAN NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
