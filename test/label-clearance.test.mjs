import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'
import { pack, parseCsv, validateRows, wellFlare, wellRadius } from '../src/layout.ts'
import { LABEL_LENGTH } from '../src/model.ts'

function checkClearance(tray) {
  // Keep the entire opening clear in plan view, including under neighboring labels.
  const labelEdge = Math.max(...tray.seats.map(({ label }) => label[1])) + LABEL_LENGTH / 2
  for (const { socket, center } of tray.seats) {
    const radius = wellRadius(socket)
    const reach = tray.layout === 'flat'
      ? Math.hypot(socket.length, radius) - socket.length
      : radius + wellFlare
    const gap = center[1] - reach - labelEdge
    assert.ok(gap >= 0.5 - 1e-9, `${tray.set}, ${socket.size}: ${gap} mm label clearance`)
  }
}

const presets = new URL('../presets/', import.meta.url)
for (const file of readdirSync(presets).filter(name => name.endsWith('.csv'))) {
  test(`${file}: labels clear the openings`, () => {
    const rows = parseCsv(readFileSync(new URL(file, presets), 'utf8'))
    const { sets, errors } = validateRows(rows)
    assert.deepEqual(errors, [])
    for (const set of sets) for (const tray of pack(set)) checkClearance(tray)
  })
}

for (const [layout, diameter, length, count] of [
  ['flat', 30, 64, 1],
  ['upright', 30, 32, 1],
  ['upright', 19, 32, 2],
  ['upright', 13, 32, 3],
]) {
  test(`${count} × ${diameter} mm ${layout}: labels clear the openings without growing the tray`, () => {
    const sockets = Array.from({ length: count }, (_, i) => ({ size: String(i + 1), layout, diameter, length }))
    const trays = [...pack({ name: layout, system: 'metric', sockets })]
    assert.deepEqual(trays.map(t => [t.columns, t.rows]), [[1, layout === 'flat' ? 2 : 1]])
    checkClearance(trays[0])
  })
}
