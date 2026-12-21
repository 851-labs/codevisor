import {
  type BufferGeometry,
  type Object3D,
  DoubleSide,
  FileLoader,
  type LoadingManager,
  Mesh,
  MeshPhongMaterial,
  MeshStandardMaterial,
  Points,
  PointsMaterial
} from "three"
import { MeshoptDecoder } from "three/addons/libs/meshopt_decoder.module.js"
import { ThreeMFLoader } from "three/addons/loaders/3MFLoader.js"
import { FBXLoader } from "three/addons/loaders/FBXLoader.js"
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js"
import { MTLLoader } from "three/addons/loaders/MTLLoader.js"
import { OBJLoader } from "three/addons/loaders/OBJLoader.js"
import { PLYLoader } from "three/addons/loaders/PLYLoader.js"
import { STLLoader } from "three/addons/loaders/STLLoader.js"
import { USDLoader } from "three/addons/loaders/USDLoader.js"

const uncoloredSurface = 0x75869b

export async function loadModel(format: string, manager: LoadingManager): Promise<Object3D> {
  const url = `/asset/model.${format}`
  switch (format) {
    case "glb":
    case "gltf": {
      const gltf = await new GLTFLoader(manager).setMeshoptDecoder(MeshoptDecoder).loadAsync(url)
      return gltf.scene
    }
    case "obj":
      return loadOBJ(url, manager)
    case "fbx":
      return new FBXLoader(manager).loadAsync(url)
    case "3mf":
      return zUp(await new ThreeMFLoader(manager).loadAsync(url))
    case "stl":
      return zUp(surface(await new STLLoader(manager).loadAsync(url)))
    case "ply":
      return loadPLY(url, manager)
    case "usd":
    case "usda":
    case "usdc":
    case "usdz":
      return new USDLoader(manager).loadAsync(url)
    default:
      throw new Error("Unsupported format")
  }
}

async function loadOBJ(url: string, manager: LoadingManager) {
  const source = await new FileLoader<string>(manager).loadAsync(url)
  const loader = new OBJLoader(manager)
  const library = /^mtllib[ \t]+(.+)$/m.exec(source)?.[1]?.trim()
  if (library) {
    try {
      const materials = await new MTLLoader(manager).loadAsync("/asset/" + library)
      loader.setMaterials(materials)
    } catch {
      manager.itemError(library)
    }
  }
  const model = loader.parse(source)
  if (!loader.materials) applyDefaultColor(model)
  return model
}

function applyDefaultColor(model: Object3D) {
  model.traverse((node) => {
    if (!(node instanceof Mesh || node instanceof Points)) return
    for (const material of [node.material].flat()) {
      if (!(material instanceof MeshPhongMaterial || material instanceof PointsMaterial)) continue
      if (!material.vertexColors) material.color.setHex(uncoloredSurface)
    }
  })
}

async function loadPLY(url: string, manager: LoadingManager) {
  const geometry = await new PLYLoader(manager).loadAsync(url)
  if (geometry.index) return surface(geometry)
  const material = new PointsMaterial({
    ...geometryColor(geometry),
    size: 2,
    sizeAttenuation: false
  })
  return new Points(geometry, material)
}

function geometryColor(geometry: BufferGeometry) {
  const vertexColors = geometry.hasAttribute("color")
  return { vertexColors, color: vertexColors ? 0xffffff : uncoloredSurface }
}

function surface(geometry: BufferGeometry) {
  if (!geometry.hasAttribute("normal")) geometry.computeVertexNormals()
  const material = new MeshStandardMaterial({
    ...geometryColor(geometry),
    side: DoubleSide,
    roughness: 0.68
  })
  return new Mesh(geometry, material)
}

function zUp(object: Object3D) {
  object.rotation.x = -Math.PI / 2
  return object
}
