import assert from "node:assert/strict"
import { test } from "node:test"

import { difference, displacement, physicalRegions, regions } from "../compare.mjs"

test("logical regions follow the original resolution and share rounded boundaries", () => {
  const selection = regions(["full", "269,270,742,215"])
  const retina = { width: 2560, height: 1640 }
  assert.deepEqual(physicalRegions(selection, "1280x820", retina), [
    undefined,
    [538, 540, 1484, 430]
  ])
  assert.deepEqual(physicalRegions(selection, undefined, retina), selection)
  assert.deepEqual(
    physicalRegions(
      [
        [0, 0, 1, 2],
        [1, 0, 1, 2]
      ],
      "2x2",
      { width: 3, height: 3 }
    ),
    [
      [0, 0, 2, 3],
      [2, 0, 1, 3]
    ]
  )
  assert.throws(() => physicalRegions(selection, "1280x720", retina))
  assert.throws(() => physicalRegions(selection, "0x0", retina))
  assert.throws(() => physicalRegions(selection, "640x410", retina))
})

test("one capture can compare multiple controls alongside the full window", () => {
  assert.deepEqual(regions(), [undefined])
  assert.deepEqual(regions(["1,0,7,5", "full", "2,3,4,5"]), [[1, 0, 7, 5], undefined, [2, 3, 4, 5]])
  for (const invalid of ["", "0,,1,1", "3,5,45", "3,5,4,5,2", "0,0,1.2,7"])
    assert.throws(() => regions(["full", invalid]))
})

function frame(pixels) {
  return { data: Buffer.from(pixels), width: 2, height: 1 }
}

const clear = frame([0, 0, 0, 0, 0, 0, 0, 0])

test("a difference in one color channel or in alpha breaks pixel parity", () => {
  const changed = frame([0, 1, 0, 0, 0, 0, 0, 1])
  assert.equal(difference(clear, clear).different, 0)
  const result = difference(clear, changed)
  assert.equal(result.different, 2)
  assert.equal(result.mean, 0.25)
  assert.equal(result.max, 1)
})

test("regions use the same pixel coordinates in both windows", () => {
  const changed = frame([255, 255, 255, 255, 0, 0, 0, 0])
  assert.equal(difference(clear, changed, [1, 0, 1, 1]).different, 0)
  assert.equal(difference(clear, changed, [0, 0, 1, 1]).mean, 255)
  assert.throws(() => difference(clear, changed, [1, 0, 2, 1]))
  assert.throws(() => difference(clear, changed, [0, 0, 0, 1]))
  assert.throws(() => difference(clear, { ...changed, width: 1, height: 2 }))
})

test("a shifted control gets a direction without hiding the actual mismatch", () => {
  const reference = frame([255, 255, 255, 255, 0, 0, 0, 0])
  const candidate = frame([0, 0, 0, 0, 255, 255, 255, 255])
  const first = [0, 0, 1, 1]
  assert.deepEqual(displacement(reference, candidate, first), { dx: 1, dy: 0, mean: 0 })
  assert.equal(difference(reference, candidate, first).different, 1)
  assert.deepEqual(displacement(candidate, reference, [1, 0, 1, 1]), { dx: -1, dy: 0, mean: 0 })
  assert.deepEqual(displacement(clear, clear, first), { dx: 0, dy: 0, mean: 0 })
  assert.throws(() => displacement(reference, candidate))
})
