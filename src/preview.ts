import { AmbientLight, Box3, BufferAttribute, BufferGeometry, CanvasTexture, DirectionalLight, MathUtils, Mesh, MeshStandardMaterial, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { EngravingShape, Instance, Preview } from './model'

function bumpTexture({ path, size: [width, height] }: EngravingShape) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * 16)
  canvas.height = Math.ceil(height * 16)
  const context = canvas.getContext('2d', { alpha: false })!
  context.fillStyle = '#fff'
  context.fillRect(0, 0, canvas.width, canvas.height)

  context.setTransform(canvas.width / width, 0, 0, -canvas.height / height, canvas.width / 2, canvas.height / 2)
  context.fillStyle = '#b5b5b5'
  context.fill(new Path2D(path), 'evenodd')
  return new CanvasTexture(canvas)
}

export class Viewer {
  readonly #scene = new Scene()
  readonly #camera = new PerspectiveCamera(40, 1, 0.1, 10000)
  readonly #renderer: WebGLRenderer
  readonly #controls: OrbitControls
  readonly #objects: Mesh[] = []
  readonly #geometries = new Set<BufferGeometry>()
  readonly #materials = new Map<string, MeshStandardMaterial>()
  readonly #bumpMaterials = new Map<string, MeshStandardMaterial>()
  readonly #plane = new PlaneGeometry()
  readonly #fill = new DirectionalLight('#ffffff', 0.85)
  readonly #sockets: Mesh[] = []
  readonly #render = () => this.#renderer.render(this.#scene, this.#camera)

  constructor(canvas: HTMLCanvasElement) {
    // Let the canvas background follow the theme without rerendering the scene.
    this.#renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
    this.#camera.up.set(0, 0, 1)
    this.#controls = new OrbitControls(this.#camera, canvas)
    this.#controls.addEventListener('change', this.#render)
    this.#controls.zoomToCursor = true
    const key = new DirectionalLight('#ffffff', 2.4)
    key.position.set(-200, -150, 400)
    this.#fill.position.set(200, 100, -200)
    this.#scene.add(new AmbientLight('#ffffff', 1.15), key, this.#fill)
    new ResizeObserver(() => {
      const width = canvas.clientWidth, height = canvas.clientHeight
      if (!width || !height) return
      this.#renderer.setSize(width, height, false)
      this.#camera.aspect = width / height
      this.#camera.updateProjectionMatrix()
      this.#render()
    }).observe(canvas)
  }

  #material(color: string) {
    let material = this.#materials.get(color)
    if (!material) {
      material = new MeshStandardMaterial({ color, roughness: 0.72, flatShading: true })
      this.#materials.set(color, material)
    }
    return material
  }

  #add(geometry: BufferGeometry, instance: Instance) {
    const mesh = new Mesh(geometry, this.#material(instance.color))
    mesh.position.set(...instance.position)
    if (instance.rotation) {
      const [x, y, z] = instance.rotation.map(MathUtils.degToRad)
      mesh.rotation.set(x, y, z, 'ZYX')
    }
    this.#scene.add(mesh)
    this.#objects.push(mesh)
    if (instance.kind === 'socket') this.#sockets.push(mesh)
    return mesh
  }

  #engrave(mesh: Mesh, instance: Instance, shapes: EngravingShape[]) {
    for (const { shape, position, rotation } of instance.engravings ?? []) {
      const key = `${shape}:${instance.color}`
      const profile = shapes[shape]
      let material = this.#bumpMaterials.get(key)
      if (!material) {
        material = this.#material(instance.color).clone()
        // Darken the recess so the text stays visible outside direct light.
        material.map = material.bumpMap = bumpTexture(profile)
        material.bumpScale = 0.5
        // Keep the overlay on the surface without depth fighting.
        material.polygonOffset = true
        material.polygonOffsetFactor = -1
        material.polygonOffsetUnits = -1
        this.#bumpMaterials.set(key, material)
      }

      const stamp = new Mesh(this.#plane, material)
      stamp.position.set(...position)
      const [x, y, z] = rotation.map(MathUtils.degToRad)
      stamp.rotation.set(x, y, z, 'ZYX')
      stamp.scale.set(...profile.size, 1)
      mesh.add(stamp)
    }
  }

  show(preview: Preview) {
    for (const mesh of this.#objects) this.#scene.remove(mesh)
    for (const geometry of this.#geometries) geometry.dispose()
    for (const material of this.#bumpMaterials.values()) {
      material.bumpMap?.dispose()
      material.dispose()
    }
    this.#bumpMaterials.clear()
    this.#objects.length = 0
    this.#sockets.length = 0
    this.#geometries.clear()
    const geometries = new Map(preview.meshes.map(mesh => {
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', new BufferAttribute(mesh.vertices, 3))
      geometry.setIndex(new BufferAttribute(mesh.triangles, 1))
      this.#geometries.add(geometry)
      return [mesh.id, geometry]
    }))
    const bounds = new Box3()
    this.#fill.visible = Boolean(preview.engravingShapes?.length)
    for (const instance of preview.instances) {
      const mesh = this.#add(geometries.get(instance.meshId)!, instance)
      bounds.expandByObject(mesh)
      if (preview.engravingShapes) this.#engrave(mesh, instance, preview.engravingShapes)
    }
    const target = bounds.getCenter(new Vector3()), size = bounds.getSize(new Vector3())
    const canvas = this.#renderer.domElement
    const aspect = canvas.clientWidth / canvas.clientHeight || 1
    const fit = Math.min(1, aspect) * Math.tan(MathUtils.degToRad(this.#camera.fov / 2))
    const distance = 0.56 * size.length() / fit
    this.#camera.near = Math.min(2, distance / 100)
    this.#camera.far = Math.max(1200, distance * 8)
    this.#camera.position.copy(target).addScaledVector(new Vector3(0.4, -0.75, 0.8).normalize(), distance)
    this.#camera.updateProjectionMatrix()
    this.#controls.target.copy(target)
    this.#controls.update()
    this.#render()
  }

  sockets(visibility: 'show' | 'hide') {
    for (const mesh of this.#sockets) mesh.visible = visibility === 'show'
    this.#render()
  }
}
