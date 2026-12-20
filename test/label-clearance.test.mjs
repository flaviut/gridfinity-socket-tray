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

const footprints = {
  61292: { '1x1': 8 },
  61339: { '1x1': 8 },
  69344: { '1x2': 8 },
  69346: { '1x2': 8 },
  69560: { '1x3': 12, '2x3': 1 },
  69561: { '1x3': 11, '2x3': 2 },
  72753: { '1x1': 1, '1x2': 1 },
}

const presets = new URL('../presets/', import.meta.url)
for (const file of readdirSync(presets).filter(name => name.endsWith('.csv'))) {
  test(`${file}: packing and label clearance`, () => {
    const rows = parseCsv(readFileSync(new URL(file, presets), 'utf8'))
    const { sets, errors } = validateRows(rows)
    assert.deepEqual(errors, [])
    const counts = {}
    for (const set of sets) {
      const remaining = new Set(set.sockets)
      for (const tray of pack(set)) {
        const key = `${tray.columns}x${tray.rows}`
        counts[key] = (counts[key] ?? 0) + 1
        for (const { socket } of tray.seats) assert.ok(remaining.delete(socket), socket.size)
        checkClearance(tray)
      }
      assert.equal(remaining.size, 0)
    }
    const expected = footprints[file.match(/\d+/)?.[0]]
    if (expected) assert.deepEqual(counts, expected)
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
