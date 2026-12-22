# Roadmap

What is left to do for the DG-LAB integration. No dates: the order says what comes first, and it can
change. The server and the app have [their own roadmap](https://github.com/rubtatex/slvctrlplus-doc/blob/main/ROADMAP.md).

## Now: try it on real devices

- [ ] **Coyote 3.0**: intensity, limits, frequency, pulse, patterns, shock mode and pause. It is found and
  connects, but its controls have not been tried. Electrodes off the body for the first tries.
- [ ] **Coyote 3.0**: check that the output stops by itself when the server stops or goes out of range
- [ ] **Pawprint**: accuracy of the readings, the button and the lights

## Next

- [ ] **More reliable connection**: some devices need several tries
- [ ] **Coyote 2.0** on real hardware, starting with the two channels, which may be swapped
- [ ] **Opossum** on real hardware: intensity, vibration, and which button is which
- [ ] **Civet** on real hardware: pressure, set to zero, flip display, and whether the arousal estimate
  makes sense

## Later

- [ ] **Custom pulse shapes**, besides the built-in patterns

## Bugs to fix

- [ ] **Pawprint with firmware 1.0** connects but sends no reading. Updating it to 1.1 from the DG-LAB app
  solves it; the app should at least say so.

## Done

- [x] Coyote 3.0 found from Windows and from a Raspberry Pi
- [x] Pawprint with firmware 1.1 sends its readings
- [x] Mission Control cards described by the integration
- [x] Shock and stop actions for automation rules
