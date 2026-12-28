import assert from "node:assert/strict"
import { test } from "node:test"

import { botMascotColors, botMascotHats } from "../../packages/bot-mascot/dist/index.js"
import { botLooks } from "./bot-looks.mjs"

const none = { id: "none", title: "None" }
const plain = {
  color: "sunny",
  hat: "none",
  hatColor: "auto",
  eyewear: "none",
  eyewearColor: "auto"
}

function options() {
  const red = { id: "red", title: "Red", hex: "#000000" }
  const blue = { id: "blue", title: "Blue", hex: "#ffffff" }
  return {
    nextBotMascot: { color: "sunny", hat: "none", eyewear: "none" },
    colors: [
      { id: "dream", title: "Dream", gradient: ["#000000"] },
      { id: "fake", title: "Other", svg: "<invalid/>" },
      { id: "mint", enabled: false },
      { id: "sunny", title: "Sunny", gradient: ["url(untrusted)"] }
    ],
    hats: [
      { id: "party", hasAuto: true, swatches: [red] },
      none,
      { id: "beret", hasAuto: true, swatches: [blue] },
      { id: "crown", hasAuto: true, swatches: [blue] },
      { id: "duck", disabled: true },
      { id: "invented", image: "untrusted" },
      {
        id: "beanie",
        hasAuto: true,
        swatches: [blue, { id: "navy" }, { id: "pink", enabled: false }, red]
      }
    ],
    eyewear: [none, { id: "goggles", hasAuto: true, swatches: [blue] }]
  }
}

test("a new look uses the next server color and saves only the five mascot fields", () => {
  const catalog = options()
  catalog.nextBotMascot.color = "dream"
  const looks = botLooks(catalog)
  assert.deepEqual(looks.initial, { ...plain, color: "dream" })
  const look = { ...plain, hat: "beanie", hatColor: "red", eyewear: "goggles" }
  assert.deepEqual(looks.validate({ ...look, svg: "<invalid/>", makeup: {} }), look)
})

test("only enabled IDs shared by the server and the local item are selectable", async () => {
  const looks = botLooks(options())
  for (const patch of [
    { color: "mint" },
    { color: "fake" },
    { color: "sky" },
    { hat: "invented" },
    { hat: "duck" },
    { hat: "constructor" },
    { hat: ["beanie"] },
    { hatColor: "red" },
    { hat: "crown", hatColor: "blue" },
    { hat: "beanie", hatColor: "navy" },
    { hat: "beanie", hatColor: "pink" },
    { eyewear: "goggles", eyewearColor: "red" },
    { eyewearColor: undefined }
  ]) {
    const validate = () => looks.validate({ ...plain, ...patch })
    assert.throws(validate, /Invalid mascot/, JSON.stringify(patch))
  }
  await assert.rejects(looks.render({ ...plain, color: "fake" }, "portrait"), /Invalid mascot/)
  await assert.rejects(looks.render(plain, "outfit"), /Invalid mascot part/)
})

test("unavailable defaults and ambiguous choices fail before rendering", () => {
  const catalog = options()
  assert.throws(() => botLooks({ ...catalog, colors: [] }), /Invalid mascot color/)
  assert.throws(() => botLooks({ ...catalog, hats: [] }), /Invalid mascot accessory/)
  assert.throws(() => botLooks({ ...catalog, eyewear: [none, none] }), /Duplicate mascot option/)
})

test("portrait mode returns only the circular head on an opaque backdrop", async () => {
  const { portrait, ...rest } = await botLooks(options()).render(plain, "portrait")
  assert.deepEqual(rest, { look: plain, figure: "", items: [], swatches: [] })
  const head = pixels(portrait, 144)
  assert.equal(head(0, 0)[3], 0)
  assert.equal(head(72, 4)[3], 255)
  assert.equal(head(72, 72)[3], 255)
})

test("body swatches use local gradients in server order, including middle stops", async () => {
  const page = await botLooks(options()).render(plain, "color")
  assert.equal(page.portrait, "")
  assert.deepEqual(page.swatches, [])
  assert.deepEqual(page.items.map(label), [
    ["dream", "Dream"],
    ["sunny", "Sunny"]
  ])
  const figure = pixels(page.figure, 256)
  assert.equal(figure(0, 0)[3], 0)
  assert.equal(figure(128, 128)[3], 255)

  const dream = pixels(page.items[0].image, 48)
  assert.equal(dream(0, 0)[3], 0)
  assert.ok(dream(24, 24)[1] < dream(24, 4)[1])
  assert.ok(dream(24, 24)[1] < dream(24, 44)[1])
  const sunny = pixels(page.items[1].image, 48)
  assert.ok(sunny(24, 4)[2] > sunny(24, 44)[2])
})

test("headwear tiles carry compatible paint and offer only the selected item's tints", async () => {
  const look = { ...plain, hat: "beanie", hatColor: "red" }
  const page = await botLooks(options()).render(look, "hat")
  assert.deepEqual(page.look, look)
  const ids = page.items.map(({ id }) => id)
  assert.deepEqual(ids, ["party", "none", "beret", "crown", "beanie"])
  assert.deepEqual(page.swatches.map(label), [
    ["auto", "Auto"],
    ["blue", "Blue"],
    ["red", "Red"]
  ])
  const accent = botMascotColors.find(({ id }) => id === look.color).accent
  assert.equal(page.swatches[0].rgb, Number.parseInt(accent.slice(1), 16))
  assert.equal(page.swatches[2].rgb, 0xe5484d)
  assert.ok(page.swatches.every((item) => item.image === ""))

  const [party, bare, beret, , beanie] = page.items.map(({ image }) => pixels(image, 88))
  assert.equal(page.items[0].tint, "red")
  assert.equal(page.items[2].tint, "auto")
  assert.ok(hasRed(party))
  assert.ok(hasRed(beanie))
  assert.ok(!hasRed(beret))
  assert.ok(!hasRed(bare))
})

test("a wizard hat accepts the auto placeholder without offering an Auto button", async () => {
  const wizard = { id: "wizard", hasAuto: true, swatches: [{ id: "purple" }] }
  const looks = botLooks({ ...options(), hats: [none, wizard] })
  const page = await looks.render({ ...plain, hat: "wizard" }, "hat")
  assert.equal(page.look.hatColor, "auto")
  assert.deepEqual(page.swatches.map(label), [["purple", "Purple"]])
})

test("eyewear uses its own palette and leaves fixed items without a tint row", async () => {
  const looks = botLooks(options())
  const look = { ...plain, hat: "crown", eyewear: "goggles", eyewearColor: "blue" }
  const page = await looks.render(look, "eyewear")
  assert.deepEqual(page.items.map(label), [
    ["none", "None"],
    ["goggles", "Ski goggles"]
  ])
  assert.deepEqual(page.swatches.map(label), [
    ["auto", "Auto"],
    ["blue", "Blue"]
  ])
  for (const item of page.items) pixels(item.image, 88)
  assert.notEqual(page.items[0].image, page.items[1].image)
  const hat = await looks.render(look, "hat")
  assert.deepEqual(hat.swatches, [])
})

test("the full headwear page leaves room for route data with all fabric colors", async () => {
  const hats = botMascotHats.map(({ id, hasAuto, swatches }) => ({
    id,
    hasAuto,
    swatches: swatches.map((color) => ({ id: color }))
  }))
  const looks = botLooks({ ...options(), hats: [none, ...hats] })
  const page = await looks.render({ ...plain, hat: "beanie" }, "hat")
  assert.equal(page.items.length, hats.length + 1)
  assert.ok(page.swatches.some(({ id }) => id === "charcoal"))
  for (const item of page.items) pixels(item.image, 72)
  assert.ok(Buffer.byteLength(JSON.stringify(page)) + 40 * 1024 < 1024 * 1024)
})

function label({ id, title }) {
  return [id, title]
}

function pixels(image, side) {
  const data = Buffer.from(image, "base64")
  assert.equal(data.length, side * side * 4)
  return (x, y) => {
    const start = (y * side + x) * 4
    return [...data.subarray(start, start + 4)]
  }
}

function hasRed(pixel) {
  for (let y = 0; y < 44; y++) {
    for (let x = 0; x < 88; x++) {
      const [r, g, b, a] = pixel(x, y)
      if (a === 255 && r > 170 && g < 120 && b < 120) return true
    }
  }
  return false
}
