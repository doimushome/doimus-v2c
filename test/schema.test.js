"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const schema = JSON.parse(fs.readFileSync(path.join(root, "config.schema.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));

test("manifest declares a native plugin with the connection test action", () => {
  assert.equal(manifest.name, "doimus-v2c");
  assert.equal(manifest.doimus.type, "native");
  assert.equal(manifest.doimus.test_action, "testConfig");
  assert.match(manifest.version, /^\d+\.\d+\.\d+/);
});

test("config schema exposes a scan-enabled IP field and an advanced poll interval", () => {
  const ip = schema.schema.properties.ip;
  assert.equal(ip.type, "string");
  assert.equal(ip.required, undefined);
  assert.equal(ip.discover.action, "discover");
  assert.equal(ip.discover.valueKey, "ip");
  assert.equal(ip.discover.labelKey, "name");

  const poll = schema.schema.properties.pollInterval;
  assert.equal(poll.type, "integer");
  assert.equal(poll.default, 10);
  assert.equal(poll.advanced, true);
  assert.equal(poll.minimum, 3);
  assert.equal(poll.maximum, 300);
});
