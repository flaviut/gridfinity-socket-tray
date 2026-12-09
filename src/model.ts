import type { Vec2, Vec3 } from 'manifold-3d'

export const BED = 245
export const PITCH = 42
export const GAP = 0.5
export const TOP = 21
export const MOUNT_DEPTH = 6
export const LABEL_LENGTH = 9
export const LABEL_HEIGHT = 3
export const FIRST_LAYER = 0.2
export const colors = ['#FFFFFF', '#C1272D', '#214482', '#F47B26', '#356A45']

export const Filament = { Text: 1, Imperial: 2, Metric: 3, Spring: 4, Tray: 5 } as const
export type Filament = (typeof Filament)[keyof typeof Filament]
export type Layout = 'flat' | 'upright'
export type System = 'metric' | 'imperial'

export interface Socket {
  size: string
  diameter: number
  length: number
}

export interface SetInput {
  name: string
  system: System
  sockets: (Socket & { layout?: Layout })[]
}

export interface Seat {
  socket: Socket
  center: Vec2
  label: Vec2
}

export interface Tray {
  set: string
  layout: Layout
  rows: number
  columns: number
  seats: Seat[]
}

export interface MeshData {
  id: number
  vertices: Float32Array<ArrayBuffer>
  triangles: Uint32Array<ArrayBuffer>
  min: Vec3
  max: Vec3
}

export interface PrintMesh extends MeshData {
  massGrams: number
}

export interface Part {
  mesh: PrintMesh
  filament: Filament
}

export interface PrintObject {
  name: string
  parts: Part[]
}

export interface PrintGroup {
  title: string
  objects: PrintObject[]
}

export interface EngravingShape {
  path: string
  size: Vec2
}

export interface Engraving {
  shape: number
  position: Vec3
  rotation: Vec3
}

export interface Instance {
  meshId: number
  color: string
  position: Vec3
  rotation?: Vec3
  kind?: 'socket'
  engravings?: Engraving[]
}

export interface Preview {
  meshes: MeshData[]
  engravingShapes?: EngravingShape[]
  instances: Instance[]
  trays: number
  sockets: number
  massGrams: number
}

export type Request = { type: 'build'; sets: SetInput[] } | { type: 'export' }
export type Response = { type: 'preview'; preview: Preview } |
  { type: 'file'; data: Uint8Array<ArrayBuffer> } | { type: 'error'; message: string }
