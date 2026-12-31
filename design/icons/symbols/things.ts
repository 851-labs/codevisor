import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, mirrored, moved, rotated } from "../source/shapes.ts"
import { arrowUp, holding, shape, turned } from "./shared.ts"

const disc = circle(8, 8, 6)

const spark = (x: number, y: number, far: number): Corner[] => {
  const near = far * 0.3
  const [tip, hollow] = [far * 0.1, far * 0.32]
  return [
    at(x, y - far, tip),
    at(x + near, y - near, hollow),
    at(x + far, y, tip),
    at(x + near, y + near, hollow),
    at(x, y + far, tip),
    at(x - near, y + near, hollow),
    at(x - far, y, tip),
    at(x - near, y - near, hollow)
  ]
}

const ai: Icon = {
  name: "ai",
  title: "AI",
  outlined: (pen) => [
    primary("spark", pen.ring(spark(6.8, 9.2, 5.7))),
    secondary("glint", pen.mass(spark(13, 3.2, 2.9)))
  ],
  filled: (pen) => [
    primary("spark", pen.solid(spark(6.8, 9.2, 5.7))),
    secondary("glint", pen.mass(spark(13, 3.2, 2.9)))
  ]
}

const wand: Icon = {
  name: "wand",
  title: "Wand",
  outlined: (pen) => [
    primary("stick", pen.line([at(1.9, 14.1), at(8.2, 7.8)], { width: 1.7 })),
    primary("spark", pen.mass(spark(11, 5, 4.2))),
    secondary("glints", pen.mass(spark(4.4, 4.4, 2.1)), pen.mass(spark(12.8, 12, 2.1)))
  ]
}

const wrench = rotated(
  [
    ...arc(8, 3.6, 3.7, -58, 62),
    at(9.7, 8, 0.6),
    at(9.7, 15.8, 1.7),
    at(6.3, 15.8, 1.7),
    at(6.3, 8, 0.6),
    ...arc(8, 3.6, 3.7, 118, 238),
    at(6.3, 3.9, 0.9),
    at(9.7, 3.9, 0.9)
  ],
  45
)

const hammerHead = [at(3, 2.2, 1), at(10.6, 2.2, 0.8), at(13.4, 5.6, 0.5), at(3, 5.6, 1)]
const tilted = (points: ReadonlyArray<Corner>): Corner[] =>
  moved(rotated(points, 45, { x: 8, y: 7 }), 0.6, 1.3)
const build: Icon = {
  name: "build",
  title: "Build and developer tools",
  outlined: (pen) => [
    primary("head", pen.ring(tilted(hammerHead))),
    primary("handle", pen.line(tilted([at(7.6, 6.2), at(7.6, 16.4)])))
  ],
  filled: (pen) => [
    primary("head", pen.solid(tilted(hammerHead))),
    primary("handle", pen.line(tilted([at(7.6, 7.6), at(7.6, 16.2)]), { width: 1.8 }))
  ]
}

const shell = body({ left: 4.1, top: 5.5, right: 11.9, bottom: 14.3 }, 2.6, 3.7)
const bugHead = [at(5.4, 3.9, 0.4), at(5.9, 1.2, 1.9), at(10.1, 1.2, 1.9), at(10.6, 3.9, 0.4)]
const bugLegs = (pen: Pen): Shape[] => {
  const legs = [
    [at(3.8, 7.6), at(1.9, 6.9, 0.5), at(1.6, 5)],
    [at(3.5, 9.8), at(1.1, 9.8)],
    [at(3.8, 11.8), at(1.9, 12.6, 0.5), at(1.6, 14.4)]
  ]
  return legs.flatMap((leg) => [...pen.line(leg), ...pen.line(mirrored(leg))])
}
const bug: Icon = {
  name: "bug",
  title: "Debug",
  outlined: (pen) => [
    primary("shell", pen.ring(shell)),
    primary("head", pen.mass(bugHead)),
    secondary("legs", bugLegs(pen)),
    secondary("seam", pen.line([at(8, 5.8), at(8, 13.8)]))
  ],
  filled: (pen) => [
    primary("shell", pen.solid(shell), cut(pen.line([at(8, 6.4), at(8, 13.4)]))),
    primary("head", pen.mass(bugHead)),
    secondary("legs", bugLegs(pen))
  ]
}

const feelers = [at(5, 0.9), at(6.6, 1.7, 0.5), at(7, 3.2)]
const antLegs = [
  [at(6.7, 7), at(3.8, 6.2, 0.8), at(3.2, 3.9)],
  [at(6.6, 7.9), at(2.3, 7.9)],
  [at(6.7, 8.8), at(3.8, 9.7, 0.8), at(3.2, 13.6)]
]
const ant: Icon = {
  name: "ant",
  title: "Ant",
  outlined: (pen) => [
    primary("head", pen.dot(8, 4, 1.7)),
    primary("middle", pen.dot(8, 7.9, 1.4)),
    primary("tail", pen.mass(body({ left: 5.7, top: 9.9, right: 10.3, bottom: 15.3 }, 2.2, 2.2))),
    secondary(
      "legs",
      ...[feelers, ...antLegs].flatMap((leg) => [pen.line(leg), pen.line(mirrored(leg))])
    )
  ]
}

const chart: Icon = {
  name: "chart",
  title: "Chart",
  outlined: (pen) => [
    secondary("axes", pen.line([at(1.9, 1.9), at(1.9, 14.1, 1.6), at(14.1, 14.1)])),
    primary("line", pen.line([at(4.9, 10.6), at(7.7, 7.2), at(10, 9.2), at(14, 3.9)]))
  ]
}

const flame = [
  at(8.3, 0.4, 0.8),
  at(9.3, 4.2, 2.6),
  at(13.3, 7.2, 3),
  at(13, 14.7, 5.2),
  at(3, 14.7, 5.2),
  at(2.7, 8.1, 2.4),
  at(4.7, 5.6, 0.5),
  at(6, 7.9, 0.9),
  at(6.7, 4.1, 2.2)
]

const leafShape = [at(13.7, 2.3, 0.9), at(14.1, 13.2, 6.6), at(3, 13.2, 3.6), at(3, 3.4, 5.4)]
const leaf: Icon = {
  name: "leaf",
  title: "Leaf",
  outlined: (pen) => [
    primary("leaf", pen.ring(leafShape)),
    secondary("stem", pen.line([at(1.7, 14.5), at(9.4, 6.8)]))
  ],
  filled: (pen) => [
    primary("leaf", pen.solid(leafShape), cut(pen.line([at(5.2, 11), at(9.6, 6.6)]))),
    primary("stem", pen.line([at(1.7, 14.5), at(3.6, 12.6)]))
  ]
}

const plane = [at(14.6, 1.4, 0.9), at(9.9, 14.4, 0.9), at(7, 9, 0.5), at(1.6, 6.1, 0.9)]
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

const firstStep = body({ left: 1.7, top: 1.8, right: 7.1, bottom: 7 }, 1.7, 1.2)
const lastStep = body({ left: 8.9, top: 9, right: 14.3, bottom: 14.2 }, 1.7, 1.2)
const between = [at(7.4, 4.4), at(11.6, 4.4, 1.6), at(11.6, 8.7)]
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

const brace = [
  at(5.6, 2),
  at(3.5, 2, 1.7),
  at(3.5, 6.9, 1),
  at(1.3, 8, 0.5),
  at(3.5, 9.1, 1),
  at(3.5, 14, 1.7),
  at(5.6, 14)
]
const harness: Icon = {
  name: "harness",
  title: "Harness",
  outlined: (pen) => [
    primary("braces", pen.line(brace), pen.line(mirrored(brace))),
    secondary("eye", pen.dot(8, 8, 1.6))
  ]
}

const crown = [
  at(1.7, 3.6, 0.8),
  at(5, 7.3, 0.3),
  at(8, 1.9, 0.8),
  at(11, 7.3, 0.3),
  at(14.3, 3.6, 0.8),
  at(13.3, 13.2, 1.5),
  at(2.7, 13.2, 1.5)
]

const glass = body({ left: 1.4, top: 5.3, right: 6.6, bottom: 11.2 }, 2, 2.5)
const eyewear: Icon = {
  name: "eyewear",
  title: "Eyewear",
  outlined: (pen) => [
    primary("glasses", pen.ring(glass), pen.ring(mirrored(glass))),
    primary("bridge", pen.line([at(6.8, 7.4), at(8, 6.6, 1.2), at(9.2, 7.4)]))
  ],
  filled: (pen) => [
    primary("glasses", pen.solid(glass), pen.solid(mirrored(glass))),
    primary("bridge", pen.line([at(6.8, 7.4), at(8, 6.6, 1.2), at(9.2, 7.4)]))
  ]
}

const calendar = body({ left: 2.1, top: 3.1, right: 13.9, bottom: 14.1 }, 2.6, 1.9)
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

const pinShape = [...arc(8, 6.7, 5.1, 150, 390), at(8, 16.2, 1.6)]

const rays = (pen: Pen): Shape[] =>
  Array.from({ length: 8 }, (_, i) => turned(pen.line([at(8, 1), at(8, 2.8)]), i * 45)).flat()
const light: Icon = {
  name: "light",
  title: "Light",
  outlined: (pen) => [primary("sun", pen.ring(circle(8, 8, 3))), secondary("rays", rays(pen))],
  filled: (pen) => [primary("sun", pen.solid(circle(8, 8, 3))), secondary("rays", rays(pen))]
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
  at(9.9, 7.4, 1),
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
  holding("step-1", "First step", disc, numeral(one)),
  holding("step-2", "Second step", disc, numeral(two)),
  update
]
