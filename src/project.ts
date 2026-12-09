import { Geometry, TrayPreview, cradleAxis, wellDepth } from './geometry.ts'
import { cradleRadius, pack } from './layout.ts'
import { BED, Filament, GAP, LABEL_HEIGHT, PITCH, TOP, colors, type EngravingShape, type Instance, type MeshData, type Preview, type PrintGroup, type PrintMesh, type PrintObject, type SetInput, type System } from './model.ts'

interface ProjectMeshes {
  spring: PrintMesh
  trays: Map<string, ReturnType<Geometry['tray']>>
  lettering: Map<string, [PrintMesh, PrintMesh]>
  sockets: Map<string, MeshData>
}

export async function buildProject(geometry: Geometry, sets: SetInput[], {
  previous, buildLabels, trayPreview = TrayPreview.Engraved,
}: {
  previous?: ProjectMeshes
  buildLabels?: (sizes: string[]) => { started: Promise<void>; result: Promise<ProjectMeshes['lettering'] | undefined> }
  trayPreview?: TrayPreview
} = {}) {
  const missing = new Set(sets.flatMap(set => set.sockets.map(socket => socket.size)))
  for (const size of missing) if (previous?.lettering.has(size)) missing.delete(size)
  const pending = missing.size >= 12 ? buildLabels?.([...missing]) : undefined
  const meshes: MeshData[] = []
  const instances: Instance[] = []
  const engravingShapes: EngravingShape[] = []
  const shapeIds = new Map<string, number>()
  const shapeId = (path: string, size: EngravingShape['size']) => {
    const cached = shapeIds.get(path)
    if (cached !== undefined) return cached

    const id = engravingShapes.length
    engravingShapes.push({ path, size })
    shapeIds.set(path, id)
    return id
  }
  const trayGroup: PrintGroup = { title: 'Trays', objects: [] }
  const labels: Record<System, PrintGroup> = {
    imperial: { title: 'Imperial labels', objects: [] },
    metric: { title: 'Metric labels', objects: [] },
  }
  const springs: PrintGroup = { title: 'Springs', objects: [] }
  const trays: ProjectMeshes['trays'] = new Map()
  const lettering: ProjectMeshes['lettering'] = new Map()
  const sockets = new Map<string, MeshData>()
  const spring = previous?.spring ?? geometry.spring()
  const springObject = { name: 'Label spring', parts: [{ mesh: spring, filament: Filament.Spring }] }

  // Let the label worker start before synchronous tray builds block this thread.
  if (pending) await pending.started
  const plans = sets.map(set => [...pack(set)].map(tray => {
    if (Math.max(tray.columns, tray.rows) * PITCH - GAP > BED - 10) {
      throw new Error(`${set.name || set.system} tray does not fit on the build plate`)
    }
    const trayKey = JSON.stringify([trayPreview, tray])
    // Identical trays in one project keep distinct mesh IDs for export.
    const first = !trays.has(trayKey)
    const pair = (first ? previous?.trays.get(trayKey) : undefined) ?? geometry.tray(tray, trayPreview)
    if (first) trays.set(trayKey, pair)
    return { tray, ...pair }
  }))
  const ready = await pending?.result

  let y = 0, trayCount = 0
  for (const [index, set] of sets.entries()) {
    const title = set.name || set.system
    const filament = set.system === 'metric' ? Filament.Metric : Filament.Imperial
    const labelObjects = new Map<object, PrintObject>()
    let x = 0, depth = 0
    for (const { tray, print, preview: mesh, marks } of plans[index]) {
      meshes.push(mesh)
      trayCount++
      trayGroup.objects.push({ name: `${title} tray ${tray.seats.map(seat => seat.socket.size).join(', ')}`, parts: [{ mesh: print, filament: Filament.Tray }] })
      const dx = x - mesh.min[0], dy = y - mesh.min[1]
      const engravings = marks?.map(({ path, size, position, rotation }) => ({ shape: shapeId(path, size), position, rotation }))
      instances.push({ meshId: mesh.id, color: colors[Filament.Tray - 1], position: [dx, dy, 0], engravings })
      x += mesh.max[0] - mesh.min[0] + 0.5
      depth = Math.max(depth, mesh.max[1] - mesh.min[1])

      for (const seat of tray.seats) {
        const socket = seat.socket
        let pair = lettering.get(socket.size)
        if (!pair) {
          pair = previous?.lettering.get(socket.size) ?? ready?.get(socket.size) ?? geometry.label(socket.size)
          lettering.set(socket.size, pair)
          meshes.push(...pair)
        }
        const parts = [{ mesh: pair[0], filament }, { mesh: pair[1], filament: Filament.Text }]
        labelObjects.set(socket, { name: `${title} label ${socket.size}`, parts })
        const [lx, ly] = seat.label
        for (const part of parts) {
          instances.push({ meshId: part.mesh.id, color: colors[part.filament - 1], position: [dx + lx, dy + ly, TOP + LABEL_HEIGHT], rotation: [180, 0, 0] })
        }

        const socketKey = `${socket.diameter}:${socket.length}`
        let envelope = sockets.get(socketKey)
        if (!envelope) {
          envelope = previous?.sockets.get(socketKey) ?? geometry.socket(socket)
          sockets.set(socketKey, envelope)
          meshes.push(envelope)
        }
        const flat = tray.layout === 'flat'
        const z = flat ? cradleAxis(socket) - cradleRadius(socket) + socket.diameter / 2 : TOP - wellDepth(socket)
        instances.push({ meshId: envelope.id, color: '#B8BDC4', position: [dx + seat.center[0], dy + seat.center[1], z],
          rotation: flat ? [-90, 0, 0] : undefined, kind: 'socket' })
      }
    }
    for (const socket of set.sockets) {
      labels[set.system].objects.push(labelObjects.get(socket)!)
      springs.objects.push(springObject)
    }
    y += depth + 10
  }
  const groups = [trayGroup, labels.imperial, labels.metric, springs].filter(group => group.objects.length)
  let massGrams = 0
  for (const group of groups) {
    for (const object of group.objects) {
      for (const { mesh } of object.parts) massGrams += mesh.massGrams
    }
  }
  const preview: Preview = { meshes, instances, trays: trayCount, sockets: springs.objects.length, massGrams }
  if (engravingShapes.length) preview.engravingShapes = engravingShapes
  const cache: ProjectMeshes = { spring, trays, lettering, sockets }
  return { preview, groups, cache }
}
