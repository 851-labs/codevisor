import { open } from "node:fs/promises"

import { readJson } from "./evidence-input.mjs"

const states = ["selected", "pressed", "disabled"]
const dimensions = ["x", "y", "width", "height"]
const kinds = new Set(["overlay", "button", "field"])
const contextKeys = ["content", "state", "scrollX", "scrollY"]
const targets = {
  owner: null,
  pressed: null,
  action: "button",
  focus: "field",
  dismissed: "overlay"
}
const outcomes = Object.keys(targets)
const halfPixel = 0.5
const maxWindowPixels = 16384
const maxScreenCoordinate = 1_000_000
const roundoff = 4 * Number.EPSILON * maxScreenCoordinate

export async function compareControls(swiftPath, bloodPath, fixture) {
  const spec = validateControls(fixture)
  const { scale } = spec
  const [swift, blood] = await readPair(swiftPath, bloodPath)
  const reference = normalize(swift, "swift", spec)
  const candidate = normalize(blood, "blood", spec)
  const issues = differences(reference, candidate, scale)
  checkHits(reference, "swift", scale, issues)
  checkHits(candidate, "blood", scale, issues)
  compareHits(reference.hits, candidate.hits, issues)

  return { ok: issues.length === 0, issues, scale, reference, candidate }
}

function validateControls(fixture) {
  fields(fixture, ["scale", "controls", "probes"], "fixture")
  const { scale } = fixture
  if (![1, 2].includes(scale)) throw new Error("Expected scale 1 or 2")

  const controls = []
  for (const [id, item] of indexControls(fixture.controls, "fixture")) {
    const glyphSlot = Object.hasOwn(item, "glyphSlot")
    const keys = ["id", "kind"]
    if (glyphSlot) keys.push("glyphSlot")
    fields(item, keys, id)
    if (!kinds.has(item.kind)) throw new Error(`${id} invalid kind`)
    if (glyphSlot && item.glyphSlot !== true) throw new Error(`${id} expected glyphSlot true`)
    controls.push({ id, kind: item.kind, glyphSlot })
  }
  const probes = requiredProbes(fixture.probes, scale)
  return { scale, controls, probes }
}

function requiredProbes(points, scale) {
  if (!Array.isArray(points) || !points.length) throw new Error("fixture expected probes")
  const probes = new Set()
  for (const point of points) {
    fields(point, ["x", "y"], "fixture probe")
    validatePosition(point, "fixture probe")
    const key = pointKey(point)
    const onGrid = Number.isInteger(point.x * scale * 2) && Number.isInteger(point.y * scale * 2)
    if (!onGrid) throw new Error(`fixture probe ${key} off grid`)
    if (probes.has(key)) throw new Error(`fixture duplicate probe ${key}`)
    probes.add(key)
  }
  return probes
}

function pointKey({ x, y }) {
  return `(${x}, ${y})`
}

function indexControls(items, source) {
  if (!Array.isArray(items) || !items.length) throw new Error(`${source} expected controls`)
  const indexed = new Map()
  for (const item of items) {
    const id = item?.id
    if (!validId(id)) throw new Error(`${source} invalid control id`)
    if (indexed.has(id)) throw new Error(`${source} duplicate control ${id}`)
    indexed.set(id, item)
  }
  return indexed
}

function validId(id) {
  return typeof id === "string" && id.length > 0 && id.trim() === id
}

function fields(value, keys, name) {
  const record = value !== null && typeof value === "object" && !Array.isArray(value)
  if (!record) throw new Error(`${name} expected object`)
  for (const key of keys) {
    if (!Object.hasOwn(value, key)) throw new Error(`${name} missing ${key}`)
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) throw new Error(`${name} unexpected ${key}`)
  }
}

async function readPair(swiftPath, bloodPath) {
  const swift = await open(swiftPath, "r")
  try {
    const blood = await open(bloodPath, "r")
    try {
      await requireIndependentFiles(swift, blood)
      return await Promise.all([readJson(swift), readJson(blood)])
    } finally {
      await blood.close()
    }
  } finally {
    await swift.close()
  }
}

async function requireIndependentFiles(swift, blood) {
  const [a, b] = await Promise.all([swift.stat({ bigint: true }), blood.stat({ bigint: true })])
  if (!a.isFile() || !b.isFile()) throw new Error("Expected regular snapshot files")
  if (a.dev === b.dev && a.ino === b.ino) throw new Error("Snapshots refer to the same file")
}

function normalize(data, source, { scale, controls: requirements, probes }) {
  fields(data, ["source", "scale", "origin", "window", "context", "controls", "hits"], source)
  if (data.source !== source) throw new Error(`Expected ${source} snapshot`)
  if (data.scale !== scale) throw new Error(`${source} wrong scale`)
  if (!["topLeft", "bottomLeft"].includes(data.origin)) throw new Error(`${source} invalid origin`)

  const context = captureContext(data.context, source)
  const space = coordinateSpace(data, scale)
  const items = indexControls(data.controls, source)
  const controls = requirements.map((spec) => {
    const item = items.get(spec.id)
    if (!item) throw new Error(`${source} missing control ${spec.id}`)
    items.delete(spec.id)
    return normalizeControl(item, spec, space, `${source} ${spec.id}`)
  })
  if (items.size) throw new Error(`${source} unexpected control ${items.keys().next().value}`)
  const hits = normalizeHits(data, space, controls, probes)
  return { window: space.window, context, controls, hits }
}

function captureContext(context, source) {
  fields(context, contextKeys, `${source} context`)
  for (const key of ["content", "state"]) {
    if (!validId(context[key])) throw new Error(`${source} invalid context.${key}`)
  }
  for (const key of ["scrollX", "scrollY"]) {
    if (!Number.isFinite(context[key])) throw new Error(`${source} invalid context.${key}`)
  }
  return context
}

function normalizeHits({ hits, source, scale }, space, controls, probes) {
  if (!Array.isArray(hits)) throw new Error(`${source} expected hits`)
  const inventory = new Map(controls.map(({ id, kind }) => [id, kind]))
  const indexed = new Map()
  for (const hit of hits) {
    fields(hit, ["x", "y", ...outcomes], `${source} hit`)
    validatePosition(hit, `${source} hit`)
    const point = gridPoint(space.point(hit), scale, source)
    const key = pointKey(point)
    if (!inside(space.window, point)) throw new Error(`${source} hit ${key} outside window`)
    if (!probes.has(key)) throw new Error(`${source} unexpected hit ${key}`)
    if (indexed.has(key)) throw new Error(`${source} duplicate hit ${key}`)
    validateTargets(hit, inventory, `${source} hit ${key}`)
    indexed.set(key, { ...hit, ...point })
  }

  return Array.from(probes, (key) => {
    if (!indexed.has(key)) throw new Error(`${source} missing hit ${key}`)
    return indexed.get(key)
  })
}

function gridPoint({ x, y }, scale, source) {
  const units = 2 * scale
  const point = { x: Math.round(x * units) / units, y: Math.round(y * units) / units }
  if (Math.abs(x - point.x) > roundoff || Math.abs(y - point.y) > roundoff)
    throw new Error(`${source} hit ${pointKey({ x, y })} off grid`)
  return point
}

function validateTargets(hit, inventory, name) {
  for (const key of outcomes) {
    if (hit[key] === null) continue
    const kind = inventory.get(hit[key])
    if (!kind || (targets[key] && kind !== targets[key])) throw new Error(`${name} invalid ${key}`)
  }
}

function coordinateSpace({ window, origin, source }, scale) {
  validateRect(window, scale, `${source} window`)
  const { width, height } = window
  if (!Number.isInteger(width * scale) || !Number.isInteger(height * scale))
    throw new Error(`${source} window must span whole pixels`)

  function point({ x, y }, extent = 0) {
    const localY = y - window.y
    return {
      x: x - window.x,
      y: origin === "bottomLeft" ? height - localY - extent : localY
    }
  }

  function rectangle(value, name) {
    validateRect(value, scale, name)
    const position = point(value, value.height)
    const rect = { ...position, width: value.width, height: value.height }
    if (!contains(frame, rect)) throw new Error(`${name} outside window`)
    return rect
  }

  const frame = { x: 0, y: 0, width, height }
  return { window: frame, rectangle, point }
}

function validateRect(rect, scale, name) {
  fields(rect, dimensions, name)
  validatePosition(rect, name)
  for (const key of ["width", "height"]) {
    const pixels = rect[key] * scale
    const valid = Number.isFinite(rect[key]) && pixels >= 1 && pixels <= maxWindowPixels
    if (!valid) throw new Error(`${name} invalid ${key}`)
  }
}

function validatePosition(value, name) {
  for (const key of ["x", "y"]) {
    const position = value[key]
    if (!Number.isFinite(position) || Math.abs(position) > maxScreenCoordinate)
      throw new Error(`${name} invalid ${key}`)
  }
}

function contains(outer, inner) {
  return (
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height
  )
}

function normalizeControl(item, spec, space, name) {
  const keys = ["id", "kind", "bounds", "hitBounds", ...states]
  if (spec.kind === "field") keys.push("labelOrigin")
  if (spec.glyphSlot) keys.push("glyphSlot")
  fields(item, keys, name)
  if (item.kind !== spec.kind) throw new Error(`${name} wrong kind`)

  const bounds = space.rectangle(item.bounds, `${name} bounds`)
  const hitBounds = measuredHit(item.hitBounds, bounds, space, name)
  const control = { id: spec.id, kind: spec.kind, bounds, hitBounds }
  for (const key of states) {
    if (typeof item[key] !== "boolean") throw new Error(`${name} invalid ${key}`)
    control[key] = item[key]
  }
  if (item.pressed && item.disabled) throw new Error(`${name} disabled while pressed`)
  if (spec.kind === "field") control.labelOrigin = readLabelOrigin(item, bounds, space, name)
  if (spec.glyphSlot) {
    control.glyphSlot = space.rectangle(item.glyphSlot, `${name} glyphSlot`)
    if (!contains(bounds, control.glyphSlot)) throw new Error(`${name} glyphSlot outside bounds`)
  }
  return control
}

function measuredHit(value, bounds, space, name) {
  if (value === null || value === "empty") return value
  const hit = space.rectangle(value, `${name} hitBounds`)
  const overlaps =
    hit.x < bounds.x + bounds.width &&
    hit.x + hit.width > bounds.x &&
    hit.y < bounds.y + bounds.height &&
    hit.y + hit.height > bounds.y
  if (!overlaps) throw new Error(`${name} hitBounds disjoint from bounds`)
  return hit
}

function readLabelOrigin({ labelOrigin }, bounds, space, name) {
  fields(labelOrigin, ["x", "y"], `${name} labelOrigin`)
  validatePosition(labelOrigin, `${name} labelOrigin`)
  const point = space.point(labelOrigin)
  if (!inside(bounds, point)) throw new Error(`${name} labelOrigin outside bounds`)
  return point
}

function inside(bounds, point) {
  return (
    point.x >= bounds.x &&
    point.y >= bounds.y &&
    point.x < bounds.x + bounds.width &&
    point.y < bounds.y + bounds.height
  )
}

function differences(reference, candidate, scale) {
  const issues = []
  const axes = { x: [], y: [] }
  const check = (name, expected, actual) => {
    const delta = (actual - expected) * scale
    if (Math.abs(delta) > halfPixel + roundoff) issues.push(`${name} differs by ${delta} px`)
    return { name, delta }
  }

  function position(name, left, right) {
    for (const axis of ["x", "y"]) {
      axes[axis].push(check(`${name}.${axis}`, left[axis], right[axis]))
    }
  }

  function rectangle(name, left, right) {
    position(name, left, right)
    check(`${name}.width`, left.width, right.width)
    check(`${name}.height`, left.height, right.height)
    axes.x.push(check(`${name}.right`, left.x + left.width, right.x + right.width))
    axes.y.push(check(`${name}.bottom`, left.y + left.height, right.y + right.height))
  }

  for (const key of contextKeys) {
    if (reference.context[key] !== candidate.context[key]) issues.push(`context.${key} differs`)
  }
  rectangle("window", reference.window, candidate.window)
  for (const [index, left] of reference.controls.entries()) {
    const right = candidate.controls[index]
    const { id } = left
    for (const key of states) {
      if (left[key] !== right[key]) issues.push(`${id}.${key} differs`)
    }
    rectangle(`${id}.bounds`, left.bounds, right.bounds)
    if (left.hitBounds === null || right.hitBounds === null) issues.push(`${id}.hitBounds unknown`)
    else if (left.hitBounds === "empty" || right.hitBounds === "empty") {
      if (left.hitBounds !== right.hitBounds) issues.push(`${id}.hitBounds empty on one side`)
    } else rectangle(`${id}.hitBounds`, left.hitBounds, right.hitBounds)
    if (left.glyphSlot) rectangle(`${id}.glyphSlot`, left.glyphSlot, right.glyphSlot)
    if (left.labelOrigin) position(`${id}.labelOrigin`, left.labelOrigin, right.labelOrigin)
  }
  for (const points of Object.values(axes)) checkSpacing(points, issues)
  return issues
}

function checkSpacing(points, issues) {
  let low = points[0]
  let high = points[0]
  for (const point of points) {
    if (point.delta < low.delta) low = point
    if (point.delta > high.delta) high = point
  }
  const spread = high.delta - low.delta
  if (spread > halfPixel + roundoff)
    issues.push(`Spacing between ${low.name} and ${high.name} differs by ${spread} px`)
}

function compareHits(reference, candidate, issues) {
  for (const [index, left] of reference.entries()) {
    const right = candidate[index]
    for (const key of outcomes) {
      if (left[key] !== right[key])
        issues.push(
          `hit ${pointKey(left)}.${key} differs (swift ${left[key]}, blood ${right[key]})`
        )
    }
  }
}

function checkHits({ controls, hits, window }, source, scale, issues) {
  const byId = new Map(controls.map((control) => [control.id, { control, owned: [] }]))
  const pixels = hits.filter((hit) => pixelCenter(hit, scale))
  const samples = new Map(pixels.map((hit) => [pointKey(hit), hit]))
  for (const hit of hits) {
    const winner = byId.get(hit.owner)
    checkRouting(hit, winner?.control, source, issues)
    if (winner) winner.owned.push(hit)
  }

  const grid = { window, scale, pixels, samples }
  for (const { control, owned } of byId.values()) {
    checkRegion(control, owned, grid, `${source} ${control.id}`, issues)
  }
}

function checkRouting(hit, control, source, issues) {
  const name = `${source} hit ${pointKey(hit)}`
  const button = control?.kind === "button"
  const expectsPress = button || hit.pressed !== null
  if (expectsPress && hit.pressed !== hit.owner) issues.push(`${name} press disagrees with owner`)
  const action = button ? hit.owner : null
  if (hit.action !== action) issues.push(`${name} action disagrees with owner`)
  if (control?.kind === "field" && hit.focus !== hit.owner)
    issues.push(`${name} did not focus ${hit.owner}`)
}

function pixelCenter({ x, y }, scale) {
  return Number.isInteger(x * scale - halfPixel) && Number.isInteger(y * scale - halfPixel)
}

function checkRegion(control, owned, grid, name, issues) {
  const { bounds, hitBounds, disabled, pressed } = control
  if (hitBounds === null) return
  if (hitBounds === "empty") {
    if (owned.length || pressed) issues.push(`${name} empty hitBounds received input`)
    const measured = grid.pixels.some((point) => inside(bounds, point))
    if (!measured) issues.push(`${name} empty hitBounds missing interior probe`)
    return
  }

  if (disabled) issues.push(`${name} disabled with nonempty hitBounds`)
  const outside = owned.find((hit) => !withinEdges(hitBounds, hit))
  if (outside) issues.push(`${name} owns ${pointKey(outside)} outside hitBounds`)

  const pixels = owned.filter((hit) => pixelCenter(hit, grid.scale))
  if (!pixels.some((point) => inside(bounds, point))) {
    issues.push(`${name} hitBounds has no owned pixel centers inside bounds`)
    return
  }
  checkEdges(pixels, hitBounds, grid, name, issues)
}

function withinEdges({ x, y, width, height }, point) {
  return (
    point.x >= x - roundoff &&
    point.y >= y - roundoff &&
    point.x <= x + width + roundoff &&
    point.y <= y + height + roundoff
  )
}

function checkEdges(pixels, { x, y, width, height }, grid, name, issues) {
  const step = 1 / grid.scale
  const edges = [
    ["left", "x", x, -step],
    ["right", "x", x + width, step],
    ["top", "y", y, -step],
    ["bottom", "y", y + height, step]
  ]
  for (const [side, axis, edge, offset] of edges) {
    const supported = pixels.some((hit) => bracketsEdge(hit, axis, edge, offset, grid))
    if (!supported) issues.push(`${name} hitBounds missing ${side} edge evidence`)
  }
}

function bracketsEdge(hit, axis, edge, offset, { samples, window }) {
  const next = { ...hit, [axis]: hit[axis] + offset }
  const beyond = offset < 0 ? next[axis] <= edge + roundoff : next[axis] >= edge - roundoff
  if (!beyond) return false
  if (!inside(window, next)) return true
  const neighbor = samples.get(pointKey(next))
  return neighbor !== undefined && neighbor.owner !== hit.owner
}

if (import.meta.main) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 3 || args.some((path) => !path || path.startsWith("-")))
      throw new Error("Usage: node parity/controls.mjs <swift.json> <blood.json> <probes.json>")
    const [swift, blood, fixture] = args
    const report = await compareControls(swift, blood, await readJson(fixture))
    console.log(JSON.stringify(report))
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    console.log(JSON.stringify({ ok: false, issues: [error.message] }))
    process.exitCode = 1
  }
}
