# DG-LAB integration for SlvCtrl+

Community integration that lets a SlvCtrl+ server drive DG-LAB devices directly over Bluetooth Low
Energy, following the protocol DG-LAB published at
<https://github.com/dungeonlab-open/dglab-bluetooth-protocol>. No phone app, no relay server.

> **Status: early version (0.2), work in progress. It still needs improvements before it can be
> relied on.** It is
> written from the documentation and has seen little real hardware so far:
>
> - Coyote 3.0: found and connects (on Windows and on a Raspberry Pi 4). Its controls have not been tried on it.
> - Pawprint: with firmware 1.1 it connects and sends its readings; their accuracy, the button and
>   the lights are not checked. With firmware 1.0 it sends nothing.
> - Coyote 2.0, Civet, Opossum: never seen on real hardware, only simulated.
>
> Expect rough edges: devices that need several tries to connect, values to confirm, missing
> features (see the [roadmap](ROADMAP.md)). Reports and fixes are welcome. The byte
> encoders are checked against every example of the documentation and the device logic against
> simulated peripherals (`node --test`). For a first try on a stimulator: electrodes off the
> body, or intensity limits at their lowest.

## Devices

| Device | Bluetooth name | Type in SlvCtrl+ | What you get |
|---|---|---|---|
| Coyote 3.0 | `47L121000` | `dgLabCoyote3` | Per channel: intensity (0-200), frequency (1-100 Hz), pulse (0-100 %), limit (0-200), pattern, mode (Standard or Shock), shock. Pause (output off, levels kept; resuming brings the pulse back over 2 s). Battery. |
| Coyote 2.0 | `D-LAB ESTIM01` | `dgLabCoyote2` | Same controls as the 3.0. Battery. |
| Pawprint 1.1 | `47L120300` (`47L120100` = 1.0) | `dgLabPawprint` | Button, acceleration, X/Y/Z angles, external voltage, shoulder-light colour. Battery. |
| Civet | `47L124000` | `dgLabCivet` | Pressure (kPa), pressure range (the pressures counted as 0 % and 100 %), pressure level (%), arousal (%), set to zero, flip display. Battery. Arousal is not reported by the sensor: it is worked out here from the rises of the pressure above its recent average, and fades with a 10 s half-life. |
| Opossum | `47L127000` | `dgLabOpossum` | Per channel: intensity (0-200), vibration (0-100 %). Pause. Buttons held. Battery. |

All attributes can be used from automations like those of any other device. On top of them,
automation rules get *Give a shock* (Coyote) and *Set both channels to zero* (Coyote, Opossum).

### Coyote patterns and shock mode

A pattern is a loop of 0.1 s steps (`src/patterns.js`). Each step plays a share of the channel's
pulse setting. *Breathing* and *Tide* are the two built-in pulses published in the DG-LAB
documentation, with their own frequencies; *Pulse*, *Wave* and *Ramp* are simple shapes written for
this integration and keep the frequency chosen on the channel.

In **Shock** mode a channel stays silent. Writing `true` to `shockA` / `shockB` plays half a second
of steady pulse at the channel's intensity, frequency and pulse setting; the pattern is not used.
A shock does nothing while paused or with the intensity at zero. Leaving shock mode brings the
output back gradually, like resuming from a pause.

## Install

The server needs the integration loader (`src/integration/` of the server in this workspace).

1. Copy this folder to `~/.slvctrlplus/integrations/dglab` on the machine running the server
   (`C:\Users\<you>\.slvctrlplus\integrations\dglab` on Windows). While developing, the server can
   instead be pointed at the folder with the `SLVCTRLPLUS_INTEGRATIONS` environment variable
   (several folders separated by `;` on Windows, `:` elsewhere).
2. Restart the server. Its log says `Integration 'DG-LAB' loaded, adds the 'dgLab' device source`.
3. In the web interface, open **Integrations**: the five DG-LAB devices are listed with a
   *Community* tag. Press **Set up** on one of them (it turns the connection on for all five).
4. Turn the device on, close the DG-LAB phone app (a device talks to one host at a time) and
   keep it close to the server. It appears under **Devices**.

The **Pawprint** does not show itself on its own: once it is on, press and hold its button until
its three shoulder lights alternate between white and blue. Only then can it be found. A unit that
announces itself as `47L120100` runs firmware 1.0: it connects, but the documentation only
describes firmware 1.1 (`47L120300`), and on a real 1.0 unit no reading came through. Update it
from the DG-LAB app (Settings, Update Accessory Firmware): the same unit, once updated, sent its
angles, acceleration, voltage and battery level.

The machine needs a Bluetooth Low Energy adapter, as for the other Bluetooth integrations.

There is nothing to `npm install`: the integration has no dependency of its own.

## Safety choices (stimulators)

- Both channels are set to intensity 0 on every connection, whatever the device was left at.
- A channel outputs nothing while its intensity or its pulse is 0.
- The intensity never goes above the channel's limit. On the Coyote 3.0 the limit is also written
  into the device (`BF` command, after every connection as the documentation requires), so its
  wheels obey it too. The Coyote 2.0 has no such limit: a wheel pushing above it is brought back.
- The device only plays what it is sent every 100 ms: if the server stops, crashes or goes out of
  range, the output stops by itself within 0.1 s.
- A lost connection is never resumed where it was: the device is dropped, found again and starts
  from 0.
- When the server stops or the connection is turned off, the intensities are set to 0 first.
- The Coyote 3.0 wheels keep working; the interface follows what the device reports.

## Settings

Optional, in the `config` of the `dgLab` device source (`~/.slvctrlplus/settings.json`):

| Key | Default | Meaning |
|---|---|---|
| `softLimit` | `100` | Limit both channels start with on each connection (0-200). It can be changed per channel from the device card afterwards. |
| `frequencyBalance` | `160` | Coyote 3.0 frequency balance parameter (0-255), both channels. |
| `intensityBalance` | `0` | Coyote 3.0 intensity balance parameter (0-255), both channels. |

The Coyote 3.0 keeps these three values across power cycles and the protocol sends them together,
so the values above replace whatever the official app had stored.

## What is not done

What comes next is in the **[roadmap](ROADMAP.md)**. In detail:

- Trials on real hardware of everything listed in the status at the top of this page.
- Custom pulse shapes: a channel plays a steady pulse or one of the built-in patterns. Other
  shapes are made by changing `pulseA` / `frequencyA` over time from an automation.
- The Pawprint's built-in trigger modes (random reaction, probability, thresholds): the sensor is
  put in raw mode and reports its readings; the logic belongs in SlvCtrl+ automations.
- Open points of the documentation, decided as follows until checked on hardware:
  - Coyote 2.0: channel A intensity is written to bits 21-11 of `PWM_AB2` and its pulse data to
    `PWM_B34`, as the documentation's table says. If the channels turn out swapped, swap them in
    `src/devices.js` (`V2_WAVE_A` / `V2_WAVE_B`) and `v2Strength` in `src/protocol.js`.
  - Opossum: the two-byte button mask is read low byte first.
  - Pawprint 1.0 (`47L120100`) is given the 1.1 protocol; DG-LAB recommends updating it to 1.1.

## The manifest

`slvctrlplus.json` is what the server and the interface read:

| Field | Meaning |
|---|---|
| `kind` | `"devices"` (default) for an integration that makes hardware work, `"virtual"` for helpers that need no hardware. Virtual ones are listed under *Virtual tools* instead of *Devices*. |
| `name`, `version`, `description`, `author`, `license`, `icon` (SVG markup), `guide` (https link), `keywords` | Shown on the cards and used by the search. |
| `connection` | `"bluetooth"`, `"usb"` or `"network"`: how the devices connect. Ignored for a virtual tool. |
| `devices` | What it supports: `name`, and optionally `model` (the type the server reports once connected), `description`, `guide`, `keywords`, and `card`: what the Mission Control card of the device holds. The app draws it with its own blocks; the format is in the app's `docs/device-cards.md`. |
| `server` | `entry` (file to load), `provider` (name of the connection type it adds), `apiVersion`. |

## Files

```
slvctrlplus.json   what the server and the interface read: name, devices, entry file, provider name
index.js           entry: registers the device types and builds the Bluetooth provider
src/protocol.js    byte encoders / decoders, pure functions
src/gatt.js        finds the characteristics of a connected device
src/devices.js     one class per device
test/              node --test
```

## Tests

```
node --test
```

`test/protocol.test.js` needs nothing. `test/devices.test.js` runs the devices against simulated
peripherals on top of a built SlvCtrl+ server (`npm run build` there); it looks for it in
`../slvctrlplus-server-main` or where `SLVCTRLPLUS_SERVER` points, and is skipped otherwise.

## Licence

The code of this integration is MIT. The protocol belongs to DG-LAB: it is published for
enthusiasts to use their own devices, and its documentation requires DG-LAB's prior authorization
for any commercial use.
This project is not affiliated with DG-LAB.
