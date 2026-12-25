# doimus-v2c

Doimus plugin for **V2C Trydan** EV chargers using the charger's **local HTTP API** — no V2C account or cloud service is needed.

## Setup

1. Install the plugin in Doimus and open its settings.
2. Enter the charger's LAN IP address (e.g. `192.168.1.60`) or tap **Scan** to find it on your network. If the field is left empty, the plugin scans the LAN at start.
3. Save (the app runs the connection test). The charger appears as an **EV Charger** (`car_charger`) device.
4. Keep the charger's local API on your trusted LAN — it has no authentication, so do not expose it to the internet.

## Config

| Field | Required | Description |
|---|---|---|
| Charger IP address | no | LAN address of the Trydan. **Scan** fills it; left empty, the plugin scans the network on start. |
| Name | no | Device name (default `V2C Trydan`). |
| Poll interval (seconds) | no | How often to read the local API (default 10, range 3–300). |

## Devices

Each charger is registered as a `car_charger` device:

| Capability / state | Description |
|---|---|
| `on` (toggle) | **Charging** switch: on resumes charging (`Paused=0`), off pauses it (`Paused=1`). |
| `locked` (toggle) | Lock / unlock the charge point (`Locked=1/0`). |
| `max_current` (stepper) | Current limit (`Intensity`, 6–32 A); bounds come from the charger's `MinIntensity` / `MaxIntensity`. |
| `charge_mode` (segment) | Phase mode: single-phase / three-phase / mixed (shown when the charger reports `ChargeMode`). |
| `pause` / `resume` (commands) | Automation aliases for the charging toggle; not shown as separate UI buttons. |
| `connector_status` | `idle`, `waiting_for_ev`, `charging`, `paused`, `error`, `offline`, `unknown`. |
| `power` | Charging power (`ChargePower`, W). |
| `session_energy_wh` / `session_time_s` | Current session energy (`ChargeEnergy`) and duration (`ChargeTime`). |
| `current` / `voltage` | Measured L1 current and voltage when reported; voltage falls back to the installation voltage. |
| `max_current` / `min_current` / `max_current_limit` | Current limit and its bounds (A). |
| `house_power` / `solar_power` / `battery_power` / `grid_power` | Meter/CT readings when reported by the charger. |
| `paused` / `locked` / `outlet_in_use` / `ready` | State flags. |
| `firmware_version` | Charger firmware version. |

## Notes and limitations

- **Local only:** talks to the charger's HTTP API (`/RealTimeData` and `/write/<key>=<value>`) with no authentication. Keep it on your trusted LAN.
- **Serialized requests:** reads and writes are sent one at a time; overlapping requests can make the charger unresponsive on PLC or weak Wi-Fi links.
- **Writes are not retried:** the charger answers `OK` on success; a lost acknowledgement can still mean the command executed, so the plugin never blindly repeats a write.
- **Malformed JSON tolerance:** some firmware versions omit a comma before `ReadyState`; the plugin repairs it.
- **Model coverage:** written against the Trydan local API (2.4.x / 2.5.x firmware observations). Trydan PRO master/secondary setups and other V2C models (Alva, Pole 2X) are unverified — check with your unit.
- **Not affiliated with V2C.** This is an independent Doimus plugin.

## References

Protocol references consulted (independent implementation, no upstream code included):

- [Home Assistant v2c integration](https://github.com/home-assistant/core/tree/dev/homeassistant/components/v2c)
- [pytrydan](https://github.com/dgomes/pytrydan)
- [V2C_trydan](https://github.com/Carbanog/V2C_trydan)

## Tests

```bash
npm test
```

## License

MIT — see [LICENSE.md](./LICENSE.md). Protocol references are credited in [NOTICE](./NOTICE).
