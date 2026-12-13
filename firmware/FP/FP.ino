#include <math.h>
#include <string.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include "driver/ledc.h"
#include "OV7670.h"
#include "BMP.h"

// ================= KONFIGURASI WI-FI & VERCEL DIRECT =================
// Isi WIFI_SSID & WIFI_PASSWORD untuk mengirim foto & telemetri langsung ke Vercel tanpa AI.py.
// Saat tetap "YOUR_WIFI_SSID", ESP32 otomatis berjalan di mode USB Serial (AI.py).
#define ENABLE_CLOUD_WIFI 1
const char* WIFI_SSID     = "ITS-WIFI-TW2";
const char* WIFI_PASSWORD = "itssurabaya";
const char* CLOUD_HOST    = "paketproof.vercel.app";
const uint16_t CLOUD_PORT = 443;
const char* DEVICE_ID     = "paketproof-01";
const unsigned long CLOUD_TELEMETRY_MS = 2000;

// ================= PIN HC-SR04 & BUZZER =================
int trigPin = 5;
int echoPin = 17;
bool ultrasonicFound = false;
#define BUZZER_PIN 18

// ================= PIN KAMERA OV7670 =================
const int SIOD  = 21; // SDA
const int SIOC  = 22; // SCL
const int VSYNC = 25;
const int HREF  = 23;
const int XCLK  = 4;  // MCLK
const int PCLK  = 19;
const int D0    = 26;
const int D1    = 35;
const int D2    = 27;
const int D3    = 34;
const int D4    = 33;
const int D5    = 39;
const int D6    = 32;
const int D7    = 36;

// ================= KONFIGURASI USB SERIAL =================
const uint32_t SERIAL_BAUD = 460800;
const uint8_t FRAME_MAGIC_V2[8] = {0xAA, 0x55, 'P', 'K', 'P', '2', '\r', '\n'};
const uint8_t STAT_MAGIC[8]     = {0xAA, 0x55, 'S', 'T', 'A', 'T', '\r', '\n'};

// ================= PARAMETER DETEKSI PAKETPROOF (RESPON CEPAT & ALARM NYARING) =================
const float SELISIH_PAKET_CM           = 4.0;   // Sensitif untuk paket tipis maupun kardus
const float HILANG_NAIK_CM             = 4.5;   // Jika jarak naik >= 4.5 cm dari posisi paket awal -> paket dianggap HILANG!
const float GESER_CM                   = 2.0;   // Jika paket bergeser >= 2.0 cm saat dijaga -> otomatis foto bukti geser!
const float MAX_BASELINE_CM            = 120.0; // Empty distance beyond this (or OOR/0) -> zero-baseline mode
const float OPEN_AIR_TRIGGER_CM        = 35.0;  // Object trigger distance when baseline == 0 (open-air)
const float GERAK_TOLERANSI_CM         = 10.0;  // Tidak perlu tunggu diam lama
const unsigned long STABIL_MS          = 120;   // INSTAN: begitu benda terdeteksi (~0.12 dtk) langsung jepret foto!
const unsigned long HILANG_DEBOUNCE_MS = 100;   // INSTAN: begitu paket diangkat (~0.1 dtk) langsung bunyi alarm 25 detik!
const unsigned long GESER_COOLDOWN_MS  = 3500;  // Jeda antar foto paket bergeser agar tidak spam
const unsigned long LIVE_INTERVAL_MS   = 1200;  // CCTV Live nyala terus tiap ~1.2 detik via Wi-Fi
const unsigned long VERIFY_TIMEOUT_MS  = 4000;  // Maksimal 4 dtk tunggu AI, setelah itu otomatis aktifkan proteksi
const unsigned long IZIN_TIMEOUT_MS    = 60000;
const unsigned long ALARM_DURASI_MS    = 25000; // Alarm nyaring penuh 25 detik!
const unsigned long TELEMETRY_MS       = 400;

enum SystemState {
  STATE_STANDBY,
  STATE_DETECTING,
  STATE_VERIFYING,
  STATE_REJECTED_WAIT,
  STATE_PROTECTED,
  STATE_AUTHORIZED,
  STATE_ALARM
};

SystemState currentState = STATE_STANDBY;
float jarakBaseline = 0.0;
float jarakStabilRef = 0.0;
float jarakPaketAwal = 0.0;
float jarakTerakhirSnap = 0.0;

unsigned long waktuMulaiDeteksi    = 0;
unsigned long waktuVerifikasiMulai = 0;
unsigned long waktuIzinMulai       = 0;
unsigned long waktuAlarmMulai      = 0;
unsigned long waktuHilangMulai     = 0;
unsigned long waktuGeserTerakhir   = 0;
unsigned long waktuLiveMulai       = 0;
unsigned long waktuLiveFrame       = 0;
unsigned long waktuTelemetry       = 0;
unsigned long waktuCloudTelemetry  = 0;
bool trackingHilang                = false;
bool liveStreamOn                  = true;  // Default ON: kamera selalu live terus seperti CCTV!
bool cloudTelemetryDirty           = false;
bool cameraReady                   = false;

OV7670 *camera;
unsigned char bmpHeader[BMP::headerSize];

// ================= BUZZER (LEDC LOW_SPEED_MODE TIMER 1 / CH 1) =================
// Terpisah dari XClk.cpp yang memakai LEDC_HIGH_SPEED_MODE / TIMER 0 / CH 0.
static const ledc_mode_t BUZZER_MODE       = LEDC_LOW_SPEED_MODE;
static const ledc_timer_t BUZZER_TIMER     = LEDC_TIMER_1;
static const ledc_channel_t BUZZER_CHANNEL = LEDC_CHANNEL_1;
static uint32_t buzzerCurrentFreq = 0;

void buzzerInit() {
  ledc_timer_config_t tconf = {};
  tconf.speed_mode      = BUZZER_MODE;
  tconf.duty_resolution = LEDC_TIMER_10_BIT;
  tconf.timer_num       = BUZZER_TIMER;
  tconf.freq_hz         = 2000;
  tconf.clk_cfg         = LEDC_USE_APB_CLK;
  ledc_timer_config(&tconf);

  ledc_channel_config_t cconf = {};
  cconf.gpio_num   = BUZZER_PIN;
  cconf.speed_mode = BUZZER_MODE;
  cconf.channel    = BUZZER_CHANNEL;
  cconf.intr_type  = LEDC_INTR_DISABLE;
  cconf.timer_sel  = BUZZER_TIMER;
  cconf.duty       = 0;
  cconf.hpoint     = 0;
  ledc_channel_config(&cconf);
  buzzerCurrentFreq = 0;
}

void buzzerFullHigh() {
  // 100% DC HIGH -> bikin Active Buzzer bunyi di volume MAKSIMAL!
  ledc_set_duty(BUZZER_MODE, BUZZER_CHANNEL, 1023);
  ledc_update_duty(BUZZER_MODE, BUZZER_CHANNEL);
  buzzerCurrentFreq = 1;
}

void buzzerTone(uint32_t freqHz) {
  if (freqHz == 0) {
    if (buzzerCurrentFreq != 0) {
      ledc_set_duty(BUZZER_MODE, BUZZER_CHANNEL, 0);
      ledc_update_duty(BUZZER_MODE, BUZZER_CHANNEL);
      buzzerCurrentFreq = 0;
    }
    return;
  }
  if (buzzerCurrentFreq != freqHz) {
    ledc_set_freq(BUZZER_MODE, BUZZER_TIMER, freqHz);
    buzzerCurrentFreq = freqHz;
  }
  ledc_set_duty(BUZZER_MODE, BUZZER_CHANNEL, 512);
  ledc_update_duty(BUZZER_MODE, BUZZER_CHANNEL);
}

void buzzerOff() {
  buzzerTone(0);
}

void playToneStep(uint32_t freqHz, unsigned long onMs, unsigned long pauseMs = 0) {
  // Bunyi keras baik untuk Active Buzzer (DC HIGH) maupun Passive Buzzer (PWM)
  buzzerFullHigh();
  delay(onMs / 2);
  buzzerTone(freqHz);
  delay(onMs - (onMs / 2));
  buzzerOff();
  if (pauseMs > 0) delay(pauseMs);
}

void buzzerReady() {
  playToneStep(1047, 70, 35);
  playToneStep(1319, 70, 35);
  playToneStep(1568, 110, 0);
}

void buzzerSnap() {
  playToneStep(2400, 45, 0);
}

void buzzerVerified() {
  playToneStep(1500, 80, 50);
  playToneStep(2400, 140, 0);
}

void buzzerRejected() {
  playToneStep(700, 140, 60);
  playToneStep(420, 240, 0);
}

void buzzerAuthorized() {
  playToneStep(1800, 60, 45);
  playToneStep(2200, 60, 45);
  playToneStep(2600, 100, 0);
}

void buzzerPickupDone() {
  playToneStep(2000, 70, 45);
  playToneStep(1400, 100, 0);
}

void buzzerRearm() {
  playToneStep(1800, 120, 0);
}

void tickAlarmSiren() {
  if (currentState != STATE_ALARM) return;
  // Pola sirine dual-mode: DC HIGH 100% (Active Buzzer maksimal) + 2800 Hz PWM (Passive Buzzer maksimal) + jeda singkat
  unsigned long phase = (millis() / 160) % 3;
  if (phase == 0) {
    buzzerFullHigh();
  } else if (phase == 1) {
    buzzerTone(2800);
  } else {
    buzzerOff();
  }
}

// ================= SENSOR ULTRASONIK HC-SR04 =================
float pingPairCm(int tPin, int ePin, unsigned long timeoutUs = 30000) {
  digitalWrite(tPin, LOW);
  delayMicroseconds(2);
  digitalWrite(tPin, HIGH);
  delayMicroseconds(10);
  digitalWrite(tPin, LOW);

  long duration = pulseIn(ePin, HIGH, timeoutUs);
  if (duration == 0 && digitalRead(ePin) == HIGH) {
    // Recover HC-SR04 clones that latch ECHO HIGH permanently after a timeout
    pinMode(ePin, OUTPUT);
    digitalWrite(ePin, LOW);
    delay(2);
    pinMode(ePin, INPUT);
  }
  float distance = (duration * 0.0343f) / 2.0f;
  if (duration == 0 || distance < 2.0f || distance > 400.0f) return 0.0f;
  return distance;
}

float bacaJarakTunggalCm() {
  return pingPairCm(trigPin, echoPin, 30000);
}

bool testUltrasonicPair(int tPin, int ePin) {
  pinMode(tPin, OUTPUT);
  digitalWrite(tPin, LOW);
  pinMode(ePin, INPUT);
  delayMicroseconds(50);

  float d1 = pingPairCm(tPin, ePin, 15000);
  if (d1 > 2.0f) {
    delay(35);
    float d2 = pingPairCm(tPin, ePin, 15000);
    if (d2 > 2.0f && fabsf(d1 - d2) <= 6.0f) {
      trigPin = tPin;
      echoPin = ePin;
      ultrasonicFound = true;
      return true;
    }
  }
  pinMode(tPin, INPUT);
  return false;
}

bool deteksiPinUltrasonik() {
  // Free GPIOs excluding OV7670, buzzer (18), UART0 (1,3), and SPI flash (6..11)
  const int candidates[] = {5, 17, 16, 15, 13, 14, 2, 12};
  const int n = sizeof(candidates) / sizeof(candidates[0]);

  if (testUltrasonicPair(5, 17)) return true;
  if (testUltrasonicPair(17, 5)) return true;

  for (int i = 0; i < n; i++) {
    for (int j = 0; j < n; j++) {
      if (i == j) continue;
      int tPin = candidates[i];
      int ePin = candidates[j];
      if ((tPin == 5 && ePin == 17) || (tPin == 17 && ePin == 5)) continue;
      if (testUltrasonicPair(tPin, ePin)) return true;
    }
  }

  trigPin = 5;
  echoPin = 17;
  pinMode(trigPin, OUTPUT);
  digitalWrite(trigPin, LOW);
  pinMode(echoPin, INPUT);
  ultrasonicFound = false;
  return false;
}

float bacaJarakMedianCm() {
  float vals[3];
  int count = 0;
  for (int i = 0; i < 3; i++) {
    float d = bacaJarakTunggalCm();
    if (d > 0.0f) {
      vals[count++] = d;
    }
    if (i < 2) delay(12);
  }
  if (count < 2) return 0.0f;

  for (int i = 1; i < count; i++) {
    float key = vals[i];
    int j = i - 1;
    while (j >= 0 && vals[j] > key) {
      vals[j + 1] = vals[j];
      j--;
    }
    vals[j + 1] = key;
  }
  return vals[count / 2];
}

void kalibrasiBaseline() {
  float total = 0.0f;
  int valid = 0;
  for (int i = 0; i < 7; i++) {
    float d = bacaJarakMedianCm();
    // Abaikan pembacaan terlalu dekat (< 10 cm) agar tangan/objek tak sengaja tidak merusak baseline kosong
    if (d >= 10.0f && d <= MAX_BASELINE_CM) {
      total += d;
      valid++;
    }
    delay(30);
  }
  jarakBaseline = (valid >= 4) ? (total / valid) : 0.0f;
}

bool deteksiObjek(float jarak) {
  if (jarak <= 0.0f) return false;
  if (jarakBaseline <= 0.0f) {
    return jarak <= OPEN_AIR_TRIGGER_CM;
  }
  return (jarakBaseline - jarak) >= SELISIH_PAKET_CM;
}

// Cek apakah paket yang sudah terkunci masih berada di kotak (tahan terhadap baseline kurang pas)
bool paketMasihAda(float jarak) {
  if (jarak <= 0.0f) return false;
  if (!deteksiObjek(jarak)) return false;
  if (jarakPaketAwal > 0.0f && jarak >= (jarakPaketAwal + HILANG_NAIK_CM)) {
    return false;
  }
  return true;
}

// ================= PROTOKOL USB SERIAL BINER =================
const char* stateToString(SystemState st) {
  switch (st) {
    case STATE_STANDBY:       return "STANDBY";
    case STATE_DETECTING:     return "DETECTING";
    case STATE_VERIFYING:     return "VERIFYING";
    case STATE_REJECTED_WAIT: return "REJECTED_WAIT";
    case STATE_PROTECTED:     return "PROTECTED";
    case STATE_AUTHORIZED:    return "AUTHORIZED";
    case STATE_ALARM:         return "ALARM";
    default:                  return "UNKNOWN";
  }
}

void sendTelemetry(float jarak) {
  char jsonBuf[400];
  float delta = 0.0f;
  if (jarak > 0.0f) {
    if (jarakBaseline <= 0.0f) {
      delta = (jarak < OPEN_AIR_TRIGGER_CM) ? (OPEN_AIR_TRIGGER_CM - jarak) : 0.0f;
    } else {
      delta = jarakBaseline - jarak;
    }
  }
  int len = snprintf(
    jsonBuf,
    sizeof(jsonBuf),
    "{\"state\":\"%s\",\"dist\":%.1f,\"baseline\":%.1f,\"delta\":%.1f,\"trig\":%d,\"echo\":%d,\"sensor_ok\":%s,\"cam_ok\":%s,\"vsync_ok\":%s,\"frame_ok\":%s,\"blocks\":%d,\"pid\":%u,\"com7\":%u,\"com14\":%u,\"com15\":%u,\"siod\":%d,\"sioc\":%d,\"heap_kb\":%lu}",
    stateToString(currentState),
    jarak,
    jarakBaseline,
    delta,
    trigPin,
    echoPin,
    ultrasonicFound ? "true" : "false",
    cameraReady ? "true" : "false",
    (camera && camera->hasVsync()) ? "true" : "false",
    I2SCamera::lastFrameOk ? "true" : "false",
    (int)I2SCamera::lastBlocksReceived,
    (unsigned int)(camera ? camera->regPid() : 0),
    (unsigned int)(camera ? camera->regCom7() : 0),
    (unsigned int)(camera ? camera->regCom14() : 0),
    (unsigned int)(camera ? camera->regCom15() : 0),
    camera ? camera->siodPin() : SIOD,
    camera ? camera->siocPin() : SIOC,
    (unsigned long)(ESP.getFreeHeap() / 1024)
  );
  if (len <= 0 || len >= (int)sizeof(jsonBuf)) return;

  uint16_t jsonLen = (uint16_t)len;
  uint8_t lenBytes[2] = {
    (uint8_t)(jsonLen & 0xFF),
    (uint8_t)((jsonLen >> 8) & 0xFF)
  };

  Serial.write(STAT_MAGIC, sizeof(STAT_MAGIC));
  Serial.write(lenBytes, sizeof(lenBytes));
  Serial.write((const uint8_t*)jsonBuf, jsonLen);
  Serial.flush();
}

void writeCurrentFrameSerialV2(char triggerCode) {
  uint32_t frameSize = (uint32_t)(camera->xres * camera->yres * 2);
  uint32_t totalSize = (uint32_t)BMP::headerSize + frameSize;

  uint8_t sizeBytes[4] = {
    (uint8_t)(totalSize & 0xFF),
    (uint8_t)((totalSize >> 8) & 0xFF),
    (uint8_t)((totalSize >> 16) & 0xFF),
    (uint8_t)((totalSize >> 24) & 0xFF)
  };

  Serial.write(FRAME_MAGIC_V2, sizeof(FRAME_MAGIC_V2));
  Serial.write((uint8_t)triggerCode);
  Serial.write(sizeBytes, sizeof(sizeBytes));
  Serial.write(bmpHeader, BMP::headerSize);

  const size_t chunkSize = 1024;
  size_t sent = 0;
  while (sent < (size_t)frameSize) {
    size_t toSend = min(chunkSize, (size_t)frameSize - sent);
    Serial.write(camera->frame + sent, toSend);
    sent += toSend;
    yield();
  }
  Serial.flush();
}

// ================= WI-FI & HTTPS DIRECT KE VERCEL =================
bool wifiConfigured() {
#if ENABLE_CLOUD_WIFI
  return (WIFI_SSID[0] != '\0') && (strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0);
#else
  return false;
#endif
}

bool wifiEnsureConnected(unsigned long waitMs) {
  if (!wifiConfigured()) return false;
  if (WiFi.status() == WL_CONNECTED) return true;

  static bool wifiStarted = false;
  static unsigned long lastReconnectAttempt = 0;
  unsigned long now = millis();

  if (!wifiStarted) {
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);
    WiFi.setTxPower(WIFI_POWER_15dBm);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    wifiStarted = true;
    lastReconnectAttempt = now;
  } else if (now - lastReconnectAttempt >= 15000) {
    WiFi.disconnect();
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    lastReconnectAttempt = now;
  }

  unsigned long start = millis();
  while (waitMs > 0 && WiFi.status() != WL_CONNECTED && (millis() - start) < waitMs) {
    delay(100);
  }
  return WiFi.status() == WL_CONNECTED;
}

int httpReadResponseBody(WiFiClientSecure& client, char* outBuf, size_t outSize, unsigned long timeoutMs) {
  if (outSize == 0) return -1;
  outBuf[0] = '\0';

  unsigned long start = millis();
  bool headersDone = false;
  int tailMatch = 0;
  int httpStatus = 0;
  char statusLine[48];
  size_t statusIdx = 0;
  bool statusLineDone = false;
  size_t bodyLen = 0;

  while ((client.connected() || client.available()) && (millis() - start) < timeoutMs) {
    tickAlarmSiren();
    if (!client.available()) {
      delay(5);
      continue;
    }
    int b = client.read();
    if (b < 0) break;
    char ch = (char)b;

    if (!statusLineDone) {
      if (ch == '\r') {
        // ignore CR
      } else if (ch == '\n') {
        statusLine[statusIdx] = '\0';
        statusLineDone = true;
        char* sp = strchr(statusLine, ' ');
        if (sp) httpStatus = atoi(sp + 1);
      } else if (statusIdx + 1 < sizeof(statusLine)) {
        statusLine[statusIdx++] = ch;
      }
    }

    if (!headersDone) {
      if ((tailMatch == 0 && ch == '\r') ||
          (tailMatch == 1 && ch == '\n') ||
          (tailMatch == 2 && ch == '\r') ||
          (tailMatch == 3 && ch == '\n')) {
        tailMatch++;
        if (tailMatch == 4) headersDone = true;
      } else if (ch == '\r') {
        tailMatch = 1;
      } else {
        tailMatch = 0;
      }
    } else if (bodyLen + 1 < outSize) {
      outBuf[bodyLen++] = ch;
    }
  }
  outBuf[bodyLen] = '\0';
  return httpStatus;
}

bool extractJsonStringField(const char* json, const char* key, char* outBuf, size_t outSize) {
  if (!json || !key || outSize == 0) return false;
  outBuf[0] = '\0';
  char pattern[40];
  snprintf(pattern, sizeof(pattern), "\"%s\":\"", key);
  const char* pos = strstr(json, pattern);
  if (!pos) return false;
  pos += strlen(pattern);
  size_t idx = 0;
  while (*pos && *pos != '"' && idx + 1 < outSize) {
    outBuf[idx++] = *pos++;
  }
  outBuf[idx] = '\0';
  return true;
}

char cloudUploadCurrentFrame(char triggerCode, float jarakSekarang) {
  if (WiFi.status() != WL_CONNECTED) return 0;

  uint32_t frameSize = (uint32_t)(camera->xres * camera->yres * 2);
  uint32_t totalSize = (uint32_t)BMP::headerSize + frameSize;

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout((triggerCode == 'A' || triggerCode == 'M') ? 10 : (triggerCode == 'L' ? 4 : 8));
  if (!client.connect(CLOUD_HOST, CLOUD_PORT)) {
    return 0;
  }

  char hdr[320];
  int hdrLen = snprintf(
    hdr,
    sizeof(hdr),
    "POST /api/esp?action=photo&trigger=%c&device_id=%s&dist=%.1f&baseline=%.1f HTTP/1.0\r\n"
    "Host: %s\r\n"
    "Content-Type: application/octet-stream\r\n"
    "Content-Length: %lu\r\n"
    "Connection: close\r\n\r\n",
    triggerCode,
    DEVICE_ID,
    jarakSekarang,
    jarakBaseline,
    CLOUD_HOST,
    (unsigned long)totalSize
  );
  if (hdrLen <= 0 || hdrLen >= (int)sizeof(hdr)) {
    client.stop();
    return 0;
  }

  client.write((const uint8_t*)hdr, (size_t)hdrLen);
  client.write((const uint8_t*)bmpHeader, (size_t)BMP::headerSize);

  const size_t chunkSize = 1024;
  size_t sent = 0;
  while (sent < (size_t)frameSize && client.connected()) {
    tickAlarmSiren();
    size_t toSend = min(chunkSize, (size_t)frameSize - sent);
    size_t written = client.write(camera->frame + sent, toSend);
    if (written == 0) break;
    sent += written;
    yield();
  }
  client.flush();

  char respBody[384];
  int status = httpReadResponseBody(
    client,
    respBody,
    sizeof(respBody),
    (triggerCode == 'A' || triggerCode == 'M') ? 9500 : (triggerCode == 'L' ? 4000 : 8000)
  );
  client.stop();

  if (status < 200 || status >= 300) return 0;

  char verdict[8];
  if (extractJsonStringField(respBody, "verdict", verdict, sizeof(verdict)) && verdict[0] != '\0') {
    return verdict[0];
  }
  return 0;
}

void executeCommandChar(char cmd, float jarakSekarang);

void cloudSendTelemetryAndPoll(float jarak) {
  if (!wifiEnsureConnected(0)) return;

  float delta = 0.0f;
  if (jarak > 0.0f) {
    if (jarakBaseline <= 0.0f) {
      delta = (jarak < OPEN_AIR_TRIGGER_CM) ? (OPEN_AIR_TRIGGER_CM - jarak) : 0.0f;
    } else {
      delta = jarakBaseline - jarak;
    }
  }

  char jsonBody[288];
  String ipStr = WiFi.localIP().toString();
  int bodyLen = snprintf(
    jsonBody,
    sizeof(jsonBody),
    "{\"state\":\"%s\",\"dist\":%.1f,\"baseline\":%.1f,\"delta\":%.1f,"
    "\"trig\":%d,\"echo\":%d,\"sensor_ok\":%s,\"cam_ok\":%s,\"heap_kb\":%lu,"
    "\"rssi\":%d,\"ip\":\"%s\"}",
    stateToString(currentState),
    jarak,
    jarakBaseline,
    delta,
    trigPin,
    echoPin,
    ultrasonicFound ? "true" : "false",
    cameraReady ? "true" : "false",
    (unsigned long)(ESP.getFreeHeap() / 1024),
    (int)WiFi.RSSI(),
    ipStr.c_str()
  );
  if (bodyLen <= 0 || bodyLen >= (int)sizeof(jsonBody)) return;

  WiFiClientSecure client;
  client.setInsecure();
  client.setTimeout(3);
  if (!client.connect(CLOUD_HOST, CLOUD_PORT)) return;

  char hdr[256];
  int hdrLen = snprintf(
    hdr,
    sizeof(hdr),
    "POST /api/esp?action=telemetry&device_id=%s HTTP/1.0\r\n"
    "Host: %s\r\n"
    "Content-Type: application/json\r\n"
    "Content-Length: %d\r\n"
    "Connection: close\r\n\r\n",
    DEVICE_ID,
    CLOUD_HOST,
    bodyLen
  );
  if (hdrLen <= 0 || hdrLen >= (int)sizeof(hdr)) {
    client.stop();
    return;
  }

  client.write((const uint8_t*)hdr, (size_t)hdrLen);
  client.write((const uint8_t*)jsonBody, (size_t)bodyLen);
  client.flush();

  char respBody[256];
  int status = httpReadResponseBody(client, respBody, sizeof(respBody), 3500);
  client.stop();

  if (status < 200 || status >= 300) return;

  char cmds[16];
  if (extractJsonStringField(respBody, "cmds", cmds, sizeof(cmds))) {
    for (size_t i = 0; cmds[i] != '\0'; i++) {
      executeCommandChar(cmds[i], jarak);
    }
  }
}

void captureAndDispatchFrame(char triggerCode, float jarakSekarang) {
  bool sccbOk = camera->checkAndEnsureMode(true);
  // Mode CCTV Live pakai 1 frame cepat agar mulus terus; foto penting (Masuk/Geser/Hilang/Manual) pakai 5 frame settle AEC/AGC
  int settleFrames = (triggerCode == 'L') ? 1 : 5;
  bool frameOk = false;
  for (int f = 0; f < settleFrames; f++) {
    tickAlarmSiren();
    frameOk = camera->oneFrame();
    if (!frameOk) break;
  }
  cameraReady = sccbOk && frameOk;
  if (!frameOk) {
    sendTelemetry(jarakSekarang);
    cloudTelemetryDirty = true;
    return;
  }
  writeCurrentFrameSerialV2(triggerCode);
  if (wifiEnsureConnected(1500)) {
    char verdict = cloudUploadCurrentFrame(triggerCode, jarakSekarang);
    if (verdict == 'V' || verdict == 'R') {
      executeCommandChar(verdict, jarakSekarang);
    }
  }
}

void setState(SystemState nextState, float jarak) {
  if (currentState != nextState) {
    currentState = nextState;
    trackingHilang = false;
    sendTelemetry(jarak);
    waktuTelemetry = millis();
    cloudTelemetryDirty = true;
  }
}

bool cekHilangStabil(bool adaObjek, unsigned long sekarang) {
  if (adaObjek) {
    trackingHilang = false;
    return false;
  }
  if (!trackingHilang) {
    trackingHilang = true;
    waktuHilangMulai = sekarang;
    return false;
  }
  return (sekarang - waktuHilangMulai) >= HILANG_DEBOUNCE_MS;
}

void executeCommandChar(char cmd, float jarakSekarang) {
  if (cmd == 'V' || cmd == 'v') {
    if (currentState == STATE_VERIFYING || currentState == STATE_REJECTED_WAIT) {
      if (jarakPaketAwal <= 0.0f && jarakSekarang > 0.0f) {
        jarakPaketAwal = jarakSekarang;
        jarakTerakhirSnap = jarakSekarang;
      }
      setState(STATE_PROTECTED, jarakSekarang);
      buzzerVerified();
    }
  } else if (cmd == 'R' || cmd == 'r') {
    if (currentState == STATE_VERIFYING || currentState == STATE_PROTECTED) {
      setState(STATE_REJECTED_WAIT, jarakSekarang);
      buzzerRejected();
    }
  } else if (cmd == 'i' || cmd == 'I') {
    if (currentState == STATE_PROTECTED ||
        currentState == STATE_ALARM ||
        currentState == STATE_VERIFYING) {
      buzzerOff();
      waktuIzinMulai = millis();
      setState(STATE_AUTHORIZED, jarakSekarang);
      buzzerAuthorized();
    }
  } else if (cmd == 'c' || cmd == 'C') {
    captureAndDispatchFrame('M', jarakSekarang);
  } else if (cmd == 'l' || cmd == 'L') {
    liveStreamOn = true;
    waktuLiveMulai = millis();
    waktuLiveFrame = 0; // Langsung ambil frame live pertama
  } else if (cmd == 's' || cmd == 'S') {
    liveStreamOn = false;
  } else if (cmd == 'b' || cmd == 'B') {
    if (currentState != STATE_ALARM) {
      buzzerReady();
    }
  } else if (cmd == 'k' || cmd == 'K') {
    buzzerOff();
    if (!ultrasonicFound) {
      deteksiPinUltrasonik();
    }
    kalibrasiBaseline();
    jarakPaketAwal = 0.0f;
    jarakTerakhirSnap = 0.0f;
    currentState = STATE_STANDBY;
    trackingHilang = false;
    sendTelemetry(jarakBaseline);
    waktuTelemetry = millis();
    cloudTelemetryDirty = true;
    buzzerReady();
    // Langsung ambil foto otomatis setelah kalibrasi ulang sebagai kondisi referensi kotak
    captureAndDispatchFrame('K', jarakBaseline);
  }
}

void handleIncomingCommands(float jarakSekarang) {
  while (Serial.available() > 0) {
    char cmd = (char)Serial.read();
    executeCommandChar(cmd, jarakSekarang);
  }
}

// ================= SETUP & LOOP =================
void setup() {
  Serial.begin(SERIAL_BAUD);
  delay(300);

  camera = new OV7670(
    OV7670::Mode::QQVGA_RGB565,
    SIOD, SIOC, VSYNC, HREF, XCLK, PCLK,
    D0, D1, D2, D3, D4, D5, D6, D7
  );
  buzzerInit();

  memset(bmpHeader, 0, BMP::headerSize);
  BMP::construct16BitHeader(bmpHeader, camera->xres, camera->yres);
  delay(250);
  bool firstFrameOk = false;
  for (int w = 0; w < 3; w++) {
    firstFrameOk = camera->oneFrame();
    if (!firstFrameOk) break;
  }

  deteksiPinUltrasonik();
  kalibrasiBaseline();
  if (wifiConfigured()) {
    wifiEnsureConnected(8000);
  }
  bool sccbOk = camera->checkAndEnsureMode(true);
  if (sccbOk && !firstFrameOk) {
    firstFrameOk = camera->oneFrame();
  }
  cameraReady = sccbOk && firstFrameOk;
  buzzerReady();
  sendTelemetry(jarakBaseline);
  waktuTelemetry = millis();
  if (WiFi.status() == WL_CONNECTED) {
    cloudSendTelemetryAndPoll(jarakBaseline);
    waktuCloudTelemetry = millis();
  }
}

void loop() {
  float jarak = (currentState == STATE_ALARM) ? 0.0f : bacaJarakMedianCm();
  handleIncomingCommands(jarak);

  unsigned long sekarang = millis();

  if (currentState == STATE_ALARM) {
    // Sirine resonansi puncak 3100 Hz / 2400 Hz (paling nyaring di buzzer 12 mm!)
    tickAlarmSiren();
    if (sekarang - waktuAlarmMulai >= ALARM_DURASI_MS) {
      buzzerOff();
      kalibrasiBaseline();
      jarakPaketAwal = 0.0f;
      jarakTerakhirSnap = 0.0f;
      setState(STATE_STANDBY, jarakBaseline);
    }
  } else {
    bool adaObjek = deteksiObjek(jarak);
    bool masihAdaPaket = paketMasihAda(jarak);

    switch (currentState) {
      case STATE_STANDBY:
        buzzerOff();
        jarakPaketAwal = 0.0f;
        jarakTerakhirSnap = 0.0f;
        if (adaObjek) {
          waktuMulaiDeteksi = sekarang;
          jarakStabilRef = jarak;
          setState(STATE_DETECTING, jarak);
        }
        break;

      case STATE_DETECTING:
        if (!adaObjek) {
          setState(STATE_STANDBY, jarak);
        } else if (sekarang - waktuMulaiDeteksi >= STABIL_MS) {
          // Kunci jarak awal paket lalu langsung jepret & kirim foto tanpa perlu klik tombol!
          jarakPaketAwal = jarak;
          jarakTerakhirSnap = jarak;
          waktuGeserTerakhir = sekarang;
          setState(STATE_VERIFYING, jarak);
          waktuVerifikasiMulai = sekarang;
          buzzerSnap();
          captureAndDispatchFrame('A', jarak);
        }
        break;

      case STATE_VERIFYING:
        buzzerOff();
        if (cekHilangStabil(masihAdaPaket, sekarang)) {
          // Jika benda berada di kotak >= 0.35 dtk lalu langsung diambil sebelum AI selesai, tetap bunyikan alarm 25 dtk & foto bukti!
          if (sekarang - waktuVerifikasiMulai >= 350) {
            waktuAlarmMulai = sekarang;
            setState(STATE_ALARM, jarak);
            tickAlarmSiren();
            captureAndDispatchFrame('T', jarak);
          } else {
            jarakPaketAwal = 0.0f;
            setState(STATE_STANDBY, jarak);
          }
        } else if (sekarang - waktuVerifikasiMulai >= VERIFY_TIMEOUT_MS) {
          // Fail-safe: aktifkan proteksi jika server AI belum merespons
          setState(STATE_PROTECTED, jarak);
          buzzerRearm();
        }
        break;

      case STATE_REJECTED_WAIT:
        buzzerOff();
        if (cekHilangStabil(adaObjek, sekarang)) {
          jarakPaketAwal = 0.0f;
          setState(STATE_STANDBY, jarak);
        }
        break;

      case STATE_PROTECTED:
        buzzerOff();
        if (cekHilangStabil(masihAdaPaket, sekarang)) {
          // PAKET HILANG / DIAMBIL TANPA IZIN -> langsung sirine 25 detik penuh + foto bukti pencurian!
          waktuAlarmMulai = sekarang;
          setState(STATE_ALARM, jarak);
          tickAlarmSiren();
          captureAndDispatchFrame('T', jarak);
        } else if (jarak > 0.0f && jarakTerakhirSnap > 0.0f &&
                   fabsf(jarak - jarakTerakhirSnap) >= GESER_CM &&
                   (sekarang - waktuGeserTerakhir >= GESER_COOLDOWN_MS)) {
          // PAKET BERGESER / TERSENTUH -> otomatis foto bukti pergeseran!
          jarakTerakhirSnap = jarak;
          waktuGeserTerakhir = sekarang;
          buzzerSnap();
          captureAndDispatchFrame('G', jarak);
        }
        break;

      case STATE_AUTHORIZED:
        buzzerOff();
        if (cekHilangStabil(masihAdaPaket, sekarang)) {
          buzzerPickupDone();
          captureAndDispatchFrame('P', jarak);
          delay(800);
          kalibrasiBaseline();
          jarakPaketAwal = 0.0f;
          jarakTerakhirSnap = 0.0f;
          setState(STATE_STANDBY, jarakBaseline);
        } else if (sekarang - waktuIzinMulai >= IZIN_TIMEOUT_MS) {
          setState(STATE_PROTECTED, jarak);
          buzzerRearm();
        }
        break;

      case STATE_ALARM:
        break;
    }

    // Kamera CCTV Live: nyala terus tiap ~1.2 detik (hanya update tampilan live, tidak masuk Riwayat user)
    if (liveStreamOn && currentState != STATE_DETECTING && currentState != STATE_ALARM &&
        (waktuLiveFrame == 0 || (sekarang - waktuLiveFrame >= LIVE_INTERVAL_MS))) {
      waktuLiveFrame = sekarang;
      captureAndDispatchFrame('L', jarak);
    }
  }

  sekarang = millis();
  if (sekarang - waktuTelemetry >= TELEMETRY_MS) {
    waktuTelemetry = sekarang;
    sendTelemetry(jarak);
  }

  // Jangan biarkan HTTPS telemetry memblokir saat sedang mendeteksi objek supaya jepretan foto langsung instan!
  unsigned long cloudInterval = (currentState == STATE_ALARM) ? 2500 : CLOUD_TELEMETRY_MS;
  if (wifiConfigured() && currentState != STATE_DETECTING && (cloudTelemetryDirty || (sekarang - waktuCloudTelemetry >= cloudInterval))) {
    cloudTelemetryDirty = false;
    waktuCloudTelemetry = sekarang;
    cloudSendTelemetryAndPoll(jarak);
  }

  delay(10);
}
