"use strict";

const os = require("node:os");
const { httpFetch } = require("./http");
const { parseRealtimeData } = require("./v2c-api");

const PROBE_TIMEOUT_MS = 800;
const BATCH_SIZE = 32;

// The subnets to try, most likely first. The host's own interfaces name the
// real LAN on a host-networked container; the well-known home ranges are the
// fallback for a container that only sees a docker bridge (172.x is ranked
// after them because that is what a bridge looks like).
const FALLBACK_SUBNETS = ["192.168.1", "192.168.0", "192.168.2", "10.0.0", "10.0.1"];

function isPrivateIPv4(address) {
  const octets = String(address).split(".").map(Number);
  const in10 = octets[0] === 10;
  const in172 = octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31;
  const in192 = octets[0] === 192 && octets[1] === 168;
  return in10 || in172 || in192;
}

function interfacePrefixes() {
  const prefixes = new Set();
  for (const [name, addresses] of Object.entries(os.networkInterfaces())) {
    if (/^(lo|docker\d*|br-|veth|virbr)/.test(name)) continue;
    for (const address of addresses || []) {
      if (address.family !== "IPv4" && address.family !== 4) continue;
      if (address.internal) continue;
      if (!isPrivateIPv4(address.address)) continue;
      prefixes.add(address.address.replace(/\.\d+$/, ""));
    }
  }
  return Array.from(prefixes);
}

function orderedSubnets() {
  const fromInterfaces = interfacePrefixes();
  const non172 = fromInterfaces.filter((prefix) => !prefix.startsWith("172."));
  const from172 = fromInterfaces.filter((prefix) => prefix.startsWith("172."));
  return [...new Set([...non172, ...FALLBACK_SUBNETS, ...from172])];
}

// One probe against the Trydan's local API. A host that does not answer at all
// yields null rather than an error, so a /24 sweep is not slowed by rejections.
async function probeTrydan(ip, timeoutMs = PROBE_TIMEOUT_MS) {
  try {
    const res = await httpFetch(`http://${ip}/RealTimeData`, {
      headers: { Connection: "close" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    const data = parseRealtimeData(await res.text());
    const id = data.ID != null && String(data.ID).trim() ? ` (${String(data.ID).trim()})` : "";
    return { ip, name: `V2C Trydan${id}` };
  } catch (_) {
    return null;
  }
}

// Sweep one /24 at a time until a charger answers or the action budget runs out.
async function discoverTrydan(budgetMs, batchSize = BATCH_SIZE) {
  const deadline = Date.now() + budgetMs;
  for (const prefix of orderedSubnets()) {
    if (Date.now() >= deadline) break;
    const found = [];
    for (let start = 1; start <= 254 && Date.now() < deadline; start += batchSize) {
      const batch = [];
      for (let i = start; i < Math.min(start + batchSize, 255); i++) {
        batch.push(`${prefix}.${i}`);
      }
      const results = await Promise.all(batch.map((ip) => probeTrydan(ip)));
      for (const candidate of results) {
        if (candidate) found.push(candidate);
      }
    }
    if (found.length) return found;
  }
  return [];
}

module.exports = {
  discoverTrydan,
};
