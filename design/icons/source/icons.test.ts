import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { icons } from "../symbols/index.ts"
import { FROM_SF_SYMBOLS, OTHER_MEANINGS } from "../symbols/sf-symbols.ts"
import { inkMiddle } from "./center.ts"
import { bloodCatalog, bloodTable } from "./exports/blood.ts"
import { beginningsOf, lettersOf, mastersOf, pointsOf } from "./exports/master.ts"
import { symbolSets } from "./exports/symbolset.ts"
import { pixelsAt } from "./fit.ts"
import { penOf } from "./pen.ts"
import { STROKES, drawnForPixels } from "./render.ts"

const STEMS = [STROKES.regular, STROKES.medium, STROKES.semibold]
const masters = mastersOf(icons, STEMS)
const beginnings = beginningsOf(icons, STEMS)

const assertClose = (value: number, wanted: number): void =>
  assert.ok(Math.abs(value - wanted) < 0.005, `${value} is not ${wanted}`)

const CLOSE = 0.045
const CLOSE_BESIDE_A_CUT = 0.1

test("Medium is a straight mix of Regular and Semibold", () => {
  const states = new Set(icons.filter((icon) => icon.turnsFrom).map((icon) => icon.name))
  const share = (STROKES.medium - STROKES.regular) / (STROKES.semibold - STROKES.regular)
  for (const { name, layers } of masters) {
    for (const layer of layers) {
      const [regular, medium, semibold] = layer.weights.map(pointsOf)
      const off = medium!.map((p, i) => {
        const [from, to] = [regular![i]!, semibold![i]!]
        return Math.hypot(
          from.x + (to.x - from.x) * share - p.x,
          from.y + (to.y - from.y) * share - p.y
        )
      })
      const allowed = states.has(name.replace(/\.fill$/, "")) ? CLOSE_BESIDE_A_CUT : CLOSE
      assert.ok(Math.max(...off) < allowed, name)
    }
  }
})

test("every icon stays inside its box at every weight", () => {
  for (const { name, layers } of [...masters, ...beginnings]) {
    const places = layers
      .flatMap((layer) => layer.weights.flatMap(pointsOf))
      .flatMap((p) => [p.x, p.y])
    assert.ok(Math.min(...places) >= 0 && Math.max(...places) <= 16, name)
  }
})

test("every state begins with the same commands as it ends with, so a client can mix them", () => {
  const states = new Map(masters.map((master) => [master.name, master]))
  for (const { name, layers } of beginnings) {
    const state = states.get(name.replace(/\.from$/, ""))!
    const commands = (all: typeof layers) => all.map((layer) => lettersOf(layer.weights[0]!))
    assert.deepEqual(commands(layers), commands(state.layers), name)
  }
})

test("a client that switches by the table finds each icon under a name of its own", () => {
  const names = masters.map((master) => master.name)
  assert.equal(new Set(names).size, names.length)

  const others = Object.values(OTHER_MEANINGS).flat()
  for (const name of [...Object.values(FROM_SF_SYMBOLS), ...others.map((other) => other.icon)])
    assert.ok(names.includes(name), name)
})

test("every symbol for the iPhone app has only real numbers, or Xcode leaves it out", () => {
  for (const { name, svg } of symbolSets(icons)) assert.doesNotMatch(svg, /NaN|Infinity/, name)
})

test("a plus has sharp bars on a normal screen, and stays even", () => {
  const plus = icons.find((icon) => icon.name === "add")!
  for (const size of [11, 12, 13, 14]) {
    const [layer] = drawnForPixels(plus, "outlined", "regular", size)
    const xs = pointsOf(layer!.commands).map((p) => p.x)
    const [left, right] = [Math.min(...xs), Math.max(...xs)]
    const bar = xs.filter((x) => x > left + 1 && x < right - 1)

    assertClose(Math.max(...bar) - Math.min(...bar), 1)
    assertClose(Math.min(...bar) % 1, 0)
    assertClose(Math.min(...bar) - left, right - Math.max(...bar))
    assert.ok(right <= pixelsAt(size))
  }
})

const inBlood = (path: string): Promise<string> =>
  readFile(join(import.meta.dirname, "../../../packages/blood", path), "utf8")

test("the Blood package has the drawings of today", async () => {
  const [table, catalog] = await Promise.all([
    inBlood("codevisor_icons/generated/codevisor_icons.c"),
    inBlood("codevisor_icons/generated/catalog.blood")
  ])
  assert.ok(table === bloodTable(icons) && catalog === bloodCatalog(icons), "run build.ts")
})

test("the controls of the Blood clients only name icons that are drawn", async () => {
  const drawn = new Set(masters.map((master) => master.name))
  const kit = await inBlood("kit/symbols/symbol.blood")
  const windows = await inBlood("ui/windows/own_icons.inc")
  const named = [
    ...kit.matchAll(/"codevisor\.([\w.-]+)"/g),
    ...windows.matchAll(/\{ "([\w.-]+)", /g)
  ]
  assert.ok(named.length > 100)
  for (const [, name] of named) assert.ok(drawn.has(name!), name!)
})

const ALONE_IN_A_BUTTON =
  "add remove close done more send delete search settings new-chat back forward fold unfold " +
  "previous next move-up move-down undo redo reload sidebar inspector attach stop pause"

test("an icon that is alone in a button has its ink in the exact middle", () => {
  for (const name of ALONE_IN_A_BUTTON.split(" ")) {
    const icon = icons.find((one) => one.name === name)!
    for (const stem of STEMS) {
      const { x, y } = inkMiddle(icon.outlined(penOf(stem)))
      assert.ok(Math.hypot(x - 8, y - 8) < 0.02, `${name}: ${x}, ${y} at ${stem}`)
    }
  }
})
