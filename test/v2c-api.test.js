"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

const {
  V2cApi,
  parseRealtimeData,
  mapRealtimeData,
  normalizeHost,
} = require("../v2c-api");

const FIXTURE_246 = {
  ID: "example-charger",
  FirmwareVersion: "2.4.6",
  ChargeState: 1,
  ReadyState: 1,
  ChargePower: 0.0,
  VoltageInstallation: 222,
  ChargeEnergy: 0.0,
  SlaveError: 0,
  ChargeTime: 0,
  HousePower: 504.7,
  FVPower: 0.0,
  BatteryPower: 0.0,
  Paused: 0,
  Locked: 0,
  Timer: 0,
  Intensity: 15,
  Dynamic: 1,
  MinIntensity: 6,
  MaxIntensity: 15,
  PauseDynamic: 0,
  DynamicPowerMode: 0,
  ContractedPower: 3300,
  SSID: "example-network",
  IP: "192.0.2.10",
  SignalStatus: 3,
};

const FIXTURE_251_CHARGING = {
  ID: "example-charger",
  FirmwareVersion: "2.5.1",
  ChargeState: 2,
  ChargeMode: 0,
  ReadyState: 0,
  ChargePower: 2992.34,
  VoltageInstallation: 222,
  ChargeEnergy: 0.37,
  SlaveError: 0,
  ChargeTime: 454,
  GridPower: 3236.38,
  HousePower: 3236.38,
  FVPower: 0.0,
  BatteryPower: 0.0,
  Paused: 0,
  Locked: 0,
  Timer: 0,
  Intensity: 14,
  IntensityMeasure_L1: 13.48,
  IntensityMeasure_L2: 0.0,
  IntensityMeasure_L3: 0.0,
  VoltageMeasure_L1: 220.12,
  VoltageMeasure_L2: 0.0,
  VoltageMeasure_L3: 0.0,
  Dynamic: 1,
  MinIntensity: 6,
  MaxIntensity: 15,
  PauseDynamic: 0,
  DynamicPowerMode: 0,
  ContractedPower: 3300,
  SSID: "example-network",
  IP: "192.0.2.10",
  SignalStatus: 3,
};

test("parseRealtimeData parses a real firmware payload", () => {
  const data = parseRealtimeData(JSON.stringify(FIXTURE_246));
  assert.equal(data.ID, "example-charger");
  assert.equal(data.ChargeState, 1);
});

test("parseRealtimeData repairs a missing comma before ReadyState", () => {
  const malformed =
    '{"ChargeState": 1 "ReadyState": 1, "ChargePower": 0, "ChargeEnergy": 0, "ChargeTime": 0}';
  const data = parseRealtimeData(malformed);
  assert.equal(data.ChargeState, 1);
  assert.equal(data.ReadyState, 1);
});

test("parseRealtimeData rejects malformed or incomplete responses", () => {
  assert.throws(() => parseRealtimeData(""), /empty response/i);
  assert.throws(() => parseRealtimeData("not json"), /invalid JSON/i);
  assert.throws(
    () => parseRealtimeData(JSON.stringify({ ChargeState: 1, ChargePower: 0, ChargeEnergy: 0 })),
    /missing ChargeTime/i,
  );
  assert.throws(() => parseRealtimeData("[1,2,3]"), /unexpected response/i);
});

test("mapRealtimeData maps an idle charger", () => {
  const state = mapRealtimeData({ ...FIXTURE_246, ChargeState: 0, Locked: 1, Intensity: 0 });
  assert.equal(state.connector_status, "idle");
  assert.equal(state.on, false);
  assert.equal(state.paused, false);
  assert.equal(state.locked, true);
  assert.equal(state.outlet_in_use, false);
  assert.equal(state.error, false);
  assert.equal(state.power, 0);
  assert.equal(state.session_energy_wh, 0);
  assert.equal(state.session_time_s, 0);
  assert.equal(state.voltage, 222);
  assert.equal(state.ready, true);
  assert.equal(state.min_current, 6);
  assert.equal(state.max_current_limit, 15);
  assert.equal(state.max_current, 0);
  assert.equal(state.house_power, 504.7);
  assert.equal(state.firmware_version, "2.4.6");
  assert.equal(state.charge_mode, undefined);
});

test("mapRealtimeData maps a charging session", () => {
  const state = mapRealtimeData(FIXTURE_251_CHARGING);
  assert.equal(state.connector_status, "charging");
  assert.equal(state.on, true);
  assert.equal(state.outlet_in_use, true);
  assert.equal(state.power, 2992.3);
  assert.equal(state.session_energy_wh, 370);
  assert.equal(state.session_time_s, 454);
  assert.equal(state.current, 13.5);
  assert.equal(state.voltage, 220.1);
  assert.equal(state.max_current, 14);
  assert.equal(state.charge_mode, 0);
  assert.equal(state.house_power, 3236.4);
  assert.equal(state.grid_power, 3236.4);
  assert.equal(state.ready, false);
});

test("mapRealtimeData marks a paused session and errors", () => {
  const paused = mapRealtimeData({ ...FIXTURE_251_CHARGING, Paused: 1 });
  assert.equal(paused.connector_status, "paused");
  assert.equal(paused.paused, true);
  assert.equal(paused.on, false);

  const fault = mapRealtimeData({ ...FIXTURE_251_CHARGING, ChargeState: 5 });
  assert.equal(fault.connector_status, "error");
  assert.equal(fault.error, true);
  assert.equal(fault.on, false);
});

test("mapRealtimeData falls back to installation voltage and omits unreported current", () => {
  const state = mapRealtimeData(FIXTURE_246);
  assert.equal(state.connector_status, "waiting_for_ev");
  assert.equal(state.on, true);
  assert.equal(state.current, undefined);
  assert.equal(state.voltage, 222);
});

function listen(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve(server));
  });
}

test("V2cApi reads /RealTimeData and writes /write/<key>=<value>", async () => {
  const requests = [];
  let writeReply = "OK";
  const server = await listen((req, res) => {
    requests.push(req.url);
    if (req.url === "/RealTimeData") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(FIXTURE_251_CHARGING));
      return;
    }
    if (req.url.startsWith("/write/")) {
      res.writeHead(200);
      res.end(writeReply);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  try {
    const api = new V2cApi(`127.0.0.1:${server.address().port}`);
    const data = await api.getRealtimeData();
    assert.equal(data.ChargeState, 2);

    await api.setPaused(true);
    await api.setPaused(false);
    await api.setLocked(true);
    await api.setIntensity(12);
    await api.setChargeMode(1);

    assert.deepEqual(requests, [
      "/RealTimeData",
      "/write/Paused=1",
      "/write/Paused=0",
      "/write/Locked=1",
      "/write/Intensity=12",
      "/write/ChargeMode=1",
    ]);

    writeReply = "ERR";
    await assert.rejects(() => api.setPaused(true), /rejected Paused=1/);
  } finally {
    server.close();
  }
});

test("V2cApi rejects bad values, HTTP errors and serializes requests", async () => {
  let active = 0;
  let maxActive = 0;
  const server = await listen((req, res) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    setTimeout(() => {
      active -= 1;
      if (req.url === "/RealTimeData") {
        res.writeHead(200);
        res.end(JSON.stringify(FIXTURE_246));
      } else if (req.url.startsWith("/write/")) {
        res.writeHead(500);
        res.end("boom");
      } else {
        res.writeHead(404);
        res.end();
      }
    }, 30);
  });
  try {
    const api = new V2cApi(`127.0.0.1:${server.address().port}`);
    await assert.rejects(() => api.setIntensity(3), /between 6 and 32/);
    await assert.rejects(() => api.setChargeMode(9), /Unsupported charge mode/);
    await assert.rejects(() => api.setPaused(true), /HTTP 500/);
    await Promise.all([api.getRealtimeData(), api.getRealtimeData()]);
    assert.equal(maxActive, 1, "requests are serialized");
  } finally {
    server.close();
  }
});

test("V2cApi requires a host and normalizes a full URL", () => {
  assert.throws(() => new V2cApi(""), /IP address first/);
  assert.equal(normalizeHost("http://192.168.1.60/"), "192.168.1.60");
  assert.equal(normalizeHost(" 192.168.1.60 "), "192.168.1.60");
});
