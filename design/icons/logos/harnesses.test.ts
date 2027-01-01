import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { harnessCatalog, harnessTable, readHarnesses, readSymbol } from "./harnesses.ts"

const BLOOD = join(import.meta.dirname, "../../../packages/blood/harness_logos/generated")
const logos = await readHarnesses()

test("the Blood package has the logos of today", async () => {
  const [table, catalog] = await Promise.all(
    ["harness_logos.c", "catalog.blood"].map((name) => readFile(join(BLOOD, name), "utf8"))
  )
  assert.ok(table === harnessTable(logos) && catalog === harnessCatalog(logos), "run build.ts")
})

test("every logo lies on the grid that our own icons have", () => {
  for (const { id, commands } of logos) {
    const places = commands.flatMap(({ points }) => points.flatMap(({ x, y }) => [x, y]))
    assert.ok(Math.min(...places) > -1 && Math.max(...places) < 17, id)
  }
})

const symbol = (path: string): string => `<?xml version="1.0"?>
<svg>
  <path id="Capline-M" d="M18,100 l800,0"/><path id="Baseline-M" d="M18,170.46 l800,0"/>
  <path id="left-margin-Regular-M" d="M400,0 l0,10"/>
  <path id="right-margin-Regular-M" d="M500,0 l0,10"/>
  <g id="Ultralight-M"><path d="M0,0 Z"/></g>
  <g id="Regular-M"><path d="${path}"/></g>
</svg>`

test("the middle of the capitals and of the margins is the middle of the grid", () => {
  const commands = readSymbol(symbol("M450,135.23 L500,135.23 Z"))
  const places = commands.map(({ letter, points }) =>
    [letter, ...points.flatMap(({ x, y }) => [x.toFixed(2), y.toFixed(2)])].join(" ")
  )
  assert.deepEqual(places, ["M 8.00 8.00", "L 14.50 8.00", "Z"])
})

test("a path with a command that no logo has is refused, not drawn wrong", () => {
  assert.throws(() => readSymbol(symbol("M0,0 A1,1 0 0 1 2,2 Z")), /has A/)
})
