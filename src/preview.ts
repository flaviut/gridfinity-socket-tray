import { AmbientLight, Box3, BufferAttribute, BufferGeometry, CanvasTexture, DirectionalLight, HalfFloatType, MathUtils, Matrix4, Mesh, MeshPhongMaterial, PerspectiveCamera, PlaneGeometry, Scene, Vector3, WebGLRenderer, WebGLRenderTarget } from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js'
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js'
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js'
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js'
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js'
import type { EngravingShape, Instance, Preview } from './model'

const eye = new Vector3(0.36, -0.76, 1.1).normalize()
const right = new Vector3(0, 0, 1).cross(eye).normalize()
const viewToWorld = new Matrix4().makeBasis(right, eye.clone().cross(right), eye)
const worldToView = viewToWorld.clone().transpose()

function bumpTexture({ path, size: [width, height] }: EngravingShape) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(width * 16)
  canvas.height = Math.ceil(height * 16)
  const context = canvas.getContext('2d')!
  // Keep a white height sample outside the letters while masking the plane.
  context.fillStyle = 'rgba(255, 255, 255, 0.004)'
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
  readonly #post?: EffectComposer
  readonly #controls: OrbitControls
  readonly #objects: Mesh[] = []
  readonly #geometries = new Set<BufferGeometry>()
  readonly #materials = new Map<string, MeshPhongMaterial>()
  readonly #bumpMaterials = new Map<string, MeshPhongMaterial>()
  readonly #plane = new PlaneGeometry()
  readonly #sockets: Mesh[] = []
  #queued = false
  readonly #render = () => {
    if (this.#queued) return

    this.#queued = true
    requestAnimationFrame(() => {
      this.#queued = false
      if (this.#post) this.#post.render()
      else this.#renderer.render(this.#scene, this.#camera)
    })
  }

  constructor(canvas: HTMLCanvasElement) {
    // Let the canvas background follow the theme without rerendering the scene.
    this.#renderer = new WebGLRenderer({ canvas, antialias: true, alpha: true })
    this.#renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    if (this.#renderer.extensions.has('EXT_color_buffer_float')) this.#post = this.#compose()

    const key = new DirectionalLight('#ffc68f', 2.2)
    key.position.set(-150, -230, 400)
    const fill = new DirectionalLight('#87b8ff', 1.8)
    fill.position.set(250, 110, -130)
    this.#scene.add(new AmbientLight('#fff', 0.95), key, fill)
    this.#camera.up.set(0, 0, 1)
    this.#controls = new OrbitControls(this.#camera, canvas)
    this.#controls.addEventListener('change', this.#render)
    this.#controls.zoomToCursor = true
    new ResizeObserver(() => {
      const width = canvas.clientWidth, height = canvas.clientHeight
      if (!width || !height) return
      this.#renderer.setSize(width, height, false)
      this.#camera.aspect = width / height
      this.#camera.updateProjectionMatrix()
      this.#post?.setSize(width, height)
      this.#render()
    }).observe(canvas)
  }

  #compose() {
    const target = new WebGLRenderTarget(1, 1, { type: HalfFloatType, samples: 4 })
    const post = new EffectComposer(this.#renderer, target)
    const ao = new GTAOPass(this.#scene, this.#camera, 1, 1)
    // Use model units so well rims and tray seams darken even when zoomed in.
    ao.updateGtaoMaterial({ radius: 11, thickness: 12, scale: 2.3, samples: 24 })
    ao.updatePdMaterial({ radius: 6, samples: 12, depthPhi: 4 })
    post.addPass(new RenderPass(this.#scene, this.#camera))
    post.addPass(ao)
    post.addPass(new OutputPass())
    return post
  }

  #material(color: string) {
    let material = this.#materials.get(color)
    if (!material) {
      material = new MeshPhongMaterial({ color, specular: '#000' })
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
        material.alphaTest = 0.05
        material.alphaToCoverage = true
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
      const smooth = toCreasedNormals(geometry, MathUtils.degToRad(35))
      this.#geometries.add(smooth)
      return [mesh.id, smooth]
    }))
    const viewBounds = new Box3(), part = new Box3()
    for (const instance of preview.instances) {
      const mesh = this.#add(geometries.get(instance.meshId)!, instance)
      viewBounds.union(part.setFromObject(mesh).applyMatrix4(worldToView))
      if (preview.engravingShapes) this.#engrave(mesh, instance, preview.engravingShapes)
    }
    this.#frame(viewBounds)
    this.#render()
  }

  #frame(bounds: Box3) {
    const target = bounds.getCenter(new Vector3()).applyMatrix4(viewToWorld)
    const { x, y, z } = bounds.getSize(new Vector3())
    const canvas = this.#renderer.domElement
    const aspect = canvas.clientWidth / canvas.clientHeight || 1
    const fit = Math.tan(MathUtils.degToRad(this.#camera.fov / 2)) * 0.9
    const distance = (z + Math.max(x / aspect, y) / fit) / 2
    this.#camera.aspect = aspect
    this.#camera.near = Math.min(2, distance / 100)
    this.#camera.far = Math.max(1200, distance * 8)
    this.#camera.position.copy(target).addScaledVector(eye, distance)
    this.#camera.updateProjectionMatrix()
    this.#controls.target.copy(target)
    this.#controls.update()
  }

  sockets(visibility: 'show' | 'hide') {
    const visible = visibility === 'show'
    if (!this.#sockets.length || this.#sockets[0].visible === visible) return

    for (const mesh of this.#sockets) mesh.visible = visible
    this.#render()
  }
}
