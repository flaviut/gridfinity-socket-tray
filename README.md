# Gridfinity Socket Gen

Generate 3D-printable Gridfinity trays for your socket sets. Preview the assembled trays and download a 3MF project with trays, two-color labels, and springs on separate plates.

## Generate a project

Import or paste a CSV with one row per socket, including duplicates:

```csv
system,size,diameter_mm,length_mm,set,layout
metric,10,14,25,Short metric,upright
metric,10,22,78,Deep impact,flat
```

- Use `metric` or `imperial` for `system`. `size` is the label text (for example, `10` or `7/16`). Measure the outside diameter and overall length in millimeters. The diameter must round up to at least 12 mm.
- `set` is optional. Without it, each measurement system is one set.
- Set `layout` to `flat` or `upright` for each socket. A set can use both, but each tray uses only one. Blank layouts inherit the set’s layout if it specifies only one, or use `flat` otherwise.

The preview updates automatically. Select **Download 3MF**, then open the project in OrcaSlicer, choose your printer, and configure filament changes before slicing. After printing, press a spring into each tray slot and snap the label onto it.

## Run locally or host

With Node.js 24:

```sh
npm ci
npm run dev
```

Run `npm run build` and publish `dist/` to any static web host.

Inspired by snjames316's [universal socket tray](https://makerworld.com/en/models/654881-universal-socket-tray-112mm-length-3x-grid) and [snap-fit labels](https://makerworld.com/en/models/548436-snap-fit-labels-for-my-universal-tool-trays).
