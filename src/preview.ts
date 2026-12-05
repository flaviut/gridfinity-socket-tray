import { AmbientLight, Box3, BufferAttribute, BufferGeometry, DirectionalLight, MathUtils, Mesh, MeshStandardMaterial, PerspectiveCamera, Scene, Vector3, WebGLRenderer } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import type { Instance, Preview } from './model'

export class Viewer {
  readonly #scene = new Scene()
  readonly #camera = new PerspectiveCamera(40, 1, 0.1, 10000)
  readonly #renderer: WebGLRenderer
  readonly #controls: OrbitControls
  readonly #objects: Mesh[] = []
  readonly #geometries = new Set<BufferGeometry>()
  readonly #materials = new Map<string, MeshStandardMaterial>()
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
    this.#scene.add(new AmbientLight('#ffffff', 1.15), key)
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

  show(preview: Preview) {
    for (const mesh of this.#objects) this.#scene.remove(mesh)
    for (const geometry of this.#geometries) geometry.dispose()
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
    for (const instance of preview.instances) bounds.expandByObject(this.#add(geometries.get(instance.meshId)!, instance))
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
