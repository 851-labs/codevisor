import { centered } from "../source/center.ts"
import { curve, loop, tip, via } from "../source/curve.ts"
import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, flipped, lobes, mirrored, moved, rotated } from "../source/shapes.ts"
import { arrowUp, holding, shape, turned } from "./shared.ts"

const disc = circle(8, 8, 6)

const spark = (x: number, y: number, far: number, blunt = 24): Corner[] =>
  loop([
    tip(x, y - far, blunt - 90, 90 - blunt),
    tip(x + far, y, blunt, 180 - blunt),
    tip(x, y + far, 90 + blunt, -90 - blunt),
    tip(x - far, y, 180 + blunt, -blunt)
  ])

const bigSpark = spark(6.8, 9.2, 5.4)
const glint = spark(12.8, 3.2, 2.5, 14)
const ai: Icon = {
  name: "ai",
  title: "AI",
  outlined: (pen) => [primary("spark", pen.ring(bigSpark)), secondary("glint", pen.mass(glint))],
  filled: (pen) => [primary("spark", pen.solid(bigSpark)), secondary("glint", pen.mass(glint))]
}

const stick = [at(2.1, 13.9), at(7.4, 8.6)]
const wandGlints = [spark(3.6, 3.9, 2.1, 20), spark(12.9, 12.3, 2.2, 20)]
const wand: Icon = {
  name: "wand",
  title: "Wand",
  outlined: (pen) => [
    primary("stick", pen.line(stick, { width: 1.8 })),
    primary("spark", pen.ring(spark(10.8, 5.2, 3.75, 26))),
    secondary("glints", ...wandGlints.map((one) => pen.mass(one)))
  ],
  filled: (pen) => [
    primary("stick", pen.line(stick, { width: 1.8 })),
    primary("spark", pen.solid(spark(10.8, 5.2, 3.75, 26))),
    secondary("glints", ...wandGlints.map((one) => pen.mass(one)))
  ]
}

const wrench = rotated(
  [
    ...arc(8, 3.6, 3.7, -58, 62),
    at(9.7, 8, 0.45),
    at(9.7, 15.8, 1.3),
    at(6.3, 15.8, 1.3),
    at(6.3, 8, 0.45),
    ...arc(8, 3.6, 3.7, 118, 238),
    at(6.3, 3.9, 0.5),
    at(9.7, 3.9, 0.5)
  ],
  45
)

const hammerHead = [
  at(3.8, 1.9, 0.65),
  at(12.2, 1.9, 0.65),
  at(12.2, 5.9, 0.65),
  at(3.8, 5.9, 0.65)
]
const tilted = (points: ReadonlyArray<Corner>): Corner[] => rotated(points, 45, { x: 8, y: 8 })
const build = centered({
  name: "build",
  title: "Build and developer tools",
  outlined: (pen) => [
    primary("head", pen.ring(tilted(hammerHead))),
    primary("handle", pen.line(tilted([at(8, 6), at(8, 16.4)])))
  ],
  filled: (pen) => [
    primary("head", pen.solid(tilted(hammerHead))),
    primary("handle", pen.line(tilted([at(8, 7.6), at(8, 16.3)]), { width: 1.8 }))
  ]
})

const THIN = { width: 0.9 }
const shell = body({ left: 4.4, top: 5.5, right: 11.6, bottom: 14.3 }, 2.6, 3.5)
const bugHead = [at(5.6, 5.4), at(5.6, 2.2, 2.4), at(10.4, 2.2, 2.4), at(10.4, 5.4)]
const bugLegs = [
  [at(4.2, 7.9), at(1.6, 6.1)],
  [at(4.2, 10.1), at(1.2, 10.1)],
  [at(4.6, 12.2), at(1.9, 14.1)],
  [at(6.2, 2.6), at(4.9, 1.1)]
].flatMap((leg) => [leg, mirrored(leg)])
const legsOf = (pen: Pen): Shape[] => bugLegs.flatMap((leg) => pen.line(leg, THIN))
const bug: Icon = {
  name: "bug",
  title: "Debug",
  outlined: (pen) => [
    primary("shell", pen.ring(shell, THIN)),
    primary("head", pen.line(bugHead, THIN)),
    secondary("legs", legsOf(pen)),
    secondary("seam", pen.line([at(8, 8.4), at(8, 13.9)], THIN))
  ],
  filled: (pen) => [
    primary("shell", pen.solid(shell), cut(pen.line([at(8, 8), at(8, 13.4)], THIN))),
    primary(
      "head",
      pen.solid([at(5.9, 4.1), at(5.9, 2.2, 2.1), at(10.1, 2.2, 2.1), at(10.1, 4.1)])
    ),
    secondary("legs", legsOf(pen))
  ]
}

const abdomen = loop([via(8, 9, 0), via(9.5, 11.8, 90), via(8, 14.7, 180), via(6.5, 11.8, -90)])
const antLegs = [
  curve([via(7.3, 2.6, -100), via(5.3, 0.9, -170)]),
  [at(7.4, 6.4), at(4.4, 5.3), at(3.2, 3)],
  [at(7.2, 7), at(4.2, 7.3), at(1.8, 8.9)],
  [at(7.4, 7.6), at(4.4, 9.6), at(3.3, 13)]
].flatMap((leg) => [leg, mirrored(leg)])
const ant: Icon = {
  name: "ant",
  title: "Ant",
  outlined: (pen) => [
    primary("head", pen.dot(8, 3.7, 1.35)),
    primary("middle", pen.dot(8, 7, 0.95)),
    primary("tail", pen.mass(abdomen)),
    secondary("legs", ...antLegs.map((leg) => pen.line(leg, { width: 0.76 })))
  ]
}

const chart: Icon = {
  name: "chart",
  title: "Chart",
  outlined: (pen) => [
    secondary("axes", pen.line([at(1.9, 1.9), at(1.9, 14.1, 1.2), at(14.1, 14.1)])),
    primary("line", pen.line([at(4.9, 10.6), at(7.7, 7.2), at(10, 9.2), at(14, 3.9)]))
  ]
}

const flame = loop([
  tip(8.7, 1.3, -72, 50),
  via(13.2, 9.5, 90),
  via(8, 14.6, 180),
  via(2.8, 9.7, -90),
  tip(4.4, 5.5, -62, 66),
  via(6.5, 7.8, 0),
  via(8.1, 5.2, -88)
])

const leafShape = loop([
  tip(13.8, 2.2, -4, 94),
  via(12.6, 9.4, 112),
  via(4, 12, 225),
  via(6.6, 3.4, -22)
])
const vein = [at(1.8, 14.2), at(9.3, 6.7)]
const leaf: Icon = {
  name: "leaf",
  title: "Leaf",
  outlined: (pen) => [primary("leaf", pen.ring(leafShape)), secondary("stem", pen.line(vein))],
  filled: (pen) => [
    primary("leaf", pen.solid(leafShape), cut(pen.line([at(5.6, 10.4), at(9.6, 6.4)], THIN))),
    primary("stem", pen.line([at(1.8, 14.2), at(3.8, 12.2)]))
  ]
}

const plane = [at(14.6, 1.4, 0.55), at(9.9, 14.4, 0.55), at(7, 9, 0.4), at(1.6, 6.1, 0.55)]
const paperPlane: Icon = {
  name: "paper-plane",
  title: "Paper plane",
  outlined: (pen) => [
    primary("plane", pen.ring(plane)),
    secondary("fold", pen.line([at(7.2, 8.8), at(10.4, 5.6)]))
  ],
  filled: (pen) => [
    primary("plane", pen.solid(plane), cut(pen.line([at(7.6, 8.4), at(10.6, 5.4)])))
  ]
}

const goal: Icon = {
  name: "goal",
  title: "Goal",
  outlined: (pen) => [
    primary("ring", pen.ring(circle(8, 8, 6))),
    secondary("inner", pen.ring(circle(8, 8, 3.2))),
    primary("eye", pen.dot(8, 8, 1.05))
  ]
}

const firstStep = body({ left: 1.8, top: 1.8, right: 7, bottom: 7 }, 1.2, 1.2)
const lastStep = body({ left: 9, top: 9, right: 14.2, bottom: 14.2 }, 1.2, 1.2)
const between = [at(7.4, 4.4), at(11.6, 4.4, 1.2), at(11.6, 8.7)]
const workflow: Icon = {
  name: "workflow",
  title: "Workflow",
  outlined: (pen) => [
    primary("steps", pen.ring(firstStep), pen.ring(lastStep)),
    secondary("way", pen.line(between))
  ],
  filled: (pen) => [
    primary("steps", pen.solid(firstStep), pen.solid(lastStep)),
    secondary("way", pen.line(between))
  ]
}

const halfBrace = [at(6.2, 2), at(4.3, 2, 1.6), at(4.3, 8, 1.7), at(1.8, 8)]
const braces = [halfBrace, flipped(halfBrace)].flatMap((half) => [half, mirrored(half)])
const harness: Icon = {
  name: "harness",
  title: "Harness",
  outlined: (pen) => [
    primary("braces", ...braces.map((half) => pen.line(half))),
    secondary("eye", pen.dot(8, 8, 1.6))
  ]
}

const crown = [
  at(1.7, 3.6, 0.5),
  at(5, 7.3, 0.3),
  at(8, 1.9, 0.5),
  at(11, 7.3, 0.3),
  at(14.3, 3.6, 0.5),
  at(13.3, 13.2, 1.15),
  at(2.7, 13.2, 1.15)
]

const glass = circle(4.1, 10, 2.75)
const temple = [at(1.45, 9.4), at(2.7, 4.4, 1.1), at(4.6, 3.9)]
const eyewear: Icon = {
  name: "eyewear",
  title: "Eyewear",
  outlined: (pen) => [
    primary("glasses", pen.ring(glass), pen.ring(mirrored(glass))),
    primary("bridge", pen.line(arc(8, 10.4, 1.75, 222, 318))),
    secondary("temples", pen.line(temple), pen.line(mirrored(temple)))
  ],
  filled: (pen) => [
    primary("glasses", pen.solid(glass), pen.solid(mirrored(glass))),
    primary("bridge", pen.line(arc(8, 10.4, 1.75, 222, 318))),
    secondary("temples", pen.line(temple), pen.line(mirrored(temple)))
  ]
}

const calendar = body({ left: 2.1, top: 3.1, right: 13.9, bottom: 14.1 }, 2, 1.45)
const rings = (pen: Pen): Shape[] => [5.2, 10.8].flatMap((x) => pen.line([at(x, 1.2), at(x, 3)]))
const schedule: Icon = {
  name: "schedule",
  title: "Schedule",
  outlined: (pen) => [
    primary("page", pen.ring(calendar)),
    secondary("top", pen.line([at(2.4, 6.7), at(13.6, 6.7)]), rings(pen)),
    primary("eye", pen.dot(10.4, 10.6, 1.15))
  ],
  filled: (pen) => [
    primary(
      "page",
      pen.solid(calendar),
      cut(pen.line([at(4, 6.7), at(12, 6.7)])),
      cut(pen.dot(10.4, 10.6, 1.2))
    ),
    secondary("top", rings(pen))
  ]
}

const pinShape = lobes([
  { x: 8, y: 6.8, r: 5.1 },
  { x: 8, y: 14, r: 0.7 }
])

const rays = (pen: Pen): Shape[] =>
  Array.from({ length: 8 }, (_, i) => turned(pen.line([at(8, 1), at(8, 2.8)]), i * 45)).flat()
const light: Icon = {
  name: "light",
  title: "Light",
  outlined: (pen) => [primary("sun", pen.ring(circle(8, 8, 3))), secondary("rays", rays(pen))],
  filled: (pen) => [primary("sun", pen.solid(circle(8, 8, 3))), secondary("rays", rays(pen))]
}

const halfDark = 5.6
const appearance: Icon = {
  name: "appearance",
  title: "Light and dark",
  outlined: (pen) => [
    primary("frame", pen.ring(circle(8, 8, halfDark))),
    secondary("half", pen.plain(arc(8, 8, halfDark, 90, 270)))
  ]
}

const TIP = { ahead: 3.54, aside: 5.26, r: 0.5 }
const moon = moved(
  rotated(
    [
      ...arc(8, 8, 6, 75, 285).slice(1, -1),
      at(8 + TIP.ahead, 8 - TIP.aside, TIP.r),
      ...arc(12.7, 8, 4.9, 233, 127).slice(1, -1),
      at(8 + TIP.ahead, 8 + TIP.aside, TIP.r)
    ],
    -45
  ),
  -0.3,
  0.3
)

const numeral = (points: ReadonlyArray<Corner>) => (pen: Pen) => pen.line(points)
const one = [at(6.7, 6.3), at(8.4, 4.9, 0.3), at(8.4, 11.3)]
const two = [
  at(6.1, 6.7),
  at(6.1, 5, 1.7),
  at(9.9, 5, 1.7),
  at(9.9, 7.4, 0.75),
  at(6.3, 11.1, 0.3),
  at(10.2, 11.1)
]

const update = holding("update", "Update", disc, (pen) =>
  turned(arrowUp(pen, { x: 8, tip: 5, end: 11.4, reach: 2.9 }), 180)
)

export const things: ReadonlyArray<Icon> = [
  ai,
  wand,
  shape("tools", "Tools", wrench),
  build,
  bug,
  ant,
  chart,
  shape("flame", "Flame", flame),
  leaf,
  paperPlane,
  goal,
  workflow,
  harness,
  shape("headwear", "Headwear", crown),
  eyewear,
  schedule,
  holding("location", "Location", pinShape, (pen) => pen.dot(8, 6.7, 1.5)),
  light,
  shape("dark", "Dark", moon),
  appearance,
  holding("step-1", "First step", disc, numeral(one)),
  holding("step-2", "Second step", disc, numeral(two)),
  update
]
