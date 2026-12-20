import Module from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import opentype from 'opentype.js'
import labelFont from './assets/overpass-bold.otf?url'
import engravingFont from './assets/osifont-lgpl3fe.ttf?url'
import { Geometry, TrayPreview } from './geometry'
import type { Request, Response } from './model'
import { buildProject } from './project'
import { exportProject } from './three-mf'

type LabelRequest = { type: 'labels'; sizes: string[] }
type Labels = Map<string, ReturnType<Geometry['label']>>

const scope = self as DedicatedWorkerGlobalScope
let geometry: Promise<Geometry> | undefined
let cache: Awaited<ReturnType<typeof buildProject>>['cache'] | undefined

async function loadFont(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error('Could not load a font')
  return opentype.parse(await response.arrayBuffer())
}

async function load() {
  const [cad, labels, engravings] = await Promise.all([
    Module({ locateFile: () => wasm }), loadFont(labelFont), loadFont(engravingFont),
  ])
  cad.setup()
  return new Geometry(cad, labels, engravings)
}

function send(message: Response, transfers: Transferable[] = []) {
  scope.postMessage(message, transfers)
}

function queueLabels(sizes: string[]) {
  const { promise: started, resolve: start } = Promise.withResolvers<void>()
  const { promise: result, resolve: resolveLabels } = Promise.withResolvers<Labels | undefined>()
  let worker: Worker | undefined
  const finish = (labels?: Labels) => {
    worker?.terminate()
    start()
    resolveLabels(labels)
  }
  try {
    worker = new Worker(import.meta.url, { type: 'module' })
    worker.onmessage = ({ data }: MessageEvent<Labels | 'started' | undefined>) => {
      if (data === 'started') start()
      else finish(data)
    }
    worker.onerror = worker.onmessageerror = () => finish()
    worker.postMessage({ type: 'labels', sizes } satisfies LabelRequest)
  } catch {
    finish()
  }
  return { started, result }
}

async function sendLabels(sizes: string[]) {
  try {
    scope.postMessage('started')
    const cad = await (geometry ??= load())
    const labels: Labels = new Map()
    const transfers: Transferable[] = []
    for (const size of sizes) {
      const pair = cad.label(size)
      for (const mesh of pair) {
        // Mesh IDs from the two workers must not collide.
        mesh.id = -mesh.id
        transfers.push(mesh.vertices.buffer, mesh.triangles.buffer)
      }
      labels.set(size, pair)
    }
    scope.postMessage(labels, transfers)
  } catch {
    scope.postMessage(undefined)
  }
}

scope.onmessage = async ({ data }: MessageEvent<Request | LabelRequest>) => {
  if (data.type === 'labels') return sendLabels(data.sizes)

  try {
    const cad = await (geometry ??= load())
    const buildLabels = navigator.hardwareConcurrency > 2 ? queueLabels : undefined
    const trayPreview = data.type === 'export' ? TrayPreview.Engraved : TrayPreview.PreviewOnly
    const result = await buildProject(cad, data.sets, { previous: cache, buildLabels, trayPreview })
    if (data.type === 'export') {
      const bytes = new Uint8Array(exportProject(result.groups))
      send({ type: 'file', data: bytes }, [bytes.buffer])
      return
    }

    cache = result.cache
    send({ type: 'preview', preview: result.preview })
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
