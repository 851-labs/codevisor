import type { Command, Point } from "../source/polygon.ts"
import { readPath } from "./path.ts"
import type { Element } from "./xml.ts"

const ROUND = 0.5522847498

export const shapeOf = ({ tag, attributes }: Element): Command[] => {
  const number = (name: string): number => Number.parseFloat(attributes[name] ?? "0")
  if (tag === "path") return readPath(attributes["d"] ?? "")
  if (tag === "circle") return oval(number("cx"), number("cy"), number("r"), number("r"))
  if (tag === "ellipse") return oval(number("cx"), number("cy"), number("rx"), number("ry"))
  if (tag === "polygon") return straight(attributes["points"] ?? "", true)
  if (tag === "polyline") return straight(attributes["points"] ?? "", false)
  if (tag === "line")
    return [
      { letter: "M", points: [{ x: number("x1"), y: number("y1") }] },
      { letter: "L", points: [{ x: number("x2"), y: number("y2") }] }
    ]
  if (tag === "rect") {
    const [w, h] = [number("width"), number("height")]
    const rx = Math.min(number(attributes["rx"] ? "rx" : "ry"), w / 2)
    const ry = Math.min(number(attributes["ry"] ? "ry" : "rx"), h / 2)
    return rectangle(number("x"), number("y"), w, h, rx, ry)
  }
  return []
}

const straight = (source: string, closes: boolean): Command[] => {
  const values = (source.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number)
  const points = Array.from({ length: Math.floor(values.length / 2) }, (_, i) => ({
    x: values[i * 2]!,
    y: values[i * 2 + 1]!
  }))
  const lines = points.map((p, i): Command => ({ letter: i ? "L" : "M", points: [p] }))
  return closes ? [...lines, { letter: "Z", points: [] }] : lines
}

const oval = (x: number, y: number, rx: number, ry: number): Command[] => {
  const turns = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1]
  ] as const
  const place = (across: number, down: number): Point => ({ x: x + across * rx, y: y + down * ry })
  return [
    { letter: "M", points: [place(1, 0)] },
    ...turns.map(([a, b], i): Command => {
      const [c, d] = turns[(i + 1) % 4]!
      return {
        letter: "C",
        points: [
          place(a + c * ROUND, b + d * ROUND),
          place(c + a * ROUND, d + b * ROUND),
          place(c, d)
        ]
      }
    }),
    { letter: "Z", points: [] }
  ]
}

const rectangle = (
  x: number,
  y: number,
  w: number,
  h: number,
  rx: number,
  ry: number
): Command[] => {
  const corners = [
    [x, y, 1, 1],
    [x + w, y, -1, 1],
    [x + w, y + h, -1, -1],
    [x, y + h, 1, -1]
  ] as const
  if (!rx || !ry)
    return [
      ...corners.map(([left, top], i): Command => ({
        letter: i ? "L" : "M",
        points: [{ x: left, y: top }]
      })),
      { letter: "Z", points: [] }
    ]
  const turns = corners.map(([cx, cy, sx, sy], i): readonly [Point, Point, Point, Point] => {
    const side = { x: cx, y: cy + sy * ry }
    const sideHandle = { x: cx, y: cy + sy * ry * (1 - ROUND) }
    const top = { x: cx + sx * rx, y: cy }
    const topHandle = { x: cx + sx * rx * (1 - ROUND), y: cy }
    return i % 2 ? [top, topHandle, sideHandle, side] : [side, sideHandle, topHandle, top]
  })
  return [
    { letter: "M", points: [turns[0]![3]] },
    ...turns.slice(1).flatMap(([a, b, c, d]): Command[] => [
      { letter: "L", points: [a] },
      { letter: "C", points: [b, c, d] }
    ]),
    { letter: "L", points: [turns[0]![0]] },
    { letter: "C", points: turns[0]!.slice(1) },
    { letter: "Z", points: [] }
  ]
}
