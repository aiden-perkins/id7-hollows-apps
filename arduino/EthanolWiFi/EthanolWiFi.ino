// SPDX-License-Identifier: MIT
/*
  BMW ethanol reader: Arduino Nano 33 IoT + WiFiNINA.
  Board: Arduino SAMD Boards -> Arduino Nano 33 IoT.
  Library: official WiFiNINA. If arduino_secrets.h is missing, copy
  arduino_secrets.h.example to arduino_secrets.h and set SECRET_AP_PASS.

  Power the Nano via USB. The verified sensor has its own suitable 12 V DC
  supply. Join supply negative, sensor ground and Nano GND.
  Sensor output -> SIGNAL junction -> optional 1k series resistor -> D2.
  Nano 3V3 -> 2.2k/3.3k external pull-up resistor -> SIGNAL junction.
  Verify the exact sensor pinout. Nano GPIO accepts 3.3 V ONLY. A series
  resistor is not a 12 V level converter or a full automotive input protector.

  This display-only prototype neither controls fueling nor verifies a fuel
  blend. A dry sensor reading is not an ethanol calibration. No temperature
  decoding or vehicle electrical qualification is included.

  HTTP: GET /api/ethanol, GET /health, GET /. TCP port 80.
  Default: hosts a dedicated Wi-Fi network at 192.168.4.1. Set SECRET_AP_PASS
  in arduino_secrets.h. Optional station mode joins a configured Wi-Fi network.
  Serial Monitor: 115200; address/status repeats every 10 seconds.
  There is no blocking wait for a USB monitor. Station mode has no static IP.
  The DHCP hostname is a hint, not an mDNS/.local service.

  D2 CHANGE interrupts capture both sides of an active-low pulse. Every
  250 ms the API publishes raw falling-edge statistics for that interval
  and a robust frequency from 750 ms of recent qualified periods (at least
  five intervals are needed, including for slower fault-frequency signals).
  min_period_us/max_period_us describe the qualified history before outlier
  rejection. raw_min_period_us/raw_max_period_us include electrical glitches.
  Counts are cumulative since boot. A rejected event is a short level reversal
  or a low pulse outside the width limits. signal_age_ms dates a frequency to
  its last contributing fall; without a frequency it dates the last qualified
  fall. Loss for 500 ms invalidates each response. HTTP buffers and request
  waits are bounded. WiFiNINA itself has synchronous calls which can briefly
  wait on network faults; the display client must also time out requests.
*/

#include <Arduino.h>
#include <SPI.h>
#include <WiFiNINA.h>
#include "arduino_secrets.h"
#include "EthanolSignal.h"

constexpr uint8_t SENSOR_PIN = 2;
constexpr bool USE_NANO_ACCESS_POINT = ETHANOL_NANO_AP_MODE != 0;
constexpr uint16_t HTTP_PORT = 80;
constexpr uint32_t WIFI_POLL_MS = 500;
constexpr uint32_t WIFI_RETRY_MS = 15000;
constexpr uint32_t HTTP_IDLE_TIMEOUT_MS = 500;
constexpr uint32_t HTTP_TOTAL_TIMEOUT_MS = 1500;
const char DEVICE_HOSTNAME[] = "bmw-ethanol-nano";
const IPAddress NANO_AP_IP(192, 168, 4, 1);

ethanol::PulseCapture pulses;
WiFiServer server(HTTP_PORT);
WiFiClient httpClient;
ethanol::RequestParser request;

uint64_t uptimeMs = 0;
uint64_t lastEdgeUptimeMs = 0;
uint32_t lastClockMs = 0;
uint32_t lastSampleMs = 0;
uint32_t sequence = 0;
ethanol::PulseSnapshot sampled{};
ethanol::Estimate filtered;
uint32_t rawHundredths = 0;
uint64_t observedPulses = 0;

uint32_t lastWifiPollMs = 0;
uint32_t lastWifiAttemptMs = 0;
uint32_t lastAddressLogMs = 0;
uint32_t lastReadingLogMs = 0;
uint32_t requestStartedMs = 0;
uint32_t requestLastByteMs = 0;
bool attemptedWifi = false;
bool serverStarted = false;
bool handlingClient = false;
bool credentialsReady = false;
int wifiStatus = WL_IDLE_STATUS;
IPAddress advertisedIP(0, 0, 0, 0);

void onSensorEdge() {
  const uint32_t us = micros();
  const bool low = digitalRead(SENSOR_PIN) == LOW;
  pulses.onEdge(us, millis(), low);
}

void updateClock() {
  const uint32_t now = millis();
  uptimeMs += static_cast<uint32_t>(now - lastClockMs);
  lastClockMs = now;
}

ethanol::PulseSnapshot capture(bool consumeRaw) {
  noInterrupts();
  // Read the clock after masking interrupts, so it cannot predate the captured
  // edge by one millisecond and make unsigned signal-age subtraction wrap.
  updateClock();
  const ethanol::PulseSnapshot snapshot = pulses.snapshot(micros(), lastClockMs, consumeRaw);
  interrupts();
  if (observedPulses != snapshot.accepted) {
    const uint32_t age = lastClockMs - snapshot.lastFallMs;
    lastEdgeUptimeMs = uptimeMs >= age ? uptimeMs - age : 0;
    observedPulses = snapshot.accepted;
  }
  return snapshot;
}

ethanol::Estimate estimateHistory(const ethanol::PulseSnapshot& snapshot) {
  uint32_t periods[ethanol::HISTORY_CAPACITY];
  uint32_t ageUs = snapshot.nowUs - snapshot.lastFallUs;
  size_t count = 0;
  while (count < snapshot.available) {
    const uint32_t period = pulses.periodBefore(snapshot.writes, count);
    ageUs += period;
    // Retain enough consecutive intervals to identify a slow fault frequency.
    if (ageUs > ethanol::HISTORY_US && count >= ethanol::MIN_PERIODS) break;
    periods[count++] = period;
  }
  noInterrupts();
  const bool intact = pulses.historyIntact(snapshot);
  interrupts();
  if (intact) return ethanol::estimatePeriods(periods, count);
  ethanol::Estimate result;
  result.quality = "unreliable";
  return result;
}

void updateMeasurement() {
  if (static_cast<uint32_t>(lastClockMs - lastSampleMs) < ethanol::SAMPLE_INTERVAL_MS) return;
  lastSampleMs = lastClockMs;
  const uint64_t previousPulses = sampled.accepted;
  const uint64_t previousRejects = sampled.rejected;
  sampled = capture(true);
  rawHundredths = sampled.raw.hundredthsHz();
  if (!sampled.fresh) {
    ++sequence;
    filtered = ethanol::Estimate{};
    return;
  }
  // A repeated numeric value from new pulses is a new measurement. Holding a
  // value while only raw glitches arrive must not create another iDrive sample.
  if (sampled.accepted != previousPulses) {
    ++sequence;
    filtered = estimateHistory(sampled);
  }
  if (filtered.hundredths && sampled.rejected != previousRejects) {
    filtered.quality = "filtered";
    // If the raw periods themselves agree on a different rate, qualified
    // pulses could be a subharmonic (e.g. every other fault pulse survived).
    // Report the ambiguity instead of converting the slower train to ethanol.
    const ethanol::PeriodStats& raw = sampled.raw;
    const uint32_t difference = rawHundredths > filtered.hundredths
      ? rawHundredths - filtered.hundredths : filtered.hundredths - rawHundredths;
    if (raw.count >= ethanol::MIN_PERIODS && raw.maxUs - raw.minUs <= ethanol::agreementMargin(raw.minUs) &&
        difference > ethanol::agreementMargin(filtered.hundredths)) {
      filtered.hundredths = 0;
      filtered.quality = "unreliable";
    }
  }
}

ethanol::Reading currentReading() {
  updateClock();
  updateMeasurement();
  const ethanol::PulseSnapshot snapshot = capture(false);
  const uint64_t lastPulseAge = observedPulses ? uptimeMs - lastEdgeUptimeMs : 0;
  const bool fresh = snapshot.fresh && lastPulseAge < ethanol::SIGNAL_TIMEOUT_US / 1000;
  const uint32_t sampleAge = lastClockMs - sampled.lastFallMs;
  // New activity cannot revive a result computed before a loss, or extend
  // the result beyond the lifetime of its last contributing measurement.
  const bool current = fresh && sampled.fresh && sampleAge < ethanol::SIGNAL_TIMEOUT_US / 1000 &&
    snapshot.epoch == sampled.epoch &&
    !ethanol::expired(snapshot.nowUs, lastClockMs, sampled.lastFallUs, sampled.lastFallMs);
  const bool rawCurrent = snapshot.rawFresh && snapshot.rawEpoch == sampled.rawEpoch;
  const uint32_t hz = current ? filtered.hundredths : 0;
  const char* quality = fresh ? "acquiring" : (snapshot.rawFresh ? "noise_only" : "no_signal");
  if (current) quality = filtered.quality;
  const ethanol::Reading result = {
    uptimeMs, hz ? sampleAge : lastPulseAge, snapshot.accepted, snapshot.rejected,
    sequence, hz, rawCurrent ? rawHundredths : 0,
    current ? filtered.minUs : 0, current ? filtered.maxUs : 0,
    rawCurrent ? sampled.raw.minUs : 0, rawCurrent ? sampled.raw.maxUs : 0,
    quality, observedPulses != 0, hz != 0 && ethanol::frequencyBand(hz) == 0
  };
  return result;
}

bool haveCredentials() {
  if (USE_NANO_ACCESS_POINT) {
    const size_t ssidLength = strlen(SECRET_AP_SSID);
    const size_t passwordLength = strlen(SECRET_AP_PASS);
    return ssidLength >= 8 && ssidLength <= 32 && passwordLength >= 8 && passwordLength <= 63 &&
      strcmp(SECRET_AP_PASS, "CHANGE_THIS_AP_PASSWORD") != 0 &&
      strcmp(SECRET_AP_SSID, "YOUR_AP_WIFI_NAME") != 0 &&
      strcmp(SECRET_AP_SSID, SECRET_SSID) != 0;
  }
  const size_t ssidLength = strlen(SECRET_SSID);
  const size_t passwordLength = strlen(SECRET_PASS);
  return ssidLength > 0 && ssidLength <= 32 &&
    strcmp(SECRET_SSID, "YOUR_2_4_GHZ_WIFI_NAME") != 0 &&
    strcmp(SECRET_PASS, "YOUR_WIFI_PASSWORD") != 0 &&
    (passwordLength == 0 || (passwordLength >= 8 && passwordLength <= 63));
}

void closeClient() {
  if (httpClient) httpClient.stop();
  httpClient = WiFiClient();
  handlingClient = false;
}

void stopServer() {
  closeClient();
  if (serverStarted) server.end();
  serverStarted = false;
}

void printAddress() {
  if (!Serial) return;
  if (!credentialsReady) {
    if (USE_NANO_ACCESS_POINT) {
      Serial.println(F("AP disabled: set a dedicated AP SSID/password in arduino_secrets.h."));
    } else {
      Serial.println(F("Wi-Fi disabled: edit SSID/password placeholders in arduino_secrets.h."));
    }
  } else if (wifiStatus == WL_NO_MODULE) {
    Serial.println(F("Wi-Fi module unavailable. Check Nano 33 IoT board selection and WiFiNINA firmware."));
  } else if (serverStarted) {
    Serial.print(F("Ethanol API: http://"));
    Serial.print(advertisedIP);
    Serial.println(F("/api/ethanol"));
    if (USE_NANO_ACCESS_POINT) {
      Serial.print(F("Dedicated Nano access point: "));
      Serial.println(SECRET_AP_SSID);
    } else {
      Serial.println(F("DHCP hostname hint: bmw-ethanol-nano (use the IP above)."));
    }
  } else {
    Serial.print(F("Wi-Fi disconnected/connecting; status="));
    Serial.println(wifiStatus);
  }
}

void serviceWifi() {
  const uint32_t now = millis();
  if (!credentialsReady || static_cast<uint32_t>(now - lastWifiPollMs) < WIFI_POLL_MS) return;
  lastWifiPollMs = now;
  wifiStatus = WiFi.status();

  const bool networkReady = USE_NANO_ACCESS_POINT
    ? (wifiStatus == WL_AP_LISTENING || wifiStatus == WL_AP_CONNECTED)
    : wifiStatus == WL_CONNECTED;
  if (networkReady) {
    const IPAddress ip = WiFi.localIP();
    if (ip == IPAddress(0, 0, 0, 0)) return; // Wait for DHCP, not just association.
    if (!serverStarted || ip != advertisedIP) {
      stopServer();
      server.begin();
      serverStarted = static_cast<bool>(server);
      advertisedIP = ip;
      printAddress();
      lastAddressLogMs = millis();
    }
    return;
  }

  if (serverStarted || handlingClient) stopServer();
  if (wifiStatus == WL_NO_MODULE) return;
  if (attemptedWifi && static_cast<uint32_t>(now - lastWifiAttemptMs) < WIFI_RETRY_MS) return;
  attemptedWifi = true;
  lastWifiAttemptMs = now;
  if (Serial) {
    Serial.println(USE_NANO_ACCESS_POINT ? F("Starting dedicated Nano access point...")
                                       : F("Connecting to configured 2.4 GHz Wi-Fi..."));
  }
  WiFi.disconnect();
  // The module continues its connection attempt after this host-side timeout.
  WiFi.setTimeout(1000);
  if (USE_NANO_ACCESS_POINT) {
    WiFi.config(NANO_AP_IP);
    WiFi.beginAP(SECRET_AP_SSID, SECRET_AP_PASS);
  } else {
    WiFi.setHostname(DEVICE_HOSTNAME);
    if (strlen(SECRET_PASS) == 0) WiFi.begin(SECRET_SSID);
    else WiFi.begin(SECRET_SSID, SECRET_PASS);
  }
  // Start HTTP only after a subsequent check confirms this mode and an address.
}

void sendResponse(int code, const char* reason, const char* type, const char* body) {
  char response[ethanol::JSON_CAPACITY + 256]; // bounded body plus HTTP headers
  const size_t bodyLength = strlen(body);
  const int headerLength = snprintf(response, sizeof(response),
    "HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %lu\r\n"
    "Cache-Control: no-store\r\nConnection: close\r\nX-Content-Type-Options: nosniff\r\n\r\n",
    code, reason, type, static_cast<unsigned long>(bodyLength));
  if (headerLength > 0 && static_cast<size_t>(headerLength) + bodyLength < sizeof(response)) {
    memcpy(response + headerLength, body, bodyLength);
    httpClient.write(reinterpret_cast<const uint8_t*>(response), headerLength + bodyLength);
  }
  closeClient();
}

void handleRequest() {
  char method[12], path[96], version[12], extra[2];
  const int fields = sscanf(request.requestLine, "%11s %95s %11s %1s", method, path, version, extra);
  if (fields != 3 || (strcmp(version, "HTTP/1.1") != 0 && strcmp(version, "HTTP/1.0") != 0)) {
    sendResponse(400, "Bad Request", "text/plain", "Malformed HTTP request.\n");
    return;
  }
  if (strcmp(method, "GET") != 0) {
    sendResponse(405, "Method Not Allowed", "text/plain", "Only GET is supported.\n");
    return;
  }
  char* query = strchr(path, '?');
  if (query) *query = '\0';

  if (strcmp(path, "/api/ethanol") == 0) {
    char json[ethanol::JSON_CAPACITY];
    const ethanol::Reading reading = currentReading();
    if (!ethanol::makeJson(reading, json, sizeof(json))) {
      sendResponse(500, "Internal Server Error", "text/plain", "Response too large.\n");
    } else {
      sendResponse(200, "OK", "application/json", json);
    }
  } else if (strcmp(path, "/health") == 0) {
    sendResponse(200, "OK", "application/json",
      "{\"schema\":1,\"device\":\"bmw-ethanol-nano\",\"status\":\"online\"}");
  } else if (strcmp(path, "/") == 0) {
    sendResponse(200, "OK", "text/html; charset=utf-8",
      "<!doctype html><meta name=viewport content='width=device-width'><title>BMW Ethanol Nano</title>"
      "<h1>BMW Ethanol Nano</h1><p>The reader is online.</p>"
      "<p><a href='/api/ethanol'>Open the current reading</a></p>"
      "<p>Invalid or missing signals produce no ethanol value. This reader does not control fueling.</p>");
  } else {
    sendResponse(404, "Not Found", "text/plain", "Use /api/ethanol or /health.\n");
  }
}

void serviceHttp() {
  if (!serverStarted) return;
  const uint32_t now = millis();
  if (!handlingClient) {
    httpClient = server.available();
    if (!httpClient) return;
    httpClient.setRetry(false);
    request = ethanol::RequestParser();
    handlingClient = true;
    requestStartedMs = now;
    requestLastByteMs = now;
  }

  if (static_cast<uint32_t>(now - requestStartedMs) >= HTTP_TOTAL_TIMEOUT_MS ||
      static_cast<uint32_t>(now - requestLastByteMs) >= HTTP_IDLE_TIMEOUT_MS) {
    closeClient();
    return;
  }
  // Bounded work per loop; never wait in a readString()/client.connected() loop.
  for (size_t n = 0; n < 128 && httpClient.available() > 0; ++n) {
    const int byte = httpClient.read();
    if (byte < 0) break;
    requestLastByteMs = millis();
    request.feed(static_cast<char>(byte));
    if (request.tooLarge) {
      sendResponse(431, "Request Header Fields Too Large", "text/plain", "Request too large.\n");
      return;
    }
    if (request.malformed) {
      sendResponse(400, "Bad Request", "text/plain", "Malformed HTTP request.\n");
      return;
    }
    if (request.complete) { handleRequest(); return; }
  }
  if (!httpClient.connected() && httpClient.available() == 0) closeClient();
}

void setup() {
  Serial.begin(115200);
  pinMode(SENSOR_PIN, INPUT); // External pull-up to 3.3 V, never to 5 V/12 V.
  pulses.begin(digitalRead(SENSOR_PIN) == LOW);
  attachInterrupt(digitalPinToInterrupt(SENSOR_PIN), onSensorEdge, CHANGE);
  credentialsReady = haveCredentials();
  lastClockMs = millis();
  lastSampleMs = lastClockMs;
  lastWifiPollMs = lastClockMs - WIFI_POLL_MS;
  if (Serial) Serial.println(F("BMW ethanol reader starting; display-only prototype."));
  printAddress();
}

void loop() {
  updateClock();
  updateMeasurement();
  serviceWifi();
  updateClock(); // Wi-Fi calls can take time; refresh before serving a reading.
  updateMeasurement();
  serviceHttp();

  const uint32_t now = millis();
  if (static_cast<uint32_t>(now - lastReadingLogMs) >= 1000) {
    lastReadingLogMs = now;
    if (Serial) {
      char json[ethanol::JSON_CAPACITY];
      if (ethanol::makeJson(currentReading(), json, sizeof(json))) Serial.println(json);
    }
  }
  if (static_cast<uint32_t>(now - lastAddressLogMs) >= 10000) {
    lastAddressLogMs = now;
    printAddress();
  }
}
