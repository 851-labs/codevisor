import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Layer, Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Command, Corner, Point } from "../source/polygon.ts"
import { EASE, arc, body, circle, mirrored, moved, rotated } from "../source/shapes.ts"
import { shrink } from "../source/stroke.ts"
import { cloud } from "./machines.ts"
import { exclamation } from "./shared.ts"
import { LOCKED, marked, slash } from "./states.ts"

const wave = (r: number): Corner[] => arc(8, 13, r, 224, 316)

const online: Icon = {
  name: "online",
  title: "Online",
  outlined: (pen) => [
    primary("source", pen.dot(8, 12.4, 1.4)),
    secondary("near", pen.line(wave(5.1))),
    secondary("far", pen.line(wave(8.9)))
  ]
}

const trunk = body({ left: 5.8, top: 1.8, right: 10.2, bottom: 5.6 }, 1.5, 1.1)
const leaves = [1.6, 10].map((left) =>
  body({ left, top: 10.4, right: left + 4.4, bottom: 14.2 }, 1.5, 1.1)
)
const wires = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 5.8), at(8, 8)]),
  ...pen.line([at(3.8, 10.2), at(3.8, 8, 1.2), at(12.2, 8, 1.2), at(12.2, 10.2)])
]

const network: Icon = {
  name: "network",
  title: "Network",
  outlined: (pen) => [
    primary("machines", pen.ring(trunk), ...leaves.map((leaf) => pen.ring(leaf))),
    secondary("wires", wires(pen))
  ],
  filled: (pen) => [
    primary("machines", pen.solid(trunk), ...leaves.map((leaf) => pen.solid(leaf))),
    secondary("wires", wires(pen))
  ]
}

const NODES = [
  { x: 8, y: 3.5 },
  { x: 3.2, y: 12 },
  { x: 12.8, y: 12 }
]

const connection: Icon = {
  name: "connection",
  title: "Connection",
  outlined: (pen) => [
    primary("nodes", ...NODES.map(({ x, y }) => pen.ring(circle(x, y, 1.8)))),
    secondary(
      "links",
      pen.line([at(6.9, 5.4), at(4.2, 10.2)]),
      pen.line([at(9.1, 5.4), at(11.8, 10.2)]),
      pen.line([at(5.2, 12), at(10.8, 12)])
    )
  ]
}

const CONTACT = 6.5
const plug = [at(CONTACT, 4.6, 1), at(CONTACT, 11.4, 1), at(1.8, 11.4, 3.3), at(1.8, 4.6, 3.3)]
const cord = [at(-1.4, 8), at(1.6, 8)]
const prongs = [6.3, 9.7].map((y) => [at(6.7, y), at(8.7, y)])

interface Plugged {
  readonly outlined: number
  readonly filled: (pen: Pen) => number
  readonly pulled: boolean
}

const plugged = (name: string, title: string, { outlined, filled, pulled }: Plugged): Icon => {
  const halves = (pen: Pen, apart: number, way: "ring" | "solid"): Layer[] => {
    const shift = 8 - CONTACT - apart
    const near = (points: ReadonlyArray<Corner>): Corner[] => rotated(moved(points, shift, 0), -45)
    const far = (points: ReadonlyArray<Corner>): Corner[] =>
      rotated(moved(mirrored(points), -shift, 0), -45)
    const teeth = secondary("prongs", ...prongs.map((prong) => pen.line(near(prong))))
    return [
      primary("plug", pen[way](near(plug)), pen.line(near(cord))),
      pulled ? teeth : { ...teeth, finish: hiddenAt(near([at(CONTACT, 8)])[0]!) },
      primary("socket", pen[way](far(plug)), pen.line(far(cord)))
    ]
  }
  return {
    name,
    title,
    outlined: (pen) => halves(pen, outlined, "ring"),
    filled: (pen) => halves(pen, filled(pen), "solid")
  }
}
const hiddenAt =
  (place: Point) =>
  (commands: ReadonlyArray<Command>): Command[] =>
    commands.map((c) => ({ ...c, points: c.points.map(() => place) }))

const connected = plugged("connected", "Connected", {
  outlined: 0,
  filled: (pen) => pen.stroke / 2 + 0.45,
  pulled: false
})
const disconnected: Icon = {
  ...plugged("disconnected", "Disconnected", { outlined: 2.1, filled: () => 2.1, pulled: true }),
  turnsFrom: connected
}

const link: Icon = {
  name: "link",
  title: "Link",
  outlined: (pen) => {
    const left = [at(6.8, 4.9), at(0.9, 4.9, 3.1), at(0.9, 11.1, 3.1), at(6.8, 11.1)]
    return [
      primary("links", pen.line(rotated(left, -45)), pen.line(rotated(mirrored(left), -45))),
      secondary("bar", pen.line(rotated([at(5.2, 8), at(10.8, 8)], -45)))
    ]
  }
}

const crest: Corner[] = [
  at(8, 1.2, 1.2),
  at(13.6, 3.4, 1.4),
  at(13.6, 9.4, 4.6),
  at(8, 14.9, 1.4),
  at(2.4, 9.4, 4.6),
  at(2.4, 3.4, 1.4)
]
const innerHalf = (): Corner[] => {
  const inner = shrink(crest, 1.75)
  const [peak, , , tip, low, high] = inner
  return [
    at(8, peak!.y + 0.1, 0.3),
    at(8, tip!.y - 0.1, 0.3),
    { ...low!, r: 3 },
    { ...high!, r: 0.6 }
  ]
}

const security: Icon = {
  name: "security",
  title: "Security",
  outlined: (pen) => [
    primary("shield", pen.ring(crest)),
    secondary("half", pen.plain(innerHalf()))
  ],
  filled: (pen) => [primary("shield", pen.solid(crest), cut(pen.plain(mirrored(innerHalf()))))]
}

const securityAlert: Icon = {
  name: "security-alert",
  title: "Security warning",
  outlined: (pen) => [
    primary("shield", pen.ring(crest)),
    secondary("sign", exclamation(pen, 8, 4.6))
  ],
  filled: (pen) => [primary("shield", pen.solid(crest), cut(exclamation(pen, 8, 4.6)))]
}

const lockBody = body({ left: 2.7, top: 7.3, right: 13.3, bottom: 14.3 }, 2, 1.9)
const lockWith = (name: string, title: string, shackle: ReadonlyArray<Corner>): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("shackle", pen.line(shackle)),
    primary("body", pen.ring(lockBody)),
    secondary("eye", pen.dot(8, 10.8, 1.2))
  ],
  filled: (pen) => [
    primary("shackle", pen.line(shackle)),
    primary("body", pen.solid(lockBody), cut(pen.plain(circle(8, 10.8, 1.3))))
  ]
})
const lock = lockWith("lock", "Locked", [
  at(4.8, 7.4),
  at(4.8, 1.6, 3.2),
  at(11.2, 1.6, 3.2),
  at(11.2, 7.4)
])
const lockOpen = lockWith("lock-open", "Not locked", [
  at(4.8, 7.4),
  at(4.8, 1.3, 3.2),
  at(11.2, 1.3, 3.2),
  at(11.2, 4.6)
])

const key: Icon = {
  name: "key",
  title: "Key",
  outlined: (pen) => [
    primary("bow", pen.ring(rotated(circle(3.8, 8, 3.2), -45))),
    secondary(
      "bit",
      pen.line(rotated([at(7.2, 8), at(15.4, 8)], -45)),
      pen.line(rotated([at(12, 8.2), at(12, 10.9)], -45)),
      pen.line(rotated([at(14.9, 8.2), at(14.9, 11.4)], -45))
    )
  ],
  filled: (pen) => [
    primary(
      "bow",
      pen.solid(rotated(circle(3.8, 8, 3.2), -45)),
      cut(pen.plain(rotated(circle(3.1, 8, 1.2), -45)))
    ),
    secondary(
      "bit",
      pen.line(rotated([at(7.2, 8), at(15.4, 8)], -45)),
      pen.line(rotated([at(12, 8.2), at(12, 10.9)], -45)),
      pen.line(rotated([at(14.9, 8.2), at(14.9, 11.4)], -45))
    )
  ]
}

const FINGERS = [
  { x: 4.7, top: 3.7 },
  { x: 7.1, top: 1.9 },
  { x: 9.5, top: 2.6 }
]
const fingers = (pen: Pen): Shape[] =>
  FINGERS.flatMap(({ x, top }) =>
    pen.line([at(x, 8.4), at(x, top, 1.2), at(x + 2.4, top, 1.2), at(x + 2.4, 8)])
  )
const palm = [
  at(11.9, 8),
  at(11.9, 4.9, 1.2),
  at(14.3, 4.9, 1.2),
  at(14.3, 14.5, 5.4, EASE),
  at(5.4, 14.5, 3.8),
  at(1.4, 9.2, 1.2),
  at(3.2, 7.9, 1.2),
  at(4.7, 10)
]
const solidHand = (pen: Pen): Shape[] => [
  ...[
    [4.9, 3.6],
    [7.5, 1.9],
    [10.1, 2.6],
    [12.7, 4.9]
  ].flatMap(([x, top]) => pen.line([at(x!, top!), at(x!, 9)], { width: 1.75, start: 1 })),
  ...pen.mass([
    at(3.95, 8, 0.2),
    at(13.65, 8, 0.2),
    at(13.65, 15.1, 5.2),
    at(5.2, 15.1, 3.8),
    at(1, 9.5, 1.1),
    at(2.7, 8.1, 1.1),
    at(3.95, 9.7)
  ])
]

const privacy: Icon = {
  name: "privacy",
  title: "Privacy",
  outlined: (pen) => [primary("hand", fingers(pen), pen.line(palm))],
  filled: (pen) => [primary("hand", solidHand(pen))]
}

export const connections: ReadonlyArray<Icon> = [
  online,
  marked(online, "offline", "Offline", slash(at(3.2, 1.6), at(14.4, 12.8))),
  network,
  connection,
  connected,
  disconnected,
  link,
  security,
  securityAlert,
  lock,
  { ...lockOpen, turnsFrom: lock },
  marked(cloud, "cloud-private", "Private cloud", LOCKED),
  key,
  privacy
]
