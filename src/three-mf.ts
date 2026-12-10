import { strToU8, zipSync } from 'fflate'
import { BED, FIRST_LAYER, colors, type MeshData, type PrintGroup } from './model.ts'

const plateGap = 5
const version = '2.4.2'
const wallGenerator = 'arachne'
const modelPath = '3D/3dmodel.model'
const configPath = 'Metadata/model_settings.config'
const settingsPath = 'Metadata/project_settings.config'
const xml = '<?xml version="1.0" encoding="UTF-8"?>'
const esc = (text: string) => text.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[char]!)

function* plates(groups: PrintGroup[]) {
  for (const group of groups) {
    const parts = group.objects.map(object => {
      const meshes = object.parts.map(part => part.mesh)
      const xmin = Math.min(...meshes.map(mesh => mesh.min[0]))
      const ymin = Math.min(...meshes.map(mesh => mesh.min[1]))
      const width = Math.max(...meshes.map(mesh => mesh.max[0])) - xmin
      const depth = Math.max(...meshes.map(mesh => mesh.max[1])) - ymin
      if (Math.max(width, depth) > BED - 2 * plateGap) throw new Error(`${object.name} does not fit on the build plate`)
      return { object, xmin, ymin, width, depth }
    }).sort((a, b) => b.depth - a.depth)
    let placements: { object: typeof parts[number]['object']; x: number; y: number }[] = []
    let x = plateGap, y = plateGap, row = 0, right = 0, top = 0, index = 1
    const centered = () => ({
      title: index === 1 ? group.title : `${group.title} ${index}`,
      placements: placements.map(place => ({ ...place, x: place.x + (BED - plateGap - right) / 2, y: place.y + (BED - plateGap - top) / 2 })),
    })
    for (const { object, xmin, ymin, width, depth } of parts) {
      if (x + width > BED - plateGap) {
        x = plateGap
        y += row + plateGap
        row = 0
      }
      if (y + depth > BED - plateGap) {
        yield centered()
        index++
        placements = []
        x = y = plateGap
        row = right = top = 0
      }
      placements.push({ object, x: x - xmin, y: y - ymin })
      right = Math.max(right, x + width)
      top = Math.max(top, y + depth)
      x += width + plateGap
      row = Math.max(row, depth)
    }
    if (placements.length) yield centered()
  }
}

function coord(value: number) {
  // The mesh stores Float32 coordinates; preserve that precision in shorter XML.
  for (let digits = 5; digits <= 9; digits++) {
    const rounded = Number(value.toPrecision(digits))
    if (Math.fround(rounded) === value) return rounded
  }
  return value
}

function meshXml(id: number, mesh: MeshData) {
  const { vertices, triangles } = mesh
  const out = [`<object id="${id}" type="model"><mesh><vertices>`]
  for (let i = 0; i < vertices.length; i += 3) {
    out.push(`<vertex x="${coord(vertices[i])}" y="${coord(vertices[i + 1])}" z="${coord(vertices[i + 2])}"/>`)
  }
  out.push('</vertices><triangles>')
  for (let i = 0; i < triangles.length; i += 3) {
    out.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`)
  }
  out.push('</triangles></mesh></object>')
  return out.join('')
}

function settings() {
  const slots = colors.map((_, i) => i)
  return JSON.stringify({
    name: 'project_settings', from: 'project', printer_technology: 'FFF',
    printer_settings_id: 'Default Printer', print_settings_id: '',
    filament_settings_id: slots.map(() => 'Default Filament'),
    filament_type: slots.map(() => 'PLA'),
    printable_area: ['0x0', `${BED}x0`, `${BED}x${BED}`, `0x${BED}`], printable_height: String(BED),
    nozzle_diameter: ['0.6'], layer_height: String(FIRST_LAYER), initial_layer_print_height: String(FIRST_LAYER),
    wall_generator: wallGenerator,
    enable_prime_tower: '0', manual_filament_change: '1', single_extruder_multi_material: '1',
    filament_colour: colors, filament_multi_colour: colors, filament_colour_type: slots.map(() => '1'),
    filament_self_index: slots.map(i => String(i + 1)), filament_map: slots.map(() => '1'),
    flush_volumes_matrix: slots.flatMap(i => slots.map(j => i === j ? '0' : '280')),
    flush_volumes_vector: slots.flatMap(() => ['140', '140']),
  })
}

function publishedMetadata() {
  const keys = ['layer_height', 'initial_layer_print_height', 'enable_prime_tower', 'wall_generator']
  const materials = colors.map((color, slot) => ({
    material: { filament_type: 'PLA', filament_vendor: '', filament_id: '', setting_id: '', name: '' },
    slot,
    keys: [],
    full: false,
    full_keys: [],
    publish_type: false,
    type: '',
    publish_color: true,
    color,
  }))
  const payload = [
    `layer_height = ${FIRST_LAYER}`,
    `initial_layer_print_height = ${FIRST_LAYER}`,
    'enable_prime_tower = 0',
    `wall_generator = ${wallGenerator}`,
    `filament_colour = ${colors.join(';')}`,
    '',
  ].join('\n')
  return [
    '<metadata name="orca_published">1</metadata>',
    `<metadata name="orca_published_keys">${esc(JSON.stringify(keys))}</metadata>`,
    `<metadata name="orca_published_material_keys">${esc(JSON.stringify(materials))}</metadata>`,
    `<metadata name="orca_published_config">${esc(payload)}</metadata>`,
  ].join('')
}

const meta = (key: string, value: string | number) => `<metadata key="${key}" value="${esc(String(value))}"/>`

function pack3mf(model: string, config: string, mtime?: Date) {
  return zipSync({
    [modelPath]: strToU8(`${xml}${model}`),
    [configPath]: strToU8(`${xml}${config}`),
    [settingsPath]: strToU8(settings()),
    '[Content_Types].xml': strToU8(`${xml}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/><Override PartName="/${settingsPath}" ContentType="application/json"/><Override PartName="/${configPath}" ContentType="application/xml"/></Types>`),
    '_rels/.rels': strToU8(`${xml}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rel1" Target="/${modelPath}" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>`),
  }, { level: 6, mtime })
}

export function exportProject(groups: PrintGroup[], mtime?: Date) {
  const layout = [...plates(groups)]
  const cols = Math.ceil(Math.sqrt(layout.length)), stride = BED * 1.2
  const resources: string[] = [], items: string[] = [], objects: string[] = [], configs: string[] = []
  const meshes = new Map<number, number>()
  for (const [index, { title, placements }] of layout.entries()) {
    const plate = ['<plate>', meta('plater_id', index + 1), meta('plater_name', title), meta('locked', 'false')]
    for (const { object, x, y } of placements) {
      const components: string[] = [], parts: string[] = []
      for (const { mesh, filament } of object.parts) {
        let id = meshes.get(mesh.id)
        if (id === undefined) {
          id = resources.length + 1
          resources.push(meshXml(id, mesh))
          meshes.set(mesh.id, id)
        }
        components.push(`<component objectid="${id}"/>`)
        parts.push(`<part id="${id}" subtype="normal_part">${meta('extruder', filament)}</part>`)
      }
      const id = resources.length + 1
      resources.push(`<object id="${id}" type="model" name="${esc(object.name)}"><components>${components.join('')}</components></object>`)
      const tx = x + index % cols * stride, ty = y - Math.floor(index / cols) * stride
      items.push(`<item objectid="${id}" transform="1 0 0 0 1 0 0 0 1 ${tx} ${ty} 0" printable="1"/>`)
      objects.push(`<object id="${id}">${meta('name', object.name)}${meta('extruder', object.parts[0].filament)}${parts.join('')}</object>`)
      plate.push(`<model_instance>${meta('object_id', id)}${meta('instance_id', 0)}</model_instance>`)
    }
    configs.push(`${plate.join('')}</plate>`)
  }

  const model = `<model xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" unit="millimeter" xml:lang="en-US" xmlns:BambuStudio="http://schemas.bambulab.com/package/2021"><metadata name="Application">OrcaSlicer-${version}</metadata><metadata name="OrcaSlicer">${version}</metadata><metadata name="BambuStudio:3mfVersion">1</metadata>${publishedMetadata()}<resources>${resources.join('')}</resources><build>${items.join('')}</build></model>`
  return pack3mf(model, `<config>${objects.join('')}${configs.join('')}</config>`, mtime)
}
