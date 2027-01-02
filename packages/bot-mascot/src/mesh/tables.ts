import type { BotMascotConfig } from "../config.js"
import type { Point } from "../geometry/math.js"
import { botMascotColors, botMascotEyewear, botMascotHats } from "../options.js"
import type { ItemOption } from "../options.js"
import { FIGURE_VIEW_BOX } from "../render-loop.js"
import { renderBotMascotSegmentFrame } from "../render-segment.js"
import { renderBotMascotSvg } from "../render-static.js"
import { soloFrame, type BotMascotSegment } from "../segments.js"
import { layersOf } from "./layers.js"
import type { Detail } from "./layers.js"
import type { Layer } from "./mesh.js"
import { namesOf, shapesOf } from "./shapes.js"
import type { Paint, Shape } from "./shapes.js"
import { after, readSvg, readTransform, SAME } from "./svg.js"
import type { Affine, Element } from "./svg.js"

type Pose = "idle" | "working" | "asleep" | "calling" | "waiting"
const POSES: ReadonlyArray<Pose> = ["idle", "working", "asleep", "calling", "waiting"]
const MOMENTS: Readonly<Partial<Record<Pose, readonly [BotMascotSegment, number]>>> = {
  asleep: ["sleeping", 2.2],
  waiting: ["waiting", 7.6]
}
const COARSE: Detail = { loose: 1, least: 14, steps: 10 }
const FINE: Detail = { loose: 0.25, least: 0.1, steps: 32 }

const drawings = new Map<string, Element>()
const PLAIN = { blush: false, freckles: false, lashes: false }
const svgOf = (wears: BotMascotConfig, pose: Pose): Element => {
  const look = { ...wears, makeup: PLAIN }
  const key = JSON.stringify([look, pose])
  const known = drawings.get(key)
  if (known) return known
  const svg = readSvg(drawingOf(look, pose))
  drawings.set(key, svg)
  return svg
}

const drawingOf = (look: BotMascotConfig, pose: Pose): string => {
  if (pose === "idle" || pose === "working" || pose === "calling")
    return renderBotMascotSvg({ ...look, mood: pose })
  const frame = soloFrame(...MOMENTS[pose]!)
  return renderBotMascotSegmentFrame({ ...look, viewBox: FIGURE_VIEW_BOX, frame })
}

const partOf = (one: Element): string | undefined => one.attributes["data-r"]
const holds = (one: Element, part: string): boolean =>
  partOf(one) === part || one.children.some((child) => holds(child, part))
const only = (one: Element, part: string): Element =>
  partOf(one) === part || one.tag === "defs"
    ? one
    : {
        ...one,
        children: one.children
          .filter((child) => child.tag === "defs" || holds(child, part))
          .map((child) => only(child, part))
      }
const without = (one: Element, parts: ReadonlyArray<string>): Element => ({
  ...one,
  children: one.children
    .filter((child) => !parts.includes(partOf(child) ?? ""))
    .map((child) => without(child, parts))
})
const wayTo = (one: Element, part: string): Affine => {
  const own = readTransform(one.attributes["transform"])
  const next = partOf(one) === part ? undefined : one.children.find((child) => holds(child, part))
  return next ? after(own, wayTo(next, part)) : own
}

type Cut = (svg: Element) => Shape[]
const drawn =
  (cut: (svg: Element) => Element): Cut =>
  (svg) =>
    shapesOf(cut(svg), namesOf(svg), SAME)
const BASE = drawn((svg) => without(svg, ["shadow", "eye", "ewt", "hat", "fx"]))
const EYE = drawn((svg) => only(svg, "eye"))
const SHADOW = drawn((svg) => only(svg, "shadow"))
const EYEWEAR = drawn((svg) => only(svg, "ewt"))
const OVER = drawn((svg) => only(svg, "fx"))
const find = (one: Element, part: string): Element | undefined =>
  partOf(one) === part
    ? one
    : one.children.map((child) => find(child, part)).find((found) => !!found)
const HAT: Cut = (svg) => shapesOf(find(svg, "hatc")!, namesOf(svg), SAME)

const middleOf = (shapes: ReadonlyArray<Shape>): Point => {
  const corners = shapes.flatMap((shape) => layersOf(shape, COARSE).map((layer) => layer.corners))
  const along = (axis: 0 | 1): number => {
    const all = corners.flatMap((one) => one.filter((_, i) => i % 3 === axis))
    return (Math.min(...all) + Math.max(...all)) / 20
  }
  return [along(0), along(1)]
}

const inksOf = (paint: Paint): number[] => {
  if (paint.kind === "flat") return [paint.ink]
  if (paint.kind === "soft") return [paint.ink, paint.ink - (paint.ink & 255)]
  return paint.stops.map(({ ink }) => ink)
}

const isSame = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean =>
  a.every((v, i) => v === b[i])

interface Wearing {
  readonly offers?: ReadonlyArray<string>
  readonly wears: (swatch: string) => BotMascotConfig
}

const BODIES = botMascotColors.map(({ id }) => id)
type Chosen = (offer: number, body: number) => number

class Tables {
  private readonly corners: number[] = []
  private readonly triangles: number[] = []
  private readonly inks: number[] = []
  private readonly layers: string[] = []
  private readonly rows = new Map<string, number>()

  private row(values: ReadonlyArray<number>): number {
    const key = values.join()
    const known = this.rows.get(key)
    if (known !== undefined) return known
    const at = this.inks.length
    this.rows.set(key, at)
    this.inks.push(...values)
    return at
  }

  private tone(autos: ReadonlyArray<number>, offers: number, chosen: Chosen): string {
    const few = Array.from({ length: offers }, (_, i) => [chosen(i, 0), chosen(i, 1)])
    if ([...autos, ...few.flat()].every((ink) => ink === autos[0]))
      return digits(0, 1) + digits(this.row([autos[0]!]))
    if (few.every((inks) => isSame(inks, autos))) return digits(1, 1) + digits(this.row(autos))
    if (few.every(([one, other]) => one === other))
      return digits(2, 1) + digits(this.row([...autos, ...few.map(([ink]) => ink!)]))
    const all = Array.from({ length: offers * autos.length }, (_, i) =>
      chosen(Math.floor(i / autos.length), i % autos.length)
    )
    return digits(3, 1) + digits(this.row([...autos, ...all]))
  }

  part(cut: Cut, pose: Pose, { offers = [], wears }: Wearing): string {
    const known = new Map<string, Shape[]>()
    const shapes = (body: number, swatch: string): Shape[] => {
      const key = `${body} ${swatch}`
      if (!known.has(key))
        known.set(key, cut(svgOf({ ...wears(swatch), color: BODIES[body]! }, pose)))
      return known.get(key)!
    }
    const model = shapes(0, "auto")
    const inkOf = (one: Shape[], at: number, stop: number): number => {
      if (one.length !== model.length) throw new Error("looks with different shapes")
      return inksOf(one[at]!.paint).at(stop)!
    }
    const toneOf = (at: number, stop: number): string =>
      this.tone(
        BODIES.map((_, body) => inkOf(shapes(body, "auto"), at, stop)),
        offers.length,
        (i, body) => inkOf(shapes(body, offers[i]!), at, stop)
      )
    const run = (detail: Detail): string => {
      const first = this.layers.length
      const all = model.flatMap((shape, at) =>
        layersOf(shape, detail).map((layer) => {
          const tones = layer.stops.map((stop) => toneOf(at, stop))
          const isOpaque = inksOf(shape.paint).every((ink) => (ink & 255) === 255)
          return { layer, tones, look: isOpaque && JSON.stringify([layer, tones]) }
        })
      )
      const isHidden = (i: number): boolean =>
        !!all[i]!.look && all.slice(i + 1).some(({ look }) => look === all[i]!.look)
      for (const [i, { layer, tones }] of all.entries()) if (!isHidden(i)) this.lay(layer, tones)
      return `Run { first: ${first}, end: ${this.layers.length} }`
    }
    const small = run(COARSE)
    return `Part { small: ${small}, large: ${pose === "idle" ? run(FINE) : small} }`
  }

  private lay({ corners, triangles }: Layer, [from, to]: string[]): void {
    const [corner, first] = [this.corners.length, this.triangles.length]
    this.corners.push(...corners)
    this.triangles.push(...triangles)
    this.layers.push(
      digits(corner, 3) + digits(first, 3) + digits(this.triangles.length, 3) + from + to
    )
  }

  text(): string {
    const corners = this.corners.map((value, i) => digits(i % 3 < 2 ? value + BELOW : value))
    return [
      `const CORNERS: str = "${corners.join("")}"`,
      `const TRIANGLES: str = "${this.triangles.map((value) => digits(value)).join("")}"`,
      `const INKS: str = "${this.inks.map((ink) => digits(ink, 5)).join("")}"`,
      `const LAYERS: str = "${this.layers.join("")}"`
    ].join("\n")
  }
}

const BELOW = 1500
const SIGNS = Array.from({ length: 92 }, (_, i) => String.fromCodePoint(35 + i)).filter(
  (sign) => !"$\\".includes(sign)
)
const digits = (value: number, count = 2): string => {
  const all = Array.from(
    { length: count },
    (_, i) => SIGNS[Math.floor(value / SIGNS.length ** (count - 1 - i)) % SIGNS.length]!
  )
  if (value < 0 || value >= SIGNS.length ** count) throw new Error(`too large a number: ${value}`)
  return all.join("")
}

const listOf = (name: string, type: string, rows: ReadonlyArray<string>): string =>
  `const ${name}: [${type}; ${rows.length}] = [\n    ${rows.join("\n    ")}\n]`
const names = (all: ReadonlyArray<{ readonly id: string }>): string[] =>
  all.map(({ id }) => `"${id}"`)

export const mascotTables = (): string => {
  const tables = new Tables()
  const plain: Wearing = { wears: () => ({}) }
  const poses = POSES.map((pose) => {
    const hat = wayTo(svgOf({ hat: "beanie" }, pose), "hat")
    return [
      `const ${pose.toUpperCase()}: Pose = Pose {`,
      `    shadow: ${tables.part(SHADOW, pose, plain)}, body: ${tables.part(BASE, pose, plain)}`,
      `    eye: ${tables.part(EYE, pose, plain)}, eye_at: (${middleOf(EYE(svgOf({}, pose)))
        .map((v) => v.toFixed(1))
        .join(", ")})`,
      `    over: ${tables.part(OVER, pose, plain)}, hat: Place { ${hat.map((v, i) => `${"abcdxy"[i]}: ${v.toFixed(5)}`).join(", ")} }`,
      "}"
    ].join("\n")
  })
  const itemsOf = (
    items: ReadonlyArray<ItemOption<string>>,
    cut: Cut,
    worn: ReadonlyArray<Pose>,
    part: "hat" | "eyewear"
  ): string[] =>
    items.map(({ id, swatches }) => {
      const wearing: Wearing = {
        offers: swatches,
        wears: (swatch) => ({ [part]: id, [`${part}Color`]: swatch })
      }
      const [idle, working = idle, asleep = idle, calling = idle, waiting = idle] = worn.map(
        (pose) => tables.part(cut, pose, wearing)
      )
      return `Item { id: "${id}", swatches: "${swatches.join(" ")}", idle: ${idle}, working: ${working}, asleep: ${asleep}, calling: ${calling}, waiting: ${waiting} }`
    })
  return [
    "/// The shapes and colors of packages/bot-mascot as triangles. Made by `bun run mascots:export-art`. Don't edit it.",
    "namespace client.mascot",
    "",
    listOf("BODIES", "str", names(botMascotColors)),
    ...poses,
    listOf("HATS", "Item", itemsOf(botMascotHats, HAT, ["idle"], "hat")),
    listOf("EYEWEAR", "Item", itemsOf(botMascotEyewear, EYEWEAR, POSES, "eyewear")),
    tables.text(),
    ""
  ].join("\n")
}
