#include <WiFi.h>
#include <PubSubClient.h>
#include <HTTPClient.h>

// =========================================================================
// MODE KAMERA OV7670:
// 0 = Mode Simulasi Wokwi (tanpa modul fisik OV7670, langsung bisa di-compile di Wokwi)
// 1 = Mode Hardware Asli ESP32-WROOM-32 + OV7670 Non-FIFO (pakai library bitluni/ESP32CameraI2S)
// =========================================================================
#define USE_REAL_OV7670 0

#if USE_REAL_OV7670
  #include "OV7670.h"
  #include "BMP.h"

  // Peta Pin Aman ESP32-WROOM-32 (30-pin/38-pin) + OV7670 Non-FIFO
  // Catatan: RESET OV7670 -> 3V3, PWDN OV7670 -> GND (hemat 2 GPIO)
  // D6 dipindah ke GPIO 26 (hindari GPIO 12 agar ESP32 tidak gagal booting)
  const int SIOD = 21;
  const int SIOC = 22;
  const int VSYNC = 34;
  const int HREF = 35;
  const int XCLK = 32;
  const int PCLK = 33;
  const int D0 = 27;
  const int D1 = 17;
  const int D2 = 16;
  const int D3 = 15;
  const int D4 = 14;
  const int D5 = 13;
  const int D6 = 26;
  const int D7 = 4;

  // Pin Sensor & Buzzer (bebas bentrok dengan OV7670)
  const int TRIG_PIN   = 18;
  const int ECHO_PIN   = 19; // Wajib resistor pembagi 1k + 2k dari 5V ke 3.3V
  const int BUZZER_PIN = 23;

  OV7670 *camera;
  unsigned char bmpHeader[BMP::headerSize];
#else
  // --- Pin Definitions (Matches Wokwi diagram.json) ---
  const int TRIG_PIN   = 5;
  const int ECHO_PIN   = 18;
  const int BUZZER_PIN = 19;
#endif

// --- Wi-Fi & MQTT Configuration ---
const char* WIFI_SSID   = "Wokwi-GUEST";
const char* WIFI_PASS   = "";
const char* MQTT_BROKER = "broker.hivemq.com";
const int   MQTT_PORT   = 1883;

// Endpoint HTTP POST di Laptop / Node-RED untuk menerima foto BMP dari OV7670
// Ganti IP ini dengan IP laptop yang menjalankan Node-RED saat pakai alat asli
const char* CAMERA_UPLOAD_URL = "http://192.168.1.10:1880/api/paketproof/photo";

// MQTT Topics
const char* TOPIC_STATUS  = "paket_aman/status";
const char* TOPIC_EVENT   = "paket_aman/event";
const char* TOPIC_PHOTO   = "paket_aman/photo";        // Info hasil snapshot OV7670
const char* TOPIC_IZIN    = "paket_aman/cmd/izin";     // Payload: "ON" atau "OFF"
const char* TOPIC_ALARM   = "paket_aman/cmd/alarm";    // Payload: "MUTE", "UNMUTE", "RESET"
const char* TOPIC_CAMERA  = "paket_aman/cmd/camera";   // Payload: "CAPTURE" (manual dari web)

// --- Thresholds & Timers (From Flowchart) ---
const float ARRIVAL_THRESHOLD_CM  = 30.0;      // Jarak < 30.0 cm (paket masuk)
const float REMOVAL_THRESHOLD_CM  = 35.0;      // Jarak >= 35.0 cm (paket diangkat)
const unsigned long VERIFY_MS     = 3000;      // Stabil 3 Detik
const unsigned long AUTH_TIMER_MS = 60000;     // Izin 60 Detik
const unsigned long MUTE_TIMER_MS = 60000;     // Mute 60 Detik

// --- System States (5 States, tanpa Smart Lock) ---
enum SystemState {
  STANDBY,
  PROTECTION_MODE,
  AUTHORIZED_PICKUP,
  ALARM_TRIGGERED,
  ALARM_MUTED
};

SystemState currentState = STANDBY;
bool toggleIzin = false;
bool manualCaptureReq = false;
String alarmCmd = "";

unsigned long authStartTime = 0;
unsigned long muteStartTime = 0;
unsigned int photoCounter = 0;

WiFiClient espClient;
PubSubClient mqtt(espClient);

// --- Helper: Read Ultrasonic Distance ---
float readDistanceCM() {
  digitalWrite(TRIG_PIN, LOW);
  delayMicroseconds(2);
  digitalWrite(TRIG_PIN, HIGH);
  delayMicroseconds(10);
  digitalWrite(TRIG_PIN, LOW);

  long duration = pulseIn(ECHO_PIN, HIGH, 30000);
  if (duration == 0) return 999.0; // Out of range
  return (duration * 0.0343) / 2.0;
}

// --- Helper: Publish Status, Event, & Photo Metadata ---
void publishStatus(const char* statusMsg) {
  Serial.print("[STATUS] ");
  Serial.println(statusMsg);
  if (mqtt.connected()) {
    mqtt.publish(TOPIC_STATUS, statusMsg, true);
  }
}

void publishEvent(const char* eventMsg) {
  Serial.print("[EVENT]  ");
  Serial.println(eventMsg);
  if (mqtt.connected()) {
    mqtt.publish(TOPIC_EVENT, eventMsg);
  }
}

// --- Helper: OV7670 Snapshot (3 Pemicu: PAKET_TIBA, ALARM_TANPA_IZIN, MANUAL_PEMILIK) ---
void captureAndUploadPhoto(const char* triggerReason) {
  photoCounter++;
  Serial.printf("[OV7670] Mengambil snapshot #%u (Pemicu: %s)...\n", photoCounter, triggerReason);

  int totalBytes = 38454; // QQVGA 160x120 RGB565 (38400 byte) + BMP header (54 byte)
  bool uploaded = false;

#if USE_REAL_OV7670
  if (camera != nullptr) {
    camera->oneFrame();
    int frameBytes = camera->xres * camera->yres * 2;
    totalBytes = BMP::headerSize + frameBytes;

    // Kirim foto BMP via HTTP POST ke Node-RED (bukan lewat MQTT agar tidak melampaui buffer)
    if (WiFi.status() == WL_CONNECTED) {
      HTTPClient http;
      String url = String(CAMERA_UPLOAD_URL) + "?trigger=" + String(triggerReason) + "&id=" + String(photoCounter);
      http.begin(url);
      http.addHeader("Content-Type", "image/bmp");

      uint8_t* bmpBuf = (uint8_t*)malloc(totalBytes);
      if (bmpBuf != nullptr) {
        memcpy(bmpBuf, bmpHeader, BMP::headerSize);
        memcpy(bmpBuf + BMP::headerSize, camera->frame, frameBytes);
        int httpCode = http.POST(bmpBuf, totalBytes);
        uploaded = (httpCode >= 200 && httpCode < 300);
        Serial.printf("[OV7670] HTTP POST %s -> kode %d (%d byte)\n", url.c_str(), httpCode, totalBytes);
        free(bmpBuf);
      } else {
        Serial.println("[OV7670] Gagal alokasi RAM untuk buffer BMP.");
      }
      http.end();
    }
  }
#else
  // Mode Simulasi Wokwi: tidak ada sensor OV7670 fisik, kirim metadata snapshot ke MQTT
  uploaded = true;
  Serial.printf("[OV7670-SIM] Snapshot QQVGA 160x120 (%d byte) selesai disimulasikan.\n", totalBytes);
#endif

  // Publish metadata foto ke MQTT agar dashboard langsung tahu ada foto baru
  String photoPayload = String("{\"photo_id\":") + photoCounter +
                        ",\"trigger\":\"" + triggerReason +
                        "\",\"res\":\"160x120\",\"format\":\"BMP\",\"bytes\":" + totalBytes +
                        ",\"uploaded\":" + (uploaded ? "true" : "false") + "}";
  Serial.print("[PHOTO]  ");
  Serial.println(photoPayload);
  if (mqtt.connected()) {
    mqtt.publish(TOPIC_PHOTO, photoPayload.c_str());
  }
}

// --- MQTT Incoming Message Callback ---
void mqttCallback(char* topic, byte* payload, unsigned int length) {
  String msg = "";
  for (unsigned int i = 0; i < length; i++) {
    msg += (char)payload[i];
  }
  msg.trim();
  msg.toUpperCase();

  String topicStr = String(topic);
  Serial.printf("[MQTT IN] %s -> %s\n", topic, msg.c_str());

  if (topicStr == TOPIC_IZIN) {
    if (msg == "ON")  toggleIzin = true;
    if (msg == "OFF") toggleIzin = false;
  } else if (topicStr == TOPIC_ALARM) {
    alarmCmd = msg; // "MUTE", "UNMUTE", atau "RESET"
  } else if (topicStr == TOPIC_CAMERA) {
    if (msg == "CAPTURE") manualCaptureReq = true;
  }
}

// --- State Transition Functions ---
void enterStandby() {
  currentState = STANDBY;
  toggleIzin = false;
  alarmCmd = "";
  noTone(BUZZER_PIN);
  publishStatus("STANDBY | Perlindungan: OFF | Buzzer: OFF | Kamera: SIAGA");
}

void enterProtectionMode() {
  currentState = PROTECTION_MODE;
  alarmCmd = "";
  noTone(BUZZER_PIN);
  publishStatus("PROTECTION_MODE | Perlindungan: ACTIVE | Buzzer: OFF | Kamera: SIAGA");
}

void enterAuthorizedPickup() {
  currentState = AUTHORIZED_PICKUP;
  authStartTime = millis();
  noTone(BUZZER_PIN);
  publishStatus("AUTHORIZED_PICKUP | Perlindungan: PAUSED | Buzzer: OFF (Timer 60s)");
}

void enterAlarmTriggered(bool takeEvidencePhoto) {
  currentState = ALARM_TRIGGERED;
  alarmCmd = "";
  tone(BUZZER_PIN, 1000); // Buzzer: ON
  publishStatus("ALARM_TRIGGERED | Perlindungan: ACTIVE | Buzzer: ON");
  publishEvent("PERINGATAN! Paket diambil tanpa izin!");
  if (takeEvidencePhoto) {
    // Pemicu 2: Foto bukti otomatis saat alarm pertama kali aktif
    captureAndUploadPhoto("ALARM_TANPA_IZIN");
  }
}

void enterAlarmMuted() {
  currentState = ALARM_MUTED;
  alarmCmd = "";
  muteStartTime = millis();
  noTone(BUZZER_PIN); // Buzzer: OFF (Senyap)
  publishStatus("ALARM_MUTED | Status Peringatan Tetap ACTIVE | Buzzer: OFF (Mute 60s)");
}

// --- Network Connections ---
void setupWiFi() {
  Serial.print("Menghubungkan ke Wi-Fi");
  WiFi.begin(WIFI_SSID, WIFI_PASS);
  while (WiFi.status() != WL_CONNECTED) {
    delay(300);
    Serial.print(".");
  }
  Serial.println(" Terhubung!");
}

void reconnectMQTT() {
  while (!mqtt.connected()) {
    Serial.print("Menghubungkan ke Broker MQTT...");
    String clientId = "ESP32-Paket-" + String(random(0xffff), HEX);
    if (mqtt.connect(clientId.c_str())) {
      Serial.println(" Terhubung!");
      mqtt.subscribe(TOPIC_IZIN);
      mqtt.subscribe(TOPIC_ALARM);
      mqtt.subscribe(TOPIC_CAMERA);
    } else {
      Serial.print(" Gagal, rc=");
      Serial.print(mqtt.state());
      Serial.println(" coba lagi 2 detik...");
      delay(2000);
    }
  }
}

// --- Setup ---
void setup() {
  Serial.begin(115200);
  pinMode(TRIG_PIN, OUTPUT);
  pinMode(ECHO_PIN, INPUT);
  pinMode(BUZZER_PIN, OUTPUT);

#if USE_REAL_OV7670
  camera = new OV7670(OV7670::Mode::QQVGA_RGB565, SIOD, SIOC, VSYNC, HREF, XCLK, PCLK, D0, D1, D2, D3, D4, D5, D6, D7);
  BMP::construct16BitHeader(bmpHeader, camera->xres, camera->yres);
  Serial.println("[OV7670] Kamera QQVGA 160x120 RGB565 siap.");
#else
  Serial.println("[OV7670] Berjalan dalam Mode Simulasi Wokwi (USE_REAL_OV7670 = 0).");
#endif

  setupWiFi();
  mqtt.setServer(MQTT_BROKER, MQTT_PORT);
  mqtt.setCallback(mqttCallback);
  reconnectMQTT();

  // Initial State from Flowchart
  enterStandby();
}

// --- Main Flowchart Loop ---
void loop() {
  if (WiFi.status() != WL_CONNECTED) {
    setupWiFi();
  }
  if (!mqtt.connected()) {
    reconnectMQTT();
  }
  mqtt.loop();

  // Pemicu 3: Cek permintaan manual "Ambil Foto" dari Dashboard
  if (manualCaptureReq) {
    manualCaptureReq = false;
    captureAndUploadPhoto("MANUAL_PEMILIK");
  }

  float distance = readDistanceCM();

  switch (currentState) {
    // ---------------------------------------------------------
    // 1. STANDBY
    // ---------------------------------------------------------
    case STANDBY: {
      if (distance < ARRIVAL_THRESHOLD_CM) {
        Serial.println("Objek terdeteksi < 30.0 cm. Verifikasi kestabilan 3 detik...");
        unsigned long startVerify = millis();
        bool stable = true;

        while (millis() - startVerify < VERIFY_MS) {
          mqtt.loop();
          if (readDistanceCM() >= ARRIVAL_THRESHOLD_CM) {
            stable = false;
            break;
          }
          delay(100);
        }

        if (stable) {
          // Pemicu 1: Paket tiba stabil 3 detik -> jepret 1 foto otomatis
          captureAndUploadPhoto("PAKET_TIBA");
          publishEvent("Paket Tiba - Foto OV7670 diambil. Aktifkan Toggle Izin di Dashboard");
          enterProtectionMode();
        } else {
          Serial.println("Verifikasi gagal (jarak >= 30.0 cm). Kembali ke STANDBY.");
        }
      }
      break;
    }

    // ---------------------------------------------------------
    // 2. PROTECTION_MODE
    // ---------------------------------------------------------
    case PROTECTION_MODE: {
      if (toggleIzin) {
        enterAuthorizedPickup();
      } else if (distance >= REMOVAL_THRESHOLD_CM) {
        // Paket Diambil tanpa izin -> alarm aktif + jepret foto bukti
        enterAlarmTriggered(true);
      }
      break;
    }

    // ---------------------------------------------------------
    // 3. AUTHORIZED_PICKUP
    // ---------------------------------------------------------
    case AUTHORIZED_PICKUP: {
      // Cek Toggle Izin diubah ke OFF manual
      if (!toggleIzin) {
        Serial.println("Hentikan Timer Izin (Manual OFF).");
        enterProtectionMode();
        break;
      }

      // Cek apakah paket diambil pemilik (Jarak >= 35.0 cm)
      if (distance >= REMOVAL_THRESHOLD_CM) {
        toggleIzin = false;
        publishEvent("Pengambilan Sah");
        enterStandby();
        break;
      }

      // Cek apakah Timer Izin 60 Detik habis
      if (millis() - authStartTime >= AUTH_TIMER_MS) {
        toggleIzin = false;
        publishEvent("Izin Kedaluwarsa");
        enterProtectionMode();
        break;
      }
      break;
    }

    // ---------------------------------------------------------
    // 4. ALARM_TRIGGERED
    // ---------------------------------------------------------
    case ALARM_TRIGGERED: {
      if (alarmCmd == "RESET") {
        Serial.println("Matikan Buzzer & Reset Status");
        enterStandby();
      } else if (alarmCmd == "MUTE") {
        enterAlarmMuted();
      }
      break;
    }

    // ---------------------------------------------------------
    // 5. ALARM_MUTED
    // ---------------------------------------------------------
    case ALARM_MUTED: {
      if (alarmCmd == "RESET") {
        Serial.println("Matikan Buzzer & Reset Status");
        enterStandby();
      } else if (alarmCmd == "UNMUTE" || (millis() - muteStartTime >= MUTE_TIMER_MS)) {
        Serial.println("Mute berakhir / Buzzer diaktifkan kembali.");
        // Jangan spam foto ulang saat unmute otomatis
        enterAlarmTriggered(false);
      }
      break;
    }
  }

  delay(200);
}
