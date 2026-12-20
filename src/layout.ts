import Papa from 'papaparse'
import type { Vec2 } from 'manifold-3d'
import { GAP, LABEL_LENGTH, PITCH, type Layout, type Seat, type SetInput, type Socket, type Tray } from './model.ts'

const systems = ['metric', 'imperial'] as const
const layouts = ['flat', 'upright'] as const
export const columns = [
  { key: 'system', label: 'System', choices: systems },
  { key: 'size', label: 'Size' },
  { key: 'diameter_mm', label: 'Diameter (mm)', inputMode: 'decimal' },
  { key: 'length_mm', label: 'Length (mm)', inputMode: 'decimal' },
  { key: 'set', label: 'Set' },
  { key: 'layout', label: 'Layout', choices: layouts },
] as const

type Column = typeof columns[number]['key']
export type SocketRow = Partial<Record<Column, string>>
type CellError = { row: number; column: Column; message: string }

export function parseCells(text: string, delimiter: ',' | '\t') {
  const { data, errors } = Papa.parse<string[]>(text, { delimiter })
  if (errors.length) throw new Error(errors[0].message)
  return data
}

export function parseCsv(text: string): SocketRow[] {
  const data = parseCells(text, ',')
  const header = data.shift() ?? []
  const keys = columns.map(({ key }) => key)
  const required = keys.slice(0, 4).join(',')
  const headers = ['', ',set', ',layout', ',set,layout'].map(extra => required + extra)
  if (!headers.includes(header.join(','))) throw new Error(`Expected header: ${required}[,set][,layout]`)

  const rows: SocketRow[] = []
  for (const [index, record] of data.entries()) {
    if (!record.some(value => value.trim())) continue
    if (record.length !== header.length) throw new Error(`CSV row ${index + 2}: Expected ${header.length} columns`)

    const row: SocketRow = {}
    for (const key of keys) {
      const value = record[header.indexOf(key)]
      if (value !== undefined) row[key] = value.trim()
    }
    rows.push(row)
  }
  if (!rows.length) throw new Error('CSV contains no sockets')
  return rows
}

export function hasCells(row: SocketRow) {
  return Object.values(row).some(value => value.trim())
}

export function writeCsv(rows: SocketRow[]) {
  const fields = columns.map(({ key }) => key)
  return Papa.unparse({ fields, data: rows.filter(hasCells).map(row => fields.map(key => row[key] ?? '')) })
}

export function validateRows(rows: SocketRow[]) {
  const groups = new Map<string, SetInput>()
  const errors: CellError[] = []
  for (const [index, row] of rows.entries()) {
    if (!hasCells(row)) continue

    const system = systems.find(value => value === row.system?.trim())
    const size = row.size?.trim()
    const diameter = number(row.diameter_mm?.trim() ?? '')
    const length = number(row.length_mm?.trim() ?? '')
    const layoutText = row.layout?.trim()
    const layout = layouts.find(value => value === layoutText)
    const before = errors.length
    const fail = (column: Column, message: string) => errors.push({ row: index, column, message })
    if (!system) fail('system', 'Choose metric or imperial.')
    if (!size) fail('size', 'Enter a socket size.')
    if (!Number.isFinite(diameter) || Math.ceil(diameter) < 12) fail('diameter_mm', 'Outside diameter must round up to at least 12 mm.')
    if (!Number.isFinite(length) || length <= 0) fail('length_mm', 'Length must be a positive number.')
    if (layoutText && !layout) fail('layout', 'Choose flat or upright, or leave layout blank.')
    if (errors.length !== before || !system || !size) continue

    const name = row.set?.trim() ?? ''
    const key = `${system}:${name}`
    const group: SetInput = groups.get(key) ?? { system, name, sockets: [] }
    group.sockets.push({ size, diameter, length, layout })
    groups.set(key, group)
  }
  return { sets: [...groups.values()], errors }
}

const halfPitch = PITCH / 2
const wellRim = 0.6
const wellWeb = 1.2
const labelGap = 0.5
const labelOffset = LABEL_LENGTH / 2 + labelGap
const labelLip = labelOffset + LABEL_LENGTH / 2 + labelGap
const middleLabel = labelOffset + LABEL_LENGTH + labelGap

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
const halfWidth = (socket: Socket) => socket.diameter <= 19
// Keep seat spacing independent of the printed fit.
const packingGap = 0.3
export const fitGap = 0.5
const packingRadius = (socket: Socket) => (socket.diameter + packingGap) / 2
export const wellRadius = (socket: Socket) => (socket.diameter + fitGap) / 2
export const cradleReach = (socket: Socket) => Math.hypot(socket.length, wellRadius(socket))
export const wellFlare = 0.5
const uprightLip = labelLip + wellFlare + (fitGap - packingGap) / 2

type TrayPlan = Omit<Tray, 'set'>

function* packFlat(sockets: Socket[]): Generator<TrayPlan> {
  const plans: { tray: TrayPlan; limit: number }[] = []
  let spare = Infinity, clearance = 0
  for (let i = 0; i < sockets.length;) {
    const socket = sockets[i++]
    const next = sockets[i]
    const group = next && halfWidth(socket) && halfWidth(next) ? [socket, sockets[i++]] : [socket]
    const span = Math.max(...group.map(socket => socket.length)) + 14

    // Keep the full insertion arc between the installed label and the back wall.
    const swing = Math.max(...group.map(socket => cradleReach(socket) - socket.length))
    const depth = labelLip + Math.max(...group.map(cradleReach)) + fitGap + wellRim
    const rows = Math.max(Math.ceil(span / PITCH), cells(depth + swing))
    clearance = Math.max(clearance, swing)

    const columns = Math.max(...group.map(socket => cells(2 * packingRadius(socket) + 1)))
    const front = -(rows * PITCH - GAP) / 2
    const xs = group.length === 1 ? [0] : [-halfPitch / 2, halfPitch / 2]
    spare = Math.min(spare, rows * PITCH - span)
    const seats = group.map((socket, i): Seat => ({
      socket, center: [xs[i], front + labelLip], label: [xs[i], front + labelOffset],
    }))
    plans.push({ tray: { layout: 'flat', rows, columns, seats }, limit: rows * PITCH - GAP - depth })
  }

  // Round down to a shared setback so different sets can line up too.
  const setback = [14, 7].find(offset => offset <= spare / 2) ?? 0
  for (const { tray, limit } of plans) {
    const offset = Math.min(limit, Math.max(setback, clearance))
    for (const seat of tray.seats) seat.center[1] += offset
    yield tray
  }
}

function pair(a: Socket, b: Socket): Vec2[] | undefined {
  const half = (PITCH - GAP) / 2
  const edge = half - wellRim, front = -half + uprightLip
  const l = packingRadius(a), r = packingRadius(b)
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
  const front = -half + uprightLip + LABEL_LENGTH + labelGap
  const [left, middle, right] = sockets.map(packingRadius)
  if (2 * Math.max(left, middle, right) > edge - front) return

  const xLeft = -edge + left, xRight = edge - right, straight = (front + edge) / 2
  for (const [yLeft, yMid, yRight] of [[straight, straight, straight], [front + left, edge - middle, front + right]]) {
    const dxLeft = Math.sqrt(Math.max(0, (left + middle + wellWeb) ** 2 - (yMid - yLeft) ** 2))
    const dxRight = Math.sqrt(Math.max(0, (right + middle + wellWeb) ** 2 - (yMid - yRight) ** 2))
    const lo = xLeft + dxLeft, hi = xRight - dxRight
    if (lo <= hi) return [[xLeft, yLeft], [Math.min(Math.max(0, lo), hi), yMid], [xRight, yRight]]
  }
}

function upright(sockets: Socket[], centers: Vec2[], rows = 1, columns = 1): TrayPlan {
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

  for (const [layout, sockets] of groups) {
    sockets.sort(compare)
    const plans = layout === 'flat' ? packFlat(sockets) : packUpright(sockets)
    for (const tray of plans) yield { set: input.name, ...tray }
  }
}

function* packUpright(sockets: Socket[]): Generator<TrayPlan> {
  for (let i = 0; i < sockets.length;) {
    const socket = sockets[i++]
    const next = sockets[i]
    const three = sockets.slice(i - 1, i + 2)
    const centers = three.length === 3 ? triple(three) : undefined
    if (centers) {
      i += 2
      yield upright(three, centers)
      continue
    }

    const span = 2 * packingRadius(socket)
    const rows = cells(span + uprightLip + wellRim)
    const two = next && rows === 1 ? pair(socket, next) : undefined
    if (two) {
      yield upright([socket, sockets[i++]], two)
      continue
    }

    const columns = cells(span + 2 * wellRim)
    yield upright([socket], [[0, (uprightLip - wellRim) / 2]], rows, columns)
  }
}
