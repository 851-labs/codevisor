import type { Draw, Icon } from "../source/icon.ts"
import { cut, penOf, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, mirrored, rotated } from "../source/shapes.ts"
import { cloud } from "./machines.ts"
import { exclamation, holding } from "./shared.ts"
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

const strokesOfLarge =
  (draw: Draw): Draw =>
  (pen) =>
    draw(penOf(pen.stroke * 0.83))

const unreachable = marked(online, "offline", "Offline", slash(at(3, 1.6), at(14.2, 12.8)))
const offline: Icon = { ...unreachable, large: { outlined: strokesOfLarge(unreachable.outlined) } }

const trunk = body({ left: 6, top: 1.8, right: 10, bottom: 5.8 }, 1, 1)
const leaves = [1.8, 10.2].map((left) =>
  body({ left, top: 10.2, right: left + 4, bottom: 14.2 }, 1, 1)
)
const wires = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 5.8), at(8, 8)]),
  ...pen.line([at(3.8, 10.2), at(3.8, 8, 1), at(12.2, 8, 1), at(12.2, 10.2)])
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

const PLUG = { width: 0.88 }
const PRONGS = [6, 10]
const SHOULDER = 2.5
const CORD_END = 0.9

interface Apart {
  readonly gap: number
  readonly depth: number
  readonly prong: number
  readonly edge: number
}

const plugged = (name: string, title: string, { gap, depth, prong, edge }: Apart): Icon => {
  const contact = 8 - gap
  const back = contact - depth
  const half = [
    at(contact, 3.6, edge),
    at(contact, 12.4, edge),
    at(back, 12.4, SHOULDER),
    at(back, 3.6, SHOULDER)
  ]
  const cord = [at(CORD_END, 8), at(back - 0.2, 8)]
  const halves =
    (way: "ring" | "solid"): Draw =>
    (pen) => [
      primary("plug", pen[way](half, PLUG), pen.line(cord)),
      secondary(
        "prongs",
        ...PRONGS.map((y) => pen.line([at(contact - 0.2, y), at(contact + prong, y)], PLUG))
      ),
      primary("socket", pen[way](mirrored(half), PLUG), pen.line(mirrored(cord)))
    ]
  return { name, title, outlined: halves("ring"), filled: halves("solid") }
}

const connected = plugged("connected", "Connected", { gap: 0, depth: 4.4, prong: 0, edge: 0.05 })
const disconnected: Icon = {
  ...plugged("disconnected", "Disconnected", { gap: 2.7, depth: 2.9, prong: 2.7, edge: 0.45 }),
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
  at(8, 1.2, 0.9),
  at(13.6, 3.4, 1.05),
  at(13.6, 9.4, 4.6),
  at(8, 14.9, 1.05),
  at(2.4, 9.4, 4.6),
  at(2.4, 3.4, 1.05)
]
const security = holding("security", "Security", crest, (pen) =>
  pen.line([at(5.5, 7.9), at(7.3, 9.8), at(10.7, 5.8)])
)

const securityAlert: Icon = {
  name: "security-alert",
  title: "Security warning",
  outlined: (pen) => [
    primary("shield", pen.ring(crest)),
    secondary("sign", exclamation(pen, 8, 4.6))
  ],
  filled: (pen) => [primary("shield", pen.solid(crest), cut(exclamation(pen, 8, 4.6)))]
}

const lockBody = body({ left: 2.7, top: 7.3, right: 13.3, bottom: 14.3 }, 1.5, 1.45)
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

const bow = circle(4.6, 8, 3.5)
const bit = (pen: Pen): Shape[] => [
  ...pen.line([at(8.1, 8), at(14.5, 8), at(14.5, 11.4)]),
  ...pen.line([at(11.5, 8), at(11.5, 10.8)])
]
const key: Icon = {
  name: "key",
  title: "Key",
  outlined: (pen) => [
    primary("bow", pen.ring(bow)),
    secondary("bit", bit(pen)),
    primary("eye", pen.plain(circle(4, 8, 0.95)))
  ],
  filled: (pen) => [
    primary("bow", pen.solid(bow), cut(pen.plain(circle(4, 8, 1.25)))),
    secondary("bit", bit(pen))
  ]
}

export const connections: ReadonlyArray<Icon> = [
  online,
  offline,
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
  key
]
