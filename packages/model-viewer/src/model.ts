import { Box3, Group, type Object3D, Sphere } from "three"

export function centered(model: Object3D) {
  const sphere = new Box3().setFromObject(model, true).getBoundingSphere(new Sphere())
  if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) throw new Error("Empty model")
  const pivot = new Group()
  pivot.scale.setScalar(1 / sphere.radius)
  pivot.position.copy(sphere.center).multiplyScalar(-1 / sphere.radius)
  pivot.add(model)
  return pivot
}
