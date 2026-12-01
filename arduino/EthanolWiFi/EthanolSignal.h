// SPDX-License-Identifier: MIT
#pragma once

#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

namespace ethanol {

constexpr uint32_t SIGNAL_TIMEOUT_US = 500000;
constexpr uint32_t SAMPLE_INTERVAL_MS = 250;

struct PulseSnapshot {
  uint32_t sumUs;
  uint32_t periods;
  uint32_t lastEdgeMs;
  uint32_t edgeCounter;
  uint32_t epoch;
  bool fresh;
  bool everSeen;
};

// Only onEdge() runs in the interrupt. Call snapshot() with interrupts disabled.
class PulseCapture {
public:
  volatile uint32_t lastUs = 0;
  volatile uint32_t lastMs = 0;
  volatile uint32_t sumUs = 0;
  volatile uint32_t periods = 0;
  volatile uint32_t edgeCounter = 0;
  volatile uint32_t epoch = 0;
  volatile bool previous = false;
  volatile bool everSeen = false;

  void onEdge(uint32_t nowUs, uint32_t nowMs) {
    const uint32_t elapsed = nowUs - lastUs;
    if (!previous || elapsed >= SIGNAL_TIMEOUT_US) {
      sumUs = 0;
      periods = 0;
      ++epoch;
    } else if (elapsed > 0) {
      // Keep bounded, recent data even while a Wi-Fi library call is waiting.
      if (sumUs > 1000000UL - elapsed || periods >= 1000000UL) {
        sumUs = elapsed;
        periods = 1;
      } else {
        sumUs += elapsed;
        ++periods;
      }
    }
    lastUs = nowUs;
    lastMs = nowMs;
    ++edgeCounter;
    previous = true;
    everSeen = true;
  }

  PulseSnapshot snapshot(uint32_t nowUs, bool consume) {
    const bool fresh = previous && nowUs - lastUs < SIGNAL_TIMEOUT_US;
    if (!fresh) {
      previous = false;
      sumUs = 0;
      periods = 0;
    }
    const PulseSnapshot result = {
      sumUs, periods, lastMs, edgeCounter, epoch, fresh, everSeen
    };
    if (consume) {
      sumUs = 0;
      periods = 0;
    }
    return result;
  }
};

struct Reading {
  uint64_t uptimeMs;
  uint64_t signalAgeMs;
  uint32_t sequence;
  uint32_t frequencyHundredths;
  bool haveFrequency;
  bool haveSignalAge;
  bool valid;
};

// Decimal formatting avoids requiring floating-point printf on the MCU.
inline void unsignedDecimal(uint64_t value, char* output) {
  char backwards[21];
  size_t n = 0;
  do {
    backwards[n++] = static_cast<char>('0' + value % 10);
    value /= 10;
  } while (value);
  size_t out = 0;
  while (n) output[out++] = backwards[--n];
  output[out] = '\0';
}

inline void hundredths(uint32_t value, char* output, size_t capacity) {
  snprintf(output, capacity, "%lu.%02lu", static_cast<unsigned long>(value / 100),
           static_cast<unsigned long>(value % 100));
}

inline const char* statusName(const Reading& reading) {
  if (!reading.haveFrequency) return "no_signal";
  return reading.valid ? "ok" : "out_of_range";
}

inline size_t makeJson(const Reading& reading, char* output, size_t capacity) {
  char uptime[21], age[21], hz[24], percent[16];
  unsignedDecimal(reading.uptimeMs, uptime);
  if (reading.haveSignalAge) unsignedDecimal(reading.signalAgeMs, age);
  else strcpy(age, "null");
  if (reading.haveFrequency) hundredths(reading.frequencyHundredths, hz, sizeof(hz));
  else strcpy(hz, "null");
  if (reading.valid) hundredths(reading.frequencyHundredths - 5000, percent, sizeof(percent));
  else strcpy(percent, "null");

  const int n = snprintf(output, capacity,
    "{\"schema\":1,\"device\":\"bmw-ethanol-nano\",\"uptime_ms\":%s,"
    "\"sequence\":%lu,\"frequency_hz\":%s,\"ethanol_pct\":%s,\"valid\":%s,"
    "\"status\":\"%s\",\"signal_age_ms\":%s}",
    uptime, static_cast<unsigned long>(reading.sequence), hz, percent,
    reading.valid ? "true" : "false", statusName(reading), age);
  if (n < 0 || static_cast<size_t>(n) >= capacity) return 0;
  return static_cast<size_t>(n);
}

// Only the request line is stored; other headers are counted and discarded.
class RequestParser {
public:
  char requestLine[160] = {};
  size_t lineLength = 0;
  size_t totalBytes = 0;
  bool firstLine = true;
  bool complete = false;
  bool malformed = false;
  bool tooLarge = false;

  void feed(char c) {
    if (complete || malformed || tooLarge) return;
    if (++totalBytes > 1024) { tooLarge = true; return; }
    if (c == '\r') return;
    if (c == '\n') {
      if (firstLine) {
        requestLine[lineLength] = '\0';
        firstLine = false;
      } else if (lineLength == 0) {
        complete = true;
      }
      lineLength = 0;
      return;
    }
    const unsigned char byte = static_cast<unsigned char>(c);
    if (byte < 32 && c != '\t') { malformed = true; return; }
    if (firstLine) {
      if (lineLength >= sizeof(requestLine) - 1) { tooLarge = true; return; }
      requestLine[lineLength] = c;
    }
    ++lineLength;
  }
};

} // namespace ethanol
