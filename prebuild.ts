import { createHash } from 'node:crypto'
import { globSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import Module, { type ManifoldToplevel } from 'manifold-3d'
import opentype from 'opentype.js'
import type { Plugin } from 'vite'
import { Geometry, TrayPreview } from './src/geometry.ts'
import { parseCsv, validateRows } from './src/layout.ts'
import { Filament, type MeshData } from './src/model.ts'
import { encodePreview, projectKey } from './src/preview-file.ts'
import { buildProject } from './src/project.ts'
import { exportProject } from './src/three-mf.ts'

function simplifyMesh(cad: ManifoldToplevel, mesh: MeshData, tolerance: number): MeshData {
  const original = new cad.Manifold(new cad.Mesh({ numProp: 3, vertProperties: mesh.vertices, triVerts: mesh.triangles }))
  try {
    if (original.status() !== 'NoError' || original.isEmpty()) return mesh

    const simplified = original.simplify(tolerance)
    try {
      if (simplified.status() !== 'NoError' || simplified.isEmpty()) return mesh

      const { vertProperties, triVerts } = simplified.getMesh()
      return { ...mesh, vertices: vertProperties, triangles: triVerts }
    } finally {
      simplified.delete()
    }
  } finally {
    original.delete()
  }
}

async function generate(root: string, watch?: (path: string) => void) {
  const presets = globSync('presets/*.csv', { cwd: root }).sort()
  const catalogs = presets.length ? presets : globSync('sockets.csv', { cwd: root })
  const rows = catalogs.flatMap(file => {
    const path = resolve(root, file)
    watch?.(path)
    return parseCsv(readFileSync(path, 'utf8'))
  })
  const { errors, sets } = validateRows(rows)
  if (errors.length) throw new Error(`Default socket row ${errors[0].row + 1}: ${errors[0].message}`)
  if (!sets.length) return { rows }

  const loadFont = (name: string) => {
    const path = resolve(root, 'src/assets', name)
    watch?.(path)
    return opentype.parse(Uint8Array.from(readFileSync(path)).buffer)
  }
  const cad = await Module()
  cad.setup()
  const geometry = new Geometry(cad, loadFont('overpass-bold.otf'), loadFont('osifont-lgpl3fe.ttf'))
  const { preview, groups } = await buildProject(geometry, sets, { trayPreview: TrayPreview.BumpMapped })
  const lettering = new Set(groups.flatMap(group => group.objects.flatMap(({ parts }) =>
    parts.filter(({ filament }) => filament === Filament.Text).map(({ mesh }) => mesh.id))))
  preview.meshes = preview.meshes.map(mesh => simplifyMesh(cad, mesh, lettering.has(mesh.id) ? 0.03 : 0.15))
  return {
    rows,
    key: projectKey(sets),
    assets: [
      { name: 'default-preview.bin', bytes: gzipSync(encodePreview(preview)) },
      { name: 'default-sockets.3mf', bytes: exportProject(groups, new Date(1980, 0, 1)) },
    ] as const,
  }
}

export function prebuild(): Plugin {
  const id = 'virtual:default-project'
  let devModule: string | undefined

  function source(project: Awaited<ReturnType<typeof generate>>, url: (asset: NonNullable<typeof project.assets>[number]) => string) {
    const assetUrls = project.assets?.map(url)
    const prebuilt = assetUrls
      ? `{ key: ${JSON.stringify(project.key)}, previewUrl: ${assetUrls[0]}, fileUrl: ${assetUrls[1]} }`
      : 'undefined'
    return `export const rows = ${JSON.stringify(project.rows)}; export const prebuilt = ${prebuilt}`
  }

  return {
    name: 'default-project',
    async configureServer(server) {
      // Astro sync starts a middleware-only server without serving the app.
      if (!server.httpServer) return

      const { root, base } = server.config
      const project = await generate(root)
      const assets = new Map<string, Uint8Array>()
      devModule = source(project, ({ name, bytes }) => {
        const hash = createHash('sha256').update(bytes).digest('hex').slice(0, 12)
        const url = `${base}@default-project/${hash}/${name}`
        assets.set(url, bytes)
        return JSON.stringify(url)
      })
      server.middlewares.use((req, res, next) => {
        const data = assets.get(req.url?.split('?')[0] ?? '')
        if (!data) return next()

        res.setHeader('Content-Type', 'application/octet-stream')
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
        res.end(data)
      })
      server.watcher.on('all', (event, path) => {
        if (event !== 'add' && event !== 'change' && event !== 'unlink') return
        const file = relative(root, path)
        if (file === 'sockets.csv' || /^presets\/[^/]+\.csv$/.test(file) || file === 'src/assets/overpass-bold.otf') {
          void server.restart()
        }
      })
    },
    resolveId(source) {
      if (source === id) return `\0${id}`
    },
    async load(module) {
      if (module !== `\0${id}`) return
      if (devModule) return devModule

      const project = await generate(this.environment.config.root, path => this.addWatchFile(path))
      return source(project, ({ name, bytes }) => {
        const ref = this.emitFile({ type: 'asset', name, source: bytes })
        return `import.meta.ROLLDOWN_FILE_URL_${ref}`
      })
    },
  }
}
