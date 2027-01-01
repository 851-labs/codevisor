import assert from "node:assert/strict"
import { test } from "node:test"

import { blocksOf, describeMove, movedBlocks } from "./places.mjs"
import { blank } from "./png.mjs"

const white = [255, 255, 255]

const withWords = (...places) => {
  const image = blank(200, 120, white)
  for (const [left, top] of places) {
    for (let y = 0; y < 9; y++) {
      for (let x = 0; x < 48; x += 4) {
        if ((x * 7 + y * 3) % 5 === 0) continue
        image.pixels.set([0, 0, 0], ((top + y) * image.width + left + x) * 4)
      }
    }
  }
  return image
}

const moves = (swift, client) =>
  movedBlocks(swift, client).map(({ across, down }) => ({ across, down }))

test("finds each line of words once", () => {
  assert.equal(blocksOf(withWords([20, 20], [20, 60], [120, 60])).length, 3)
})

test("says how far a line stands from its place", () => {
  assert.deepEqual(moves(withWords([20, 20], [20, 60]), withWords([20, 20], [22, 63])), [
    { across: 2, down: 3 }
  ])
})

test("says nothing about what stands right or isn't there", () => {
  assert.deepEqual(moves(withWords([20, 20]), withWords([20, 20])), [])
  assert.deepEqual(moves(withWords([20, 20]), blank(200, 120, white)), [])
})

test("describes a move in words", () => {
  const block = { left: 20, top: 30, right: 67, bottom: 38, across: -1, down: 2 }
  assert.equal(describeMove(block), "  20,30      48x9     2 lower, 1 left")
})
