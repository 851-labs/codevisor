import assert from "node:assert/strict"
import { Buffer } from "node:buffer"
import { spawnSync } from "node:child_process"
import { hash } from "node:crypto"
import { link, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { comparePngs, validateFixture } from "./compare.mjs"

const sharp = createRequire(new URL("../../server/package.json", import.meta.url))("sharp")
const script = join(import.meta.dirname, "compare.mjs")
const slot = { name: "compose", x: 12, y: 17, width: 10, height: 10 }
const variant = {
  1: "309632ff99bcc3bfcacf0075ebc8966e7cd0e276c07e52a75899eb13065bae72",
  2: "b1a7f9624ff35de4232d5ba00ff49415bc60d0aaf0077d4b7582109de4c4c806"
}
const exact = { mae: 0, changed: 0, changedPercent: 0, max: 0, p99: 0 }
const frameLimits = { mae: 33 / 300, changed: 3, changedPercent: 3, max: 25, p99: 4 }
const controlLimits = { mae: 32 / 12, changed: 2, changedPercent: 50, max: 25, p99: 25 }

test("the CLI fails on unequal corners and reports those pixels alongside the rest of the window", async (t) => {
  const { path, run } = await cliFixture(t)
  const window = canvas()
  window.data[3] = 0
  const swift = await png(window)
  await writeFile(path("swift.png"), swift)
  await writeFile(path("fixture.json"), JSON.stringify(reviewed(swift)))
  window.data[3] = 255
  window.data[44] = 250
  await writeFile(path("blood.png"), await png(window))
  const result = run({ diff: "diff.png" })
  assert.equal(result.status, 1)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, false)
  assert.equal(report.alphaMismatches, 1)
  assert.equal(report.raw.changed, 2)
  assert.equal(report.regions[0].raw.changed, 1)
  assert.equal(
    report.issues.some((issue) => issue.includes("Alpha must match")),
    true
  )
  const diff = await sharp(path("diff.png")).raw().toBuffer()
  assert.equal(diff[0], 255)
  assert.equal(diff[33], 5)
})

test("the CLI rejects aliases of either capture even through symbolic and hard links", async (t) => {
  const { path, run } = await cliFixture(t)
  await symlink("swift.png", path("alias.png"))
  await link(path("swift.png"), path("hard.png"))
  for (const blood of ["swift.png", "./swift.png", "alias.png", "hard.png"]) {
    const result = run({ blood })
    assert.equal(result.status, 1, blood)
    assert.equal(result.stdout, "")
    assert.match(result.stderr, /different files/)
  }
})

test("a symlinked CLI accepts independent identical captures and never overwrites a diff", async (t) => {
  const { path, run, swift } = await cliFixture(t)
  await symlink(script, path("compare.mjs"))
  const options = { entry: "compare.mjs", diff: "diff.png" }
  const success = run(options)
  assert.equal(success.status, 0, success.stderr)
  assert.equal(JSON.parse(success.stdout).ok, true)
  const output = await readFile(path("diff.png"))
  assert.deepEqual(await sharp(output).raw().toBuffer(), Buffer.alloc(300))

  const collision = run({ diff: "swift.png" })
  assert.equal(collision.status, 1)
  assert.equal(collision.stdout, "")
  assert.match(collision.stderr, /EEXIST/)
  assert.deepEqual(await readFile(path("swift.png")), swift)
})

test("unshifted RGB evidence includes the last pixel and uses the nearest rank of pixel peaks", async () => {
  const { swift, blood, fixture } = await sample()
  const { report, diff } = await comparePngs(swift, blood, fixture)
  assert.equal(report.ok, true, report.issues.join("\n"))
  assert.deepEqual(report.raw, { pixels: 100, ...frameLimits })
  assert.deepEqual(report.nonIcon, report.raw)
  assert.equal(report.excludedPixels, 0)
  assert.deepEqual(report.regions[0].raw, { pixels: 4, ...controlLimits })
  assert.deepEqual(report.regions[0].nonIcon, report.regions[0].raw)
  assert.equal(report.candidateSha256, hash("sha256", blood))

  const expected = Buffer.alloc(300)
  expected.set([3, 4, 0, 0, 0, 25], 33)
  expected[299] = 1
  assert.deepEqual(diff, { width: 10, height: 10, channels: 3, data: expected })
})

test("each budget can fail independently without rounding small excesses away", async () => {
  const { swift, blood, fixture } = await sample()
  const cases = [
    ["frame", "raw", "mae", 0.10999999],
    ["frame", "nonIcon", "p99", 3],
    ["control", "raw", "changed", 1],
    ["control", "raw", "max", 24],
    ["control", "nonIcon", "changedPercent", 49.999999]
  ]
  for (const [label, scope, key, limit] of cases) {
    const copy = structuredClone(fixture)
    const area = label === "frame" ? copy : copy.regions[0]
    area.budgets[scope][key] = limit
    const { report } = await comparePngs(swift, blood, copy)
    assert.equal(report.ok, false)
    assert.equal(report.issues.length, 1)
    assert.ok(report.issues[0].startsWith(`${label}.${scope} ${key} `), report.issues[0])
  }
})

test("moving a control one pixel leaves both edges in the diff and fails its own region", async () => {
  const original = canvas()
  const moved = canvas()
  paint(original, 1, 1, 2, 1, 0)
  paint(moved, 2, 1, 2, 1, 0)
  const swift = await png(original)
  const fixture = reviewed(swift)
  fixture.budgets = permissive(100)
  const { report, diff } = await comparePngs(swift, await png(moved), fixture)

  assert.equal(report.ok, false)
  assert.equal(report.raw.changed, 2)
  assert.equal(report.regions[0].raw.changed, 1)
  assert.equal(report.regions[0].nonIcon.changed, 1)
  assert.deepEqual([...diff.data.subarray(33, 42)], [255, 255, 255, 0, 0, 0, 255, 255, 255])
})

for (const scale of [1, 2]) {
  const pixelsPerPoint = scale ** 2

  test(`reviewed 6pt shapes exclude only ink inside Swift bounds at ${scale}x`, async () => {
    const { swift, fixture } = await iconFixture(scale)
    fixture.slots = [{ ...slot, artworkSha256: variant[scale] }]
    const blood = await png(replacementGlyph(scale))
    const { report, diff } = await comparePngs(swift, blood, fixture)
    assert.equal(report.ok, true, report.issues.join("\n"))
    const icon = report.icons[0]
    assert.equal(icon.ok, true)
    for (const shape of [icon.reference, icon.candidate]) {
      assert.deepEqual([shape.width, shape.height], [6, 6])
      assert.equal(shape.inkArea, 28)
      assert.deepEqual(shape.center, { x: 17, y: 22 })
    }
    assert.deepEqual(icon.excludedBounds, {
      x: 14 * scale,
      y: 19 * scale,
      width: 6 * scale,
      height: 6 * scale
    })
    assert.equal(report.excludedPixels, 32 * pixelsPerPoint)
    assert.equal(report.raw.changed, 8 * pixelsPerPoint)
    assert.equal(report.raw.mae, 0.204)
    assert.equal(report.raw.p99, 0)
    assert.deepEqual(report.nonIcon, { pixels: 9968 * pixelsPerPoint, ...exact })
    assert.deepEqual(report.regions[0].nonIcon, { pixels: 68 * pixelsPerPoint, ...exact })
    assert.deepEqual(icon.raw, report.regions[0].raw)
    assert.equal(report.regions[0].raw.changedPercent, 8)
    assert.equal(report.regions[0].raw.p99, 255)
    assert.equal(diff.data.filter((value) => value === 255).length, 24 * pixelsPerPoint)

    fixture.budgets.raw.changed--
    const failed = await comparePngs(swift, blood, fixture)
    assert.equal(failed.report.ok, false)
    assert.match(failed.report.issues[0], /frame\.raw changed/)
  })

  test(`filling a smaller glyph cannot hide even a single pixel of shrinkage at ${scale}x`, async () => {
    const { swift, fixture } = await iconFixture(scale, smallGlyph(scale))
    const side = 3 * scale
    for (const shrink of new Set([scale, 1])) {
      for (const axis of ["width", "height"]) {
        const image = canvas(100 * scale, 100 * scale)
        const width = axis === "width" ? side - shrink : side
        const height = axis === "height" ? side - shrink : side
        paint(image, 15 * scale, 20 * scale, width, height, 0)
        const { report } = await comparePngs(swift, await png(image), fixture)
        const icon = report.icons[0]
        assert.equal(report.ok, false)
        assert.equal(icon.ok, false)
        assert.equal(icon.reference[axis] - icon.candidate[axis], shrink / scale)
        assert.equal(icon.issues.length, 1)
        assert.ok(icon.issues[0].includes(axis), icon.issues[0])
        assert.equal(report.excludedPixels, 0)
        assert.deepEqual(report.raw, report.nonIcon)
      }
    }
  })

  test(`equal contrast still requires similar icon tint at ${scale}x`, async () => {
    const { swift, fixture } = await iconFixture(scale, smallGlyph(scale))
    for (const [red, ok] of [
      [4, true],
      [64, false]
    ]) {
      const { report } = await comparePngs(swift, await png(smallGlyph(scale, red)), fixture)
      const icon = report.icons[0]
      assert.equal(icon.reference.contrast, icon.candidate.contrast)
      assert.equal(icon.ok, ok)
      assert.equal(report.ok, ok)
      assert.equal(report.raw.changed, 7 * pixelsPerPoint)
      assert.equal(report.excludedPixels, ok ? 7 * pixelsPerPoint : 0)
      if (!ok) assert.match(icon.issues.join("\n"), /tint/)
    }
  })
}

test("slot padding and the clear border count against the actual remaining pixel denominator", async () => {
  const { swift, fixture } = await iconFixture()
  fixture.slots = [{ ...slot, artworkSha256: variant[2] }]
  const image = replacementGlyph(2)
  paint(image, 24, 34, 1, 1, 253)
  paint(image, 26, 36, 1, 1, 251)
  fixture.budgets.raw = unrestricted(40000)
  fixture.regions[0].budgets.raw = unrestricted(400)
  const { report } = await comparePngs(swift, await png(image), fixture)

  assert.equal(report.ok, false)
  assert.equal(report.icons[0].ok, true)
  assert.equal(report.raw.changed, 34)
  assert.equal(report.nonIcon.mae, 6 / 39872)
  assert.deepEqual(report.regions[0].nonIcon, {
    pixels: 272,
    mae: 6 / 272,
    changed: 2,
    changedPercent: 200 / 272,
    max: 4,
    p99: 0
  })
})

test("a tolerated half-point offset cannot move the Swift exclusion to cover new ink", async () => {
  const { swift, fixture } = await iconFixture()
  fixture.budgets.raw = unrestricted(40000)
  fixture.regions[0].budgets.raw = unrestricted(400)
  const blood = await png(referenceGlyph(2, 1))
  const { report } = await comparePngs(swift, blood, fixture)

  assert.equal(report.icons[0].ok, true)
  assert.equal(report.ok, false)
  assert.equal(report.nonIcon.changed, 40)
  assert.equal(report.regions[0].nonIcon.changed, 40)
  assert.equal(report.regions[0].nonIcon.max, 255)
})

test("missing and shifted icons fail without any exclusion even under permissive pixel budgets", async () => {
  const { swift, fixture } = await iconFixture()
  fixture.budgets = permissive(40000)
  fixture.regions[0].budgets = permissive(400)
  for (const [image, reason] of [
    [canvas(200, 200), /missing/],
    [referenceGlyph(2, 2), /center/]
  ]) {
    const { report } = await comparePngs(swift, await png(image), fixture)
    assert.equal(report.ok, false)
    assert.equal(report.issues.length, 1)
    assert.match(report.icons[0].issues.join("\n"), reason)
    assert.equal(report.excludedPixels, 0)
    assert.ok(report.raw.changed > 0)
    assert.deepEqual(report.raw, report.nonIcon)
    assert.deepEqual(report.regions[0].raw, report.regions[0].nonIcon)
  }
})

test("a uniform candidate cannot pass even when a sparse reference fits within the budgets", async () => {
  const swift = await png(canvas())
  const fixture = reviewed(swift)
  fixture.budgets = permissive(100)
  const blank = canvas()
  blank.data.fill(255)
  const { report } = await comparePngs(swift, await png(blank), fixture)
  assert.equal(report.ok, false)
  assert.equal(report.raw.changed, 2)
  assert.deepEqual(report.issues, ["Blood capture is blank."])
})

test("the digest pins the input bytes and neither capture can change size or hide alpha", async () => {
  const { swift, blood, fixture } = await sample()
  await assert.rejects(comparePngs(blood, swift, fixture), /SHA256/)
  const wrongSize = await png(canvas(5, 20))
  await assert.rejects(comparePngs(swift, wrongSize, fixture), /Blood dimensions/)
  await assert.rejects(comparePngs(wrongSize, blood, reviewed(wrongSize)), /Swift dimensions/)

  const image = canvas()
  image.data[image.data.length - 1] = 254
  const translucent = await png(image)
  await assert.rejects(comparePngs(swift, translucent, fixture), /opaque/)
  await assert.rejects(comparePngs(translucent, blood, reviewed(translucent)), /opaque/)
  const webp = await sharp(swift).webp({ lossless: true }).toBuffer()
  await assert.rejects(comparePngs(swift, webp, fixture), /PNG/)
})

test("matching rounded corners preserve RGB evidence even at zero alpha", async () => {
  const image = canvas()
  paint(image, 4, 4, 1, 1, 0)
  for (const pixel of [0, 9, 90, 99]) image.data[4 * pixel + 3] = 0
  for (const pixel of [1, 8, 10, 11, 19, 80, 89, 91, 98]) image.data[4 * pixel + 3] = 128
  const swift = await png(image)
  const fixture = reviewed(swift)
  const match = await comparePngs(swift, await png(image), fixture)
  assert.equal(match.report.ok, true, match.report.issues.join("\n"))

  image.data[0] = 7
  image.data[44] = 250
  const { report, diff } = await comparePngs(swift, await png(image), fixture)
  assert.equal(report.ok, false)
  assert.equal(report.raw.pixels, 100)
  assert.equal(report.raw.changed, 2)
  assert.equal(report.raw.mae, 12 / 300)
  assert.deepEqual(report.nonIcon, report.raw)
  assert.equal(report.regions[0].raw.changed, 1)
  assert.equal(diff.data[0], 7)
  assert.equal(diff.data[33], 5)

  image.data[7]++
  await assert.rejects(comparePngs(swift, await png(image), fixture), /Alpha must match/)
})

test("matching transparency cannot punch holes in the interior or along an edge", async () => {
  for (const pixel of [55, 11, 1, 5]) {
    const image = canvas()
    image.data[4 * pixel + 3] = 254
    const swift = await png(image)
    await assert.rejects(comparePngs(swift, await png(image), reviewed(swift)), /opaque inside/)
  }
})

test("corner colors cannot disguise a blank window", async () => {
  const image = canvas()
  image.data.fill(255, 4)
  image.data[3] = 0
  const blood = await png(image)
  paint(image, 4, 4, 1, 1, 0)
  const swift = await png(image)
  const fixture = reviewed(swift)
  fixture.budgets = permissive(100)
  const { report } = await comparePngs(swift, blood, fixture)
  assert.equal(report.ok, false)
  assert.deepEqual(report.issues, ["Blood capture is blank."])
})

test("review, image identity, region coverage and complete finite limits are mandatory", () => {
  const fixture = reviewed(Buffer.from("fixture"))
  const region = fixture.regions[0]
  const cases = [
    { change: { reviewed: false }, reason: /reviewed/ },
    { change: { scale: 1.5 }, reason: /scale/ },
    { change: { reference: { ...fixture.reference, width: 0 } }, reason: /dimensions/ },
    { change: { reference: { ...fixture.reference, sha256: "abc" } }, reason: /SHA256/ },
    { change: { reference: { width: 10, height: 10 } }, reason: /sha256/ },
    { change: { slots: null }, reason: /slots/ },
    { change: { regions: [] }, reason: /regions/ },
    { change: { regions: [region, region] }, reason: /Duplicate/ },
    { change: { regions: [{ ...region, width: 10 }] }, reason: /in-bounds/ },
    { change: { regions: [{ ...region, budgets: {} }] }, reason: /budgets/ },
    { change: { budgets: { raw: exact } }, reason: /nonIcon/ },
    { change: { budgets: { raw: {}, nonIcon: exact } }, reason: /mae/ },
    { change: { mask: true }, reason: /Unknown/ }
  ]
  for (const { change, reason } of cases) {
    assert.throws(() => validateFixture({ ...fixture, ...change }), reason)
  }

  for (const invalid of [
    { mae: NaN },
    { changed: 101 },
    { changed: -1 },
    { max: "0" },
    { p99: 256 },
    { changedPercent: Infinity }
  ]) {
    const budgets = { raw: exact, nonIcon: { ...exact, ...invalid } }
    assert.throws(() => validateFixture({ ...fixture, budgets }), /Invalid budget/)
  }
})

test("reviewed slots are small, disjoint, uniquely named logical rectangles with no empty regions", () => {
  const fixture = reviewed(Buffer.from("fixture"), 200, 200, 2)
  const second = { ...slot, name: "second", width: 4, height: 4 }
  const cases = [
    [[{ ...slot, name: "control" }], /Duplicate/],
    [[{ ...slot, name: " " }], /name/],
    [[{ ...slot, y: 0.5 }], /integer/],
    [[{ ...slot, x: -1 }], /in-bounds/],
    [[{ ...slot, x: 91 }], /in-bounds/],
    [[{ ...slot, height: 2 }], /slot side/],
    [[{ ...slot, width: 25, height: 3 }], /slot side/],
    [[slot, { ...second, x: 21, y: 26 }], /overlap/],
    [[slot, { ...second, x: 22 }], /area/],
    [[slot, { ...second, name: slot.name, x: 22 }], /Duplicate/],
    [[{ ...slot, allowMissing: true }], /Unknown/]
  ]
  for (const [slots, reason] of cases)
    assert.throws(() => validateFixture({ ...fixture, slots }), reason)

  const regions = [{ ...fixture.regions[0], x: 14, y: 19 }]
  assert.throws(() => validateFixture({ ...fixture, slots: [slot], regions }), /no non-icon/)
})

async function cliFixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), "blood-compare-"))
  t.after(() => rm(cwd, { recursive: true, force: true }))
  const path = (name) => join(cwd, name)
  const swift = await png(canvas())
  for (const file of ["swift.png", "blood.png"]) await writeFile(path(file), swift)
  await writeFile(path("fixture.json"), JSON.stringify(reviewed(swift)))

  function run({ entry = script, blood = "blood.png", diff }) {
    const args = [entry, "swift.png", blood, "fixture.json"]
    if (diff) args.push("--diff", diff)
    return spawnSync(process.execPath, args, { cwd, encoding: "utf8" })
  }
  return { path, run, swift }
}

async function sample() {
  const image = canvas()
  const swift = await png(image)
  image.data.set([252, 251, 255], 44)
  image.data.set([255, 255, 230], 48)
  image.data[398] = 254
  const fixture = reviewed(swift)
  fixture.budgets = { raw: { ...frameLimits }, nonIcon: { ...frameLimits } }
  fixture.regions[0].budgets = { raw: { ...controlLimits }, nonIcon: { ...controlLimits } }
  return { swift, blood: await png(image), fixture }
}

function reviewed(swift, width = 10, height = 10, scale = 1) {
  const reference = { width, height, sha256: hash("sha256", swift) }
  const budgets = { raw: exact, nonIcon: exact }
  const regions = [{ name: "control", x: 1, y: 1, width: 2, height: 2, budgets }]
  return { reviewed: true, reference, scale, slots: [], regions, budgets }
}

function unrestricted(pixels) {
  return { mae: 255, changed: pixels, changedPercent: 100, max: 255, p99: 255 }
}

function permissive(pixels) {
  return { raw: unrestricted(pixels), nonIcon: unrestricted(pixels) }
}

async function iconFixture(scale = 2, image = referenceGlyph(scale)) {
  const swift = await png(image)
  const fixture = reviewed(swift, 100 * scale, 100 * scale, scale)
  const raw = { mae: 0.204, changed: 8 * scale ** 2, changedPercent: 0.08, max: 255, p99: 0 }
  const budgets = { raw: { ...raw, mae: 20.4, changedPercent: 8, p99: 255 }, nonIcon: exact }
  fixture.budgets = { raw, nonIcon: exact }
  fixture.slots = [slot]
  fixture.regions = [{ ...slot, name: "button", budgets }]
  return { swift, fixture }
}

function referenceGlyph(scale, dx = 0) {
  const image = canvas(100 * scale, 100 * scale)
  paint(image, 14 * scale + dx, 19 * scale, 6 * scale, 6 * scale, 0)
  paint(image, 16 * scale + dx, 20 * scale, 2 * scale, 4 * scale, 255)
  return image
}

function replacementGlyph(scale) {
  const image = canvas(100 * scale, 100 * scale)
  paint(image, 14 * scale, 19 * scale, 6 * scale, 2 * scale, 0)
  paint(image, 14 * scale, 23 * scale, 6 * scale, 2 * scale, 0)
  paint(image, 14 * scale, 21 * scale, scale, 2 * scale, 0)
  paint(image, 19 * scale, 21 * scale, scale, 2 * scale, 0)
  return image
}

function smallGlyph(scale, red = 0) {
  const image = canvas(100 * scale, 100 * scale)
  paint(image, 15 * scale, 20 * scale, 3 * scale, 3 * scale, [red, 0, 0])
  paint(image, 16 * scale, 21 * scale, scale, scale, 255)
  paint(image, 17 * scale, 22 * scale, scale, scale, 255)
  return image
}

function canvas(width = 10, height = 10) {
  const data = Buffer.alloc(width * height * 4, 255)
  const image = { width, height, channels: 4, data }
  paint(image, 0, 0, Math.ceil(width / 5), Math.ceil(height / 10), 0)
  return image
}

function paint(image, x, y, width, height, value) {
  const rgb = Array.isArray(value) ? value : [value, value, value]
  for (let row = y; row < y + height; row++) {
    for (let col = x; col < x + width; col++) {
      image.data.set(rgb, (row * image.width + col) * 4)
    }
  }
}

function png({ data, ...raw }) {
  return sharp(data, { raw }).png().toBuffer()
}
