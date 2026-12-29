import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { compareControls } from "./controls.mjs"

export async function captures(t, scale = 2) {
  const directory = await mkdtemp(join(tmpdir(), "control-parity-"))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const swiftPath = join(directory, "swift.json")
  const bloodPath = join(directory, "blood.json")
  const swift = swiftSnapshot(scale)
  const blood = bloodSnapshot(scale)
  const [action, field, panel] = blood.controls
  const fixture = {
    scale,
    probes: [],
    controls: [
      { id: "panel", kind: "overlay" },
      { id: "query", kind: "field", glyphSlot: true },
      { id: "run", kind: "button" }
    ]
  }

  async function compare() {
    await writeFile(swiftPath, JSON.stringify(swift))
    await writeFile(bloodPath, JSON.stringify(blood))
    return compareControls(swiftPath, bloodPath, fixture)
  }

  return { swiftPath, bloodPath, fixture, swift, blood, action, field, panel, compare }
}

function swiftSnapshot(scale) {
  return {
    source: "swift",
    scale,
    origin: "bottomLeft",
    window: rect(-100, 50, 400, 300),
    context: { content: "commands", state: "open", scrollX: 0, scrollY: 12.5 },
    hits: [],
    controls: [
      control("panel", "overlay", rect(-50, 110, 300, 200), rect(-50, 110, 300, 200)),
      {
        ...control("query", "field", rect(-40, 270, 280, 30), rect(-42, 268, 284, 34)),
        labelOrigin: { x: -12, y: 292 },
        glyphSlot: rect(-35, 277, 16, 16)
      },
      control("run", "button", rect(-40, 226, 100, 24), rect(-44, 224, 108, 28), true)
    ]
  }
}

function bloodSnapshot(scale) {
  return {
    source: "blood",
    scale,
    origin: "topLeft",
    window: rect(10, 20, 400, 300),
    context: { content: "commands", state: "open", scrollX: 0, scrollY: 12.5 },
    hits: [],
    controls: [
      control("run", "button", rect(70, 120, 100, 24), rect(66, 118, 108, 28), true),
      {
        ...control("query", "field", rect(70, 70, 280, 30), rect(68, 68, 284, 34)),
        labelOrigin: { x: 98, y: 78 },
        glyphSlot: rect(75, 77, 16, 16)
      },
      control("panel", "overlay", rect(60, 60, 300, 200), rect(60, 60, 300, 200))
    ]
  }
}

export function addButton(pair, id, swift, blood, selected = false) {
  pair.fixture.controls.push({ id, kind: "button" })
  pair.swift.controls.push(control(id, "button", swift, { ...swift }, selected))
  pair.blood.controls.push(control(id, "button", blood, { ...blood }, selected))
}

function control(id, kind, bounds, hitBounds, selected = false) {
  return { id, kind, bounds, hitBounds, selected, pressed: false, disabled: false }
}

export function rect(x, y, width, height) {
  return { x, y, width, height }
}
