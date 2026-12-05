import Papa from 'papaparse'
import type { Vec2 } from 'manifold-3d'
import { GAP, LABEL_LENGTH, PITCH, type Layout, type SetInput, type Socket, type Tray } from './model'

const required = 'system,size,diameter_mm,length_mm'
const headers = ['', ',set', ',layout', ',set,layout'].map(extra => required + extra)
const halfPitch = PITCH / 2
const wellRim = 0.6
const wellWeb = 1.2
const labelOffset = LABEL_LENGTH / 2 + 1.5
const labelLip = labelOffset + LABEL_LENGTH / 2 + wellWeb
const middleLabel = labelOffset + LABEL_LENGTH + wellWeb

export function parseCsv(text: string): SetInput[] {
  const { data, errors } = Papa.parse<string[]>(text, { delimiter: ',' })
  if (errors.length) throw new Error(errors[0].message)
  const header = data.shift() ?? []
  if (!headers.includes(header.join(','))) throw new Error(`Expected header: ${required}[,set][,layout]`)

  const groups = new Map<string, SetInput>()
  for (const [index, record] of data.entries()) {
    const row = record.map(value => value.trim())
    if (!row.some(Boolean)) continue

    const fail = (message: string): never => { throw new Error(`CSV row ${index + 2}: ${message}`) }
    if (row.length !== header.length) fail(`Expected ${header.length} columns`)
    const [system, size, dia, len] = row
    if (system !== 'metric' && system !== 'imperial') throw new Error(`CSV row ${index + 2}: System must be metric or imperial`)
    const diameter = number(dia)
    const length = number(len)
    if (!Number.isFinite(diameter) || Math.ceil(diameter) < 12) fail('Rounded outside diameter must be at least 12 mm')
    if (!Number.isFinite(length) || length <= 0) fail('Length must be positive and finite')
    if (!size) fail('Size must not be empty')

    const name = row[header.indexOf('set')] ?? ''
    const layout = row[header.indexOf('layout')] || undefined
    if (layout !== undefined && layout !== 'flat' && layout !== 'upright') {
      throw new Error(`CSV row ${index + 2}: Layout must be flat or upright`)
    }

    const key = `${system}:${name}`
    const group: SetInput = groups.get(key) ?? { system, name, sockets: [] }
    group.sockets.push({ size, diameter, length, layout })
    groups.set(key, group)
  }
  if (!groups.size) throw new Error('CSV contains no sockets')
  return [...groups.values()]
}

function number(text: string) {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ? Number(text) : NaN
}

function sizeValue(text: string) {
  const mixed = text.match(/^(\d+)[ -]+(\d+)\s*\/\s*(\d+)$/)
  if (mixed) return Number(mixed[1]) + Number(mixed[2]) / Number(mixed[3])
  const fraction = text.match(/^([+-]?\d+)\s*\/\s*(\d+)$/)
  return fraction ? Number(fraction[1]) / Number(fraction[2]) : number(text)
}

function compare(a: Socket, b: Socket) {
  const x = sizeValue(a.size), y = sizeValue(b.size)
  if (Number.isFinite(x)) return Number.isFinite(y) ? x - y : -1
  if (Number.isFinite(y)) return 1
  const left = a.size.toLowerCase(), right = b.size.toLowerCase()
  return Number(left > right) - Number(left < right)
}

const cells = (span: number) => Math.ceil((span + GAP) / PITCH)
const halfWidth = (socket: Socket) => Math.ceil(socket.diameter) <= 19
export const wellRadius = (socket: Socket) => (socket.diameter + 0.3) / 2
export const cradleRadius = (socket: Socket) => (Math.ceil(socket.diameter) + (halfWidth(socket) ? 0.3 : 0.5)) / 2

function flat(sockets: Socket[]): Tray {
  const rows = Math.max(...sockets.map(socket => Math.ceil((socket.length + 14) / PITCH)))
  const columns = Math.max(...sockets.map(socket => cells(2 * cradleRadius(socket) + 1)))
  const front = -(rows * PITCH - GAP) / 2
  const xs = sockets.length === 1 ? [0] : [-halfPitch / 2, halfPitch / 2]
  return { layout: 'flat', rows, columns, seats: sockets.map((socket, i) => ({
    socket, center: [xs[i], front + 10], label: [xs[i], front + 5],
  })) }
}

function pair(a: Socket, b: Socket): Vec2[] | undefined {
  const half = (PITCH - GAP) / 2
  const edge = half - wellRim, front = -half + labelLip
  const l = wellRadius(a), r = wellRadius(b)
  if (2 * Math.max(l, r) > edge - front) return

  const left = -edge + l, right = edge - r, gap = l + r + wellWeb
  if (right - left >= gap) {
    const y = (front + edge) / 2
    return [[left, y], [right, y]]
  }
  const near = front + l, far = edge - r
  if (Math.hypot(right - left, far - near) >= gap) return [[left, near], [right, far]]
}

function triple(sockets: Socket[]): Vec2[] | undefined {
  const half = (PITCH - GAP) / 2, edge = half - wellRim
  const front = -half + middleLabel + LABEL_LENGTH / 2 + wellWeb
  const [left, middle, right] = sockets.map(wellRadius)
  if (2 * Math.max(left, middle, right) > edge - front) return

  const xLeft = -edge + left, xRight = edge - right, straight = (front + edge) / 2
  for (const [yLeft, yMid, yRight] of [[straight, straight, straight], [front + left, edge - middle, front + right]]) {
    const dxLeft = Math.sqrt(Math.max(0, (left + middle + wellWeb) ** 2 - (yMid - yLeft) ** 2))
    const dxRight = Math.sqrt(Math.max(0, (right + middle + wellWeb) ** 2 - (yMid - yRight) ** 2))
    const lo = xLeft + dxLeft, hi = xRight - dxRight
    if (lo <= hi) return [[xLeft, yLeft], [Math.min(Math.max(0, lo), hi), yMid], [xRight, yRight]]
  }
}

function upright(sockets: Socket[], centers: Vec2[], rows = 1, columns = 1): Tray {
  const front = -(rows * PITCH - GAP) / 2
  const y = front + labelOffset
  const labels: Vec2[] = sockets.length === 1 ? [[0, y]] : [[-halfPitch / 2, y], [halfPitch / 2, y]]
  if (sockets.length === 3) labels.splice(1, 0, [0, front + middleLabel])
  return { layout: 'upright', rows, columns, seats: sockets.map((socket, i) => ({
    socket, center: centers[i], label: labels[i],
  })) }
}

export function* pack(input: SetInput): Generator<Tray> {
  const layouts = new Set(input.sockets.map(socket => socket.layout).filter(layout => layout !== undefined))
  const defaultLayout = layouts.size === 1 && layouts.has('upright') ? 'upright' : 'flat'

  const groups = new Map<Layout, Socket[]>()
  for (const socket of input.sockets) {
    const layout = socket.layout ?? defaultLayout
    const group = groups.get(layout) ?? []
    group.push(socket)
    groups.set(layout, group)
  }

  for (const [layout, sockets] of groups) yield* packLayout(sockets.sort(compare), layout)
}

function* packLayout(sockets: Socket[], layout: Layout): Generator<Tray> {
  for (let i = 0; i < sockets.length;) {
    const socket = sockets[i++]
    const next = sockets[i]
    if (layout === 'flat') {
      yield flat(next && halfWidth(socket) && halfWidth(next) ? [socket, sockets[i++]] : [socket])
      continue
    }

    const three = sockets.slice(i - 1, i + 2)
    const centers = three.length === 3 ? triple(three) : undefined
    if (centers) {
      i += 2
      yield upright(three, centers)
      continue
    }

    const span = 2 * wellRadius(socket)
    const rows = cells(span + labelLip + wellRim)
    const two = next && rows === 1 ? pair(socket, next) : undefined
    if (two) {
      yield upright([socket, sockets[i++]], two)
      continue
    }

    const columns = cells(span + 2 * wellRim)
    yield upright([socket], [[0, (labelLip - wellRim) / 2]], rows, columns)
  }
}
