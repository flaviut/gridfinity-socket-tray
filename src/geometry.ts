import type { Font, PathCommand } from 'opentype.js'
import type { CrossSection, Manifold, ManifoldToplevel, Vec2, Vec3 } from 'manifold-3d'
import { cradleReach, fitGap, wellFlare, wellRadius } from './layout.ts'
import { FIRST_LAYER, GAP, LABEL_HEIGHT, LABEL_LENGTH, MOUNT_DEPTH, PITCH, TOP, type Engraving, type EngravingShape, type MeshData, type PrintMesh, type Socket, type Tray } from './model.ts'
import springOutline from './assets/spring-outline.json' with { type: 'json' }

const join = 4.75
const arcTolerance = 0.015
const catchDepth = 2
const shell = 1.2
const infill = 0.10
const plaGramsPerMm3 = 1.24 / 1000

export enum TrayPreview { Engraved, BumpMapped, PreviewOnly }

type TrayEngraving = EngravingShape & Omit<Engraving, 'shape'>

function quarterSteps(radius: number) {
  // Bound the gap between the arc and chord: 2r sin²(angle / 4).
  return Math.ceil(Math.PI / (8 * Math.asin(Math.sqrt(arcTolerance / (2 * radius)))))
}

function rounded(width: number, depth: number, radius: number, steps: number): Vec2[] {
  const ring: Vec2[] = []
  const x = width / 2 - radius, y = depth / 2 - radius
  for (const [corner, [cx, cy]] of ([[x, y], [-x, y], [-x, -y], [x, -y]] as Vec2[]).entries()) {
    for (let step = 0; step <= steps; step++) {
      const angle = Math.PI / 2 * (corner + step / steps)
      ring.push([cx + radius * Math.cos(angle), cy + radius * Math.sin(angle)])
    }
  }
  return ring
}

function lerp(a: Vec2, b: Vec2): Vec2 {
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
}

function distance(p: Vec2, a: Vec2, b: Vec2) {
  const dx = b[0] - a[0], dy = b[1] - a[1]
  const length = dx * dx + dy * dy
  const t = length ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length)) : 0
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

function curve(out: Vec2[], points: Vec2[]) {
  const a = points[0], b = points.at(-1)!
  if (points.slice(1, -1).every(p => distance(p, a, b) <= 0.003)) {
    out.push(b)
    return
  }
  const left = [a], right = [b]
  for (let level = points; level.length > 1;) {
    level = level.slice(1).map((p, i) => lerp(level[i], p))
    left.push(level[0])
    right.unshift(level.at(-1)!)
  }
  curve(out, left)
  curve(out, right)
}

function contours(commands: PathCommand[]) {
  const rings: Vec2[][] = []
  let ring: Vec2[] = []
  for (const cmd of commands) {
    if (cmd.type === 'Z') continue
    const p: Vec2 = [cmd.x, -cmd.y]
    if (cmd.type === 'M') {
      ring = [p]
      rings.push(ring)
      continue
    }
    if (cmd.type === 'L') {
      ring.push(p)
      continue
    }
    const points: Vec2[] = [ring.at(-1)!, [cmd.x1, -cmd.y1]]
    if (cmd.type === 'C') points.push([cmd.x2, -cmd.y2])
    curve(ring, [...points, p])
  }
  return rings.filter(ring => ring.length >= 3)
}

const rect = (x: number, y: number): Vec2[] => [[-x, -y], [x, -y], [x, y], [-x, y]]

export class Geometry {
  readonly #cad: ManifoldToplevel
  readonly #font: Font
  readonly #engravingFont: Font
  readonly #temp = new Set<Manifold>()
  readonly #blanks = new Map<string, Manifold>()
  #lastBottom?: { key: string; marks: TrayEngraving[] }
  #id = 0

  constructor(cad: ManifoldToplevel, font: Font, engravingFont: Font) {
    this.#cad = cad
    this.#font = font
    this.#engravingFont = engravingFont
  }

  #keep(shape: Manifold) {
    this.#temp.add(shape)
    return shape
  }

  #run<T>(build: () => T): T {
    try {
      return build()
    } finally {
      for (const shape of this.#temp) shape.delete()
      this.#temp.clear()
    }
  }

  #mesh(solid: Manifold, name: string): MeshData {
    const status = solid.status()
    if (status !== 'NoError' || solid.isEmpty()) throw new Error(`Could not generate ${name}: ${status}`)
    const { vertProperties, triVerts } = solid.getMesh()
    // CSG can leave coincident vertices at grid seams; STL can't preserve their indices.
    const vertices: number[] = [], triangles: number[] = []
    const indices = new Map<string, number>()
    const coordinates = new Map<number, string>()
    const roundedKey = (value: number) => {
      const cached = coordinates.get(value)
      if (cached !== undefined) return cached

      const rounded = value.toFixed(6)
      const key = rounded === '-0.000000' ? '0.000000' : rounded
      coordinates.set(value, key)
      return key
    }
    const remap = new Uint32Array(vertProperties.length / 3)
    for (let i = 0; i < vertProperties.length; i += 3) {
      const key = `${roundedKey(vertProperties[i])},${roundedKey(vertProperties[i + 1])},${roundedKey(vertProperties[i + 2])}`
      let index = indices.get(key)
      if (index === undefined) {
        index = vertices.length / 3
        vertices.push(vertProperties[i], vertProperties[i + 1], vertProperties[i + 2])
        indices.set(key, index)
      }
      remap[i / 3] = index
    }
    for (let i = 0; i < triVerts.length; i += 3) {
      const a = remap[triVerts[i]], b = remap[triVerts[i + 1]], c = remap[triVerts[i + 2]]
      if (a !== b && b !== c && a !== c) triangles.push(a, b, c)
    }
    return { id: ++this.#id, vertices: new Float32Array(vertices), triangles: new Uint32Array(triangles), ...solid.boundingBox() }
  }

  #printedMesh(solid: Manifold, name: string, skinSamples = 3): PrintMesh {
    const mesh = this.#mesh(solid, name)
    const volume = solid.volume()
    const core = Math.min(volume, this.#coreVolume(solid, mesh.min[2], mesh.max[2], skinSamples))
    return { ...mesh, massGrams: (volume - (1 - infill) * core) * plaGramsPerMm3 }
  }

  #coreVolume(solid: Manifold, bottom: number, top: number, skinSamples: number) {
    const height = top - bottom - 2 * shell
    if (height <= 0) return 0

    const spacing = shell / skinSamples
    const steps = Math.ceil(height / spacing)
    const step = height / steps
    let volume = 0
    for (let i = 0; i < steps; i++) {
      // Keep only areas covered through both skins, then inset for the walls.
      const z = bottom + shell + (i + 0.5) * step
      const slices: CrossSection[] = []
      try {
        for (let j = -skinSamples; j <= skinSamples; j++) slices.push(solid.slice(z + j * spacing))
        const overlap = this.#cad.CrossSection.intersection(slices)
        slices.push(overlap)
        const inset = overlap.offset(-shell)
        slices.push(inset)
        volume += inset.area() * step
      } finally {
        for (const slice of slices) slice.delete()
      }
    }
    return volume
  }

  #loft(levels: { ring: Vec2[]; z: number }[]) {
    const n = levels[0].ring.length, top = n * (levels.length - 1)
    const vertices = levels.flatMap(({ ring, z }) => ring.flatMap(([x, y]) => [x, y, z]))
    const triangles: number[] = []
    for (let i = 1; i < n - 1; i++) triangles.push(0, i + 1, i, top, top + i, top + i + 1)
    for (let layer = 0; layer < levels.length - 1; layer++) {
      const base = layer * n
      for (let i = 0; i < n; i++) {
        const a = base + i, b = base + (i + 1) % n
        triangles.push(a, b, a + n, b, b + n, a + n)
      }
    }
    const mesh = new this.#cad.Mesh({ numProp: 3, vertProperties: new Float32Array(vertices), triVerts: new Uint32Array(triangles) })
    return this.#keep(new this.#cad.Manifold(mesh))
  }

  #move(shape: Manifold, translation: Vec3, rotation?: Vec3) {
    if (rotation) shape = this.#keep(shape.rotate(rotation))
    return this.#keep(shape.translate(translation))
  }

  #extrude(rings: Vec2[][], height: number, z: number, offset = 0) {
    const profile = new this.#cad.CrossSection(rings, 'NonZero')
    const sections = [profile]
    try {
      if (offset) {
        const expanded = profile.offset(offset, 'Round', 2, 8)
        sections.push(expanded, expanded.simplify(0.015))
      }
      return this.#move(this.#keep(sections.at(-1)!.extrude(height)), [0, 0, z])
    } finally {
      for (const section of sections) section.delete()
    }
  }

  #body(columns: number, rows: number) {
    // A loft needs matching vertices; use the largest radius for every ring.
    const steps = quarterSteps(3.75)
    const outline = rounded(PITCH * columns - GAP, PITCH * rows - GAP, 3.75, steps)
    const footRing = (r: number) => rounded(PITCH - 8 + 2 * r, PITCH - 8 + 2 * r, r, steps)
    const levels = [[0, 0.8], [0.8, 1.6], [2.6, 1.6], [join, 3.75]].map(([z, r]) => ({ z, ring: footRing(r) }))
    if (columns === 1 && rows === 1) return this.#loft([...levels, { z: TOP, ring: outline }])

    const foot = this.#loft([...levels, { z: join + 0.05, ring: footRing(3.75) }])
    const box = this.#extrude([outline], TOP - join, join)
    const feet: Manifold[] = []
    for (let x = 0; x < columns; x++) {
      for (let y = 0; y < rows; y++) {
        feet.push(this.#move(foot, [(x - (columns - 1) / 2) * PITCH, (y - (rows - 1) / 2) * PITCH, 0]))
      }
    }
    return this.#keep(this.#cad.Manifold.union([box, ...feet]))
  }

  #blank(columns: number, rows: number) {
    const key = `${columns}:${rows}`
    const cached = this.#blanks.get(key)
    if (cached) return cached

    const body = this.#body(columns, rows)
    // Evaluate the shared union before using it in individual tray cuts.
    body.status()
    this.#temp.delete(body)
    this.#blanks.set(key, body)
    return body
  }

  #letters(text: string, size: number, depth: number, width: number, height: number, z: number,
    { font = this.#font, offset = 0, letterSpacing = 0 } = {}) {
    const path = font.getPath(text.normalize('NFC'), 0, 0, size, { kerning: false, letterSpacing })
    const rings = contours(path.commands)
    if (!rings.length) throw new Error(`No printable outline for ${JSON.stringify(text)}`)
    const { x1, x2, y1, y2 } = path.getBoundingBox()
    const scale = Math.min(1, width / (x2 - x1), height / (y2 - y1))
    const cx = (x1 + x2) / 2, cy = -(y1 + y2) / 2
    return this.#extrude(rings.map(ring => ring.map(([x, y]) => [(x - cx) * scale, (y - cy) * scale])), depth, z, offset)
  }

  #engrave(size: string, at: Vec3, turn: number, marks?: TrayEngraving[]) {
    const text = size.normalize('NFC')
    const osifont = [...text].every(char => this.#engravingFont.hasChar(char))
    // Leave material behind the cut even at the 0.6 mm upright well rim.
    const letters = this.#letters(text, 11, 0.51, 14, 8, -0.51, osifont
      ? { font: this.#engravingFont, offset: 0.06, letterSpacing: 0.04 }
      : {})
    if (marks) marks.push(this.#engraving(letters, at, [90, 0, turn]))
    const vertical = this.#keep(letters.rotate(90, 0, 0))
    return this.#move(vertical, at, [0, 0, turn])
  }

  #engraving(letters: Manifold, position: Vec3, rotation: Vec3): TrayEngraving {
    const slice = letters.slice(-0.005)
    const outline = slice.simplify(0.02)
    try {
      const path = outline.toPolygons().map(ring => `M${ring.map(([x, y]) => `${x.toFixed(2)},${y.toFixed(2)}`).join(' ')}Z`).join('')
      const { min, max } = letters.boundingBox()
      const span = (axis: number) => 2 * Math.max(-min[axis], max[axis]) + 0.5
      return { path, size: [span(0), span(1)], position, rotation }
    } finally {
      outline.delete()
      slice.delete()
    }
  }

  #wrap(text: string, size: number, width: number, height: number, leading: number) {
    const words = text.normalize('NFC').trim().split(/\s+/)
    const space = this.#font.getAdvanceWidth(' ', size, { kerning: false })
    const prefix = [0]
    for (const word of words) prefix.push(prefix.at(-1)! + this.#font.getAdvanceWidth(word, size, { kerning: false }))
    const lineWidth = (from: number, to: number) => prefix[to] - prefix[from] + (to - from - 1) * space

    const n = words.length
    const maxLines = Math.min(n, 6)
    const step = size * leading
    let bestScale = -1
    let bestLines = [words.join(' ')]
    for (let count = 1; count <= maxLines; count++) {
      const dp = Array.from({ length: count + 1 }, () => Array<number>(n + 1).fill(Infinity))
      const prev = Array.from({ length: count + 1 }, () => Array<number>(n + 1).fill(0))
      dp[0][0] = 0
      for (let k = 1; k <= count; k++) {
        for (let i = k; i <= n; i++) {
          for (let j = k - 1; j < i; j++) {
            const candidate = Math.max(dp[k - 1][j], lineWidth(j, i))
            if (candidate < dp[k][i]) {
              dp[k][i] = candidate
              prev[k][i] = j
            }
          }
        }
      }
      const maxW = dp[count][n]
      const totalH = (count - 1) * step + size
      const scale = Math.min(1, maxW > 0 ? width / maxW : 1, height / totalH)
      if (scale > bestScale + 1e-6) {
        bestScale = scale
        bestLines = []
        for (let k = count, i = n; k >= 1; k--) {
          const j = prev[k][i]
          bestLines.unshift(words.slice(j, i).join(' '))
          i = j
        }
      }
    }
    return bestLines
  }

  #bottomText(lines: string[], [x, y]: Vec2,
    { size, width, height, font = this.#font, leading = 1.25, offset = 0, letterSpacing = 0 }: {
      size: number; width: number; height: number; font?: Font; leading?: number
      offset?: number; letterSpacing?: number
    }, marks?: TrayEngraving[]) {
    const step = size * leading
    const rings: Vec2[][] = []
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
    for (const [index, line] of lines.entries()) {
      const path = font.getPath(line, 0, 0, size, { kerning: false, letterSpacing })
      const lineRings = contours(path.commands)
      if (!lineRings.length) continue

      const { x1, x2 } = path.getBoundingBox()
      const lineCx = (x1 + x2) / 2, lineY = -index * step
      for (const ring of lineRings) {
        const shifted: Vec2[] = ring.map(([px, py]) => {
          const sx = px - lineCx, sy = py + lineY
          if (sx < minX) minX = sx
          if (sx > maxX) maxX = sx
          if (sy < minY) minY = sy
          if (sy > maxY) maxY = sy
          return [sx, sy]
        })
        rings.push(shifted)
      }
    }
    if (!rings.length) throw new Error(`No printable outline for ${JSON.stringify(lines.join(' '))}`)

    const scale = Math.min(1, width / (maxX - minX), height / (maxY - minY))
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2
    const profile = rings.map(ring => ring.map(([px, py]): Vec2 => [(px - cx) * scale, (py - cy) * scale]))
    const letters = this.#extrude(profile, FIRST_LAYER + 0.01, -FIRST_LAYER, offset)
    const position: Vec3 = [x, y, 0], rotation: Vec3 = [180, 0, 0]
    if (marks) marks.push(this.#engraving(letters, position, rotation))
    return this.#move(letters, position, rotation)
  }

  #bottomMarks(tray: Tray) {
    // Consecutive trays in a set usually share the same underside.
    const key = `${tray.columns}:${tray.rows}:${tray.set}`
    if (this.#lastBottom?.key !== key) {
      const marks: TrayEngraving[] = []
      this.#bottomCuts(tray, marks)
      this.#lastBottom = { key, marks }
    }
    return [...this.#lastBottom.marks]
  }

  #bottomCuts(tray: Tray, marks?: TrayEngraving[]) {
    const { columns, rows, set } = tray
    const x = (columns - 1) * PITCH / 2, y = (rows - 1) * PITCH / 2
    const shared = x === 0 && y === 0 && !!set
    // Wide gaps leave room for a bead between letters.
    const cuts = [this.#bottomText(['flaviutamas', '.com/', 'gridfinity-', 'socket-tray/'], [x, shared ? 5.25 : y], {
      font: this.#engravingFont, size: 5.4, width: 34, height: 23, leading: 1.07,
      offset: 0.13, letterSpacing: 0.105,
    }, marks)]
    if (!set) return cuts

    const size = 8, width = 28, height = shared ? 10 : 28
    cuts.push(this.#bottomText(this.#wrap(set, size, width, height, 1.25), [-x, shared ? -12 : -y], { size, width, height }, marks))
    return cuts
  }

  #cylinder(radius: number, height: number, at: Vec3, turn?: Vec3) {
    const cylinder = this.#keep(this.#cad.Manifold.cylinder(height, radius, radius, 4 * quarterSteps(radius)))
    return this.#move(cylinder, at, turn)
  }

  #cradle(socket: Socket, x: number, y: number) {
    const r = wellRadius(socket), length = socket.length
    const span = length + fitGap
    const axis = cradleAxis(socket)

    // Each lower rim swings about the opposite end's center. Mirror the
    // arc so either end can go in first without widening the seat.
    const reach = cradleReach(socket)
    const angle = Math.atan2(r, length)
    const steps = Math.ceil(quarterSteps(reach) * angle / (Math.PI / 2))
    const end: Vec2[] = []
    for (let i = 0; i <= steps; i++) {
      const a = angle * (1 - i / steps)
      end.push([span + (reach * Math.cos(a) - length), -reach * Math.sin(a)])
    }
    const start = end.map(([u, z]): Vec2 => [span - u, z]).reverse()
    const profile = this.#extrude([[...end, ...start]], 2 * r + 2, -r - 1)
    const ends = this.#move(profile, [x, y, axis], [90, 0, 90])
    const extra = reach - length + 1
    const channel = this.#cylinder(r, span + 2 * extra, [x, y - extra, axis], [-90, 0, 0])
    return this.#keep(channel.intersect(ends))
  }

  #springPocket(mouthZ: number, chamfer = 0) {
    const throat = rect(5.15, 1.6)
    const levels = [{ z: 0, ring: rect(5.95, 1.6) }, { z: catchDepth, ring: throat }]
    const mouth = rect(5.15 + chamfer, 1.6)
    if (chamfer) levels.push({ z: mouthZ - chamfer, ring: throat }, { z: mouthZ, ring: mouth })
    levels.push({ z: mouthZ + 1, ring: mouth })
    return this.#loft(levels)
  }

  #mount(x: number, y: number) {
    return this.#move(this.#springPocket(MOUNT_DEPTH, 0.4), [x, y, TOP - MOUNT_DEPTH])
  }

  tray(tray: Tray, detail: TrayPreview) {
    return this.#run(() => {
      const { rows, columns, seats, layout } = tray
      const side = -(columns * PITCH - GAP) / 2, front = -(rows * PITCH - GAP) / 2
      const body = this.#blank(columns, rows)
      const cuts: Manifold[] = []
      const marks = detail === TrayPreview.PreviewOnly ? this.#bottomMarks(tray)
        : detail === TrayPreview.BumpMapped ? [] : undefined
      const lettering = detail === TrayPreview.PreviewOnly ? [] : this.#bottomCuts(tray, marks)
      for (const [i, seat] of seats.entries()) {
        const { socket, center: [x, y], label: [lx, ly] } = seat
        cuts.push(this.#mount(lx, ly))
        if (layout === 'flat') {
          cuts.push(this.#cradle(socket, x, y))
        } else {
          const depth = wellDepth(socket)
          const r = wellRadius(socket), lead = Math.min(2, depth)
          const flare = this.#keep(this.#cad.Manifold.cylinder(lead, r, r + wellFlare, 4 * quarterSteps(r + wellFlare)))
          cuts.push(this.#cylinder(r, depth + 1, [x, y, TOP - depth]))
          cuts.push(this.#move(flare, [x, y, TOP - lead]))
        }

        if (i === 0) lettering.push(this.#engrave(socket.size, [side - 0.01, front + 10.5, 12.875], -90, marks))
        else if (i === seats.length - 1) lettering.push(this.#engrave(socket.size, [-side + 0.01, front + 10.5, 12.875], 90, marks))
        else lettering.push(this.#engrave(socket.size, [0, front - 0.01, 12.875], 0, marks))
      }
      const plain = this.#keep(this.#cad.Manifold.difference([body, ...cuts]))
      if (detail === TrayPreview.PreviewOnly) {
        // Sample the center and both skin boundaries for the live estimate.
        const preview = this.#printedMesh(plain, 'tray preview', 1)
        return { print: preview, preview, marks }
      }

      const engraved = this.#keep(this.#cad.Manifold.difference([plain, ...lettering]))
      const print = this.#printedMesh(this.#keep(engraved.simplify(0.01)), 'tray')
      return { print, preview: marks ? this.#mesh(plain, 'tray preview') : print, marks }
    })
  }

  label(text: string): [PrintMesh, PrintMesh] {
    return this.#run(() => {
      const steps = quarterSteps(1.5)
      const body = this.#loft([{ z: 0, ring: rounded(18, LABEL_LENGTH, 1.5, steps) },
        { z: LABEL_HEIGHT - 0.4, ring: rounded(18, LABEL_LENGTH, 1.5, steps) },
        { z: LABEL_HEIGHT, ring: rounded(17.2, LABEL_LENGTH - 0.8, 1.1, steps) }])
      // The spring is symmetric; the label catches its opposite end.
      const slot = this.#move(this.#springPocket(catchDepth), [0, 0, catchDepth], [180, 0, 0])
      const faceDown = (shape: Manifold) => this.#move(shape, [0, 0, LABEL_HEIGHT], [180, 0, 0])

      const letters = this.#letters(text, 12, FIRST_LAYER, 16, LABEL_LENGTH - 2, LABEL_HEIGHT - FIRST_LAYER)
      const background = this.#keep(this.#cad.Manifold.difference([body, slot, letters]))
      return [this.#printedMesh(faceDown(background), `label ${text}`), this.#printedMesh(faceDown(letters), `lettering ${text}`)]
    })
  }

  spring() {
    return this.#run(() => this.#printedMesh(this.#extrude([springOutline as Vec2[]], 3, 0), 'spring'))
  }

  socket(socket: Socket) {
    return this.#run(() => {
      const depth = Math.min(5, socket.length / 2)
      const solid = this.#cylinder(socket.diameter / 2, socket.length, [0, 0, 0])
      const bore = this.#keep(this.#cad.Manifold.cylinder(depth + 1, socket.diameter * 0.375, socket.diameter * 0.375, 6))
      return this.#mesh(this.#keep(solid.subtract(this.#move(bore, [0, 0, socket.length - depth]))), 'socket')
    })
  }
}

export const cradleAxis = (socket: Socket) => TOP + Math.max(0, socket.diameter - 30) / 2
export const wellDepth = (socket: Socket) => Math.min(14, socket.length / 2)
