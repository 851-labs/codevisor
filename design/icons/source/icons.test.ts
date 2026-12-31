import assert from "node:assert/strict"
import { test } from "node:test"

import { icons } from "../symbols/index.ts"
import { mastersOf, pointsOf } from "./exports/master.ts"
import { symbolSets } from "./exports/symbolset.ts"
import { fitted, pixelsAt } from "./fit.ts"
import { penOf } from "./pen.ts"
import { STROKES } from "./render.ts"

const STEMS = [STROKES.regular, STROKES.medium, STROKES.semibold]

const assertClose = (value: number, wanted: number): void =>
  assert.ok(Math.abs(value - wanted) < 0.005, `${value} is not ${wanted}`)

test("Medium is a straight mix of Regular and Semibold", () => {
  const share = (STROKES.medium - STROKES.regular) / (STROKES.semibold - STROKES.regular)
  for (const { name, layers } of mastersOf(icons, STEMS)) {
    for (const layer of layers) {
      const [regular, medium, semibold] = layer.weights.map(pointsOf)
      const off = medium!.map((p, i) => {
        const [from, to] = [regular![i]!, semibold![i]!]
        return Math.hypot(
          from.x + (to.x - from.x) * share - p.x,
          from.y + (to.y - from.y) * share - p.y
        )
      })
      assert.ok(Math.max(...off) < 0.03, name)
    }
  }
})

test("every icon stays inside its box at every weight", () => {
  for (const { name, layers } of mastersOf(icons, STEMS)) {
    const places = layers
      .flatMap((layer) => layer.weights.flatMap(pointsOf))
      .flatMap((p) => [p.x, p.y])
    assert.ok(Math.min(...places) >= 0 && Math.max(...places) <= 16, name)
  }
})

test("every symbol for the iPhone app has only real numbers, or Xcode leaves it out", () => {
  for (const { name, svg } of symbolSets(icons)) assert.doesNotMatch(svg, /NaN|Infinity/, name)
})

test("a plus has sharp bars on a normal screen, and stays even", () => {
  const plus = icons.find((icon) => icon.name === "plus")!
  for (const size of [11, 12, 13, 14]) {
    const [shape] = fitted(plus.outlined(penOf(STROKES.regular)), size, STROKES.regular).flatMap(
      (layer) => layer.shapes
    )
    const xs = shape!.corners.map((p) => p.x)
    const [left, right] = [Math.min(...xs), Math.max(...xs)]
    const bar = xs.filter((x) => x > left + 1 && x < right - 1)

    assertClose(Math.max(...bar) - Math.min(...bar), 1)
    assertClose(Math.min(...bar) % 1, 0)
    assertClose(Math.min(...bar) - left, right - Math.max(...bar))
    assert.ok(right <= pixelsAt(size))
  }
})
