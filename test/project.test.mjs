import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { strFromU8, unzipSync } from 'fflate'
import { XMLParser } from 'fast-xml-parser'
import Module from 'manifold-3d'
import opentype from 'opentype.js'
import { Geometry } from '../src/geometry.ts'
import { pack } from '../src/layout.ts'
import { BED, Filament, LABEL_HEIGHT, TOP } from '../src/model.ts'
import { buildProject } from '../src/project.ts'
import { exportProject } from '../src/three-mf.ts'

function font(name) {
  const bytes = readFileSync(new URL(`../src/assets/${name}`, import.meta.url))
  return opentype.parse(Uint8Array.from(bytes).buffer)
}

const cad = await Module()
cad.setup()
const { Manifold, Mesh } = cad
const geometry = new Geometry(cad, font('overpass-bold.otf'), font('osifont-lgpl3fe.ttf'))
const set = {
  name: 'Mixed', system: 'metric',
  sockets: [
    [19, 64, 'flat'], [13, 28, 'upright'], [18, 64, 'flat'], [13, 28, 'upright'],
    [13, 28, 'upright'], [30, 64, 'flat'], [42, 78, 'flat'], [19, 32, 'upright'], [19, 32, 'upright'],
  ].map(([diameter, length, layout], i) => ({ size: String(i + 10), diameter, length, layout })),
}
const trays = [...pack(set)]
const { preview, groups, cache } = await buildProject(geometry, [set])

function solid({ vertices, triangles }) {
  const body = new Manifold(new Mesh({ numProp: 3, vertProperties: vertices, triVerts: triangles }))
  assert.equal(body.status(), 'NoError')
  assert.ok(body.volume() > 0)
  return body
}

const meshes = new Map(preview.meshes.map(mesh => [mesh.id, solid(mesh)]))
const assembly = preview.instances.map(({ meshId, rotation, position }) => {
  const mesh = meshes.get(meshId)
  return (rotation ? mesh.rotate(rotation) : mesh).translate(position)
})

function checkWalls(body, count) {
  // A breakthrough joins two contours or opens a hole to the exterior.
  assert.equal(body.genus(), 0)
  assert.equal(body.slice(5).numContour(), 1, 'solid floor above the feet')
  for (const z of [TOP - 0.1, TOP - 2.1, TOP - 5]) {
    const section = body.slice(z)
    // Eroding both sides checks for a 0.4 mm web below the flared rim.
    const walls = z > TOP - 2 ? section : section.offset(-0.2)
    assert.equal(walls.numContour(), 1 + 2 * count, `walls at z=${z}`)
  }
}

function checkInsertion(index, socket, layout) {
  const obstacles = assembly.filter((_, i) => i !== index)
  const { position: [x, y, z] } = preview.instances[index]
  const { diameter, length, size } = socket
  const r = diameter / 2
  const envelope = Manifold.cylinder(length, r, r, 64)
  function check(pose, step) {
    for (const other of obstacles) {
      const overlap = pose.intersect(other)
      const volume = overlap.volume()
      overlap.delete()
      assert.ok(volume < 0.001, `${size}: ${step} intersects by ${volume} mm³`)
    }
    pose.delete()
  }

  if (layout === 'upright') {
    for (let lift = 0; lift <= TOP - z + 3; lift++) check(envelope.translate([x, y, z + lift]), `lift ${lift}`)
    return
  }

  // Center the socket in its play, then tilt until the far rim clears the tray.
  for (const direction of [1, -1]) {
    const pivot = [x, y + 0.25 + (direction < 0 ? length : 0), z + 0.25]
    const angle = Math.atan2(r, length) * 180 / Math.PI
    const tilt = fraction => envelope.rotate([direction * (angle * fraction - 90), 0, 0])
    for (let i = 0; i <= 10; i++) check(tilt(i / 10).translate(pivot), `tilt ${direction * i}/10`)
    const raised = tilt(1)
    for (let lift = 1; lift <= r + 4; lift++) check(raised.translate([x, pivot[1], pivot[2] + lift]), `lift ${lift}`)
  }
}

let index = 0
for (const tray of trays) {
  const start = index++
  const name = `${tray.layout} ${tray.seats.map(s => s.socket.size).join(', ')}`
  test(`${name}: walls and floor`, () => checkWalls(assembly[start], tray.seats.length))
  for (const { socket, label: [lx, ly], center: [cx, cy] } of tray.seats) {
    const label = index, seat = index + 2
    index += 3
    test(`${name}: label and insertion for ${socket.size}`, () => {
      const [dx, dy] = preview.instances[start].position
      const position = [dx + lx, dy + ly, TOP + LABEL_HEIGHT]
      assert.deepEqual(preview.instances[label].position, position)
      assert.deepEqual(preview.instances[label + 1].position, position)
      assert.deepEqual(preview.instances[seat].position.slice(0, 2), [dx + cx, dy + cy])

      const [background, letters] = cache.lettering.get(socket.size)
      assert.equal(preview.instances[label].meshId, background.id)
      assert.equal(preview.instances[label + 1].meshId, letters.id)
      assert.equal(preview.instances[seat].meshId, cache.sockets.get(`${socket.diameter}:${socket.length}`).id)
      checkInsertion(seat, socket, tray.layout)
    })
  }
}

test('printed labels match the input sockets in order', () => {
  const labels = groups.find(group => group.objects[0].parts[0].filament === Filament.Metric)
  assert.deepEqual(labels.objects.map(obj => obj.parts[1].mesh.id),
    set.sockets.map(socket => cache.lettering.get(socket.size)[1].id))
})

function readMesh({ vertices, triangles }) {
  const body = solid({
    vertices: new Float32Array(vertices.vertex.flatMap(({ x, y, z }) => [x, y, z])),
    triangles: new Uint32Array(triangles.triangle.flatMap(({ v1, v2, v3 }) => [v1, v2, v3])),
  })
  const box = body.boundingBox()
  body.delete()
  return box
}

function checkPlate(ids, origin, items, objects, bounds) {
  const placed = []
  for (const id of ids) {
    const transform = items.get(id).split(' ').map(Number)
    assert.deepEqual(transform.slice(0, 9), [1, 0, 0, 0, 1, 0, 0, 0, 1])
    const parts = objects.get(id).components.component.map(part => bounds.get(part.objectid))
    // Lettering and its background share a footprint and print as one object.
    const box = origin.map((offset, axis) => {
      const shift = transform[9 + axis] - offset
      const low = Math.min(...parts.map(p => p.min[axis])) + shift
      const high = Math.max(...parts.map(p => p.max[axis])) + shift
      assert.ok(low >= -1e-5 && high <= BED + 1e-5, `object ${id} outside bed on axis ${axis}`)
      return [low, high]
    })
    assert.ok(Math.abs(box[2][0]) < 1e-5, `object ${id} floats above bed`)
    for (const other of placed) {
      assert.ok(box.some(([lo, hi], i) => hi <= other[i][0] || lo >= other[i][1]), `object ${id} overlaps`)
    }
    placed.push(box)
  }
}

test('3MF contains closed solids and disjoint objects within each plate', () => {
  const files = unzipSync(exportProject(groups))
  const parser = new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: '',
    isArray: tag => ['component', 'model_instance', 'plate'].includes(tag),
  })
  const { model } = parser.parse(strFromU8(files['3D/3dmodel.model']))
  const { config } = parser.parse(strFromU8(files['Metadata/model_settings.config']))
  const objects = new Map(model.resources.object.map(obj => [obj.id, obj]))
  const bounds = new Map()
  for (const { id, mesh } of objects.values()) if (mesh) bounds.set(id, readMesh(mesh))

  const items = new Map(model.build.item.map(item => [item.objectid, item.transform]))
  const expected = groups.flatMap(group => group.objects)
  assert.equal(model.build.item.length, expected.length)
  assert.equal(items.size, expected.length)
  const columns = Math.ceil(Math.sqrt(config.plate.length))
  for (const [i, plate] of config.plate.entries()) {
    const ids = plate.model_instance.map(instance => instance.metadata.find(m => m.key === 'object_id').value)
    const origin = [i % columns * BED * 1.2, -Math.floor(i / columns) * BED * 1.2, 0]
    checkPlate(ids, origin, items, objects, bounds)
    for (const id of ids) assert.ok(items.delete(id), `duplicate object ${id}`)
  }
  assert.equal(items.size, 0, 'unassigned objects')
})
