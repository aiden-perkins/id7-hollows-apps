// SPDX-License-Identifier: MIT
#pragma once

#include <stdint.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

namespace ethanol {

constexpr uint32_t SIGNAL_TIMEOUT_US = 500000;
constexpr uint32_t SAMPLE_INTERVAL_MS = 250;

// AEM 30-2200/2201 documents 1–5 ms active-low pulses. Allow generous width
// margin for the unidentified sensor. At 170 Hz a 5 ms low leaves 882 us high.
// Only sustained changes establish a level; the period is between original falls.
constexpr uint32_t STABLE_LEVEL_US = 100;
constexpr uint32_t MIN_LOW_US = 500;
constexpr uint32_t MAX_LOW_US = 6500;
constexpr uint32_t HISTORY_US = 750000;
constexpr size_t RECENT_PERIODS = 9;
constexpr size_t MIN_PERIODS = 5;
constexpr size_t HISTORY_CAPACITY = 160; // 750 ms at up to 213 Hz
constexpr size_t RING_CAPACITY = 256;
constexpr size_t JSON_CAPACITY = 768;
constexpr char FIRMWARE_VERSION[] = "2.0.0";

inline uint32_t agreementMargin(uint32_t value) {
  return (value * 3 + 99) / 100; // 3%, rounded up in the measurement's units
}

// millis guards against an old timestamp appearing recent after micros wraps.
inline bool expired(uint32_t nowUs, uint32_t nowMs, uint32_t thenUs, uint32_t thenMs) {
  return nowMs - thenMs > SIGNAL_TIMEOUT_US / 1000 + 1 || nowUs - thenUs >= SIGNAL_TIMEOUT_US;
}

struct PeriodStats {
  uint32_t count = 0, sumUs = 0, minUs = 0, maxUs = 0;

  void add(uint32_t period) {
    if (!count || period < minUs) minUs = period;
    if (period > maxUs) maxUs = period;
    ++count;
    sumUs += period;
  }

  uint32_t hundredthsHz() const {
    if (!sumUs) return 0;
    return static_cast<uint32_t>((static_cast<uint64_t>(count) * 100000000ULL + sumUs / 2) / sumUs);
  }
};

struct PulseSnapshot {
  uint32_t nowUs, lastFallUs, lastFallMs, epoch, writes;
  size_t available;
  uint64_t accepted, rejected;
  bool fresh, rawFresh;
  uint32_t rawEpoch;
  PeriodStats raw;
};

// onEdge runs in the CHANGE interrupt. Foreground calls to snapshot and
// historyIntact run with interrupts masked. Only the aligned period words are copied
// with interrupts enabled; the writer always keeps the newest periods.
class PulseCapture {
public:
  void begin(bool low) { rawLow_ = stableLow_ = low; }

  void onEdge(uint32_t nowUs, uint32_t nowMs, bool low) {
    if (low == rawLow_) {
      ++rejected_; // CHANGE fired but the level already returned before it was read
      return;
    }
    settle(nowUs, nowMs);
    if (rawLow_ != stableLow_) ++rejected_; // brief excursion returned to the stable level
    rawLow_ = low;
    changedUs_ = nowUs;
    changedMs_ = nowMs;
    if (low) recordRawFall(nowUs, nowMs);
  }

  PulseSnapshot snapshot(uint32_t nowUs, uint32_t nowMs, bool consumeRaw) {
    settle(nowUs, nowMs); // confirm the last rise even if there is no next interrupt
    if (haveStart_ && rawLow_ && nowMs - startMs_ > MAX_LOW_US / 1000 + 1) {
      haveStart_ = false;
      ++rejected_; // stuck low; discard the incomplete pulse once
    }
    if (continuous_ && expired(nowUs, nowMs, lastFallUs_, lastFallMs_)) continuous_ = false;
    if (rawActive_ && expired(nowUs, nowMs, rawFallUs_, rawFallMs_)) rawActive_ = false;
    const PulseSnapshot result = {nowUs, lastFallUs_, lastFallMs_, epoch_, writes_, available_,
      accepted_, rejected_, continuous_, rawActive_, rawEpoch_, raw_};
    if (consumeRaw) raw_ = PeriodStats{};
    return result;
  }

  uint32_t periodBefore(uint32_t writes, size_t back) const {
    return periods_[(writes - 1 - back) % RING_CAPACITY];
  }

  bool historyIntact(const PulseSnapshot& s) const {
    return epoch_ == s.epoch && writes_ - s.writes <= RING_CAPACITY - s.available;
  }

private:
  bool rawLow_ = false, stableLow_ = false, haveStart_ = false;
  uint32_t changedUs_ = 0, changedMs_ = 0, startUs_ = 0, startMs_ = 0;
  bool continuous_ = false, rawActive_ = false;
  uint32_t lastFallUs_ = 0, lastFallMs_ = 0, epoch_ = 0;
  uint32_t rawFallUs_ = 0, rawFallMs_ = 0, rawEpoch_ = 0;
  uint64_t accepted_ = 0, rejected_ = 0;
  PeriodStats raw_;
  volatile uint32_t periods_[RING_CAPACITY] = {};
  uint32_t writes_ = 0;
  size_t available_ = 0;

  void recordRawFall(uint32_t us, uint32_t ms) {
    if (!rawActive_ || expired(us, ms, rawFallUs_, rawFallMs_)) {
      raw_ = PeriodStats{};
      ++rawEpoch_;
    } else {
      const uint32_t period = us - rawFallUs_;
      // Bound the accumulator even if a Wi-Fi call spans many publications.
      if (raw_.sumUs > 1000000UL - period) raw_ = PeriodStats{};
      if (period) raw_.add(period);
    }
    rawActive_ = true;
    rawFallUs_ = us;
    rawFallMs_ = ms;
  }

  void settle(uint32_t nowUs, uint32_t nowMs) {
    if (rawLow_ == stableLow_) return;
    if (nowMs - changedMs_ <= 1 && nowUs - changedUs_ < STABLE_LEVEL_US) return;
    stableLow_ = rawLow_;
    if (stableLow_) {
      haveStart_ = true;
      startUs_ = changedUs_;
      startMs_ = changedMs_;
    } else if (haveStart_) {
      haveStart_ = false;
      const uint32_t width = changedUs_ - startUs_;
      if (width < MIN_LOW_US || width > MAX_LOW_US || changedMs_ - startMs_ > MAX_LOW_US / 1000 + 1) {
        ++rejected_;
        return;
      }
      acceptPulse();
    }
  }

  void acceptPulse() {
    if (!continuous_ || expired(startUs_, startMs_, lastFallUs_, lastFallMs_)) {
      ++epoch_;
      available_ = 0;
    } else {
      periods_[writes_ % RING_CAPACITY] = startUs_ - lastFallUs_;
      ++writes_;
      if (available_ < HISTORY_CAPACITY) ++available_;
    }
    continuous_ = true;
    lastFallUs_ = startUs_;
    lastFallMs_ = startMs_;
    ++accepted_;
  }
};

inline int frequencyBand(uint32_t hundredths) {
  if (hundredths < 5000) return -1;
  if (hundredths > 15000) return 1;
  return 0;
}

struct Estimate {
  uint32_t hundredths = 0, minUs = 0, maxUs = 0;
  const char* quality = "acquiring";
};

// Foreground only. Input periods are newest first. Use the recent median to
// find a pulse train, then average the elapsed time of its matching periods.
// Fixed-size insertion sort is confined to at most nine items.
inline Estimate estimatePeriods(const uint32_t* periods, size_t count) {
  Estimate result;
  if (!count) return result;
  result.minUs = result.maxUs = periods[0];
  const size_t recent = count < RECENT_PERIODS ? count : RECENT_PERIODS;
  uint32_t sorted[RECENT_PERIODS];
  for (size_t i = 0; i < recent; ++i) {
    size_t j = i;
    while (j && sorted[j - 1] > periods[i]) {
      sorted[j] = sorted[j - 1];
      --j;
    }
    sorted[j] = periods[i];
  }
  const uint32_t center = sorted[recent / 2];
  const uint32_t tolerance = agreementMargin(center);
  PeriodStats newest, history;
  bool latestMatches = false;
  for (size_t i = 0; i < count; ++i) {
    const uint32_t period = periods[i];
    if (period < result.minUs) result.minUs = period;
    if (period > result.maxUs) result.maxUs = period;
    const uint32_t distance = period > center ? period - center : center - period;
    if (distance > tolerance) continue;
    history.add(period);
    if (i < recent) newest.add(period);
    if (i == 0) latestMatches = true;
  }
  if (count < MIN_PERIODS) return result;
  result.quality = "unreliable";
  // An unmatched latest pulse cannot renew an old blend. A new coherent
  // frequency in either direction can replace the history in one publication.
  if (!latestMatches || newest.count * 3 < recent * 2) return result;
  const uint32_t recentHz = newest.hundredthsHz();
  const uint32_t historyHz = history.hundredthsHz();
  if (history.count * 3 >= count * 2 && frequencyBand(historyHz) == frequencyBand(recentHz)) {
    result.hundredths = historyHz;
  } else if (newest.count == recent) {
    result.hundredths = recentHz;
  } else {
    return result;
  }
  result.quality = history.count < count ? "filtered" : "clean";
  return result;
}

struct Reading {
  uint64_t uptimeMs, signalAgeMs, accepted, rejected;
  uint32_t sequence, frequencyHundredths, rawHundredths;
  uint32_t minUs, maxUs, rawMinUs, rawMaxUs;
  const char* quality;
  bool haveSignalAge, valid;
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

inline void optionalInteger(uint32_t value, char* output, size_t capacity) {
  if (value) snprintf(output, capacity, "%lu", static_cast<unsigned long>(value));
  else strcpy(output, "null");
}

inline size_t makeJson(const Reading& reading, char* output, size_t capacity) {
  char uptime[21], age[21], accepted[21], rejected[21], hz[24], rawHz[24], percent[16];
  char minUs[12], maxUs[12], rawMinUs[12], rawMaxUs[12];
  unsignedDecimal(reading.uptimeMs, uptime);
  unsignedDecimal(reading.accepted, accepted);
  unsignedDecimal(reading.rejected, rejected);
  if (reading.haveSignalAge) unsignedDecimal(reading.signalAgeMs, age);
  else strcpy(age, "null");
  if (reading.frequencyHundredths) hundredths(reading.frequencyHundredths, hz, sizeof(hz));
  else strcpy(hz, "null");
  if (reading.rawHundredths) hundredths(reading.rawHundredths, rawHz, sizeof(rawHz));
  else strcpy(rawHz, "null");
  if (reading.valid) hundredths(reading.frequencyHundredths - 5000, percent, sizeof(percent));
  else strcpy(percent, "null");
  optionalInteger(reading.minUs, minUs, sizeof(minUs));
  optionalInteger(reading.maxUs, maxUs, sizeof(maxUs));
  optionalInteger(reading.rawMinUs, rawMinUs, sizeof(rawMinUs));
  optionalInteger(reading.rawMaxUs, rawMaxUs, sizeof(rawMaxUs));
  const char* status = reading.valid ? "ok" : (reading.frequencyHundredths ? "out_of_range" : "no_signal");

  const int n = snprintf(output, capacity,
    "{\"schema\":1,\"device\":\"bmw-ethanol-nano\",\"uptime_ms\":%s,"
    "\"sequence\":%lu,\"frequency_hz\":%s,\"ethanol_pct\":%s,\"valid\":%s,"
    "\"status\":\"%s\",\"signal_age_ms\":%s,\"firmware_version\":\"%s\","
    "\"raw_frequency_hz\":%s,\"filtered_frequency_hz\":%s,\"signal_quality\":\"%s\","
    "\"accepted_pulse_count\":%s,\"rejected_pulse_count\":%s,"
    "\"min_period_us\":%s,\"max_period_us\":%s,\"raw_min_period_us\":%s,\"raw_max_period_us\":%s}",
    uptime, static_cast<unsigned long>(reading.sequence), hz, percent, reading.valid ? "true" : "false",
    status, age, FIRMWARE_VERSION, rawHz, hz, reading.quality, accepted, rejected,
    minUs, maxUs, rawMinUs, rawMaxUs);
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
