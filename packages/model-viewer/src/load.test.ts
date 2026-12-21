import { LoadingManager, Mesh, MeshStandardMaterial, MeshPhongMaterial, Points } from "three"
import { expect, it, vi } from "vitest"

import { loadModel } from "./load.js"

function assets(files: Record<string, string>) {
  vi.stubGlobal("ProgressEvent", Event)
  return new LoadingManager().setURLModifier((url) => {
    const content = files[url]
    if (content === undefined) throw new Error("Missing file")
    return "data:application/octet-stream," + encodeURIComponent(content)
  })
}

const triangle = "mtllib blue.mtl\nv 0 0 0\nv 0 1 0\nv 1 0 0\nusemtl Sky\nf 1 2 3"

it("applies the material referenced by an OBJ next to the model", async () => {
  const manager = assets({
    "/asset/model.obj": triangle,
    "/asset/blue.mtl": "newmtl Sky\nKd 0 0 1"
  })
  const model = await loadModel("obj", manager)
  const mesh = model.children[0]
  if (!(mesh instanceof Mesh && mesh.material instanceof MeshPhongMaterial)) {
    throw new Error("Expected a mesh with the OBJ material")
  }
  expect(mesh.material.color.getHexString()).toBe("0000ff")
})

it("shows the geometry and reports a missing material for a standalone OBJ", async () => {
  const manager = assets({ "/asset/model.obj": triangle })
  const missing = vi.fn()
  manager.onError = missing
  const model = await loadModel("obj", manager)
  const mesh = model.children[0]
  if (!(mesh instanceof Mesh)) throw new Error("Expected a triangle mesh")
  expect(mesh.geometry.getAttribute("position").count).toBe(3)
  expect(missing).toHaveBeenCalled()
})

it("displays a PLY scan without faces as points", async () => {
  const scan = [
    "ply",
    "format ascii 1.0",
    "element vertex 2",
    "property float x",
    "property float y",
    "property float z",
    "end_header",
    "0 0 0",
    "1 1 1"
  ].join("\n")
  const model = await loadModel("ply", assets({ "/asset/model.ply": scan }))
  if (!(model instanceof Points)) throw new Error("Expected a point cloud")
  expect(model.geometry.getAttribute("position").count).toBe(2)
})

it("gives uncolored STL faces enough contrast against the light preview background", async () => {
  const part = [
    "solid part",
    "facet normal 0 0 1",
    "outer loop",
    "vertex 0 0 0",
    "vertex 1 0 0",
    "vertex 0 1 0",
    "endloop",
    "endfacet",
    "endsolid part"
  ].join("\n")
  const model = await loadModel("stl", assets({ "/asset/model.stl": part }))
  if (!(model instanceof Mesh && model.material instanceof MeshStandardMaterial)) {
    throw new Error("Expected a shaded mesh")
  }
  const { r, g, b } = model.material.color
  expect(Math.max(r, g, b)).toBeLessThan(0.6)
})
