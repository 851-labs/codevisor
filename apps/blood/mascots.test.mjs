import assert from "node:assert/strict"
import { test } from "node:test"

import { botArtwork, drawing, figureSize, portrait } from "./mascots.mjs"
import { launchPacket } from "./typography.mjs"

const library = {
  defaultBotMascotConfig: { color: "sunny" },
  botMascotColors: [{ id: "sky" }],
  botMascotHats: [{ id: "beret", swatches: ["purple"] }],
  botMascotEyewear: [{ id: "monocle", swatches: ["blue"] }]
}

test("custom portraits use only local catalog choices with the same fallbacks as the worktree", () => {
  const look = {
    color: "sky",
    hat: "beret",
    hatColor: "purple",
    eyewear: "monocle",
    eyewearColor: "blue"
  }
  const makeup = { blush: false, freckles: false, lashes: false }
  assert.deepEqual(drawing({ ...look, avatar: "other", makeup: { blush: true } }, library), {
    ...look,
    makeup
  })
  const invalid = {
    color: "unknown",
    hat: "missing",
    hatColor: "purple",
    eyewear: "monocle",
    eyewearColor: "purple"
  }
  assert.deepEqual(drawing(invalid, library), {
    color: "sunny",
    hat: "none",
    hatColor: "auto",
    eyewear: "monocle",
    eyewearColor: "auto",
    makeup
  })
  assert.equal(drawing(undefined, library), undefined)
  assert.equal(drawing({ color: ["sky"] }, library), undefined)
})

test("bot figure dimensions preserve Retina pixels for small lists and bound aggregate transport", () => {
  assert.equal(figureSize(2), 96)
  for (let count = 1; count <= 128; count++) {
    const side = figureSize(count)
    assert.ok(Number.isInteger(side) && side > 0 && side <= 96)
    assert.ok(count * side * side <= 110000)
  }
})

test("symbol-only bots need neither the mascot library nor a portrait request", async () => {
  const rows = [{ id: "a", symbol: "sparkles" }]
  assert.deepEqual(
    await botArtwork(rows, [{ id: "a" }, { id: "other", mascot: { color: "sky" } }]),
    {}
  )
  assert.deepEqual(rows, [{ id: "a", symbol: "sparkles" }])
  assert.equal(await portrait(undefined), undefined)
})

test("the empty roster adds only the fixed shared crew to the frame image allowance", async () => {
  const art = await botArtwork([], [])
  assert.equal(Buffer.from(art.crew, "base64").length, 608 * 304 * 4)
  const settings = { bots: { ...art, bots: [] }, navigation: { bot_access: true } }
  const metal = "a".repeat(130000)
  assert.equal(JSON.parse(launchPacket(settings, metal)).metal, metal)
  assert.throws(
    () => launchPacket({ bots: { crew: art.crew + "a".repeat(100000) } }, ""),
    /snapshot too large/
  )
})
