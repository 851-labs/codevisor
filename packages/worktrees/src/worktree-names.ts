import { randomUUID } from "node:crypto"

import dishes from "./worktree-names-dishes.json" with { type: "json" }
import ingredients from "./worktree-names-ingredients.json" with { type: "json" }

export const productionFoodWorktreeNames: ReadonlyArray<string> = [...ingredients, ...dishes]

const randomNameAttempts = 20
const randomIdAttempts = 20

const randomNameIndex = (random: () => number): number =>
  Math.min(
    productionFoodWorktreeNames.length - 1,
    Math.floor(random() * productionFoodWorktreeNames.length)
  )

const randomNameAt = (random: () => number): string =>
  productionFoodWorktreeNames[randomNameIndex(random)]!

const defaultRandomId = (): string => randomUUID().replaceAll("-", "").slice(0, 8)

export const availableProductionWorktreeName = (
  existing: ReadonlySet<string>,
  random: () => number = Math.random,
  randomId: () => string = defaultRandomId
): string => {
  for (let attempt = 0; attempt < randomNameAttempts; attempt += 1) {
    const candidate = randomNameAt(random)
    if (!existing.has(candidate)) {
      return candidate
    }
  }

  const startIndex = randomNameIndex(random)
  for (let offset = 0; offset < productionFoodWorktreeNames.length; offset += 1) {
    const index = (startIndex + offset) % productionFoodWorktreeNames.length
    const candidate = productionFoodWorktreeNames[index]!
    if (!existing.has(candidate)) {
      return candidate
    }
  }

  const base = randomNameAt(random)
  for (let attempt = 0; attempt < randomIdAttempts; attempt += 1) {
    const candidate = `${base}-${randomId()}`
    if (!existing.has(candidate)) {
      return candidate
    }
  }
  throw new Error("Unable to allocate a unique production worktree name")
}

export const availableWorktreeName = (base: string, existing: ReadonlySet<string>): string => {
  if (!existing.has(base)) {
    return base
  }
  for (let number = 2; number <= existing.size + 2; number += 1) {
    const suffix = `-${number}`
    const stem = base.slice(0, 64 - suffix.length).replace(/-+$/g, "")
    const candidate = `${stem}${suffix}`
    if (!existing.has(candidate)) {
      return candidate
    }
  }
  /* v8 ignore next */
  throw new Error("Unable to allocate a unique worktree name")
}
