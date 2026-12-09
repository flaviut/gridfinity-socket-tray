# Gridfinity Socket Tray

Generate 3D-printable Gridfinity trays for your socket sets. Preview the assembled trays and download a 3MF project with trays, two-color labels, and springs on separate plates.

## Generate a project

Enter one row per socket, including duplicates, or select a product and click **Add preset**. Preset rows are editable. You can also paste cells from a spreadsheet or replace the table with a CSV using this header:

```csv
system,size,diameter_mm,length_mm,set,layout
```

Use `metric` or `imperial` for the system and enter the label text in Size (for example, `10` or `7/16`). Measure the outside diameter and overall length in millimeters. The diameter must round up to at least 12 mm.

Set and Layout are optional. Unnamed sockets are grouped by measurement system. With **Auto** (blank in CSV), a socket inherits its set’s layout if the set uses only one; otherwise it uses `flat`.

The preview updates automatically. Select **Download 3MF**, then open the project in OrcaSlicer and configure filament changes before slicing. **OrcaSlicer 2.5.3+** keeps your active printer with all five filament slots and colors intact; on **OrcaSlicer 2.4.x and earlier**, uncheck **Preferences → Remember printer configuration** before switching printers so filament colors and assignments are preserved. After printing, press a spring into each tray slot and snap the label onto it.

## Run locally or host

With Node.js 24 and pnpm:

```sh
pnpm install --frozen-lockfile
pnpm dev
```

Run `pnpm build` and publish `dist/` to any static web host.

Inspired by snjames316's [universal socket tray](https://makerworld.com/en/models/654881-universal-socket-tray-112mm-length-3x-grid) and [snap-fit labels](https://makerworld.com/en/models/548436-snap-fit-labels-for-my-universal-tool-trays).
