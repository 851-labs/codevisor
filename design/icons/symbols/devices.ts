import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, body, circle, mirrored } from "../source/shapes.ts"
import type { Box } from "../source/shapes.ts"
import { grow, shrink } from "../source/stroke.ts"
import { DETAIL, headAt, shape } from "./shared.ts"
import { off, slash } from "./states.ts"

const withDetail = (
  name: string,
  title: string,
  frame: ReadonlyArray<Corner>,
  inside: (pen: Pen) => Shape[],
  outside: (pen: Pen) => Shape[] = () => []
): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("frame", pen.ring(frame)),
    secondary("inside", inside(pen)),
    primary("outside", outside(pen))
  ],
  filled: (pen) => [
    primary("frame", pen.solid(frame), cut(inside(pen))),
    primary("outside", outside(pen))
  ]
})

const screen = body({ left: 1.2, top: 2, right: 14.8, bottom: 11 }, 1.55, 1.2)
const stand = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 11), at(8, 13.8)], { width: 1.5 }),
  ...pen.line([at(5.1, 14.1), at(10.9, 14.1)], { width: 0.9 })
]
const nothing = (): Shape[] => []

const glass = body({ left: 1.2, top: 2, right: 14.8, bottom: 10.4 }, 1.55, 0.9)
const FRAME = 0.84
const monitor = (name: string, title: string, inside: (pen: Pen) => Shape[]): Icon => ({
  ...withDetail(name, title, screen, inside, stand),
  outlined: (pen) => [
    primary(
      "frame",
      pen.plain(grow(screen, (pen.stroke * FRAME) / 2)),
      cut(pen.plain(shrink(glass, (pen.stroke * FRAME) / 2)))
    ),
    secondary("inside", inside(pen)),
    primary("outside", stand(pen))
  ],
  shade: { percent: 32, draw: (pen) => pen.plain(glass) }
})

const desktop = monitor("desktop", "Desktop computer", nothing)
const desktopAlert = monitor("desktop-alert", "Desktop can’t be shown", (pen) => [
  ...pen.line([at(8, 3.6), at(8, 5.7)]),
  ...pen.dot(8, 7.6, 0.75)
])

const lowBox = body({ left: 1.6, top: 6, right: 14.4, bottom: 11.6 }, 1.9, 1.35)
const studio = body({ left: 1, top: 4.3, right: 15, bottom: 11.7 }, 1.6, 1.4)
const studioPorts = (pen: Pen): Shape[] => [
  ...[4.1, 6.1].flatMap((x) => pen.line([at(x, 8.1), at(x, 9.7)], { width: DETAIL })),
  ...pen.dot(11.9, 8.9, 0.8)
]

const allInOne = body({ left: 1.3, top: 1.7, right: 14.7, bottom: 11.3 }, 2, 1.5)
const allInOneGlass = body({ left: 1.3, top: 1.7, right: 14.7, bottom: 8.5 }, 2, 0.3)
const chin = (pen: Pen): Shape[] => pen.line([at(1.5, 8.5), at(14.5, 8.5)], { width: 0.92 })
const post = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 11.3), at(8, 14)]),
  ...pen.line([at(5, 14.1), at(11, 14.1)])
]

const tower = body({ left: 3.4, top: 1.6, right: 12.6, bottom: 14.4 }, 2.05, 1.35)
const standing = body({ left: 3.2, top: 1.6, right: 12.8, bottom: 13 }, 1.9, 1.45)
const HOLES = [
  { y: 4.6, across: [5.5, 8, 10.5] },
  { y: 7.1, across: [6.75, 9.25] },
  { y: 9.6, across: [5.5, 8, 10.5] }
]
const grille = (pen: Pen): Shape[] =>
  HOLES.flatMap(({ y, across }) => across.flatMap((x) => pen.dot(x, y, 0.72)))
const feet = (pen: Pen): Shape[] => [5.5, 10.5].flatMap((x) => pen.line([at(x, 13.2), at(x, 15)]))
const drives = (pen: Pen): Shape[] => [
  ...pen.line([at(5.9, 4.6), at(10.1, 4.6)], { width: DETAIL }),
  ...pen.line([at(5.9, 7), at(10.1, 7)], { width: DETAIL }),
  ...pen.dot(8, 11.2, 1.1)
]

const phone = withDetail(
  "phone",
  "Phone",
  body({ left: 4, top: 1.4, right: 12, bottom: 14.6 }, 1.9, 1.65),
  (pen) => pen.line([at(6.95, 12.35), at(9.05, 12.35)])
)
const tablet = withDetail(
  "tablet",
  "Tablet",
  body({ left: 2.6, top: 1.6, right: 13.4, bottom: 14.4 }, 1.9, 1.6),
  (pen) => pen.line([at(6.4, 11.8), at(9.6, 11.8)])
)

const closedFold = [at(3.3, 1.9, 0.3), at(12.7, 1.9, 2.3), at(12.7, 14.1, 2.3), at(3.3, 14.1, 0.3)]
const halfFold = [
  at(1.1, 3.1, 1.5),
  at(8, 4.3, 1),
  at(14.9, 3.1, 1.5),
  at(14.9, 12.9, 1.5),
  at(8, 11.7, 1),
  at(1.1, 12.9, 1.5)
]
const flatFold = body({ left: 1.1, top: 3.1, right: 14.9, bottom: 12.9 }, 2, 2)
const chosenFold = (icon: Icon, inside: ReadonlyArray<Corner>): Icon => ({
  ...icon,
  shade: { percent: 18, draw: (pen) => pen.plain(inside) }
})

const strap = (y: number, edge: number): Corner[] => [
  at(5.6, y),
  at(6.1, edge, 0.6),
  at(9.9, edge, 0.6),
  at(10.4, y)
]
const watch: Icon = {
  name: "watch",
  title: "Watch",
  outlined: (pen) => [
    primary("face", pen.ring(circle(8, 8, 4.4))),
    secondary("straps", pen.line(strap(4, 1.3)), pen.line(strap(12, 14.7))),
    secondary("hands", pen.line([at(8, 6), at(8, 8.1), at(9.5, 9)], { width: DETAIL }))
  ]
}

const tv = withDetail(
  "tv",
  "TV",
  body({ left: 1.2, top: 2.6, right: 14.8, bottom: 11.5 }, 2.05, 1.2),
  nothing,
  (pen) => pen.line([at(4.4, 14), at(11.6, 14)])
)

const goggles = [
  at(1.1, 4.2, 2.35, EASE),
  at(14.9, 4.2, 2.35, EASE),
  at(14.9, 11.7, 2.8),
  at(10.2, 11.7, 1.2),
  at(8, 9.3, 1),
  at(5.8, 11.7, 1.2),
  at(1.1, 11.7, 2.8)
]

const smallScreen = [
  at(8.2, 10.6),
  at(1.9, 10.6, 0.9),
  at(1.9, 2.7, 1.9, EASE),
  at(13.1, 2.7, 1.65),
  at(13.1, 5.1)
]
const pocket = body({ left: 10.6, top: 6.7, right: 15, bottom: 14.1 }, 1.3, 1.15)
const allDevices: Icon = {
  name: "devices",
  title: "Your devices",
  outlined: (pen) => [
    primary("laptop", pen.line(smallScreen), pen.line([at(0.7, 13.5), at(8.2, 13.5)])),
    secondary("phone", pen.ring(pocket))
  ]
}

const chip = body({ left: 3.6, top: 3.6, right: 12.4, bottom: 12.4 }, 1.5, 1.3)
const pins = (pen: Pen): Shape[] =>
  [6.2, 9.8].flatMap((place) => [
    ...pen.line([at(place, 1.2), at(place, 3.4)], { width: DETAIL }),
    ...pen.line([at(place, 12.6), at(place, 14.8)], { width: DETAIL }),
    ...pen.line([at(1.2, place), at(3.4, place)], { width: DETAIL }),
    ...pen.line([at(12.6, place), at(14.8, place)], { width: DETAIL })
  ])
const core = body({ left: 6.4, top: 6.4, right: 9.6, bottom: 9.6 }, 0.6, 0.6)

const stick = body({ left: 1.4, top: 3.5, right: 14.6, bottom: 10.5 }, 1.35, 0.8)
const chips = (pen: Pen): Shape[] =>
  [4.7, 8, 11.3].flatMap((x) => pen.line([at(x, 5.7), at(x, 8.3)], { width: 1.5 }))
const teeth = (pen: Pen): Shape[] =>
  [3.5, 6.5, 9.5, 12.5].flatMap((x) => pen.line([at(x, 10.7), at(x, 13.2)]))

const boxed = ({ left, top, right, bottom }: Box, seam: number, lean: number): Corner[] => [
  at(left, seam, 0.9),
  at(left + lean, top, 1.1),
  at(right - lean, top, 1.1),
  at(right, seam, 0.9),
  at(right, bottom, 1.45, EASE),
  at(left, bottom, 1.45, EASE)
]

const drive = boxed({ left: 1.7, top: 2.8, right: 14.3, bottom: 13.4 }, 8.4, 2.1)
const driveSeam = [at(1.9, 8.4), at(14.1, 8.4)]
const driveTop = [at(1.5, 7.6, 0.45), at(3.5, 2.25, 1.4), at(12.5, 2.25, 1.4), at(14.5, 7.6, 0.45)]
const driveFront = body({ left: 1.15, top: 8.6, right: 14.85, bottom: 13.95 }, 0.45, 1.9)
const disk: Icon = {
  name: "disk",
  title: "Disk",
  outlined: (pen) => [
    primary("drive", pen.ring(drive)),
    secondary("seam", pen.line(driveSeam)),
    secondary("eye", pen.dot(11.3, 10.9, 0.85))
  ],
  filled: (pen) => [
    primary("top", pen.mass(driveTop)),
    primary("front", pen.mass(driveFront), cut(pen.plain(circle(11.3, 10.9, 1.05))))
  ]
}
const externalDisk = withDetail(
  "disk-external",
  "External disk",
  body({ left: 2.8, top: 1.7, right: 13.2, bottom: 14.3 }, 2.05, 1.45),
  (pen) => [
    ...pen.line([at(5.4, 11.3), at(8.2, 11.3)], { width: DETAIL }),
    ...pen.dot(10.6, 11.3, 0.9)
  ]
)
const networkDisk = withDetail(
  "disk-network",
  "Network disk",
  body({ left: 2, top: 1.9, right: 14, bottom: 7.7 }, 1.8, 1.2),
  (pen) => pen.dot(10.9, 4.8, 0.9),
  (pen) => [
    ...pen.line([at(8, 7.9), at(8, 11.4)]),
    ...pen.line([at(1.8, 13), at(14.2, 13)]),
    ...pen.dot(8, 13, 1.7)
  ]
)

const keysAt = (pen: Pen, y: number): Shape[] =>
  [4.2, 6.75, 9.25, 11.8].flatMap((x) => pen.dot(x, y, 0.66))
const keyboard = withDetail(
  "keyboard",
  "Keyboard",
  body({ left: 1.4, top: 3.5, right: 14.6, bottom: 12.5 }, 2, 1.45),
  (pen) => [...keysAt(pen, 6.5), ...pen.line([at(4.2, 9.5), at(11.8, 9.5)], { width: 0.95 })]
)
const keyboardHide = withDetail(
  "keyboard-hide",
  "Hide the keyboard",
  body({ left: 1.4, top: 1.4, right: 14.6, bottom: 9.8 }, 1.9, 1.35),
  (pen) => [...keysAt(pen, 4.2), ...pen.line([at(4.2, 7.1), at(11.8, 7.1)], { width: 0.95 })],
  (pen) => pen.line([at(5.4, 12.3), at(8, 14.7), at(10.6, 12.3)])
)

const power: Icon = {
  name: "power",
  title: "Turn on or off",
  outlined: (pen) => [
    primary("ring", pen.line(arc(8, 8.8, 5.6, -50, 230))),
    secondary("switch", pen.line([at(8, 1.6), at(8, 8)]))
  ]
}

const turningTile = body({ left: 2, top: 7.4, right: 10.2, bottom: 14.2 }, 1.3, 1.3)
const turningArrow = [at(13.8, 9.6), at(13.8, 3.8, 4), at(8.6, 3.8)]
const turningHead = headAt(8.3, 3.8, -90, 2.3)
const rotation = (
  name: string,
  title: string,
  side: (points: ReadonlyArray<Corner>) => Corner[]
): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("tile", pen.ring(side(turningTile))),
    secondary("arrow", pen.line(side(turningArrow)), pen.line(side(turningHead)))
  ],
  filled: (pen) => [
    primary("tile", pen.solid(side(turningTile))),
    secondary("arrow", pen.line(side(turningArrow)), pen.line(side(turningHead)))
  ]
})

const flask = [
  at(6, 1.9),
  at(10, 1.9),
  at(10, 6, 0.75),
  at(14, 13.9, 1.45),
  at(2, 13.9, 1.45),
  at(6, 6, 0.75)
]
const lab: Icon = {
  name: "lab",
  title: "Lab",
  outlined: (pen) => [
    primary("flask", pen.ring(flask), pen.line([at(4.7, 1.9), at(11.3, 1.9)])),
    secondary("bubbles", pen.dot(6.7, 11.2, 1), pen.dot(9.3, 9.2, 0.75))
  ],
  filled: (pen) => [
    primary("flask", pen.solid(flask), cut(pen.dot(6.7, 11.2, 1)), cut(pen.dot(9.3, 9.2, 0.75))),
    primary("rim", pen.line([at(4.7, 1.9), at(11.3, 1.9)]))
  ]
}

const CRATE = { width: 0.97 }
const crate = boxed({ left: 2.1, top: 2.2, right: 13.9, bottom: 13.8 }, 5.9, 2)
const crateSeam = [at(2.3, 5.9), at(13.7, 5.9)]
const tape = (pen: Pen): Shape[] => pen.line([at(8, 2.5), at(8, 8.1)], CRATE)
const sandbox: Icon = {
  name: "sandbox",
  title: "Sandbox",
  outlined: (pen) => [
    primary("crate", pen.ring(crate, CRATE)),
    secondary("seam", pen.line(crateSeam, CRATE)),
    secondary("tape", tape(pen))
  ],
  filled: (pen) => [
    primary(
      "lid",
      pen.mass([at(1.5, 5, 0.45), at(3.7, 1.3, 1.2), at(7.5, 1.3, 0.3), at(7.5, 5, 0.3)]),
      pen.mass(mirrored([at(1.5, 5, 0.45), at(3.7, 1.3, 1.2), at(7.5, 1.3, 0.3), at(7.5, 5, 0.3)]))
    ),
    primary(
      "crate",
      pen.mass([at(1.2, 6.1, 0.4), at(14.8, 6.1, 0.4), at(14.8, 14.6, 1.9), at(1.2, 14.6, 1.9)]),
      cut(pen.line([at(6.6, 9), at(9.4, 9)]))
    )
  ]
}

export const devices: ReadonlyArray<Icon> = [
  desktop,
  desktopAlert,
  off(desktop, "No machine", slash(at(2.7, 1.8), at(14.3, 13.4))),
  withDetail("mini-computer", "Small computer", lowBox, (pen) => pen.dot(11.3, 8.8, 0.95)),
  {
    ...withDetail("all-in-one", "Computer in its screen", allInOne, chin, post),
    shade: { percent: 32, draw: (pen) => pen.plain(allInOneGlass) }
  },
  withDetail("studio-computer", "Studio computer", studio, studioPorts),
  withDetail("workstation", "Workstation", standing, grille, feet),
  withDetail("tower", "PC", tower, drives),
  phone,
  off(phone, "No phone"),
  chosenFold(
    withDetail("fold-closed", "Folded phone", closedFold, (pen) => pen.dot(9.9, 4.9, 0.95)),
    closedFold
  ),
  chosenFold(
    withDetail("fold-book", "Half open phone", halfFold, (pen) =>
      pen.line([at(6.4, 6.3), at(8, 6.6), at(9.6, 6.3)])
    ),
    halfFold
  ),
  chosenFold(
    withDetail("fold-open", "Open phone", flatFold, (pen) =>
      pen.line([at(6.4, 5.5), at(9.6, 5.5)])
    ),
    flatFold
  ),
  tablet,
  watch,
  tv,
  shape("headset", "Headset", goggles),
  allDevices,
  withDetail("processor", "Processor", chip, (pen) => pen.plain(core), pins),
  withDetail("memory", "Memory", stick, chips, teeth),
  disk,
  externalDisk,
  networkDisk,
  keyboard,
  keyboardHide,
  power,
  rotation("rotate-left", "Rotate left", (points) => [...points]),
  rotation("rotate-right", "Rotate right", mirrored),
  lab,
  sandbox
]
