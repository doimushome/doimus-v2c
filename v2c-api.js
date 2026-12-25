"use strict";

const { httpFetch } = require("./http");

const REQUEST_TIMEOUT_MS = 8000;

const CHARGE_MODE_OPTIONS = [
  { value: 0, label: "Single-phase" },
  { value: 1, label: "Three-phase" },
  { value: 2, label: "Mixed" },
];
const CHARGE_MODES = new Set(CHARGE_MODE_OPTIONS.map((option) => option.value));

// ChargeState enum from the Trydan local API.
const CHARGE_STATES = new Map([
  [0, { connected: false, status: "idle" }],
  [1, { connected: true, status: "waiting_for_ev" }],
  [2, { connected: true, status: "charging" }],
  [4, { connected: true, status: "error" }],
  [5, { connected: true, status: "error" }],
  [6, { connected: true, status: "error" }],
]);

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function toInt(value) {
  const n = toNumber(value);
  return n === null ? null : Math.round(n);
}

function round(value, places = 1) {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

function clampInt(value, min, max, fallback) {
  const n = toInt(value);
  if (n === null) return fallback;
  return Math.max(min, Math.min(max, n));
}

function normalizeHost(host) {
  return String(host || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/+$/, "");
}

// Some firmware versions omit the comma immediately before "ReadyState".
function parseRealtimeData(payload) {
  const raw = String(payload == null ? "" : payload).trim();
  if (!raw) throw new Error("The charger returned an empty response");

  let data;
  try {
    data = JSON.parse(raw);
  } catch (_) {
    const repaired = raw.replace(
      /((?:"[^"]*"|-?\d+(?:\.\d+)?|true|false|null|\}|\]))\s*("ReadyState"\s*:)/i,
      "$1, $2",
    );
    if (repaired === raw) throw new Error("The charger returned invalid JSON");
    try {
      data = JSON.parse(repaired);
    } catch (_) {
      throw new Error("The charger returned invalid JSON");
    }
  }

  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error("The charger returned an unexpected response");
  }
  for (const key of ["ChargeState", "ChargePower", "ChargeEnergy", "ChargeTime"]) {
    if (toNumber(data[key]) === null) {
      throw new Error(`The charger response is missing ${key}`);
    }
  }
  return data;
}

function mapRealtimeData(data) {
  const chargeState = toInt(data.ChargeState);
  const paused = toInt(data.Paused) === 1;
  const locked = toInt(data.Locked) === 1;
  const known = CHARGE_STATES.get(chargeState);
  const connected = known ? known.connected : false;
  let status = known ? known.status : "unknown";
  if (paused && (status === "charging" || status === "waiting_for_ev")) status = "paused";
  const error = status === "error";
  const on = !paused && !locked && (status === "charging" || status === "waiting_for_ev");

  const minCurrent = clampInt(data.MinIntensity, 6, 32, 6);
  const maxCurrentLimit = Math.max(minCurrent, clampInt(data.MaxIntensity, 6, 32, 32));
  const intensity = toInt(data.Intensity);
  const maxCurrent = intensity === null ? null : Math.max(0, Math.min(32, intensity));

  const state = {
    on,
    paused,
    locked,
    online: true,
    outlet_in_use: connected,
    connector_status: status,
    error,
    min_current: minCurrent,
    max_current_limit: maxCurrentLimit,
  };

  const power = toNumber(data.ChargePower);
  if (power !== null) state.power = Math.max(0, round(power, 1));
  const energyKwh = toNumber(data.ChargeEnergy);
  if (energyKwh !== null) state.session_energy_wh = Math.max(0, round(energyKwh * 1000, 1));
  const time = toNumber(data.ChargeTime);
  if (time !== null) state.session_time_s = Math.max(0, Math.round(time));

  const voltageMeasured = toNumber(data.VoltageMeasure_L1);
  const voltageInstallation = toNumber(data.VoltageInstallation);
  const voltage =
    voltageMeasured !== null && voltageMeasured > 0 ? voltageMeasured : voltageInstallation;
  if (voltage !== null) state.voltage = Math.max(0, round(voltage, 1));

  const currentMeasured = toNumber(data.IntensityMeasure_L1);
  if (currentMeasured !== null) state.current = Math.max(0, round(currentMeasured, 1));

  if (maxCurrent !== null) state.max_current = maxCurrent;

  const chargeMode = toInt(data.ChargeMode);
  if (chargeMode !== null && CHARGE_MODES.has(chargeMode)) state.charge_mode = chargeMode;

  for (const [key, field] of [
    ["house_power", "HousePower"],
    ["solar_power", "FVPower"],
    ["battery_power", "BatteryPower"],
    ["grid_power", "GridPower"],
  ]) {
    const value = toNumber(data[field]);
    if (value !== null) state[key] = round(value, 1);
  }

  const ready = toInt(data.ReadyState);
  if (ready !== null) state.ready = ready === 1;

  if (typeof data.FirmwareVersion === "string" && data.FirmwareVersion.trim()) {
    state.firmware_version = data.FirmwareVersion.trim();
  }

  return state;
}

class V2cApi {
  constructor(host, options = {}) {
    this.host = normalizeHost(host);
    if (!this.host) throw new Error("Set the charger IP address first.");
    this._timeout = Number(options.timeoutMs) || REQUEST_TIMEOUT_MS;
    this._fetch = options.fetchImpl || httpFetch;
    this._queue = Promise.resolve();
  }

  get baseUrl() {
    return `http://${this.host}`;
  }

  // Serialize reads and writes: overlapping requests can make the charger
  // unresponsive on PLC or weak Wi-Fi links.
  _serial(run) {
    const next = this._queue.then(run, run);
    this._queue = next.catch(() => {});
    return next;
  }

  async getRealtimeData() {
    return this._serial(async () => {
      let res;
      try {
        res = await this._fetch(`${this.baseUrl}/RealTimeData`, {
          signal: AbortSignal.timeout(this._timeout),
        });
      } catch (err) {
        throw new Error(`V2C request failed: ${err.message || err}`);
      }
      if (!res.ok) throw new Error(`The charger returned HTTP ${res.status}`);
      return parseRealtimeData(await res.text());
    });
  }

  // Writes are not retried: a lost acknowledgement does not prove the charger
  // failed to execute the command.
  async write(key, value) {
    return this._serial(async () => {
      const url = `${this.baseUrl}/write/${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`;
      let res;
      try {
        res = await this._fetch(url, { signal: AbortSignal.timeout(this._timeout) });
      } catch (err) {
        throw new Error(`V2C request failed: ${err.message || err}`);
      }
      const body = await res.text().catch(() => "");
      if (!res.ok) throw new Error(`The charger returned HTTP ${res.status} for ${key}=${value}`);
      if (body.trim().toUpperCase() !== "OK") {
        const detail = body.trim();
        throw new Error(`The charger rejected ${key}=${value}${detail ? `: ${detail}` : ""}`);
      }
    });
  }

  setPaused(paused) {
    return this.write("Paused", paused ? 1 : 0);
  }

  setLocked(locked) {
    return this.write("Locked", locked ? 1 : 0);
  }

  async setIntensity(amps) {
    const value = Number(amps);
    if (!Number.isFinite(value) || value < 6 || value > 32) {
      throw new Error("Current must be between 6 and 32 A");
    }
    return this.write("Intensity", Math.round(value));
  }

  async setChargeMode(mode) {
    const value = Number(mode);
    if (!CHARGE_MODES.has(value)) throw new Error("Unsupported charge mode");
    return this.write("ChargeMode", value);
  }
}

module.exports = {
  V2cApi,
  CHARGE_MODE_OPTIONS,
  CHARGE_MODES,
  parseRealtimeData,
  mapRealtimeData,
  normalizeHost,
};
