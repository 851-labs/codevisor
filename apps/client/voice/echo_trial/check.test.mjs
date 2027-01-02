import assert from "node:assert/strict"
import test from "node:test"

import { breaksIn, loopMs, TONE_HZ } from "./check.mjs"
import { RATE } from "./sound.mjs"
import { arrived, foreign, wordsOf } from "./words.mjs"

const tone = (seconds) =>
  Float32Array.from(
    { length: seconds * RATE },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * TONE_HZ * i) / RATE)
  )

test("a tone that lost three bits has breaks, and a whole one has none", () => {
  const whole = tone(6)
  assert.equal(breaksIn(whole), 0)
  const lossy = whole.slice()
  for (const second of [2, 3, 4]) lossy.fill(0, second * RATE + 7, second * RATE + 7 + RATE / 300)
  assert.ok(breaksIn(lossy) >= 3)
  assert.equal(breaksIn(new Float32Array(6 * RATE)), Number.POSITIVE_INFINITY)
})

test("a click that goes round says how long the way is", () => {
  const heard = new Float32Array(4 * RATE)
  for (let round = 0; round < 5; round++) heard[RATE + round * 800] = 0.9 * 0.5 ** round
  assert.equal(loopMs(heard), 50)
  assert.equal(loopMs(heard.slice(0, RATE + 400)), Number.POSITIVE_INFINITY)
})

test("words that are missing and words of the other voice are counted apart", () => {
  const said = wordsOf("He eats his regular meals, and all large ones.")
  const bot = wordsOf("What sweetness! What purity in his manner!")
  const heard = wordsOf("(music) He eats regular meals what purity and all large ones")
  assert.equal(said.length, 9)
  assert.equal(arrived(said, heard), 8)
  assert.equal(foreign(bot, heard), 1)
  assert.equal(foreign(bot, said), 0)
})
