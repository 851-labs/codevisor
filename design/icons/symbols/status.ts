import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { LineStyle, Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, circle, mirrored } from "../source/shapes.ts"
import { crossed, exclamation, holding, question, shape, tile, turned } from "./shared.ts"
import { marked } from "./states.ts"

const disc = circle(8, 8, 6)

const unchecked: Icon = {
  name: "unchecked",
  title: "Not done",
  outlined: (pen) => [primary("frame", pen.ring(disc))]
}
const checkbox: Icon = {
  name: "checkbox",
  title: "Not chosen",
  outlined: (pen) => [primary("frame", pen.ring(tile))]
}

const tick = (pen: Pen): Shape[] => pen.line([at(4.9, 8.3), at(7.1, 10.6), at(11.2, 5.6)])

const ticked = (base: Icon, name: string, title: string, frame: ReadonlyArray<Corner>): Icon => {
  const grown = marked(base, name, title, {
    name: "sign",
    grownFrom: at(4.9, 8.3),
    draw: tick
  })
  return { ...grown, filled: (pen) => [primary("frame", pen.solid(frame), cut(tick(pen)))] }
}

const dashed = (pen: Pen, r: number, reach: number, style?: LineStyle): Shape[] =>
  Array.from({ length: 8 }, (_, i) => i * 45).flatMap((middle) =>
    pen.line(arc(8, 8, r, middle - reach, middle + reach), style)
  )
const pending: Icon = {
  name: "pending",
  title: "Not started",
  outlined: (pen) => [primary("dashes", dashed(pen, 6, 13.5))]
}

const yes = [at(5.1, 8.2), at(7.1, 10.3), at(10.9, 5.7)]
const approval: Icon = {
  name: "approval",
  title: "Needs an approval",
  outlined: (pen) => [
    primary("dashes", dashed(pen, 6.1, 15.2, { width: 1.06 })),
    primary("sign", pen.line(yes, { width: 1.1 }))
  ],
  filled: (pen) => [
    primary("dashes", dashed(pen, 6.2, 14.8, { width: 1.35 })),
    primary("sign", pen.line(yes, { width: 1.45 }))
  ]
}

const inProgress: Icon = {
  name: "in-progress",
  title: "In progress",
  outlined: (pen) => [
    primary("frame", pen.ring(disc)),
    secondary("part", pen.plain([...arc(8, 8, 3.5, -90, 30), at(8, 8)]))
  ]
}

const letterI = (pen: Pen): Shape[] => [
  ...pen.dot(8, 4.9, 0.85),
  ...pen.line([at(8, 7.4), at(8, 11.3)], { width: 1.1 })
]
const bars = (pen: Pen): Shape[] => [
  ...pen.line([at(6.2, 5.7), at(6.2, 10.3)], { width: 1.35 }),
  ...pen.line([at(9.8, 5.7), at(9.8, 10.3)], { width: 1.35 })
]

const bolt = [
  at(10.2, 0.2, 0.4),
  at(2.3, 9.4, 0.5),
  at(7.6, 9.4, 0.2),
  at(5.8, 15.8, 0.4),
  at(13.7, 6.6, 0.5),
  at(8.4, 6.6, 0.2)
]
const smallBolt = bolt.map((p) => at(8 + (p.x - 8) * 0.58, 8 + (p.y - 8) * 0.58, 0.3))

const triangle = [at(8, 0.9, 1.5), at(15.4, 13.8, 1.5), at(0.6, 13.8, 1.5)]

const glassSide = [
  at(11.4, 2),
  at(11.4, 5.5, 1.4),
  at(9.1, 8, 0.5),
  at(11.4, 10.5, 1.4),
  at(11.4, 14)
]
const sand = [at(5.6, 14.1), at(8, 10.9, 0.7), at(10.4, 14.1)]

const waiting: Icon = {
  name: "waiting",
  title: "Waiting",
  outlined: (pen) => [
    primary(
      "glass",
      pen.line(glassSide),
      pen.line(mirrored(glassSide)),
      pen.line([at(3.4, 1.9), at(12.6, 1.9)]),
      pen.line([at(3.4, 14.1), at(12.6, 14.1)])
    ),
    secondary("sand", pen.plain(sand))
  ]
}

const clockHands = (pen: Pen): Shape[] => pen.line([at(8, 4.4), at(8, 8.2), at(10.7, 9.8)])

const face = circle(8, 9.2, 5.1)
const hand = [at(8, 6.1), at(8, 9.8)]
const crown = (pen: Pen): Shape[] => [
  ...pen.line([at(6, 1.4), at(10, 1.4)]),
  ...pen.line([at(8, 1.4), at(8, 4)]),
  ...pen.line([at(11.8, 5.4), at(13.1, 4.1)])
]
const timer: Icon = {
  name: "timer",
  title: "Timer",
  outlined: (pen) => [
    primary("face", pen.ring(face)),
    secondary("hand", pen.line(hand)),
    primary("crown", crown(pen))
  ],
  filled: (pen) => [
    primary("face", pen.solid(face), cut(pen.line(hand))),
    primary("crown", crown(pen))
  ]
}

const scale = arc(8, 9, 6.2, 145, 395)
const needle = (degrees: number) => (pen: Pen) =>
  turned(pen.line([at(8, 9), at(8, 5)]), degrees, { x: 8, y: 9 })

const gaugeAt = (name: string, title: string, degrees: number): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("scale", pen.line(scale)),
    secondary("needle", needle(degrees)(pen)),
    secondary("hub", pen.dot(8, 9, 1.35))
  ]
})
const gauge = gaugeAt("gauge", "Usage", 0)

const dot: Icon = {
  name: "dot",
  title: "Dot",
  outlined: (pen) => [primary("dot", pen.dot(8, 8, 2.6))]
}

export const status: ReadonlyArray<Icon> = [
  unchecked,
  ticked(unchecked, "complete", "Complete", disc),
  checkbox,
  ticked(checkbox, "checkbox-on", "Chosen", tile),
  pending,
  approval,
  inProgress,
  holding("failed", "Failed", disc, (pen) => turned(crossed(pen, 8, 8, 3.4), 45)),
  holding("cancelled", "Cancelled", disc, (pen) => pen.line([at(4.9, 11.1), at(11.1, 4.9)])),
  holding("blocked", "Blocked", disc, (pen) => pen.line([at(3.8, 3.8), at(12.2, 12.2)])),
  holding("paused", "Paused", disc, bars),
  holding("removed", "Remove", disc, (pen) => pen.line([at(4.9, 8), at(11.1, 8)])),
  holding("added", "Add this", disc, (pen) => crossed(pen, 8, 8, 3.2)),
  holding("info", "Information", disc, letterI),
  holding("help", "Help", disc, (pen) => question(pen, 8, 4.7)),
  holding("error", "Error", disc, (pen) => exclamation(pen, 8, 4.7)),
  holding("alert", "Warning", triangle, (pen) => exclamation(pen, 8, 5.4)),
  shape("working", "Working", bolt),
  holding("status", "Status", disc, (pen) => pen.plain(smallBolt)),
  waiting,
  holding("clock", "Time", disc, clockHands),
  timer,
  gauge,
  { ...gaugeAt("gauge-full", "Usage at its limit", 105), turnsFrom: gauge },
  dot
]
