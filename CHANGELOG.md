# Changelog

## 0.2.0 (unreleased)

- The integration now describes the Mission Control card of each device in its manifest (`card`
  of a device): the app no longer holds anything about DG-LAB. Needs a SlvCtrl+ server and app
  that know described cards; with older ones the devices get the generic card.
- Automation rules can *give a shock* (Coyote) and *set both channels to zero* (Coyote, Opossum).
  Needs a server that runs rules; an older one ignores these actions.
- A Coyote 3.0 is found from Linux too: what it announces there looked like the mark of another
  maker, and it was ruled out. It now connects to a server on a Raspberry Pi 4.
- An unnamed Bluetooth device that does not answer when asked for its name is asked again, up to
  four times, instead of being ruled out at the first failure.
- Seen on real hardware: a Pawprint with firmware 1.0 (`47L120100`) is found after a long press
  on its button and connects, but sends no reading. Once updated to firmware 1.1 from the DG-LAB app, the same unit sends its
  angles, acceleration, voltage and battery. The README says how to make it visible and to
  update it.
- The Pawprint is marked as having nothing to drive; the Opossum's buttons and the Civet's zero
  and display flip are marked as belonging on the Devices page.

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
