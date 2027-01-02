import { expect, it } from "vitest"

import { renderBotMascotSvg } from "../render-static.js"
import { layersOf } from "./layers.js"
import type { Layer } from "./mesh.js"
import { namesOf, shapesOf } from "./shapes.js"
import { readSvg, SAME } from "./svg.js"

const DETAIL = { loose: 0.05, least: 0, steps: 48 }

const meshed = (inside: string): Layer[] => {
  const svg = readSvg(`<svg xmlns="http://www.w3.org/2000/svg">${inside}</svg>`)
  return shapesOf(svg, namesOf(svg), SAME).flatMap((shape) => layersOf(shape, DETAIL))
}

const trianglesOf = ({ corners, triangles }: Layer) =>
  Array.from({ length: triangles.length / 4 }, (_, i) => ({
    points: [0, 1, 2].map((k) => {
      const at = triangles[i * 4 + k]! * 3
      return [corners[at]! / 10, corners[at + 1]! / 10] as const
    }),
    isInner: [0, 1, 2].map((k) => (triangles[i * 4 + 3]! >> k) % 2 === 1)
  }))

const areaOf = (layers: Layer[]): number =>
  layers
    .flatMap(trianglesOf)
    .map(({ points: [a, b, c] }) =>
      Math.abs((b![0] - a![0]) * (c![1] - a![1]) - (b![1] - a![1]) * (c![0] - a![0]))
    )
    .reduce((sum, twice) => sum + twice / 2, 0)

const sidesOf = (layer: Layer) => {
  const sides = trianglesOf(layer).flatMap(({ points, isInner }) =>
    points.map((p, i) => ({
      name: [p.join(), points[(i + 1) % 3]!.join()].toSorted().join(" "),
      isInner: isInner[i]!
    }))
  )
  return Map.groupBy(sides, ({ name }) => name)
}

it("fills a ring without a gap, and only its edges are soft", () => {
  const [ring] = meshed(
    '<circle cx="100" cy="100" r="40" fill="none" stroke="#123" stroke-width="10"/>'
  )

  expect(areaOf([ring!])).toBeCloseTo(Math.PI * (45 ** 2 - 35 ** 2), -1)
  for (const sides of sidesOf(ring!).values())
    expect(sides.length).toBe(sides.some(({ isInner }) => isInner) ? 2 : 1)
})

const shareAt = (one: Layer, y: number): number =>
  one.corners[one.corners.findIndex((v, i) => i % 3 === 1 && v === y * 10) + 1]!

it("shares every corner between the pieces of a shape that is cut on a slant", () => {
  const [letter] = meshed(
    '<path d="M5 5L60 8L12 47L70 55" fill="none" stroke="#000" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/>'
  )

  for (const sides of sidesOf(letter!).values())
    expect(sides.length).toBe(sides.some(({ isInner }) => isInner) ? 2 : 1)
})

it("fades from one color to the next along the way of a gradient", () => {
  const [layer, next] = meshed(
    '<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#f00"/><stop offset=".5" stop-color="#0f0"/><stop offset="1" stop-color="#00f"/></linearGradient><rect x="0" y="0" width="100" height="200" fill="url(#g)"/>'
  )
  expect([shareAt(layer!, 0), shareAt(layer!, 100)]).toEqual([0, 255])
  expect(Math.abs(shareAt(layer!, 50) - 127.5)).toBeLessThan(1)
  expect([shareAt(next!, 100), shareAt(next!, 200)]).toEqual([0, 255])
  expect([layer!.stops, next!.stops]).toEqual([
    [0, 1],
    [1, 2]
  ])
  expect(areaOf([layer!, next!])).toBeCloseTo(20000, 0)
})

it("keeps to what a clip and a mask leave", () => {
  const defs =
    '<clipPath id="c"><rect x="0" y="0" width="50" height="100"/></clipPath><mask id="m" maskUnits="userSpaceOnUse"><rect x="0" y="0" width="100" height="100" fill="#fff"/><rect x="0" y="0" width="100" height="30" fill="#000"/></mask>'

  const left = meshed(
    `${defs}<g clip-path="url(#c)"><rect x="0" y="0" width="100" height="100" mask="url(#m)"/></g>`
  )

  expect(areaOf(left)).toBeCloseTo(50 * 70, 0)
})

it("draws a stroke that is painted first as far as its outer edge, also below the shape", () => {
  const [stroke, fill] = meshed(
    '<rect x="10" y="10" width="40" height="40" fill="#fff" stroke="#000" stroke-width="4" paint-order="stroke"/>'
  )

  expect(areaOf([stroke!])).toBeCloseTo(44 * 44, 0)
  expect(areaOf([fill!])).toBeCloseTo(40 * 40, 0)
})

it("draws every dash of a line, and moves and turns what is in a group", () => {
  const [dashes] = meshed(
    '<g transform="translate(100 0) rotate(90) scale(2)"><path d="M0 0H30" fill="none" stroke="#000" stroke-width="2" stroke-dasharray="4 6"/></g>'
  )

  const xs = dashes!.corners.filter((_, i) => i % 3 === 0)
  expect(areaOf([dashes!])).toBeCloseTo(3 * 8 * 4, 0)
  expect([Math.min(...xs), Math.max(...xs)]).toEqual([980, 1020])
})

it("gives every corner of an outline one inner side, or its soft edge would show twice", () => {
  const [eye] = meshed('<ellipse cx="50" cy="50" rx="30" ry="20" fill="#000"/>')
  const inner = Array.from(sidesOf(eye!).keys()).filter((name) => name.includes("50,50"))

  expect(inner.length).toBe(eye!.corners.length / 3 - 1)
})

it("lets something blurred fade out around it", () => {
  const [soft] = meshed(
    '<filter id="f"><feGaussianBlur stdDeviation="4"/></filter><ellipse cx="50" cy="50" rx="20" ry="10" fill="#000" filter="url(#f)"/>'
  )
  const shares = soft!.corners.filter((_, i) => i % 3 === 2)

  expect(shares[0]).toBeLessThan(40)
  expect(Math.max(...shares)).toBe(255)
})

it("reads all that a dressed bot is made of", () => {
  const svg = readSvg(
    renderBotMascotSvg({
      hat: "crown",
      eyewear: "nightVision",
      mood: "working",
      viewBox: "0 0 500 500"
    })
  )
  const shapes = shapesOf(svg, namesOf(svg), SAME)
  const layers = shapes.map((shape) => layersOf(shape, { loose: 0.8, least: 12, steps: 12 }))

  expect(shapes.length).toBeGreaterThan(50)
  expect(layers.flat().every(({ corners }) => corners.every((v) => v > -500 && v < 5500))).toBe(
    true
  )
})
