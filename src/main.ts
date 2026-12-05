import catalog from '../sockets.csv?raw'
import { columns, hasCells, parseCells, parseCsv, validateRows, writeCsv, type SocketRow } from './layout'
import type { Preview, Request, Response, SetInput } from './model'
import type { Viewer } from './preview'
import './style.css'

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const input = get<HTMLInputElement>('import')
const preset = get<HTMLSelectElement>('preset')
const addPreset = get<HTMLButtonElement>('add-preset')
const head = get<HTMLTableRowElement>('columns')
const sheet = get<HTMLTableSectionElement>('rows')
const sheetError = get<HTMLParagraphElement>('sheet-error')
const download = get<HTMLButtonElement>('download')
const downloadCsv = get<HTMLButtonElement>('download-csv')
const sockets = get<HTMLInputElement>('sockets')
const status = get<HTMLParagraphElement>('status')
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!
const storageKey = 'gridfinity-socket-gen:rows:v1'

const presets = new Map<string, SocketRow[]>()
for (const row of parseCsv(catalog)) {
  if (!row.set) continue
  const rows = presets.get(row.set) ?? []
  rows.push(row)
  presets.set(row.set, rows)
}
for (const [name, rows] of presets) {
  // Placeholder labels aren't suitable for a product preset.
  if (!rows.some(row => row.size?.includes('?'))) preset.add(new Option(name, name))
}

for (const label of ['#', ...columns.map(column => column.label), '']) {
  const cell = document.createElement('th')
  cell.scope = 'col'
  cell.setAttribute('role', 'columnheader')
  if (label) cell.textContent = label
  else cell.setAttribute('aria-label', 'Actions')
  head.append(cell)
}

function cells(row: HTMLTableRowElement) {
  return [...row.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')]
}

function readRows(): SocketRow[] {
  return [...sheet.rows].map(row => {
    const values = cells(row)
    return Object.fromEntries(columns.map(({ key }, i) => [key, values[i].value]))
  })
}

function loadRows(): SocketRow[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(storageKey) ?? 'null')
    if (!Array.isArray(saved)) return []

    return saved.flatMap((entry: unknown) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return []

      const row: SocketRow = {}
      for (const { key } of columns) {
        const value: unknown = Reflect.get(entry, key)
        if (typeof value === 'string') row[key] = value
      }
      return [row]
    })
  } catch {
    return []
  }
}

function saveRows(rows: SocketRow[]) {
  try {
    localStorage.setItem(storageKey, JSON.stringify(rows))
  } catch {
    // The sheet still works when browser storage is unavailable.
  }
}

function addRow(data: SocketRow = {}) {
  const row = sheet.insertRow()
  row.setAttribute('role', 'row')
  const number = row.sectionRowIndex + 1
  const heading = document.createElement('th')
  heading.scope = 'row'
  heading.setAttribute('role', 'rowheader')
  heading.textContent = `${number}`
  row.append(heading)

  for (const column of columns) {
    const value = data[column.key] ?? ''
    let field: HTMLInputElement | HTMLSelectElement
    if ('choices' in column) {
      field = document.createElement('select')
      field.add(new Option(column.key === 'layout' ? 'Auto' : '—', ''))
      for (const choice of column.choices) field.add(new Option(choice, choice))
      if (value && !column.choices.some(choice => choice === value)) {
        const unknown = new Option(value, value)
        unknown.disabled = true
        field.add(unknown)
      }
    } else {
      field = document.createElement('input')
      field.type = 'text'
      field.spellcheck = false
      if ('inputMode' in column) field.inputMode = column.inputMode
    }
    field.setAttribute('aria-label', `${column.label}, row ${number}`)
    field.value = value
    const cell = row.insertCell()
    cell.setAttribute('role', 'cell')
    cell.append(field)
  }

  const remove = document.createElement('button')
  remove.type = 'button'
  remove.textContent = '×'
  remove.setAttribute('aria-label', `Remove row ${number}`)
  remove.addEventListener('click', () => {
    const index = row.sectionRowIndex
    const rows = readRows()
    rows.splice(index, 1)
    fillRows(rows)
    sheet.rows[Math.min(index, sheet.rows.length - 1)].querySelector('button')?.focus()
  })
  const action = row.insertCell()
  action.setAttribute('role', 'cell')
  action.append(remove)
  return row
}

function appendBlank() {
  const row = addRow()
  saveRows(readRows())
  return row
}

function fillRows(rows: SocketRow[]) {
  sheet.replaceChildren()
  for (const row of rows) addRow(row)
  if (!rows.length) addRow()
  change()
}

let viewer: Viewer | undefined
let worker: Worker | undefined
let active: number | undefined
let sets: SetInput[] = []
let version = 0
let started = -1
let shown: { version: number; summary: string } | undefined
let timer: number | undefined

function refresh() {
  download.disabled = active !== undefined || shown?.version !== version
}

function change() {
  version++
  const rows = readRows()
  saveRows(rows)
  downloadCsv.disabled = !rows.some(hasCells)
  const { sets: valid, errors } = validateRows(rows)
  for (const row of sheet.rows) {
    for (const field of cells(row)) {
      field.removeAttribute('aria-invalid')
      field.removeAttribute('title')
    }
  }
  for (const { row, column, message } of errors) {
    const index = columns.findIndex(({ key }) => key === column)
    const field = cells(sheet.rows[row])[index]
    field.setAttribute('aria-invalid', 'true')
    field.title = message
  }

  const first = errors[0]
  sheetError.textContent = first ? `Row ${first.row + 1}: ${first.message}` : ''
  sets = first ? [] : valid
  refresh()
  clearTimeout(timer)
  timer = undefined
  if (!sets.length) {
    status.textContent = ''
    canvas.hidden = true
    sockets.disabled = true
    return
  }

  timer = window.setTimeout(() => {
    timer = undefined
    build()
  }, 300)
}

function finish() {
  active = undefined
  refresh()
  if (timer === undefined) build()
}

function saveFile(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function receive({ data }: MessageEvent<Response>) {
  if (data.type === 'file') saveFile('sockets.3mf', new Blob([data.data], { type: 'model/3mf' }))

  if (active === version) {
    if (data.type === 'preview') await show(data.preview, version)
    if (data.type === 'file') status.textContent = shown?.summary ?? ''
    if (data.type === 'error') {
      status.textContent = data.message
      if (shown?.version !== version) {
        canvas.hidden = true
        sockets.disabled = true
      }
    }
  }
  finish()
}

async function show(preview: Preview, current: number) {
  const { trays, sockets: count, massGrams } = preview
  let summary = `${trays} ${trays === 1 ? 'tray' : 'trays'} · ${count} ${count === 1 ? 'socket' : 'sockets'} · ≈${Math.round(massGrams)} g`
  canvas.hidden = false
  try {
    if (!viewer) {
      const { Viewer } = await import('./preview')
      if (current !== version) return
      viewer = new Viewer(canvas)
    }
    viewer.show(preview)
    viewer.sockets(sockets.checked ? 'show' : 'hide')
    sockets.disabled = false
  } catch {
    if (current !== version) return
    sockets.disabled = true
    summary += ' · 3D preview unavailable'
  }
  shown = { version: current, summary }
  status.textContent = summary
}

function fail() {
  worker?.terminate()
  worker = undefined
  shown = undefined
  if (active === version) status.textContent = 'Could not start the generator'
  finish()
}

function send(request: Request) {
  active = version
  refresh()
  try {
    if (!worker) {
      worker = new Worker(new URL('./generator.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = receive
      worker.onerror = fail
    }
    worker.postMessage(request)
  } catch {
    fail()
  }
}

function build() {
  if (!sets.length || active !== undefined || started === version) return
  started = version
  status.textContent = 'Generating preview…'
  send({ type: 'build', sets })
}

input.addEventListener('change', async () => {
  const file = input.files?.[0]
  if (!file) return
  const current = version
  try {
    const data = await file.arrayBuffer()
    if (input.files?.[0] !== file || current !== version) return
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      text = new TextDecoder('windows-1252').decode(data)
    }
    fillRows(parseCsv(text))
  } catch (error) {
    if (input.files?.[0] === file && current === version) {
      sheetError.textContent = `${file.name}: ${error instanceof Error ? error.message : String(error)}`
    }
  } finally {
    if (input.files?.[0] === file) input.value = ''
  }
})

function atCellEdge(field: HTMLInputElement, key: 'ArrowLeft' | 'ArrowRight') {
  const { selectionStart: start, selectionEnd: end, value } = field
  if (start === 0 && end === value.length) return true
  return start === end && start === (key === 'ArrowLeft' ? 0 : value.length)
}

sheet.addEventListener('input', change)
sheet.addEventListener('keydown', event => {
  if (event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return
  const { key, shiftKey, target: field } = event
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return
  if (shiftKey && key !== 'Enter') return

  let rowOffset = 0, columnOffset = 0
  switch (key) {
    case 'Enter': rowOffset = shiftKey ? -1 : 1; break
    case 'ArrowUp': rowOffset = -1; break
    case 'ArrowDown': rowOffset = 1; break
    case 'ArrowLeft':
    case 'ArrowRight':
      if (field instanceof HTMLInputElement && !atCellEdge(field, key)) return
      columnOffset = key === 'ArrowLeft' ? -1 : 1
      break
    default: return
  }

  event.preventDefault()
  const row = field.closest('tr')!
  const rowIndex = row.sectionRowIndex + rowOffset
  const nextRow = sheet.rows[rowIndex] ?? (key === 'Enter' && rowIndex === sheet.rows.length ? appendBlank() : undefined)
  if (!nextRow) return
  const next = cells(nextRow)[cells(row).indexOf(field) + columnOffset]
  if (!next) return
  next.focus()
  if (next instanceof HTMLInputElement) next.select()
})
sheet.addEventListener('paste', event => {
  const field = event.target
  if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return
  const text = event.clipboardData?.getData('text/plain')
  if (!text || (field instanceof HTMLInputElement && !/[\t\r\n]/.test(text))) return
  event.preventDefault()

  const target = field.closest('tr')!
  const startRow = target.sectionRowIndex
  const startColumn = cells(target).indexOf(field)
  try {
    const pasted = parseCells(text, '\t')
    const last = pasted.at(-1)
    if (last?.length === 1 && last[0] === '') pasted.pop()
    if (pasted.some(row => row.length + startColumn > columns.length)) {
      throw new Error('Pasted cells extend past the last column.')
    }

    const rows = readRows()
    for (const [i, values] of pasted.entries()) {
      const row = rows[startRow + i] ??= {}
      for (const [j, value] of values.entries()) row[columns[startColumn + j].key] = value.trim()
    }
    fillRows(rows)
    cells(sheet.rows[startRow])[startColumn].focus()
  } catch (error) {
    sheetError.textContent = error instanceof Error ? error.message : String(error)
  }
})

preset.addEventListener('change', () => { addPreset.disabled = !preset.value })
addPreset.addEventListener('click', () => {
  const rows = presets.get(preset.value)
  if (!rows) return
  const existing = readRows()
  while (existing.length && !hasCells(existing.at(-1)!)) existing.pop()
  fillRows([...existing, ...rows])
  preset.value = ''
  addPreset.disabled = true
  preset.focus()
})
get<HTMLButtonElement>('add-row').addEventListener('click', () => cells(appendBlank())[0].focus())
downloadCsv.addEventListener('click', () => {
  saveFile('sockets.csv', new Blob([writeCsv(readRows())], { type: 'text/csv;charset=utf-8' }))
})
sockets.addEventListener('change', () => viewer?.sockets(sockets.checked ? 'show' : 'hide'))
download.addEventListener('click', () => {
  status.textContent = 'Preparing 3MF…'
  send({ type: 'export' })
})
fillRows(loadRows())
