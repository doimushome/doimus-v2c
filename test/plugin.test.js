"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const plugin = require("../index");

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

const CHARGING_RAW = {
  ID: "example-charger",
  FirmwareVersion: "2.5.1",
  ChargeState: 2,
  ChargeMode: 0,
  ReadyState: 0,
  ChargePower: 2992.34,
  VoltageInstallation: 222,
  ChargeEnergy: 0.37,
  ChargeTime: 454,
  HousePower: 3236.38,
  FVPower: 0,
  BatteryPower: 0,
  Paused: 0,
  Locked: 0,
  Timer: 0,
  Intensity: 14,
  IntensityMeasure_L1: 13.48,
  VoltageMeasure_L1: 220.12,
  Dynamic: 1,
  MinIntensity: 6,
  MaxIntensity: 15,
  PauseDynamic: 0,
  DynamicPowerMode: 0,
  SSID: "example-network",
  IP: "192.0.2.10",
  SignalStatus: 3,
};

const IDLE_RAW = {
  ID: "example-charger",
  FirmwareVersion: "2.4.6",
  ChargeState: 1,
  ReadyState: 1,
  ChargePower: 0,
  VoltageInstallation: 222,
  ChargeEnergy: 0,
  ChargeTime: 0,
  HousePower: 504.7,
  FVPower: 0,
  BatteryPower: 0,
  Paused: 0,
  Locked: 0,
  Timer: 0,
  Intensity: 15,
  Dynamic: 1,
  MinIntensity: 6,
  MaxIntensity: 15,
  PauseDynamic: 0,
  DynamicPowerMode: 0,
};

function makeFakeApi() {
  const api = {
    registered: [],
    updates: [],
    logs: [],
    config: {},
    log(level, msg) {
      this.logs.push({ level, msg });
    },
    registerDevice(device) {
      this.registered.push(device);
    },
    updateDeviceState(deviceId, state) {
      this.updates.push({ deviceId, state });
    },
    getConfig() {
      return this.config;
    },
    onCommand(handler) {
      this.commandHandler = handler;
      return () => {
        if (this.commandHandler === handler) this.commandHandler = null;
      };
    },
    onAction(handler) {
      this.actionHandler = handler;
      return () => {
        if (this.actionHandler === handler) this.actionHandler = null;
      };
    },
  };
  return api;
}

function makeFakeClient(raw = CHARGING_RAW) {
  return {
    calls: [],
    raw: clone(raw),
    fail: null,
    async getRealtimeData() {
      this.calls.push(["read"]);
      if (this.fail) throw new Error(this.fail);
      return clone(this.raw);
    },
    async setPaused(value) {
      this.calls.push(["setPaused", value]);
    },
    async setLocked(value) {
      this.calls.push(["setLocked", value]);
    },
    async setIntensity(value) {
      this.calls.push(["setIntensity", value]);
    },
    async setChargeMode(value) {
      this.calls.push(["setChargeMode", value]);
    },
  };
}

async function setup(config, fake = makeFakeClient()) {
  const api = makeFakeApi();
  api.config = config;
  plugin.__setClientFactory(() => fake);
  await plugin.start(config, api);
  return { api, fake };
}

test.afterEach(() => {
  plugin.stop();
  plugin.__setClientFactory(null);
  plugin.__setDiscovery(null);
});

test("registers a car_charger device with controls and state", async () => {
  const { api } = await setup({ ip: "192.168.1.60", name: "Garage Trydan" });

  assert.equal(api.registered.length, 1);
  const device = api.registered[0];
  assert.equal(device.id, "v2c-example-charger");
  assert.equal(device.name, "Garage Trydan");
  assert.equal(device.type, "car_charger");
  for (const key of ["on", "locked", "max_current", "connector_status", "power", "session_energy_wh", "charge_mode"]) {
    assert.ok(device.capabilities.includes(key), `capability ${key}`);
  }
  assert.equal(device.state.connector_status, "charging");
  assert.equal(device.state.power, 2992.3);

  const rows = device.metadata.ui.sections[0].rows;
  assert.equal(rows.find((row) => row.key === "on").type, "toggle");
  assert.equal(rows.find((row) => row.key === "locked").type, "toggle");
  const stepper = rows.find((row) => row.key === "max_current");
  assert.equal(stepper.type, "stepper");
  assert.equal(stepper.min_key, "min_current");
  assert.equal(stepper.max_key, "max_current_limit");
  assert.equal(stepper.unit, "A");
  assert.ok(rows.find((row) => row.key === "charge_mode" && row.type === "segment"));
  assert.ok(rows.find((row) => row.key === "connector_status" && row.type === "value"));

  const last = api.updates.at(-1);
  assert.equal(last.deviceId, "v2c-example-charger");
  assert.equal(last.state.connector_status, "charging");
  assert.equal(last.state.session_energy_wh, 370);
});

test("omits the phase-mode control when the firmware does not report ChargeMode", async () => {
  const { api } = await setup({ ip: "192.168.1.60" }, makeFakeClient(IDLE_RAW));
  const rows = api.registered[0].metadata.ui.sections[0].rows;
  assert.equal(rows.find((row) => row.key === "charge_mode"), undefined);
  assert.equal(api.registered[0].metadata.ui.sections[0].rows.find((row) => row.key === "on").type, "toggle");
  assert.equal(api.updates.at(-1).state.connector_status, "waiting_for_ev");
  assert.equal(api.updates.at(-1).state.ready, true);
});

test("maps app commands onto the charger's write API", async () => {
  const { api, fake } = await setup({ ip: "192.168.1.60" });
  const deviceId = api.registered[0].id;

  await api.commandHandler(deviceId, "on", false);
  await api.commandHandler(deviceId, "on", true);
  await api.commandHandler(deviceId, "pause", true);
  await api.commandHandler(deviceId, "resume", true);
  await api.commandHandler(deviceId, "locked", true);
  await api.commandHandler(deviceId, "max_current", 50);
  await api.commandHandler(deviceId, "max_current", 2);
  await api.commandHandler(deviceId, "charge_mode", 1);
  await api.commandHandler(deviceId, "unknown_key", 1);
  await api.commandHandler("other-device", "on", true);

  assert.deepEqual(fake.calls.filter((c) => c[0] !== "read"), [
    ["setPaused", true],
    ["setPaused", false],
    ["setPaused", true],
    ["setPaused", false],
    ["setLocked", true],
    ["setIntensity", 15],
    ["setIntensity", 6],
    ["setChargeMode", 1],
  ]);
  assert.ok(api.updates.some((entry) => entry.state.max_current === 15));
});

test("command failure is logged and rethrown", async () => {
  const fake = makeFakeClient();
  const { api } = await setup({ ip: "192.168.1.60" }, fake);
  fake.setPaused = async () => {
    throw new Error("The charger rejected Paused=1");
  };

  await assert.rejects(
    () => api.commandHandler(api.registered[0].id, "on", false),
    /rejected Paused=1/,
  );
  assert.ok(api.logs.some((entry) => entry.level === "warn" && /failed/.test(entry.msg)));
});

test("publishes offline state and throttles the warning while unreachable", async () => {
  const fake = makeFakeClient();
  const { api } = await setup({ ip: "192.168.1.60" }, fake);

  fake.fail = "ECONNREFUSED";
  await plugin.__pollOnce();
  const offline = api.updates.at(-1);
  assert.equal(offline.state.online, false);
  assert.equal(offline.state.connector_status, "offline");
  assert.equal(api.logs.filter((entry) => entry.level === "warn").length, 1);

  await plugin.__pollOnce();
  assert.equal(api.logs.filter((entry) => entry.level === "warn").length, 1);
  assert.equal(api.logs.filter((entry) => entry.level === "debug").length, 1);
});

test("setConfig tears down the old instance and starts with the new config", async () => {
  const first = makeFakeClient(CHARGING_RAW);
  const second = makeFakeClient({ ...IDLE_RAW, ID: "second-charger" });
  const api = makeFakeApi();
  const config = { ip: "10.0.0.1", pollInterval: 300 };
  api.config = config;
  plugin.__setClientFactory((cfg) => (cfg.ip === "10.0.0.2" ? second : first));

  await plugin.start(config, api);
  await plugin.setConfig({ ip: "10.0.0.2", pollInterval: 300 });

  assert.equal(api.registered.length, 2);
  assert.equal(api.registered[0].id, "v2c-example-charger");
  assert.equal(api.registered[1].id, "v2c-second-charger");
  assert.equal(api.registered[1].name, "V2C Trydan");
});

test("testConfig reports the charger state or a readable failure", async () => {
  const api = makeFakeApi();
  api.config = { ip: "192.168.1.60" };
  plugin.__setDiscovery(async () => []);
  plugin.__setClientFactory(() => makeFakeClient());
  plugin.start(api.config, api);
  await new Promise((resolve) => setTimeout(resolve, 10));

  const ok = await api.actionHandler("testConfig");
  assert.equal(ok.ok, true);
  assert.match(ok.message, /charging/);
  assert.match(ok.message, /2992 W/);

  const apiNoIp = makeFakeApi();
  apiNoIp.config = {};
  plugin.stop();
  plugin.__setClientFactory(() => makeFakeClient());
  plugin.start(apiNoIp.config, apiNoIp);
  const missing = await apiNoIp.actionHandler("testConfig");
  assert.equal(missing.ok, false);
  assert.match(missing.message, /IP address/);

  plugin.stop();
  const apiFail = makeFakeApi();
  apiFail.config = { ip: "192.168.1.60" };
  const fake = makeFakeClient();
  fake.getRealtimeData = async () => {
    throw new Error("timeout");
  };
  plugin.__setClientFactory(() => fake);
  plugin.start(apiFail.config, apiFail);
  const failed = await apiFail.actionHandler("testConfig");
  assert.equal(failed.ok, false);
  assert.match(failed.message, /timeout/);

  await assert.rejects(() => apiFail.actionHandler("nope"), /unknown action/);
});

test("discover action returns candidates and handles failures", async () => {
  plugin.__setClientFactory(() => makeFakeClient());
  plugin.__setDiscovery(async () => [
    { ip: "192.168.1.61", name: "V2C Trydan (example-charger)" },
  ]);
  const api = makeFakeApi();
  await plugin.start({ ip: "192.168.1.60", pollInterval: 300 }, api);
  const found = await api.actionHandler("discover");
  assert.deepEqual(found, {
    candidates: [{ name: "V2C Trydan (example-charger)", ip: "192.168.1.61" }],
  });

  plugin.stop();
  plugin.__setClientFactory(() => makeFakeClient());
  plugin.__setDiscovery(async () => {
    throw new Error("scan failed");
  });
  const api2 = makeFakeApi();
  await plugin.start({ ip: "192.168.1.60", pollInterval: 300 }, api2);
  const failed = await api2.actionHandler("discover");
  assert.deepEqual(failed, { candidates: [], message: "scan failed" });
});

test("starts from auto-discovery when no IP is configured", async () => {
  const seen = [];
  plugin.__setDiscovery(async () => [{ ip: "192.168.1.77", name: "V2C Trydan" }]);
  plugin.__setClientFactory((cfg) => {
    seen.push(cfg.ip);
    return makeFakeClient();
  });
  const api = makeFakeApi();
  await plugin.start({ pollInterval: 300 }, api);
  assert.deepEqual(seen, ["192.168.1.77"]);
  assert.equal(api.registered.length, 1);

  plugin.stop();
  plugin.__setDiscovery(async () => []);
  plugin.__setClientFactory((cfg) => {
    seen.push(cfg.ip);
    return makeFakeClient();
  });
  const api2 = makeFakeApi();
  await plugin.start({ pollInterval: 300 }, api2);
  assert.equal(api2.registered.length, 0);
  assert.deepEqual(seen, ["192.168.1.77"]);
  assert.ok(api2.logs.some((entry) => entry.level === "error"));
});

test("stop is idempotent and disposes handlers", async () => {
  plugin.stop();
  const { api } = await setup({ ip: "192.168.1.60" });
  assert.ok(api.commandHandler);
  assert.ok(api.actionHandler);
  plugin.stop();
  assert.equal(api.commandHandler, null);
  assert.equal(api.actionHandler, null);
  plugin.stop();
});
