import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { link, symlink, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { test } from "node:test"

import { addButton, captures, rect } from "./control-fixtures.mjs"
import { compareControls } from "./controls.mjs"

const miss = { owner: null, pressed: null, action: null, focus: null, dismissed: null }
const dismiss = { ...miss, dismissed: "panel" }
const panelHit = { ...miss, owner: "panel" }
const search = { ...miss, owner: "query", focus: "query" }
const run = { ...miss, owner: "run", pressed: "run", action: "run" }

test("maps independent point measurements by ID into top-left window coordinates", async (t) => {
  const pair = await files(t)
  pair.blood.hits.reverse()
  const report = await pair.compare()

  assert.equal(report.ok, true, report.issues.join(", "))
  for (const snapshot of [report.reference, report.candidate]) {
    const [panel, field, action] = snapshot.controls
    assert.deepEqual(panel.hitBounds, rect(50, 40, 300, 200))
    assert.deepEqual(field.bounds, rect(60, 50, 280, 30))
    assert.deepEqual(field.hitBounds, rect(58, 48, 284, 34))
    assert.deepEqual(field.labelOrigin, { x: 88, y: 58 })
    assert.deepEqual(field.glyphSlot, rect(65, 57, 16, 16))
    assert.deepEqual(action.hitBounds, rect(56, 98, 108, 28))
    assert.equal(action.selected, true)
    assert.deepEqual(
      snapshot.hits.find((hit) => hit.x === 56.25),
      { x: 56.25, y: 110.25, ...run }
    )
  }
})

test("allows half a physical pixel and rejects the next measurable excess", async (t) => {
  for (const scale of [1, 2]) {
    const pair = await files(t, scale)
    const hit = pair.action.hitBounds
    hit.x = 66 + 0.5 / scale
    assert.equal((await pair.compare()).ok, true)

    hit.x += 0.0001
    await mismatch(pair, /run\.hitBounds\.x differs/)
  }
})

test("a half-pixel shift still fails where a physical pixel changes owner", async (t) => {
  const pair = await files(t)
  pair.swift.controls[2].hitBounds.x = -43.875
  pair.action.hitBounds.x = 66.375
  Object.assign(
    pair.blood.hits.find((hit) => hit.x === 66.25),
    panelHit
  )
  Object.assign(
    pair.blood.hits.find((hit) => hit.x === 174.25),
    run
  )
  record(pair, 56.75, 110.25, run)
  record(pair, 164.75, 110.25, panelHit)

  const report = await mismatch(
    pair,
    /\(56\.25, 110\.25\)\.owner differs \(swift run, blood panel\)/
  )
  assert.doesNotMatch(report.issues.join("\n"), /hitBounds|Spacing/)
})

test("decimal subtraction preserves the inclusive edge and spacing thresholds", async (t) => {
  const pair = await files(t)
  pair.swift.controls[2].hitBounds.x = -44.1
  pair.action.hitBounds.x = 66.15
  assert.deepEqual((await pair.compare()).issues, [])

  pair.field.labelOrigin.x -= 0.0001
  const report = await mismatch(pair, /Spacing between query\.labelOrigin\.x and run\.hitBounds/)
  assert.equal(report.issues.length, 1)
})

test("matching window-sized hit bounds need actual ownership at their edges", async (t) => {
  const pair = await files(t)
  for (const snapshot of [pair.swift, pair.blood]) {
    for (const control of snapshot.controls) control.hitBounds = { ...snapshot.window }
  }
  const report = await mismatch(pair, /swift run hitBounds missing left edge evidence/)
  assert.match(report.issues.join("\n"), /blood query hitBounds missing bottom edge evidence/)
})

test("matching picks alone cannot establish a press, action or field editor focus", async (t) => {
  const pair = await files(t)
  for (const snapshot of [pair.swift, pair.blood]) {
    const button = snapshot.hits.find((hit) => hit.owner === "run")
    Object.assign(button, { pressed: null, action: null })
    snapshot.hits.find((hit) => hit.owner === "query").focus = null
  }
  const report = await mismatch(pair, /press disagrees with owner/)
  assert.match(report.issues.join("\n"), /action disagrees with owner/)
  assert.match(report.issues.join("\n"), /did not focus query/)
})

test("a displaced 28 pt capsule routes its magnifier, padding, text and clear button separately", async (t) => {
  const pair = await captures(t)
  pair.swift.controls[1].bounds = rect(-40, 276, 280, 18)
  pair.swift.controls[1].hitBounds = rect(-40, 271, 280, 28)
  pair.field.bounds = rect(70, 76, 280, 18)
  pair.field.hitBounds = rect(70, 71, 280, 28)
  addButton(pair, "clear", rect(209, 272, 25, 25), rect(319, 73, 25, 25))

  sampleEdges(pair, [50, 40, 350, 240], [200, 140], panelHit, dismiss)
  sampleEdges(pair, [56, 98, 164, 126], [110, 110], run, panelHit)
  const text = sampleEdges(pair, [60, 51, 340, 79], [200, 65], search, panelHit)
  const clear = { ...miss, owner: "clear", pressed: "clear", action: "clear", focus: "query" }
  const button = sampleEdges(pair, [309, 53, 334, 78], [321, 65], clear, search)
  const magnifier = record(pair, 73.25, 65.25, search)
  const padding = record(pair, 90.25, 52.25, search)
  assert.deepEqual((await pair.compare()).issues, [])

  Object.assign(magnifier, panelHit)
  Object.assign(padding, miss)
  text.focus = null
  Object.assign(button, search)
  const report = await mismatch(pair, /\(73\.25, 65\.25\)\.owner differs/)
  const failures = report.issues.join("\n")
  assert.match(failures, /\(90\.25, 52\.25\)\.owner differs/)
  assert.match(failures, /\(200\.25, 65\.25\)\.focus differs/)
  assert.match(failures, /\(321\.25, 65\.25\)\.action differs/)
})

test("outside clicks score palette dismissal independently of the sidebar action", async (t) => {
  const pair = await files(t)
  addButton(pair, "sidebar", rect(-92, 210, 32, 32), rect(18, 128, 32, 32))
  const through = { ...dismiss, owner: "sidebar", pressed: "sidebar", action: "sidebar" }
  const click = sampleEdges(pair, [8, 108, 40, 140], [24, 124], through, dismiss)
  assert.deepEqual((await pair.compare()).issues, [])

  click.dismissed = null
  const open = await mismatch(pair, /\.dismissed differs/)
  assert.equal(open.issues.length, 1)
  Object.assign(click, dismiss)
  const blocked = await mismatch(pair, /\.action differs \(swift sidebar, blood null\)/)
  assert.doesNotMatch(blocked.issues.join("\n"), /dismissed/)
})

test("a measured empty region can be covered or disabled, but cannot receive input", async (t) => {
  const pair = await files(t)
  for (const snapshot of [pair.swift, pair.blood]) Object.assign(snapshot.hits.at(-1), panelHit)
  await mismatch(pair, /run hitBounds has no owned pixel centers inside bounds/)

  for (const snapshot of [pair.swift, pair.blood]) {
    for (const hit of snapshot.hits) {
      if (hit.owner === "run") Object.assign(hit, panelHit)
    }
  }
  const swift = pair.swift.controls[2]
  swift.hitBounds = "empty"
  await mismatch(pair, /run\.hitBounds empty on one side/)
  pair.action.hitBounds = "empty"
  assert.deepEqual((await pair.compare()).issues, [])

  for (const list of [pair.fixture.probes, pair.swift.hits, pair.blood.hits]) list.pop()
  await mismatch(pair, /empty hitBounds missing interior probe/)
  record(pair, 110.25, 110.25, miss)
  swift.disabled = true
  pair.action.disabled = true
  assert.deepEqual((await pair.compare()).issues, [])
  record(pair, 100.25, 112.25, run)
  await mismatch(pair, /empty hitBounds received input/)
  pair.action.hitBounds = rect(66, 118, 108, 28)
  await mismatch(pair, /disabled with nonempty hitBounds/)
})

test("partially covered targets may have holes but cannot own a clipped pixel", async (t) => {
  const pair = await captures(t)
  pair.swift.controls[2].hitBounds = rect(-20, 224, 84, 28)
  pair.action.hitBounds = rect(90, 118, 84, 28)
  sampleEdges(pair, [50, 40, 350, 240], [200, 140], panelHit, dismiss)
  sampleEdges(pair, [58, 48, 342, 82], [200, 65], search, panelHit)
  sampleEdges(pair, [80, 98, 164, 126], [110, 110], run, panelHit)
  const hole = record(pair, 100.25, 112.25, panelHit)
  assert.deepEqual((await pair.compare()).issues, [])

  Object.assign(hole, run)
  await mismatch(pair, /\(100\.25, 112\.25\)\.owner differs/)
  Object.assign(hole, panelHit)
  record(pair, 70.25, 110.25, run)
  await mismatch(pair, /run owns \(70\.25, 110\.25\) outside hitBounds/)
})

test("Bots and Code preserve both sides, the exact seam, corners and actual selection", async (t) => {
  const pair = await captures(t)
  for (const data of [pair.fixture, pair.swift, pair.blood]) data.controls = []
  addButton(pair, "bots", rect(6, 306, 56, 36), rect(116, 28, 56, 36))
  addButton(pair, "code", rect(62, 306, 56, 36), rect(172, 28, 56, 36), true)
  const bots = { ...miss, owner: "bots", pressed: "bots", action: "bots" }
  const code = { ...miss, owner: "code", pressed: "code", action: "code" }
  for (const [x, result] of [
    [106.25, bots],
    [217.75, code]
  ]) {
    record(pair, x, 7.75, miss)
    record(pair, x, 8.25, result)
    record(pair, x, 43.75, result)
    record(pair, x, 44.25, miss)
  }
  record(pair, 105.75, 8.25, miss)
  record(pair, 218.25, 43.75, miss)
  record(pair, 162, 8, code)
  record(pair, 162, 26, code)
  const corner = record(pair, 106, 8, bots)
  const left = record(pair, 161.75, 26.25, bots)
  const seam = record(pair, 162, 26.25, code)
  const right = record(pair, 162.25, 26.25, code)
  assert.deepEqual((await pair.compare()).issues, [])

  Object.assign(corner, miss)
  left.pressed = "code"
  Object.assign(seam, bots)
  right.action = "bots"
  const report = await mismatch(pair, /\(162, 26\.25\)\.owner differs/)
  const failures = report.issues.join("\n")
  assert.match(failures, /\(106, 8\)\.owner differs/)
  assert.match(failures, /\(161\.75, 26\.25\)\.pressed differs/)
  assert.match(failures, /\(162\.25, 26\.25\)\.action differs/)
})

for (const [description, change, issue] of [
  ["overlay boundary", ({ panel }) => (panel.hitBounds.width -= 1), /panel\.hitBounds\.width/],
  ["button tap area", ({ action }) => (action.hitBounds.height -= 1), /run\.hitBounds\.height/],
  ["field text", ({ field }) => (field.labelOrigin.y += 1), /query\.labelOrigin\.y/],
  ["glyph alignment", ({ field }) => (field.glyphSlot.x += 1), /query\.glyphSlot\.x/],
  ["selection", ({ action }) => (action.selected = false), /run\.selected/],
  ["press", ({ action }) => (action.pressed = true), /run\.pressed/],
  ["disabled", ({ action }) => (action.disabled = true), /run\.disabled/],
  ["content", ({ blood }) => (blood.context.content = "other"), /context\.content/],
  ["interaction", ({ blood }) => (blood.context.state = "closed"), /context\.state/],
  ["scroll", ({ swift }) => (swift.context.scrollY += 0.25), /context\.scrollY/],
  ["window extent", ({ blood }) => (blood.window.width += 1), /window\.width/]
]) {
  test(`detects a change to ${String(description)} with the visible control frame held fixed`, async (t) => {
    const pair = await files(t)
    change(pair)
    await mismatch(pair, issue)
  })
}

test("checks far edges even when origin and extent each pass", async (t) => {
  const pair = await files(t)
  const { bounds } = pair.action
  bounds.x += 0.25
  bounds.width += 0.25
  bounds.y -= 0.25
  bounds.height -= 0.25

  const report = await mismatch(pair, /run\.bounds\.right/)
  assert.match(report.issues.join("\n"), /run\.bounds\.bottom/)
})

test("checks size when both edges individually pass", async (t) => {
  const pair = await files(t)
  pair.action.bounds.x -= 0.25
  pair.action.bounds.width += 0.5
  await mismatch(pair, /run\.bounds\.width/)
})

for (const [description, change, expected] of [
  ["hit inset", ({ field }) => (field.hitBounds.x -= 0.25), "query.hitBounds.x"],
  ["text inset", ({ field }) => (field.labelOrigin.x -= 0.25), "query.labelOrigin.x"],
  ["glyph inset", ({ field }) => (field.glyphSlot.x -= 0.25), "query.glyphSlot.x"],
  ["sibling spacing", ({ action }) => (action.bounds.x -= 0.25), "run.bounds.x"]
]) {
  test(`checks ${String(description)} when every individual measurement passes`, async (t) => {
    const pair = await files(t)
    pair.field.bounds.x += 0.25
    change(pair)
    const report = await pair.compare()
    assert.equal(report.ok, false)
    assert.deepEqual(report.issues, [
      `Spacing between ${String(expected)} and query.bounds.x differs by 1 px`
    ])
  })
}

test("never substitutes visible geometry when either or both hit regions are unknown", async (t) => {
  const pair = await files(t)
  const swift = pair.swift.controls[0]
  const blood = pair.panel
  const known = swift.hitBounds
  swift.hitBounds = null
  await mismatch(pair, /panel\.hitBounds unknown/)
  blood.hitBounds = null
  await mismatch(pair, /panel\.hitBounds unknown/)
  swift.hitBounds = known
  await mismatch(pair, /panel\.hitBounds unknown/)
})

for (const [description, change, error] of [
  ["no probes", ({ fixture }) => (fixture.probes = []), /fixture expected probes/],
  ["duplicate probe", ({ fixture }) => fixture.probes.push(fixture.probes[0]), /duplicate probe/],
  ["off-grid probe", ({ fixture }) => (fixture.probes[0].x += 0.01), /fixture probe .* off grid/],
  ["unmeasured hits", ({ swift }) => delete swift.hits, /swift missing hits/],
  ["duplicate hit", ({ blood }) => blood.hits.push(blood.hits[0]), /blood duplicate hit/],
  ["shifted hit", ({ blood }) => (blood.hits[0].x += 0.25), /blood unexpected hit/],
  ["off-grid hit", ({ swift }) => (swift.hits[0].y += 0.001), /swift hit .* off grid/],
  ["window edge", ({ blood }) => (blood.hits[0].x = 410), /hit .* outside window/],
  ["unknown winner", ({ blood }) => (blood.hits[0].owner = "absent"), /invalid owner/],
  ["missing outcome", ({ swift }) => delete swift.hits[0].action, /swift hit missing action/],
  ["wrong effect kind", ({ blood }) => (blood.hits[0].focus = "panel"), /invalid focus/],
  ["missing context", ({ swift }) => delete swift.context, /swift missing context/],
  ["invalid scroll", ({ swift }) => (swift.context.scrollX = null), /invalid context\.scrollX/],
  [
    "disabled press",
    ({ field }) => Object.assign(field, { disabled: true, pressed: true }),
    /disabled while pressed/
  ],
  ["empty requirements", ({ fixture }) => (fixture.controls = []), /fixture expected controls/],
  [
    "duplicate requirement",
    ({ fixture }) => fixture.controls.push(fixture.controls[0]),
    /fixture duplicate control panel/
  ],
  ["blank ID", ({ field }) => (field.id = " "), /blood invalid control id/],
  [
    "duplicate ID",
    ({ blood, field }) => blood.controls.push(field),
    /blood duplicate control query/
  ],
  [
    "unexpected ID",
    ({ blood, field }) => blood.controls.push({ ...field, id: "new" }),
    /unexpected control new/
  ],
  ["missing reference", ({ swift }) => swift.controls.pop(), /swift missing control run/],
  ["wrong source", ({ blood }) => (blood.source = "swift"), /Expected blood snapshot/],
  ["wrong scale", ({ swift }) => (swift.scale = 1), /swift wrong scale/],
  ["wrong role", ({ field }) => (field.kind = "button"), /query wrong kind/],
  ["missing state", ({ field }) => delete field.selected, /query missing selected/],
  ["numeric state", ({ field }) => (field.disabled = 0), /query invalid disabled/],
  ["omitted target", ({ action }) => delete action.hitBounds, /run missing hitBounds/],
  ["missing label", ({ field }) => delete field.labelOrigin, /query missing labelOrigin/],
  ["missing glyph", ({ field }) => delete field.glyphSlot, /query missing glyphSlot/],
  ["zero area", ({ action }) => (action.hitBounds.width = 0), /hitBounds invalid width/],
  ["subpixel height", ({ panel }) => (panel.bounds.height = 0.1), /bounds invalid height/],
  ["invalid number", ({ panel }) => (panel.bounds.x = "60"), /bounds invalid x/],
  ["clipped frame", ({ action }) => (action.bounds.x = 400), /bounds outside window/],
  ["detached target", ({ action }) => (action.hitBounds.y = 180), /hitBounds disjoint/],
  ["escaped label", ({ field }) => (field.labelOrigin.y = 100), /labelOrigin outside/],
  ["escaped glyph", ({ field }) => (field.glyphSlot.x = 69), /glyphSlot outside/]
]) {
  test(`rejects ${String(description)}`, async (t) => {
    const pair = await files(t)
    change(pair)
    await assert.rejects(pair.compare(), error)
  })
}

test("requires the same exterior probes even when both captures omit one", async (t) => {
  const pair = await files(t)
  pair.swift.hits.shift()
  pair.blood.hits.shift()
  await assert.rejects(pair.compare(), /swift missing hit \(49\.75, 140\.25\)/)

  pair.fixture.probes.shift()
  await mismatch(pair, /panel hitBounds missing left edge evidence/)
})

test("a window edge needs no exterior click beyond the viewport", async (t) => {
  const pair = await captures(t)
  for (const data of [pair.fixture, pair.swift, pair.blood]) data.controls = []
  addButton(pair, "run", rect(-100, 322, 28, 28), rect(10, 20, 28, 28))
  record(pair, 0.25, 0.25, run)
  record(pair, 27.75, 27.75, run)
  record(pair, 28.25, 27.75, miss)
  record(pair, 27.75, 28.25, miss)
  assert.deepEqual((await pair.compare()).issues, [])
})

test("requires the external inventory even when both captures omit the same target", async (t) => {
  const pair = await files(t)
  pair.swift.controls.pop()
  pair.blood.controls.shift()
  await assert.rejects(pair.compare(), /swift missing control run/)
})

test("rejects duplicate JSON properties even when escaped", async (t) => {
  const pair = await files(t)
  const text = JSON.stringify(pair.blood).replace('"id":', '"\\u0069d":"other","id":')
  await writeFile(pair.swiftPath, JSON.stringify(pair.swift))
  await writeFile(pair.bloodPath, text)
  await assert.rejects(
    compareControls(pair.swiftPath, pair.bloodPath, pair.fixture),
    /Duplicate JSON key id/
  )
})

test("rejects aliasing before interpreting the capture source", async (t) => {
  const pair = await files(t)
  await writeFile(pair.swiftPath, JSON.stringify(pair.swift))
  const hard = pair.bloodPath
  const symbolic = pair.bloodPath + ".link"
  await link(pair.swiftPath, hard)
  await symlink(pair.swiftPath, symbolic)

  for (const path of [pair.swiftPath, hard, symbolic]) {
    await assert.rejects(compareControls(pair.swiftPath, path, pair.fixture), /same file/)
  }
})

async function mismatch(pair, pattern) {
  const report = await pair.compare()
  assert.equal(report.ok, false)
  assert.match(report.issues.join("\n"), pattern)
  return report
}

test("control CLI reports both passing probes and a lost activation", async (t) => {
  const pair = await files(t)
  const plan = pair.swiftPath + ".plan"
  await writeFile(plan, JSON.stringify(pair.fixture))
  await pair.compare()
  function check() {
    return spawnSync(
      process.execPath,
      [join(import.meta.dirname, "controls.mjs"), pair.swiftPath, pair.bloodPath, plan],
      { encoding: "utf8" }
    )
  }
  const passed = check()
  assert.equal(passed.status, 0, passed.stderr || passed.stdout)
  assert.equal(JSON.parse(passed.stdout).ok, true)

  pair.blood.hits.find((hit) => hit.action === "run").action = null
  await writeFile(pair.bloodPath, JSON.stringify(pair.blood))
  const failed = check()
  assert.equal(failed.status, 1)
  const report = JSON.parse(failed.stdout)
  assert.equal(report.ok, false)
  assert.match(report.issues.join(" "), /action disagrees with owner/)
})

async function files(t, scale = 2) {
  const pair = await captures(t, scale)
  sampleEdges(pair, [50, 40, 350, 240], [200, 140], panelHit, dismiss)
  sampleEdges(pair, [58, 48, 342, 82], [200, 65], search, panelHit)
  sampleEdges(pair, [56, 98, 164, 126], [110, 110], run, panelHit)
  return pair
}

function sampleEdges(pair, [left, top, right, bottom], [cx, cy], inner, outer) {
  const half = 0.5 / pair.fixture.scale
  const x = cx + half
  const y = cy + half
  record(pair, left - half, y, outer)
  record(pair, left + half, y, inner)
  record(pair, right - half, y, inner)
  record(pair, right + half, y, outer)
  record(pair, x, top - half, outer)
  record(pair, x, top + half, inner)
  record(pair, x, bottom - half, inner)
  record(pair, x, bottom + half, outer)
  return record(pair, x, y, inner)
}

function record(pair, x, y, result) {
  pair.fixture.probes.push({ x, y })
  pair.swift.hits.push({ x: x - 100, y: 350 - y, ...result })
  const hit = { x: x + 10, y: y + 20, ...result }
  pair.blood.hits.push(hit)
  return hit
}
