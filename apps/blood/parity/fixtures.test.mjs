import assert from "node:assert/strict"
import { test } from "node:test"

import { validateFixture } from "./compare.mjs"
import { swiftFixtureDraft } from "./fixtures.mjs"

const chat = {
  screen: "chat",
  width: 1280,
  height: 820,
  scale: 1,
  sidebarWidth: 270,
  inspectorWidth: 0
}
const syntheticDigest = "ab".repeat(32)
const zero = { mae: 0, changed: 0, changedPercent: 0, max: 0, p99: 0 }

test("the comparator requires independent review and hash binding even for a complete draft", () => {
  const draft = swiftFixtureDraft({
    ...chat,
    scale: 2,
    inspectorWidth: 260,
    inspectorOverflow: "right",
    sets: ["titlebar", "sidebar", "composer", "inspector"]
  })
  assert.deepEqual(draft.reference, { sha256: "", width: 2560, height: 1640 })
  assert.equal(draft.reviewed, false)
  const reference = { ...draft.reference, sha256: syntheticDigest }
  assert.throws(() => validateFixture({ ...draft, reference }), /reviewed/)
  assert.throws(() => validateFixture({ ...draft, reviewed: true }), /SHA256/)
  validateFixture({ ...draft, reference, reviewed: true })

  assert.deepEqual(draft.slots, [
    { name: "titlebar.sidebar", x: 232, y: 15, width: 24, height: 23 },
    { name: "sidebar.newChat", x: 19, y: 64, width: 20, height: 20 },
    { name: "composer.attach", x: 310, y: 770, width: 18, height: 18 },
    { name: "composer.send", x: 963, y: 771, width: 16, height: 16 },
    { name: "inspector.toggle", x: 1034, y: 15, width: 24, height: 23 },
    { name: "inspector.info", x: 1038, y: 66, width: 16, height: 16 },
    { name: "inspector.scrollRight", x: 1257, y: 66, width: 14, height: 16 }
  ])
  const budgets = { raw: zero, nonIcon: zero }
  assert.deepEqual(draft.budgets, budgets)
  assert.deepEqual(draft.regions, [
    { name: "titlebar", x: 0, y: 0, width: 1020, height: 52, budgets },
    { name: "sidebar", x: 0, y: 52, width: 270, height: 36, budgets },
    { name: "composer", x: 294, y: 754, width: 702, height: 50, budgets },
    { name: "inspector", x: 1020, y: 0, width: 260, height: 95, budgets }
  ])

  draft.regions[0].budgets.raw.changed = 1
  assert.equal(draft.regions[0].budgets.nonIcon.changed, 0)
  assert.equal(draft.regions[1].budgets.raw.changed, 0)
  assert.equal(draft.budgets.raw.changed, 0)
})

test("the sidebar toggle clears the traffic lights until the docked toolbar fits", () => {
  for (const [sidebarWidth, x] of [
    [0, 102],
    [260, 218],
    [263, 218],
    [264, 226],
    [360, 322]
  ]) {
    const draft = swiftFixtureDraft({ ...chat, sidebarWidth, sets: ["titlebar"] })
    assert.deepEqual(draft.slots, [
      { name: "titlebar.sidebar", x, y: 15, width: 24, height: 23 },
      { name: "titlebar.inspector", x: 1242, y: 15, width: 24, height: 23 }
    ])
  }
})

test("the development row displaces New Chat and the hovered disclosure follows the column edge", () => {
  const draft = swiftFixtureDraft({
    ...chat,
    sidebarWidth: 328,
    development: true,
    hoverFirstSection: true,
    sets: ["sidebar"]
  })
  assert.deepEqual(draft.slots, [
    { name: "sidebar.development", x: 18, y: 64, width: 22, height: 22 },
    { name: "sidebar.newChat", x: 19, y: 95, width: 20, height: 20 },
    { name: "sidebar.disclosure", x: 290, y: 131, width: 16, height: 16 }
  ])
})

test("New Chat centers a single line card between two upper and three lower spacers", () => {
  const options = { ...chat, screen: "newChat", sets: ["titlebar", "composer"] }
  const desktop = swiftFixtureDraft(options)
  assert.deepEqual(desktop.slots, [
    { name: "titlebar.sidebar", x: 232, y: 15, width: 24, height: 23 },
    { name: "composer.attach", x: 431, y: 398, width: 18, height: 18 },
    { name: "composer.send", x: 1102, y: 399, width: 16, height: 16 }
  ])
  const narrow = swiftFixtureDraft({ ...options, sidebarWidth: 0, width: 640, height: 600 })
  assert.deepEqual(narrow.slots.slice(1), [
    { name: "composer.attach", x: 32, y: 310, width: 18, height: 18 },
    { name: "composer.send", x: 591, y: 311, width: 16, height: 16 }
  ])
})

test("a resized inspector and an odd chat width keep the capped composer centered at the bottom", () => {
  const draft = swiftFixtureDraft({
    ...chat,
    width: 1551,
    height: 900,
    inspectorWidth: 400,
    inspectorOverflow: "both",
    sets: ["composer", "inspector"]
  })
  assert.deepEqual(draft.slots, [
    { name: "composer.attach", x: 311, y: 850, width: 18, height: 18 },
    { name: "composer.send", x: 1094, y: 851, width: 16, height: 16 },
    { name: "inspector.toggle", x: 1165, y: 15, width: 24, height: 23 },
    { name: "inspector.scrollLeft", x: 1160, y: 66, width: 14, height: 16 },
    { name: "inspector.scrollRight", x: 1528, y: 66, width: 14, height: 16 }
  ])
})

test("unsupported sets and impossible layouts fail without dropping or shrinking slots", () => {
  const options = { ...chat, sets: ["titlebar"] }
  function reject(change, reason) {
    assert.throws(() => swiftFixtureDraft({ ...options, ...change }), reason)
  }
  reject({ sets: [] }, /at least one icon set/)
  reject({ sets: ["toString"] }, /Unknown icon set/)
  reject({ sets: ["sidebar", "sidebar"] }, /Duplicate icon set/)
  reject({ width: 1280.5 }, /dimensions/)
  reject({ scale: 3 }, /scale/)
  reject({ width: 719 }, /sidebar width/)
  reject({ sidebarWidth: 0, sets: ["sidebar"] }, /docked sidebar/)
  reject({ width: 959, inspectorWidth: 220 }, /inspector width/)
  reject({ width: 960, sidebarWidth: 360, inspectorWidth: 281 }, /inspector width/)
  reject({ screen: "newChat", inspectorWidth: 260 }, /inspector width/)
  reject({ sets: ["inspector"] }, /docked inspector/)
  reject({ width: 420, height: 320, sidebarWidth: 0, sets: ["titlebar", "composer"] }, /1%/)
})
