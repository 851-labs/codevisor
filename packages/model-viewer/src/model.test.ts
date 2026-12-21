import {
  Box3,
  BoxGeometry,
  BufferGeometry,
  Float32BufferAttribute,
  Group,
  Mesh,
  Points,
  Sphere
} from "three"
import { expect, it } from "vitest"

import { centered } from "./model.js"

it("frames tiny and large off-center meshes without changing the object's transform", () => {
  for (const size of [0.001, 10000]) {
    const model = new Mesh(new BoxGeometry(size, 2 * size, size))
    model.position.set(-10, 15, 5)
    const position = model.position.clone()

    const bounds = new Box3().setFromObject(centered(model)).getBoundingSphere(new Sphere())

    expect(bounds.center.length()).toBeCloseTo(0)
    expect(bounds.radius).toBeCloseTo(1)
    expect(model.position).toEqual(position)
  }
})

it("rejects scenes that cannot be framed", () => {
  expect(() => centered(new Group())).toThrow("Empty model")
  expect(() =>
    centered(
      new Points(
        new BufferGeometry().setAttribute("position", new Float32BufferAttribute([5, 0, 0], 3))
      )
    )
  ).toThrow("Empty model")
})
