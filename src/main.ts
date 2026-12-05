import type { Preview, Request, Response } from './model'
import type { Viewer } from './preview'
import './style.css'

const get = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const input = get<HTMLInputElement>('import')
const csv = get<HTMLTextAreaElement>('csv')
const download = get<HTMLButtonElement>('download')
const sockets = get<HTMLInputElement>('sockets')
const status = get<HTMLParagraphElement>('status')
const canvas = document.querySelector<HTMLCanvasElement>('canvas')!
let viewer: Viewer | undefined
let worker: Worker | undefined
let active: Request | undefined
let settledCsv: string | undefined
let shown: { csv: string; summary: string } | undefined
let timer: number | undefined

function refresh() {
  download.disabled = active !== undefined || shown?.csv !== csv.value
}

function finish() {
  active = undefined
  refresh()
  if (timer === undefined) build()
}

async function receive({ data }: MessageEvent<Response>) {
  if (data.type === 'file') {
    const url = URL.createObjectURL(new Blob([data.data], { type: 'model/3mf' }))
    const link = document.createElement('a')
    link.href = url
    link.download = 'sockets.3mf'
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    status.textContent = shown?.summary ?? ''
  } else if (active?.type === 'build' && active.csv === csv.value) {
    if (data.type === 'error') {
      settledCsv = active.csv
      status.textContent = data.message
    } else await show(data.preview, active.csv)
  } else if (active?.type === 'export' && data.type === 'error') {
    status.textContent = data.message
  }
  finish()
}

async function show(preview: Preview, current: string) {
  const { trays, sockets: count } = preview
  let summary = `${trays} ${trays === 1 ? 'tray' : 'trays'} · ${count} ${count === 1 ? 'socket' : 'sockets'}`
  try {
    if (!viewer) {
      const { Viewer } = await import('./preview')
      if (current !== csv.value) return
      viewer = new Viewer(canvas)
    }
    viewer.show(preview)
    viewer.sockets(sockets.checked ? 'show' : 'hide')
    sockets.disabled = false
  } catch {
    if (current !== csv.value) return
    sockets.disabled = true
    summary += ' · 3D preview unavailable'
  }
  settledCsv = current
  shown = { csv: current, summary }
  status.textContent = summary
}

function send(request: Request) {
  active = request
  refresh()
  const fail = () => {
    worker?.terminate()
    worker = undefined
    shown = undefined
    settledCsv = request.type === 'build' ? request.csv : csv.value
    status.textContent = 'Could not start the generator'
    finish()
  }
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
  if (active || settledCsv === csv.value) return
  shown = undefined
  settledCsv = undefined
  status.textContent = 'Generating preview…'
  send({ type: 'build', csv: csv.value })
}

input.addEventListener('change', async () => {
  const file = input.files?.[0]
  if (!file) return
  try {
    const data = await file.arrayBuffer()
    if (input.files?.[0] !== file) return
    try {
      csv.value = new TextDecoder('utf-8', { fatal: true }).decode(data)
    } catch {
      csv.value = new TextDecoder('windows-1252').decode(data)
    }
    clearTimeout(timer)
    timer = undefined
    refresh()
    build()
  } catch {
    status.textContent = `Could not read ${file.name}`
  }
})
csv.addEventListener('input', () => {
  refresh()
  clearTimeout(timer)
  timer = window.setTimeout(() => {
    timer = undefined
    build()
  }, 300)
})
sockets.addEventListener('change', () => viewer?.sockets(sockets.checked ? 'show' : 'hide'))
download.addEventListener('click', () => {
  status.textContent = 'Preparing 3MF…'
  send({ type: 'export' })
})
build()
