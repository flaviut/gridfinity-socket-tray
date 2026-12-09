import Module from 'manifold-3d'
import wasm from 'manifold-3d/manifold.wasm?url'
import opentype from 'opentype.js'
import font from './assets/overpass-bold.otf?url'
import { Geometry } from './geometry'
import type { PrintGroup, Request, Response } from './model'
import { buildProject } from './project'
import { exportProject } from './three-mf'

type LabelRequest = { type: 'labels'; sizes: string[] }
type Labels = Map<string, ReturnType<Geometry['label']>>

const scope = self as DedicatedWorkerGlobalScope
let geometry: Promise<Geometry> | undefined
let groups: PrintGroup[] | undefined
let cache: Awaited<ReturnType<typeof buildProject>>['cache'] | undefined

async function load() {
  const [cad, response] = await Promise.all([Module({ locateFile: () => wasm }), fetch(font)])
  if (!response.ok) throw new Error('Could not load the label font')
  cad.setup()
  return new Geometry(cad, opentype.parse(await response.arrayBuffer()))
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
    if (data.type === 'export') {
      if (!groups) return
      const bytes = new Uint8Array(exportProject(groups))
      send({ type: 'file', data: bytes }, [bytes.buffer])
      return
    }

    groups = undefined
    const cad = await (geometry ??= load())
    const buildLabels = navigator.hardwareConcurrency > 2 ? queueLabels : undefined
    const result = await buildProject(cad, data.sets, { previous: cache, buildLabels })
    groups = result.groups
    cache = result.cache
    send({ type: 'preview', preview: result.preview })
  } catch (error) {
    send({ type: 'error', message: error instanceof Error ? error.message : String(error) })
  }
}
