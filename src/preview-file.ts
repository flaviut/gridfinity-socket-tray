import type { Preview, SetInput } from './model'

export interface PrebuiltProject {
  key: string
  previewUrl: string
  fileUrl: string
}

export function projectKey(sets: SetInput[]) {
  // Sets pack independently; socket order within a set can affect packing.
  return sets.map(set => JSON.stringify(set)).sort().join('\n')
}

type Header = Omit<Preview, 'meshes'> & {
  meshes: (Omit<Preview['meshes'][number], 'vertices' | 'triangles'> & {
    vertices: number
    triangles: number
  })[]
}

// Prefix the JSON header with its length, then align the mesh data for typed views.
const meshOffset = (length: number) => 4 + Math.ceil(length / 4) * 4

export function encodePreview({ meshes, ...preview }: Preview) {
  const header: Header = {
    ...preview,
    meshes: meshes.map(({ vertices, triangles, ...mesh }) => ({
      ...mesh, vertices: vertices.length, triangles: triangles.length,
    })),
  }
  const json = new TextEncoder().encode(JSON.stringify(header))
  let offset = meshOffset(json.length)
  const size = meshes.reduce((sum, { vertices, triangles }) => sum + vertices.byteLength + triangles.byteLength, offset)
  const data = new Uint8Array(size)
  new DataView(data.buffer).setUint32(0, json.length, true)
  data.set(json, 4)
  for (const { vertices, triangles } of meshes) {
    new Float32Array(data.buffer, offset, vertices.length).set(vertices)
    offset += vertices.byteLength
    new Uint32Array(data.buffer, offset, triangles.length).set(triangles)
    offset += triangles.byteLength
  }
  return data
}

export async function fetchPreview(url: string, signal: AbortSignal): Promise<Preview> {
  const response = await fetch(url, { signal })
  if (!response.ok || !response.body) throw new Error('Could not load the default preview')

  const data = await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
  const length = new DataView(data).getUint32(0, true)
  const { meshes, ...preview }: Header = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 4, length)))
  let offset = meshOffset(length)
  return {
    ...preview,
    meshes: meshes.map(({ vertices, triangles, ...mesh }) => {
      const positions = new Float32Array(data, offset, vertices)
      offset += positions.byteLength
      const indices = new Uint32Array(data, offset, triangles)
      offset += indices.byteLength
      return { ...mesh, vertices: positions, triangles: indices }
    }),
  }
}
