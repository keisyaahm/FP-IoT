r"""
PaketProof Unified Laptop Bridge + Cloud Vision AI + Viterbi OV7670 Repair + MQTT + Neon Sync
=============================================================================================
100% aligned with RAVEN-031/IoT-FP (sketch/FP/FP.ino & CameraTest.ino, 460800 baud):
- OV7670 Pins (unchanged): SIOD=21, SIOC=22, VSYNC=25, HREF=23, XCLK=4, PCLK=19,
  D0=26, D1=35, D2=27, D3=34, D4=33, D5=39, D6=32, D7=36
- HC-SR04: TRIG=5, ECHO=17 (auto-detect + zero-baseline open-air mode), BUZZER=18
- Packets: PKP2 (v2 'A'/'T'/'P'/'M'), PKPF (v1 CameraTest), STAT JSON (state, dist, baseline, delta, trig, echo, sensor_ok)
- Commands: 'V' (verified), 'R' (rejected), 'I' (60s pickup), 'C' (manual snap), 'B' (buzzer test chime), 'K' (recalibrate)
- 2-State Viterbi PCLK-slip RGB565 BMP repair + 3x3 median glitch filter + rotation (0/90/180/270) + 3x bicubic upscale
- Evidence-only fast path for 'T' (THEFT_ALERT) and 'P' (PICKUP_AUTH) without calling VLM
- Non-blocking MQTT 3.1.1 publisher to broker.hivemq.com:1883 (paket_aman/state, paket_aman/ai/detected, paket_aman/alert)
- Live Neon Postgres account & event log sync + Chrome Private Network Access for https://paketproof.vercel.app
"""

import argparse
import base64
import hashlib
import io
import json
import mimetypes
import os
import pathlib
import re
import secrets
import shutil
import socket
import struct
import sys
import threading
import time
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

_LOCAL_DEPS = pathlib.Path(__file__).resolve().parent / "_pydeps"
if _LOCAL_DEPS.exists() and str(_LOCAL_DEPS) not in sys.path:
    sys.path.insert(0, str(_LOCAL_DEPS))

import numpy as np
import requests
from PIL import Image, ImageEnhance, ImageFilter, ImageOps

try:
    import serial
    import serial.tools.list_ports
    HAS_SERIAL = True
except Exception:
    serial = None
    HAS_SERIAL = False

ROOT_DIR = pathlib.Path(__file__).resolve().parent
ENV_PATH = ROOT_DIR.parent / "env.env"
IOT_FP_ENV_PATH = ROOT_DIR.parent / "IoT-FP-main" / ".env"
ENV_LOCAL_PATH = ROOT_DIR / ".env.local"
CAPTURED_DIR = ROOT_DIR / "captured_photos"
FEEDBACK_DIR = ROOT_DIR / "dataset_feedback"
MEMORY_PATH = ROOT_DIR / "ai_memory.json"
NEON_CLOUD_API = "https://paketproof.vercel.app/api/db"

CAPTURED_DIR.mkdir(parents=True, exist_ok=True)
(FEEDBACK_DIR / "paket").mkdir(parents=True, exist_ok=True)
(FEEDBACK_DIR / "bukan_paket").mkdir(parents=True, exist_ok=True)

FRAME_MAGIC_V1 = b"\xAA\x55PKPF\r\n"
FRAME_MAGIC_V2 = b"\xAA\x55PKP2\r\n"
STAT_MAGIC = b"\xAA\x55STAT\r\n"

MQTT_BROKER = "broker.hivemq.com"
MQTT_PORT = 1883
TOPIC_AI_DETECT = "paket_aman/ai/detected"
TOPIC_STATE = "paket_aman/state"
TOPIC_ALERT = "paket_aman/alert"


def _sha(s: str) -> str:
    return hashlib.sha256(s.encode("utf-8")).hexdigest()


USERS = {
    "keisya": {"hash": _sha("paketproof123"), "name": "Keisya (Demo)", "role": "Akun Demo · Kamar Kos 01", "pin": "1234"},
    "admin":  {"hash": _sha("admin123"),      "name": "Tim PaketProof", "role": "Admin Perangkat", "pin": "1234"},
}

ACTIVE_TOKENS = {}  # token -> {username, name, role, pin}


def load_env_merged() -> dict:
    env = {}
    for p in (IOT_FP_ENV_PATH, ENV_LOCAL_PATH, ENV_PATH):
        if p.exists():
            try:
                for line in p.read_text(encoding="utf-8").splitlines():
                    line = line.strip()
                    if not line or line.startswith("#") or "=" not in line:
                        continue
                    if line.startswith("export "):
                        line = line[7:].strip()
                    k, v = line.split("=", 1)
                    k = k.strip()
                    v = v.strip().strip('"').strip("'")
                    if k and v:
                        env[k] = v
            except Exception:
                pass
    return env


ENV = load_env_merged()


def now_wib() -> str:
    return datetime.now().strftime("%H:%M:%S")


def load_memory() -> list:
    if MEMORY_PATH.exists():
        try:
            data = json.loads(MEMORY_PATH.read_text(encoding="utf-8"))
            if isinstance(data, list):
                return data
        except Exception:
            pass
    return []


def save_memory(items: list) -> None:
    MEMORY_PATH.write_text(json.dumps(items[-20:], ensure_ascii=False, indent=2), encoding="utf-8")


# ================= PURE-SOCKET MQTT 3.1.1 PUBLISHER (NO EXTRA DEPS) =================
def _encode_mqtt_len(length: int) -> bytes:
    out = bytearray()
    while True:
        digit = length % 128
        length //= 128
        if length > 0:
            digit |= 0x80
        out.append(digit)
        if length == 0:
            break
    return bytes(out)


def _mqtt_publish_sync(messages: list[tuple[str, str, bool]]) -> bool:
    """Publish list of (topic, payload, retain) to broker.hivemq.com:1883 over raw MQTT 3.1.1."""
    if not messages:
        return True
    try:
        cid = f"paketproof-{secrets.token_hex(4)}".encode("utf-8")
        var_hdr = b"\x00\x04MQTT\x04\x02\x00\x3c"  # MQTT 3.1.1, CleanSession, KeepAlive 60s
        pld = struct.pack("!H", len(cid)) + cid
        conn_pkt = b"\x10" + _encode_mqtt_len(len(var_hdr) + len(pld)) + var_hdr + pld

        with socket.create_connection((MQTT_BROKER, MQTT_PORT), timeout=3.5) as sock:
            sock.sendall(conn_pkt)
            ack = sock.recv(4)
            if len(ack) < 4 or ack[0] != 0x20 or ack[3] != 0x00:
                return False
            for topic, payload, retain in messages:
                tb = topic.encode("utf-8")
                pb = str(payload).encode("utf-8")
                body = struct.pack("!H", len(tb)) + tb + pb
                hdr_byte = 0x31 if retain else 0x30
                sock.sendall(bytes([hdr_byte]) + _encode_mqtt_len(len(body)) + body)
            sock.sendall(b"\xe0\x00")  # DISCONNECT
        return True
    except Exception:
        return False


def publish_mqtt_async(messages: list[tuple[str, str, bool]], bridge_ref=None):
    def _worker():
        ok = _mqtt_publish_sync(messages)
        if bridge_ref is not None:
            with bridge_ref.lock:
                bridge_ref.state["mqtt_status"] = "connected" if ok else "offline"
    threading.Thread(target=_worker, daemon=True).start()


# ================= NEON CLOUD DB SYNC HELPER =================
def neon_cloud_call(action: str, payload: dict) -> dict | None:
    try:
        body = dict(payload)
        body["action"] = action
        r = requests.post(NEON_CLOUD_API, json=body, timeout=6)
        if r.status_code in (200, 201):
            return r.json()
        return r.json()
    except Exception:
        return None


def sync_log_to_neon_async(username: str, entry: dict):
    uname = (username or "").strip().lower()
    if not uname or uname in ("keisya", "admin", "guest"):
        return

    def _worker():
        neon_cloud_call("add_log", {
            "username": uname,
            "time": entry.get("time", now_wib()),
            "title": entry.get("title", "Kejadian ESP32"),
            "detail": entry.get("detail", ""),
            "distance": entry.get("distance", "-- cm"),
            "status": entry.get("status", "Info"),
            "kind": entry.get("kind", "detect"),
            "pill": entry.get("pill", "pill-info"),
        })

    threading.Thread(target=_worker, daemon=True).start()


# ================= 2-STATE VITERBI OV7670 RGB565 PHASE-FIX (FROM IoT-FP/AI.py) =================
def _be_stream_to_rgb(stream: np.ndarray, h: int, w: int) -> np.ndarray:
    """Decode big-endian RGB565 byte stream into RGB888 uint8 array."""
    pairs = stream.reshape(h, w, 2)
    p = (pairs[:, :, 0].astype(np.uint16) << 8) | pairs[:, :, 1].astype(np.uint16)
    r = (((p >> 11) & 0x1F) * 255 // 31).astype(np.uint8)
    g = (((p >> 5) & 0x3F) * 255 // 63).astype(np.uint8)
    b = ((p & 0x1F) * 255 // 31).astype(np.uint8)
    return np.stack([r, g, b], axis=-1)


def decode_bmp_with_phase_fix(raw_bytes: bytes) -> tuple[Image.Image | None, float]:
    """Decode 16-bit BI_BITFIELDS RGB565 BMP and auto-repair 1-byte PCLK-slip rainbow bands via Viterbi."""
    if len(raw_bytes) >= 66 and raw_bytes[0:2] == b"BM":
        offset = struct.unpack_from("<I", raw_bytes, 10)[0]
        dib_size = struct.unpack_from("<I", raw_bytes, 14)[0]
        w, h_signed = struct.unpack_from("<ii", raw_bytes, 18)
        bits = struct.unpack_from("<H", raw_bytes, 28)[0]
        compression = struct.unpack_from("<I", raw_bytes, 30)[0]
        r_mask, g_mask, b_mask = struct.unpack_from("<III", raw_bytes, 54)
        h = abs(h_signed)
        expected_bytes = w * h * 2

        if (
            dib_size >= 40
            and bits == 16
            and compression == 3
            and r_mask == 0xF800
            and g_mask == 0x07E0
            and b_mask == 0x001F
            and w > 0
            and h > 0
            and len(raw_bytes) >= offset + expected_bytes
        ):
            raw = np.frombuffer(
                raw_bytes[offset:offset + expected_bytes], dtype=np.uint8
            ).reshape(h, w, 2)
            # Undo I2SCamera per-pair byte swap to recover chronological OV7670 stream
            chrono = raw[:, :, ::-1].reshape(-1)
            rgb0 = _be_stream_to_rgb(chrono, h, w)
            chrono1 = np.empty_like(chrono)
            chrono1[:-1] = chrono[1:]
            chrono1[-1] = chrono[-1]
            rgb1 = _be_stream_to_rgb(chrono1, h, w)

            d0 = np.abs(
                np.diff(rgb0.astype(np.int16), axis=1, prepend=rgb0[:, :1].astype(np.int16))
            ).mean(axis=2)
            d1 = np.abs(
                np.diff(rgb1.astype(np.int16), axis=1, prepend=rgb1[:, :1].astype(np.int16))
            ).mean(axis=2)

            blk = 4 if (w % 4 == 0) else 1
            c0_blk = d0.reshape(-1, blk).sum(axis=1).tolist()
            c1_blk = d1.reshape(-1, blk).sum(axis=1).tolist()

            n = len(c0_blk)
            switch_cost = 180.0
            dp0, dp1 = 0.0, switch_cost
            back0 = bytearray(n)
            back1 = bytearray(n)

            for i in range(n):
                s00 = dp0
                s10 = dp1 + switch_cost
                if s00 <= s10:
                    ndp0 = s00 + c0_blk[i]
                    back0[i] = 0
                else:
                    ndp0 = s10 + c0_blk[i]
                    back0[i] = 1

                s11 = dp1
                s01 = dp0 + switch_cost
                if s11 <= s01:
                    ndp1 = s11 + c1_blk[i]
                    back1[i] = 1
                else:
                    ndp1 = s01 + c1_blk[i]
                    back1[i] = 0

                dp0, dp1 = ndp0, ndp1

            phase = bytearray(n)
            st = 0 if dp0 <= dp1 else 1
            for i in range(n - 1, -1, -1):
                phase[i] = st
                st = back0[i] if st == 0 else back1[i]

            phase_mask = np.repeat(np.frombuffer(phase, dtype=np.uint8), blk).reshape(h, w, 1)
            fixed = np.where(phase_mask == 1, rgb1, rgb0)
            repaired_pct = round(float(phase_mask.mean()) * 100.0, 1)
            if h_signed > 0:
                fixed = fixed[::-1].copy()
            return Image.fromarray(fixed, mode="RGB"), repaired_pct

    return Image.open(io.BytesIO(raw_bytes)).convert("RGB"), 0.0


def enhance_ov7670_bytes(raw_bytes: bytes, rotate_deg: int = 0) -> tuple[bytes, bytes, int, int, float]:
    """Viterbi phase-repair + 3x3 median glitch filter + clockwise rotation + 3x bicubic upscale."""
    img, repaired_pct = decode_bmp_with_phase_fix(raw_bytes)
    w0, h0 = img.size
    if w0 <= 320 and h0 <= 240:
        # Strip single-pixel OV7670 glitches just like cv2.medianBlur(img, 3) in AI.py
        img = img.filter(ImageFilter.MedianFilter(size=3))

    rot = int(rotate_deg) % 360
    if rot == 90:
        img = img.transpose(Image.Transpose.ROTATE_270)  # 90 deg clockwise
    elif rot == 180:
        img = img.transpose(Image.Transpose.ROTATE_180)
    elif rot == 270:
        img = img.transpose(Image.Transpose.ROTATE_90)   # 270 deg clockwise

    w, h = img.size
    if w < 320 and h < 320:
        img = img.resize((w * 3, h * 3), Image.Resampling.BICUBIC)
    elif w > 960 or h > 960:
        img.thumbnail((640, 480), Image.Resampling.BICUBIC)

    img = ImageOps.autocontrast(img, cutoff=1)
    img = ImageEnhance.Sharpness(img).enhance(1.3)
    img = ImageEnhance.Contrast(img).enhance(1.08)

    jpg_buf = io.BytesIO()
    img.save(jpg_buf, format="JPEG", quality=88)
    png_buf = io.BytesIO()
    img.save(png_buf, format="PNG")
    return jpg_buf.getvalue(), png_buf.getvalue(), img.size[0], img.size[1], repaired_pct


def extract_json_object(text: str) -> dict:
    text = text.strip()
    try:
        return json.loads(text)
    except Exception:
        pass
    m = re.search(r"\{[\s\S]*\}", text)
    if m:
        try:
            return json.loads(m.group(0))
        except Exception:
            pass
    lower = text.lower()
    is_pkg = any(k in lower for k in ["kardus", "paket", "parcel", "box", "bungkus", "amplop", "polymailer", "makanan"])
    return {
        "is_package": is_pkg,
        "confidence": 0.65,
        "label": "paket" if is_pkg else "objek asing",
        "reason": text[:140] or "Hasil analisis teks AI.",
    }


def analyze_image_cloud_ai(jpeg_bytes: bytes, memory_items: list) -> dict:
    """Run Vision inference on Arilo Cloud VLM (deepseek-v4.1-flash) - 0% load on ESP32."""
    env = load_env_merged()
    api_key = env.get("ARILO_API_KEY", "").strip()
    base_url = env.get("ARILO_BASE_URL", "https://api.arilo.id/v1").strip().rstrip("/")
    primary = env.get("ARILO_MODEL", "deepseek-v4.1-flash").strip()
    fallbacks = [m.strip() for m in env.get("ARILO_FALLBACK_MODELS", "deepseek-v4.1-flash,deepseek-flash,glm-5.3-flash").split(",") if m.strip()]

    models = []
    for m in [primary] + fallbacks + ["deepseek-v4.1-flash"]:
        if m and m not in models:
            models.append(m)

    if not api_key:
        return {
            "ok": False,
            "is_package": True,
            "confidence": 0.5,
            "label": "API Key kosong",
            "reason": "ARILO_API_KEY belum diisi di env.env (fail-safe: anggap paket).",
            "model": "none",
            "latency_ms": 0,
        }

    lessons_block = ""
    if memory_items:
        recent = memory_items[-10:]
        lines = []
        for it in recent:
            verdict_str = "PAKET SAH" if it.get("is_package") else "BUKAN PAKET (tolak)"
            lines.append(f"- Objek '{it.get('label', '-')}' -> {verdict_str} ({it.get('note', '')})")
        lessons_block = (
            "\n\nRiwayat koreksi pemilik untuk kotak paket ini (jadikan acuan prioritas):\n"
            + "\n".join(lines)
        )

    prompt = (
        "Kamu adalah sistem AI keamanan kotak paket IoT (PaketProof) yang menganalisis foto kamera OV7670 "
        "beresolusi rendah (160x120 yang sudah diperbaiki Viterbi dan diperbesar 3x, jadi wajar jika agak buram atau overexposed). "
        "Nilai dari bentuk umum, siluet kotak/kantong, warna kemasan, lakban, atau blok label putih (jangan mengharapkan teks tajam). "
        "Tentukan apakah ada PAKET pengiriman (kardus cokelat/putih, polymailer/plastik kurir, bubble wrap, amplop paket, kotak berlabel resi, ATAU "
        "pesanan makanan/minuman ojol seperti paper bag makanan, kantong kresek berisi kotak makan/mika, "
        "kotak nasi/pizza, atau kantong minuman GoFood/GrabFood/ShopeeFood) atau BUKAN PAKET "
        "(area kosong, hanya tangan tanpa paket, batu/kerikil, botol minum pribadi kosong, sandal/sepatu, kertas acak, kain, atau objek asing)."
        + lessons_block
        + '\n\nBalas HANYA JSON valid tanpa markdown dengan format persis: '
        '{"is_package": true/false, "confidence": 0.0-1.0, "label": "nama singkat objek", "reason": "alasan singkat bahasa Indonesia"}'
    )

    b64 = base64.b64encode(jpeg_bytes).decode("ascii")
    last_err = ""
    t0 = time.time()

    for model in models:
        try:
            resp = requests.post(
                f"{base_url}/chat/completions",
                headers={
                    "Authorization": f"Bearer {api_key}",
                    "Content-Type": "application/json",
                },
                json={
                    "model": model,
                    "messages": [{
                        "role": "user",
                        "content": [
                            {"type": "text", "text": prompt},
                            {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b64}"}},
                        ],
                    }],
                    "max_tokens": 350,
                    "temperature": 0.1,
                },
                timeout=25,
            )
            if resp.status_code == 200:
                payload = resp.json()
                content = payload["choices"][0]["message"].get("content", "") or ""
                parsed = extract_json_object(content)
                is_pkg = parsed.get("is_package")
                if is_pkg is None:
                    is_pkg = parsed.get("package_detected", False)
                lbl = parsed.get("label") or parsed.get("object_type") or "Objek"
                return {
                    "ok": True,
                    "is_package": bool(is_pkg),
                    "confidence": float(parsed.get("confidence", 0.85)),
                    "label": str(lbl),
                    "reason": str(parsed.get("reason", "Analisis selesai.")),
                    "model": model,
                    "provider": base_url,
                    "latency_ms": int((time.time() - t0) * 1000),
                }
            last_err = f"{model}: HTTP {resp.status_code} {resp.text[:120]}"
        except Exception as exc:
            last_err = f"{model}: {exc}"

    return {
        "ok": False,
        "is_package": True,
        "confidence": 0.5,
        "label": "Fail-safe",
        "reason": f"Cloud AI gagal dihubungi ({last_err[:110]}). Mode fail-safe aktif.",
        "model": models[0] if models else "unknown",
        "provider": base_url,
        "latency_ms": int((time.time() - t0) * 1000),
    }


def sync_photo_to_neon_async(username: str, jpeg_bytes: bytes, trigger: str, ai: dict | None):
    """Save a compressed thumbnail of the photo into Neon so it survives refresh and shows on any device."""
    uname = (username or "").strip().lower()
    if not uname or uname in ("keisya", "admin", "guest"):
        return

    def _worker():
        try:
            img = Image.open(io.BytesIO(jpeg_bytes)).convert("RGB")
            img.thumbnail((400, 300), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            img.save(buf, format="JPEG", quality=72)
            data_url = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
            neon_cloud_call("add_photo", {
                "username": uname,
                "trigger": trigger,
                "label": (ai or {}).get("label", ""),
                "is_package": (ai or {}).get("is_package"),
                "confidence": (ai or {}).get("confidence", 0),
                "reason": (ai or {}).get("reason", ""),
                "image": data_url,
            })
        except Exception as exc:
            print(f"[NEON PHOTO] gagal simpan: {exc}")

    threading.Thread(target=_worker, daemon=True).start()


class PaketProofBridge:
    def __init__(self, baud: int = 460800):
        self.baud = baud
        self.lock = threading.Lock()
        self.ser = None
        self.port_name = ""
        self.connected = False
        self.running = True
        self.rx_buf = bytearray()
        self.active_username = ""
        self.latest_png = b""
        self.latest_bmp = b""
        self.seq = 0

        self.memory = load_memory()
        self.state = {
            "connected": False,
            "port": "",
            "baud": baud,
            "esp_state": "STANDBY",
            "dist": 0.0,
            "baseline": 0.0,
            "delta": 0.0,
            "trig": 5,
            "echo": 17,
            "sensor_ok": None,
            "rotate": int(ENV.get("PAKETPROOF_ROTATE", "0") or 0),
            "repaired_pct": 0.0,
            "mqtt_status": "ready",
            "last_telemetry_at": "",
            "last_photo_url": "",
            "last_photo_file": "",
            "last_photo_time": "",
            "last_photo_trigger": "Menunggu snapshot OV7670",
            "ai": {
                "ok": True,
                "is_package": None,
                "confidence": 0.0,
                "label": "Menunggu foto",
                "reason": "Cloud Vision AI + Viterbi OV7670 Repair siap (0% beban di ESP32).",
                "model": ENV.get("ARILO_MODEL", "deepseek-v4.1-flash"),
                "provider": ENV.get("ARILO_BASE_URL", "https://api.arilo.id/v1"),
                "latency_ms": 0,
            },
            "training_samples": len(self.memory),
            "logs": [
                {
                    "time": now_wib(),
                    "title": "Server Bridge & Cloud AI Siap",
                    "detail": f"Selaras IoT-FP (Viterbi OV7670 + {ENV.get('ARILO_MODEL', 'deepseek-v4.1-flash')} + MQTT + Neon).",
                    "distance": "-",
                    "status": "Siap",
                    "kind": "auth",
                    "pill": "pill-info",
                }
            ],
        }

        self.reader_thread = threading.Thread(target=self._reader_loop, daemon=True)
        self.reader_thread.start()

    def list_ports(self) -> list:
        if not HAS_SERIAL:
            return []
        out = []
        for p in serial.tools.list_ports.comports():
            out.append({
                "device": p.device,
                "description": p.description or p.device,
                "hwid": p.hwid or "",
            })
        return out

    def _fmt_dist(self, d: float = None, b: float = None) -> str:
        if d is None:
            d = self.state["dist"]
        if b is None:
            b = self.state["baseline"]
        if d <= 0.0:
            if self.state.get("sensor_ok") is False:
                return "Cek HC-SR04"
            return "Area Terbuka" if b <= 0.0 else "> 400 cm"
        return f"{d:.1f} cm"

    def _add_log(self, title: str, detail: str, status: str, kind: str, pill: str, dist_str: str = None, sync_neon: bool = True):
        if dist_str is None:
            dist_str = self._fmt_dist()
        entry = {
            "time": now_wib(),
            "title": title,
            "detail": detail,
            "distance": dist_str,
            "status": status,
            "kind": kind,
            "pill": pill,
        }
        self.state["logs"].insert(0, entry)
        self.state["logs"] = self.state["logs"][:40]
        if sync_neon and self.active_username:
            sync_log_to_neon_async(self.active_username, entry)

    def connect(self, port_name: str = "") -> tuple[bool, str]:
        if not HAS_SERIAL:
            return False, "pyserial belum terpasang. Jalankan: pip install pyserial"
        ports = self.list_ports()
        if not port_name:
            for p in ports:
                desc = (p["description"] + " " + p["hwid"]).upper()
                if "BTHENUM" in desc or "BLUETOOTH" in desc:
                    continue
                if any(k in desc for k in ["CP210", "CH340", "CH910", "FTDI", "USB", "SILICON", "ESP"]):
                    port_name = p["device"]
                    break
        if not port_name:
            return False, "ESP32 USB belum tercolok (atau pilih COM port manual di menu Alat & Koneksi)."

        self.disconnect()
        try:
            ser = serial.Serial(port_name, self.baud, timeout=0.1)
            with self.lock:
                self.ser = ser
                self.port_name = port_name
                self.connected = True
                self.rx_buf.clear()
                self.state["connected"] = True
                self.state["port"] = port_name
                self._add_log("ESP32 Terhubung (USB Serial)", f"Terhubung ke {port_name} @ {self.baud} baud.", "Daring", "auth", "pill-safe", sync_neon=False)
            return True, f"Terhubung ke {port_name} @ {self.baud} baud"
        except Exception as exc:
            return False, f"Gagal membuka {port_name}: {exc}"

    def disconnect(self):
        with self.lock:
            if self.ser is not None:
                try:
                    self.ser.close()
                except Exception:
                    pass
            self.ser = None
            was = self.connected
            old_port = self.port_name
            self.connected = False
            self.port_name = ""
            self.state["connected"] = False
            self.state["port"] = ""
            if was:
                self._add_log("ESP32 Terputus", f"Koneksi USB Serial {old_port} ditutup.", "Luring", "alert", "pill-warn", sync_neon=False)

    def send_command(self, cmd_char: str, note: str = "") -> tuple[bool, str]:
        cmd_char = (cmd_char or "").strip()[:1]
        if not cmd_char:
            return False, "Perintah kosong"
        with self.lock:
            if not self.connected or self.ser is None:
                return False, "ESP32 belum terhubung via USB Serial."
            try:
                self.ser.write(cmd_char.encode("ascii"))
                self.ser.flush()
                if note:
                    self._add_log(f"Perintah '{cmd_char}' ke ESP32", note, "Terkirim", "auth", "pill-info")
                return True, f"Perintah '{cmd_char}' terkirim ke {self.port_name}"
            except Exception as exc:
                return False, f"Gagal kirim perintah: {exc}"

    def _reader_loop(self):
        while self.running:
            ser = None
            with self.lock:
                if self.connected and self.ser is not None:
                    ser = self.ser
            if ser is None:
                time.sleep(0.25)
                continue
            try:
                waiting = ser.in_waiting
                chunk = ser.read(waiting if waiting > 0 else 64)
                if chunk:
                    self.rx_buf.extend(chunk)
                    self._parse_buffer()
            except Exception as exc:
                print(f"[SERIAL ERR] {exc}")
                self.disconnect()
                time.sleep(0.5)

    def _parse_buffer(self):
        while True:
            idx_stat = self.rx_buf.find(STAT_MAGIC)
            idx_v2 = self.rx_buf.find(FRAME_MAGIC_V2)
            idx_v1 = self.rx_buf.find(FRAME_MAGIC_V1)

            candidates = [i for i in (idx_stat, idx_v2, idx_v1) if i >= 0]
            if not candidates:
                if len(self.rx_buf) > 16:
                    del self.rx_buf[:-16]
                return

            first = min(candidates)
            if first > 0:
                del self.rx_buf[:first]
                continue

            if self.rx_buf.startswith(STAT_MAGIC):
                if len(self.rx_buf) < 10:
                    return
                jlen = struct.unpack("<H", self.rx_buf[8:10])[0]
                if jlen > 512:
                    del self.rx_buf[:8]
                    continue
                if len(self.rx_buf) < 10 + jlen:
                    return
                raw_json = bytes(self.rx_buf[10:10 + jlen])
                del self.rx_buf[:10 + jlen]
                self._handle_stat(raw_json)
            elif self.rx_buf.startswith(FRAME_MAGIC_V2):
                if len(self.rx_buf) < 13:
                    return
                trig = chr(self.rx_buf[8])
                total_size = struct.unpack("<I", self.rx_buf[9:13])[0]
                if total_size < 66 or total_size > 500_000:
                    del self.rx_buf[:8]
                    continue
                if len(self.rx_buf) < 13 + total_size:
                    return
                raw_bmp = bytes(self.rx_buf[13:13 + total_size])
                del self.rx_buf[:13 + total_size]
                threading.Thread(target=self._handle_frame, args=(trig, raw_bmp), daemon=True).start()
            elif self.rx_buf.startswith(FRAME_MAGIC_V1):
                # Legacy CameraTest.ino support (PKPF + 4B size + BMP)
                if len(self.rx_buf) < 12:
                    return
                total_size = struct.unpack("<I", self.rx_buf[8:12])[0]
                if total_size < 66 or total_size > 500_000:
                    del self.rx_buf[:8]
                    continue
                if len(self.rx_buf) < 12 + total_size:
                    return
                raw_bmp = bytes(self.rx_buf[12:12 + total_size])
                del self.rx_buf[:12 + total_size]
                threading.Thread(target=self._handle_frame, args=("M", raw_bmp), daemon=True).start()

    def _handle_stat(self, raw_json: bytes):
        try:
            data = json.loads(raw_json.decode("utf-8", errors="ignore"))
        except Exception:
            return
        mqtt_msgs = []
        with self.lock:
            prev_state = self.state["esp_state"]
            new_state = str(data.get("state", prev_state))
            self.state["esp_state"] = new_state
            self.state["dist"] = float(data.get("dist", self.state["dist"]))
            self.state["baseline"] = float(data.get("baseline", self.state["baseline"]))
            self.state["delta"] = float(data.get("delta", self.state["delta"]))
            if "trig" in data:
                self.state["trig"] = int(data["trig"])
            if "echo" in data:
                self.state["echo"] = int(data["echo"])
            if "sensor_ok" in data:
                self.state["sensor_ok"] = bool(data["sensor_ok"])
            if "cam_ok" in data:
                self.state["cam_ok"] = bool(data["cam_ok"])
            if "heap_kb" in data:
                self.state["heap_kb"] = int(data["heap_kb"])
            self.state["last_telemetry_at"] = now_wib()

            if new_state != prev_state:
                pill_map = {
                    "STANDBY": ("Siaga", "detect", "pill-safe"),
                    "DETECTING": ("Deteksi", "detect", "pill-info"),
                    "VERIFYING": ("Cek AI", "detect", "pill-info"),
                    "REJECTED_WAIT": ("Bukan Paket", "detect", "pill-warn"),
                    "PROTECTED": ("Terlindungi", "detect", "pill-parcel"),
                    "AUTHORIZED": ("Izin 60s", "auth", "pill-safe"),
                    "ALARM": ("Alarm", "alert", "pill-danger"),
                }
                st_lbl, kind, pill = pill_map.get(new_state, (new_state, "detect", "pill-info"))
                base_txt = "mode area terbuka <=35cm" if self.state["baseline"] <= 0.0 else f"baseline {self.state['baseline']:.1f} cm"
                self._add_log(
                    f"Status ESP32 -> {new_state}",
                    f"Jarak {self._fmt_dist()} ({base_txt}, TRIG={self.state['trig']}/ECHO={self.state['echo']}).",
                    st_lbl, kind, pill,
                    sync_neon=(new_state in ("PROTECTED", "AUTHORIZED", "ALARM", "REJECTED_WAIT"))
                )
                mqtt_msgs.append((TOPIC_STATE, new_state, True))
                if new_state == "ALARM":
                    mqtt_msgs.append((TOPIC_ALERT, "THEFT", False))
                elif prev_state == "ALARM":
                    mqtt_msgs.append((TOPIC_ALERT, "CLEAR", False))

        if mqtt_msgs:
            publish_mqtt_async(mqtt_msgs, self)

    def _handle_frame(self, trigger_code: str, raw_bmp: bytes):
        trigger_names = {
            "A": "Otomatis saat objek tiba (Verifikasi AI)",
            "T": "ALERT! Bukti pengambilan tanpa izin",
            "P": "Bukti pengambilan sah oleh pemilik",
            "M": "Snapshot manual OV7670",
        }
        trig_text = trigger_names.get(trigger_code, f"Trigger {trigger_code}")
        evidence_only = trigger_code in ("T", "P")
        return self.process_photo_bytes(
            raw_bmp,
            trigger_code,
            trig_text,
            send_back_to_esp=(trigger_code == "A"),
            evidence_only=evidence_only,
        )

    def process_photo_bytes(
        self,
        raw_bytes: bytes,
        trigger_code: str,
        trig_text: str,
        send_back_to_esp: bool = False,
        evidence_only: bool = False,
    ) -> dict:
        with self.lock:
            rot = int(self.state.get("rotate", 0))

        try:
            jpeg_bytes, png_bytes, w, h, repaired_pct = enhance_ov7670_bytes(raw_bytes, rotate_deg=rot)
        except Exception as exc:
            return {"ok": False, "error": f"Gagal decode foto: {exc}"}

        ts = datetime.now().strftime("%Y%m%d_%H%M%S")
        fname = f"ov7670_{trigger_code}_{ts}.jpg"
        out_path = CAPTURED_DIR / fname
        out_path.write_bytes(jpeg_bytes)

        with self.lock:
            self.seq += 1
            self.latest_png = png_bytes
            self.latest_bmp = raw_bytes if raw_bytes[:2] == b"BM" else b""
            self.state["repaired_pct"] = repaired_pct
            self.state["last_photo_file"] = fname
            self.state["last_photo_url"] = f"/captured/{fname}"
            self.state["last_photo_time"] = now_wib()
            self.state["last_photo_trigger"] = trig_text
            memory_copy = list(self.memory)

        # Evidence-only path for THEFT_ALERT ('T') & PICKUP_AUTH ('P') (matches IoT-FP/AI.py!)
        if evidence_only:
            ev_title = "Bukti Foto Pengambilan Tanpa Izin!" if trigger_code == "T" else "Bukti Foto Pengambilan Sah"
            ev_status = "ALARM!" if trigger_code == "T" else "Diambil Sah"
            ev_pill = "pill-danger" if trigger_code == "T" else "pill-safe"
            ev_kind = "alert" if trigger_code == "T" else "auth"
            with self.lock:
                self._add_log(
                    ev_title,
                    f"Foto bukti OV7670 disimpan ({fname}, Viterbi repair {repaired_pct}%).",
                    ev_status,
                    ev_kind,
                    ev_pill,
                    sync_neon=True,
                )
            mqtt_msgs = [(TOPIC_ALERT, "THEFT" if trigger_code == "T" else "CLEAR", False)]
            publish_mqtt_async(mqtt_msgs, self)
            sync_photo_to_neon_async(self.active_username, jpeg_bytes, trig_text, {"label": ev_title, "is_package": None})
            return {
                "ok": True,
                "photo_url": f"/captured/{fname}",
                "photo_file": fname,
                "dimensions": f"{w}x{h}",
                "repaired_pct": repaired_pct,
                "evidence_only": True,
            }

        ai_res = analyze_image_cloud_ai(jpeg_bytes, memory_copy)

        with self.lock:
            self.state["ai"] = ai_res
            conf_pct = int(round(ai_res["confidence"] * 100))
            verdict = "PAKET SAH" if ai_res["is_package"] else "BUKAN PAKET"
            pill = "pill-parcel" if ai_res["is_package"] else "pill-warn"
            rep_note = f", Viterbi {repaired_pct}%" if repaired_pct > 0 else ""
            self._add_log(
                f"Cloud AI ({verdict} {conf_pct}%)",
                f"{ai_res['label']}: {ai_res['reason']} ({ai_res['model']}, {ai_res['latency_ms']} ms{rep_note}).",
                verdict,
                "detect",
                pill,
                sync_neon=True,
            )

        if send_back_to_esp:
            cmd = "V" if ai_res["is_package"] else "R"
            self.send_command(cmd, f"Keputusan Cloud AI: {'Verifikasi Paket (V)' if cmd == 'V' else 'Tolak Objek Asing (R)'}")

        publish_mqtt_async([(TOPIC_AI_DETECT, "TRUE" if ai_res["is_package"] else "FALSE", True)], self)
        sync_photo_to_neon_async(self.active_username, jpeg_bytes, trig_text, ai_res)

        return {
            "ok": True,
            "photo_url": f"/captured/{fname}",
            "photo_file": fname,
            "dimensions": f"{w}x{h}",
            "repaired_pct": repaired_pct,
            "ai": ai_res,
        }

    def record_feedback(self, is_package: bool, label: str = "", note: str = "", override_esp: bool = True) -> dict:
        with self.lock:
            fname = self.state.get("last_photo_file", "")
            ai_label = label.strip() or self.state["ai"].get("label", "Objek")
            target_dir = FEEDBACK_DIR / ("paket" if is_package else "bukan_paket")
            saved_copy = ""
            if fname and (CAPTURED_DIR / fname).exists():
                dst = target_dir / fname
                shutil.copyfile(CAPTURED_DIR / fname, dst)
                saved_copy = str(dst.relative_to(ROOT_DIR))

            note_final = note.strip() or ("Dikonfirmasi pemilik sebagai paket sah" if is_package else "Dikoreksi pemilik sebagai bukan paket")
            item = {
                "time": datetime.now().isoformat(timespec="seconds"),
                "file": saved_copy or fname,
                "is_package": bool(is_package),
                "label": ai_label,
                "note": note_final,
            }
            self.memory.append(item)
            save_memory(self.memory)
            self.state["training_samples"] = len(self.memory)
            self.state["ai"]["is_package"] = bool(is_package)
            self.state["ai"]["label"] = ai_label
            self.state["ai"]["reason"] = f"Terkalibrasi oleh pemilik ({len(self.memory)} sampel latihan tersimpan)."
            uname = self.active_username
            self._add_log(
                "Kalibrasi AI Disimpan",
                f"Objek '{ai_label}' ditandai {'PAKET' if is_package else 'BUKAN PAKET'} -> total {len(self.memory)} sampel.",
                "Dilatih",
                "auth",
                "pill-safe",
                sync_neon=True,
            )

        if uname and uname not in ("keisya", "admin", "guest"):
            threading.Thread(
                target=neon_cloud_call,
                args=("add_feedback", {"username": uname, "label": ai_label, "is_package": bool(is_package), "note": note_final}),
                daemon=True,
            ).start()

        if override_esp and self.connected:
            self.send_command("V" if is_package else "R", "Koreksi manual pemilik dikirim ke ESP32")

        return {"ok": True, "training_samples": len(self.memory), "saved_file": saved_copy}


BRIDGE = PaketProofBridge(baud=int(ENV.get("PAKETPROOF_BAUD", "460800")))


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        print(f"[HTTP] {self.address_string()} - {fmt % args}")

    def _cors_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        # Required by Chrome Private Network Access when https://paketproof.vercel.app calls http://localhost:5000
        self.send_header("Access-Control-Allow-Private-Network", "true")

    def _send_json(self, obj: dict, code: int = 200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors_headers()
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self) -> dict:
        length = int(self.headers.get("Content-Length", "0") or 0)
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def _auth_user(self):
        auth = self.headers.get("Authorization", "")
        if auth.startswith("Bearer "):
            tok = auth[7:].strip()
            if tok in ACTIVE_TOKENS:
                return ACTIVE_TOKENS[tok]
            # Accept active Neon/Vercel session tokens seamlessly so Vercel UI -> localhost:5000 works 1-click!
            if tok.startswith("neon-session-") or tok.startswith("local-session-"):
                uname = tok.split("-session-", 1)[1] or "user"
                user_info = {"username": uname, "name": uname, "role": "Pemilik", "pin": "1234"}
                ACTIVE_TOKENS[tok] = user_info
                BRIDGE.active_username = uname
                return user_info
        return None

    def do_OPTIONS(self):
        self.send_response(HTTPStatus.NO_CONTENT)
        self._cors_headers()
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/health":
            return self._send_json({
                "ok": True,
                "service": "paketproof-bridge",
                "cloud_ai": ENV.get("ARILO_BASE_URL", "https://api.arilo.id/v1"),
                "viterbi_repair": True,
                "mqtt_broker": MQTT_BROKER,
            })

        if path == "/api/db":
            # Forward /api/db?action=health to Neon Cloud API when running on localhost:5000
            try:
                r = requests.get(f"{NEON_CLOUD_API}?{parsed.query}", timeout=6)
                return self._send_json(r.json(), r.status_code)
            except Exception as exc:
                return self._send_json({"ok": False, "configured": False, "error": str(exc)}, 200)

        if path == "/api/me":
            user = self._auth_user()
            if not user:
                return self._send_json({"ok": False, "error": "Belum login"}, 401)
            return self._send_json({"ok": True, "user": user})

        if path == "/api/status":
            user = self._auth_user()
            if not user:
                return self._send_json({"ok": False, "error": "Unauthorized"}, 401)
            if user.get("username"):
                BRIDGE.active_username = user["username"]
            with BRIDGE.lock:
                snap = json.loads(json.dumps(BRIDGE.state))
            return self._send_json({"ok": True, "data": snap})

        # IoT-FP/AI.py compatible status & image endpoints
        if path == "/api/latest":
            with BRIDGE.lock:
                snap = {
                    "seq": BRIDGE.seq,
                    "timestamp": BRIDGE.state["last_photo_time"],
                    "trigger": BRIDGE.state["last_photo_trigger"],
                    "package_detected": bool(BRIDGE.state["ai"].get("is_package")),
                    "reason": BRIDGE.state["ai"].get("reason", ""),
                    "vlm_model": BRIDGE.state["ai"].get("model", ""),
                    "repaired_pct": BRIDGE.state.get("repaired_pct", 0.0),
                    "rotate": BRIDGE.state.get("rotate", 0),
                    "device": {
                        "state": BRIDGE.state["esp_state"],
                        "dist": BRIDGE.state["dist"],
                        "baseline": BRIDGE.state["baseline"],
                        "delta": BRIDGE.state["delta"],
                        "trig": BRIDGE.state["trig"],
                        "echo": BRIDGE.state["echo"],
                        "sensor_ok": BRIDGE.state["sensor_ok"],
                    },
                }
            return self._send_json(snap)

        if path == "/latest.png":
            with BRIDGE.lock:
                data = BRIDGE.latest_png
            if not data:
                return self._send_json({"ok": False, "error": "Belum ada frame"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "image/png")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self._cors_headers()
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/latest.bmp":
            with BRIDGE.lock:
                data = BRIDGE.latest_bmp
            if not data:
                return self._send_json({"ok": False, "error": "Belum ada BMP"}, 404)
            self.send_response(200)
            self.send_header("Content-Type", "image/bmp")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self._cors_headers()
            self.end_headers()
            self.wfile.write(data)
            return

        if path == "/api/ports":
            if not self._auth_user():
                return self._send_json({"ok": False, "error": "Unauthorized"}, 401)
            return self._send_json({"ok": True, "ports": BRIDGE.list_ports(), "has_serial": HAS_SERIAL})

        if path == "/api/track":
            qs = parse_qs(parsed.query)
            action = (qs.get("action", ["track"])[0] or "track").strip().lower()
            if action == "geocode":
                q = (qs.get("q", [""])[0] or "").strip()
                if not q:
                    return self._send_json({"ok": False, "error": "Isi nama kota atau tempat dulu."}, 400)
                try:
                    r = requests.get(
                        "https://nominatim.openstreetmap.org/search",
                        params={"format": "json", "limit": 1, "countrycodes": "id", "q": q},
                        headers={"User-Agent": "PaketProof-IoT-Dashboard/1.0"},
                        timeout=10,
                    )
                    arr = r.json() if r.status_code == 200 else []
                    if arr:
                        return self._send_json({
                            "ok": True,
                            "lat": float(arr[0]["lat"]),
                            "lng": float(arr[0]["lon"]),
                            "display_name": arr[0].get("display_name", q),
                        })
                    return self._send_json({"ok": False, "error": "Lokasi tidak ditemukan di peta."}, 404)
                except Exception as exc:
                    return self._send_json({"ok": False, "error": f"Gagal cari lokasi: {exc}"}, 502)

            courier = (qs.get("courier", [""])[0] or "").strip().lower()
            awb = (qs.get("awb", [""])[0] or "").strip()
            env = load_env_merged()
            bb_key = (qs.get("key", [""])[0] or "").strip() or env.get("BINDERBYTE_API_KEY", "").strip()
            if not bb_key:
                return self._send_json({
                    "ok": False,
                    "needs_key": True,
                    "error": "Tempel API Key gratis BinderByte (atau klik Cek Resi Resmi di samping).",
                }, 200)
            if not courier or not awb:
                return self._send_json({"ok": False, "error": "Isi kurir dan nomor resi dulu."}, 400)
            try:
                r = requests.get(
                    "https://api.binderbyte.com/v1/track",
                    params={"api_key": bb_key, "courier": courier, "awb": awb},
                    timeout=15,
                )
                payload = r.json()
                if r.status_code != 200 or payload.get("status") != 200:
                    return self._send_json({
                        "ok": False,
                        "error": payload.get("message") or "Resi belum ditemukan di sistem kurir.",
                    }, 200)
                data = payload.get("data") or {}
                summary = data.get("summary") or {}
                detail = data.get("detail") or {}
                history = data.get("history") or []
                latest = history[0] if history else {}
                return self._send_json({
                    "ok": True,
                    "courier": summary.get("courier", courier),
                    "awb": summary.get("awb", awb),
                    "status": summary.get("status", ""),
                    "date": summary.get("date", ""),
                    "origin": detail.get("origin", ""),
                    "destination": detail.get("destination", ""),
                    "last_desc": latest.get("desc", ""),
                    "last_date": latest.get("date", ""),
                    "last_location": latest.get("location", ""),
                    "history": history[:10],
                })
            except Exception as exc:
                return self._send_json({"ok": False, "error": f"Gagal cek resi: {exc}"}, 502)

        if path.startswith("/captured/"):
            fname = os.path.basename(path[len("/captured/"):])
            fpath = CAPTURED_DIR / fname
            if fpath.exists() and fpath.is_file():
                data = fpath.read_bytes()
                self.send_response(200)
                self.send_header("Content-Type", "image/jpeg")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", "no-store")
                self._cors_headers()
                self.end_headers()
                self.wfile.write(data)
                return
            return self._send_json({"ok": False, "error": "Foto tidak ditemukan"}, 404)

        rel = "index.html" if path in ("/", "") else path.lstrip("/")
        if rel in ("env.env", ".env", ".env.local", "paketproof_server.py", "ai_memory.json", "users.json") or ".." in rel:
            return self._send_json({"ok": False, "error": "Forbidden"}, 403)
        target = (ROOT_DIR / rel).resolve()
        if not str(target).startswith(str(ROOT_DIR)) or not target.exists() or not target.is_file():
            return self._send_json({"ok": False, "error": "Not found"}, 404)
        ctype, _ = mimetypes.guess_type(str(target))
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", ctype or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self._cors_headers()
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        parsed = urlparse(self.path)
        path = parsed.path

        if path == "/api/db":
            try:
                body = self._read_json()
                r = requests.post(NEON_CLOUD_API, json=body, timeout=8)
                return self._send_json(r.json(), r.status_code)
            except Exception as exc:
                return self._send_json({"ok": False, "error": str(exc)}, 502)

        if path == "/api/register":
            try:
                body = self._read_json()
            except Exception:
                return self._send_json({"ok": False, "error": "JSON tidak valid"}, 400)
            username = re.sub(r"[^a-z0-9_]", "", str(body.get("username", "")).strip().lower())
            password = str(body.get("password", ""))
            name = str(body.get("name", "")).strip() or username
            role = str(body.get("role", "Pemilik · Rumah")).strip() or "Pemilik · Rumah"
            pin = str(body.get("pin", "1234")).strip()
            if len(username) < 3 or len(password) < 6 or not re.match(r"^\d{4}$", pin):
                return self._send_json({"ok": False, "error": "Username min 3 karakter, sandi min 6, PIN 4 angka."}, 400)

            # Register into Neon Postgres first so accounts work everywhere!
            neon_res = neon_cloud_call("register", {
                "username": username, "password": password, "name": name, "role": role, "pin": pin
            })
            if neon_res and not neon_res.get("ok") and "sudah terdaftar" in str(neon_res.get("error", "")):
                return self._send_json({"ok": False, "error": neon_res["error"]}, 409)

            USERS[username] = {"hash": _sha(password), "name": name, "role": role, "pin": pin}
            token = secrets.token_hex(24)
            user_info = {"username": username, "name": name, "role": role, "pin": pin, "avatar": ""}
            ACTIVE_TOKENS[token] = user_info
            BRIDGE.active_username = username
            return self._send_json({"ok": True, "token": token, "user": user_info})

        if path == "/api/login":
            try:
                body = self._read_json()
            except Exception:
                return self._send_json({"ok": False, "error": "JSON tidak valid"}, 400)
            username = str(body.get("username", "")).strip().lower()
            password = str(body.get("password", ""))
            rec = USERS.get(username)
            user_info = None
            if rec and rec["hash"] == _sha(password):
                user_info = {"username": username, "name": rec["name"], "role": rec["role"], "pin": rec["pin"], "avatar": rec.get("avatar", "")}
            else:
                # Check Neon Postgres cloud accounts!
                neon_res = neon_cloud_call("login", {"username": username, "password": password})
                if neon_res and neon_res.get("ok") and neon_res.get("user"):
                    u = neon_res["user"]
                    USERS[username] = {"hash": _sha(password), "name": u["name"], "role": u["role"], "pin": u["pin"], "avatar": u.get("avatar", "")}
                    user_info = u
            if not user_info:
                return self._send_json({"ok": False, "error": "Username atau password salah."}, 401)
            token = secrets.token_hex(24)
            ACTIVE_TOKENS[token] = user_info
            BRIDGE.active_username = username
            return self._send_json({"ok": True, "token": token, "user": user_info})

        if path == "/api/logout":
            auth = self.headers.get("Authorization", "")
            if auth.startswith("Bearer "):
                ACTIVE_TOKENS.pop(auth[7:].strip(), None)
            return self._send_json({"ok": True})

        # IoT-FP/AI.py direct HTTP photo push endpoint (no auth header required for ESP32/scripts)
        if path == "/api/paketproof/photo":
            length = int(self.headers.get("Content-Length", "0") or 0)
            raw = self.rfile.read(length) if length > 0 else b""
            res = BRIDGE.process_photo_bytes(raw, "M", "HTTP Upload (/api/paketproof/photo)", send_back_to_esp=False)
            return self._send_json(res, 200 if res.get("ok") else 400)

        # IoT-FP/AI.py compatible unauthenticated local control shortcuts
        if path in ("/api/capture", "/api/device/authorize", "/api/device/beep", "/api/device/reset"):
            cmd_map = {
                "/api/capture": ("C", "Snapshot manual OV7670"),
                "/api/device/authorize": ("I", "Izin ambil paket 60 detik"),
                "/api/device/beep": ("B", "Tes bunyi buzzer fisik GPIO 18"),
                "/api/device/reset": ("K", "Reset & kalibrasi ulang baseline"),
            }
            c, note = cmd_map[path]
            ok, msg = BRIDGE.send_command(c, note)
            return self._send_json({"ok": ok, "message": msg}, 200 if ok else 400)

        user = self._auth_user()
        if not user:
            return self._send_json({"ok": False, "error": "Silakan login dulu."}, 401)

        try:
            body = self._read_json()
        except Exception:
            return self._send_json({"ok": False, "error": "JSON tidak valid"}, 400)

        if path == "/api/config":
            if "rotate" in body:
                rot = int(body["rotate"]) % 360
                if rot in (0, 90, 180, 270):
                    with BRIDGE.lock:
                        BRIDGE.state["rotate"] = rot
            return self._send_json({"ok": True, "rotate": BRIDGE.state["rotate"]})

        if path == "/api/profile":
            uname = user.get("username")
            if uname in USERS:
                if body.get("name"):
                    USERS[uname]["name"] = str(body["name"]).strip()
                    user["name"] = USERS[uname]["name"]
                if body.get("role"):
                    USERS[uname]["role"] = str(body["role"]).strip()
                    user["role"] = USERS[uname]["role"]
                if body.get("pin") and re.match(r"^\d{4}$", str(body["pin"]).strip()):
                    USERS[uname]["pin"] = str(body["pin"]).strip()
                    user["pin"] = USERS[uname]["pin"]
                if body.get("password") and len(str(body["password"])) >= 6:
                    USERS[uname]["hash"] = _sha(str(body["password"]))
            return self._send_json({"ok": True, "user": user})

        if path == "/api/serial/connect":
            port = str(body.get("port", "")).strip()
            ok, msg = BRIDGE.connect(port)
            return self._send_json({"ok": ok, "message": msg, "port": BRIDGE.port_name}, 200 if ok else 400)

        if path == "/api/serial/disconnect":
            BRIDGE.disconnect()
            return self._send_json({"ok": True, "message": "Koneksi serial diputus."})

        if path == "/api/command":
            cmd = str(body.get("cmd", "")).strip().upper()
            note = str(body.get("note", "")).strip()
            ok, msg = BRIDGE.send_command(cmd, note)
            return self._send_json({"ok": ok, "message": msg}, 200 if ok else 400)

        if path == "/api/ai/feedback":
            is_pkg = bool(body.get("is_package", True))
            label = str(body.get("label", "")).strip()
            note = str(body.get("note", "")).strip()
            override = bool(body.get("override_esp", True))
            res = BRIDGE.record_feedback(is_pkg, label, note, override)
            return self._send_json(res)

        if path == "/api/ai/test-image":
            b64 = str(body.get("image_base64", "")).strip()
            if b64:
                if "," in b64:
                    b64 = b64.split(",", 1)[1]
                raw = base64.b64decode(b64)
                trig_txt = "Tes/Latih Cloud AI (Upload Foto)"
            else:
                sample = ROOT_DIR / "assets" / "cam-parcel.jpg"
                raw = sample.read_bytes()
                trig_txt = "Tes Cloud AI (Foto Paket Contoh)"
            res = BRIDGE.process_photo_bytes(raw, "M", trig_txt, send_back_to_esp=False)
            return self._send_json(res, 200 if res.get("ok") else 400)

        return self._send_json({"ok": False, "error": "Endpoint tidak ditemukan"}, 404)


def main():
    parser = argparse.ArgumentParser(description="PaketProof Unified Bridge + Cloud Vision AI + Viterbi Repair")
    parser.add_argument("--port", default="", help="COM port ESP32 (opsional, misal COM5)")
    parser.add_argument("--http-port", type=int, default=int(ENV.get("PAKETPROOF_PORT", "5000")))
    parser.add_argument("--rotate", type=int, choices=[0, 90, 180, 270], default=int(ENV.get("PAKETPROOF_ROTATE", "0") or 0))
    args = parser.parse_args()

    with BRIDGE.lock:
        BRIDGE.state["rotate"] = args.rotate

    if args.port:
        ok, msg = BRIDGE.connect(args.port)
        print(f"[SERIAL] {msg}")
    else:
        ok, msg = BRIDGE.connect("")
        print(f"[SERIAL] Auto-connect: {msg}")

    server = ThreadingHTTPServer(("0.0.0.0", args.http_port), Handler)
    print("=== PaketProof Unified Bridge + Cloud AI (Selaras GitHub RAVEN-031/IoT-FP) ===")
    print(f"Dashboard Lokal : http://localhost:{args.http_port}")
    print("Dashboard Cloud : https://paketproof.vercel.app (otomatis terhubung ke bridge ini)")
    print(f"Cloud Vision AI : {ENV.get('ARILO_BASE_URL', 'https://api.arilo.id/v1')} ({ENV.get('ARILO_MODEL', 'deepseek-v4.1-flash')})")
    print(f"OV7670 Repair   : 2-State Viterbi PCLK Phase-Fix + Median3x3 + Rotate {args.rotate} deg")
    print(f"MQTT Broker     : {MQTT_BROKER}:{MQTT_PORT} ({TOPIC_STATE}, {TOPIC_AI_DETECT}, {TOPIC_ALERT})")
    print("Database Cloud  : Neon Postgres (tersinkron otomatis)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nMenutup server...")
        BRIDGE.disconnect()
        server.server_close()


if __name__ == "__main__":
    main()
