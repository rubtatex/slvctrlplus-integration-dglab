# Changelog

## 0.1.0 (unreleased)

First version.

- Devices, over their Bluetooth protocol: Coyote 3.0, Coyote 2.0, Pawprint, Civet, Opossum.
- Coyote: intensity, limit, pulse level and frequency per channel; pause, with a gradual return;
  built-in patterns (Breathing, Tide, Pulse, Wave, Ramp); a shock mode giving a short burst.
- Civet: pressure, a pressure range, pressure in percent of that range, an arousal estimate,
  zero and display flip. Opossum: intensity and vibration per channel, pause, buttons.
  Pawprint: button, movement, angles, voltage, lights.
- Discovery: devices are recognised by their Bluetooth name. On machines where that name does not
  come with the advertisement (seen on Windows with a Coyote 3.0), a device that announces
  nothing about itself is connected to once to read its name, and left alone if it is not a
  DG-LAB device.
- `SLVCTRLPLUS_DGLAB_DEMO=1` adds simulated devices, to look at the cards without the hardware.

Not verified: a real Coyote 3.0 is found and connects; nothing else has run on real hardware.
