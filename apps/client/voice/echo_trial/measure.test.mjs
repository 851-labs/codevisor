import assert from "node:assert/strict"
import test from "node:test"

import { compare } from "./measure.mjs"
import { RATE } from "./sound.mjs"

const SECONDS = 30

function voice(pitch, seed, from, seconds = SECONDS) {
  let state = seed
  let phase = 0
  return Float32Array.from({ length: seconds * RATE }, (_, i) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0
    const t = i / RATE
    const syllable = Math.max(Math.sin(t * 9 + 2 * Math.sin(t * 1.3 + seed)), 0)
    phase += (pitch * (1 + 0.2 * Math.sin(t * 2.1 + seed))) / RATE
    let tones = 0
    for (let h = 1; h < 20; h++) tones += Math.sin(2 * Math.PI * h * phase) / h
    return t < from ? 0 : 0.08 * syllable * (tones + 0.5 * (state / 2 ** 31 - 1))
  })
}

const later = (x, samples) =>
  Float32Array.from({ length: x.length + 2 * RATE }, (_, i) => x[i - samples] ?? 0)
const sum = (...parts) =>
  parts[0].x.map((_, i) => parts.reduce((all, { x, gain }) => all + gain(i) * x[i], 0))

const words = voice(190, 3, 10)
const bot = voice(110, 8, 0)
const silence = new Float32Array(words.length)
const even = (gain) => () => gain

function trial({ person, echo, drift = 0 }) {
  const played = later(bot, 0)
  const microphone = sum(
    { x: later(words, 800), gain: even(1) },
    { x: later(bot, 1600), gain: even(0.5) }
  )
  const at = (x, samples) =>
    Float32Array.from(later(x, samples), (_, i) => x[Math.round(i * (1 + drift)) - samples] ?? 0)
  const sent = sum(
    { x: at(words, 5000), gain: person },
    { x: at(bot, 5800), gain: even(0.5 * echo) }
  )
  return compare({
    words,
    alone: { sent: at(words, 9000), played: silence, microphone: later(words, 800) },
    run: { sent, played, microphone }
  })
}

test("a voice that comes through whole loses nothing, and the echo is as far down as it was made", () => {
  const r = trial({ person: even(1), echo: 0.01 })
  assert.ok(Math.abs(r.person) < 0.3, `person ${r.person}`)
  assert.ok(Math.abs(r.echoDown - 40) < 2, `echo ${r.echoDown}`)
  assert.equal(r.nearlyLost, 0)
  assert.ok(r.moments > 100)
})

test("a voice at half its strength loses 6 dB, also when the clocks differ", () => {
  const r = trial({ person: even(0.5), echo: 0.01, drift: 50e-6 })
  assert.ok(Math.abs(r.person + 6) < 0.6, `person ${r.person}`)
  assert.equal(r.nearlyLost, 0)
})

test("moments that are cut out are counted, and the echo that stays isn't taken for the voice", () => {
  const r = trial({ person: (i) => (Math.floor(i / 4000) % 4 === 0 ? 0 : 1), echo: 0.05 })
  const share = r.nearlyLost / r.moments
  assert.ok(share > 0.15 && share < 0.3, `share ${share}`)
})
