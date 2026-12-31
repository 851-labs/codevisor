import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, body, circle, mirrored } from "../source/shapes.ts"
import { DETAIL, headAt, shape } from "./shared.ts"
import { off } from "./states.ts"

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

const screen = body({ left: 1.2, top: 2, right: 14.8, bottom: 10.7 }, 2.7, 1.6)
const stand = (pen: Pen): Shape[] => [
  ...pen.line([at(8, 10.9), at(8, 13.8)]),
  ...pen.line([at(4.9, 14), at(11.1, 14)])
]
const nothing = (): Shape[] => []

const desktop = withDetail("desktop", "Desktop computer", screen, nothing, stand)
const desktopAlert = withDetail(
  "desktop-alert",
  "Desktop can’t be shown",
  screen,
  (pen) => [...pen.line([at(8, 4.1), at(8, 6.6)]), ...pen.dot(8, 8.6, 0.75)],
  stand
)

const lowBox = body({ left: 1.6, top: 6, right: 14.4, bottom: 11.6 }, 2.5, 1.8)
const tallBox = body({ left: 1.9, top: 3.6, right: 14.1, bottom: 12.4 }, 2.8, 1.9)
const ports = (pen: Pen): Shape[] => [
  ...pen.line([at(4.8, 8.9), at(4.8, 10.4)], { width: 1.15 }),
  ...pen.line([at(7.3, 8.9), at(7.3, 10.4)], { width: 1.15 }),
  ...pen.dot(11.3, 9.7, 0.85)
]

const tower = body({ left: 3.4, top: 1.6, right: 12.6, bottom: 14.4 }, 2.7, 1.8)
const grille = (pen: Pen): Shape[] =>
  [5, 8, 11].flatMap((y, row) =>
    (row === 1 ? [6.4, 9.6] : [5.9, 8, 10.1]).flatMap((x) => pen.dot(x, y, 0.72))
  )
const drives = (pen: Pen): Shape[] => [
  ...pen.line([at(5.9, 4.6), at(10.1, 4.6)], { width: DETAIL }),
  ...pen.line([at(5.9, 7), at(10.1, 7)], { width: DETAIL }),
  ...pen.dot(8, 11.2, 1.1)
]

const phone = withDetail(
  "phone",
  "Phone",
  body({ left: 4, top: 1.4, right: 12, bottom: 14.6 }, 2.5, 2.2),
  (pen) => pen.line([at(6.8, 12), at(9.2, 12)])
)
const tablet = withDetail(
  "tablet",
  "Tablet",
  body({ left: 2.6, top: 1.6, right: 13.4, bottom: 14.4 }, 2.5, 2.1),
  (pen) => pen.line([at(6.4, 11.8), at(9.6, 11.8)])
)

const strap = (y: number, edge: number): Corner[] => [
  at(5.6, y),
  at(6.1, edge, 0.8),
  at(9.9, edge, 0.8),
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
  body({ left: 1.2, top: 2.6, right: 14.8, bottom: 11.5 }, 2.7, 1.6),
  nothing,
  (pen) => pen.line([at(4.4, 14), at(11.6, 14)])
)

const goggles = [
  at(1.1, 4.2, 3.1, EASE),
  at(14.9, 4.2, 3.1, EASE),
  at(14.9, 11.7, 2.8),
  at(10.2, 11.7, 1.6),
  at(8, 9.3, 1.3),
  at(5.8, 11.7, 1.6),
  at(1.1, 11.7, 2.8)
]

const smallScreen = [
  at(8.2, 10.6),
  at(1.9, 10.6, 1.2),
  at(1.9, 2.7, 2.5, EASE),
  at(13.1, 2.7, 2.2),
  at(13.1, 5.1)
]
const pocket = body({ left: 10.6, top: 6.7, right: 15, bottom: 14.1 }, 1.7, 1.5)
const allDevices: Icon = {
  name: "devices",
  title: "Your devices",
  outlined: (pen) => [
    primary("laptop", pen.line(smallScreen), pen.line([at(0.7, 13.5), at(8.2, 13.5)])),
    secondary("phone", pen.ring(pocket))
  ]
}

const chip = body({ left: 3.6, top: 3.6, right: 12.4, bottom: 12.4 }, 2, 1.7)
const pins = (pen: Pen): Shape[] =>
  [6.2, 9.8].flatMap((place) => [
    ...pen.line([at(place, 1.1), at(place, 3.4)]),
    ...pen.line([at(place, 12.6), at(place, 14.9)]),
    ...pen.line([at(1.1, place), at(3.4, place)]),
    ...pen.line([at(12.6, place), at(14.9, place)])
  ])
const core = body({ left: 6.1, top: 6.1, right: 9.9, bottom: 9.9 }, 1.1, 0.9)

const stick = body({ left: 1.2, top: 4, right: 14.8, bottom: 11 }, 1.8, 1)
const chips = (pen: Pen): Shape[] =>
  [4.4, 8, 11.6].flatMap((x) => pen.line([at(x, 6.4), at(x, 8.6)], { width: 1.35 }))
const teeth = (pen: Pen): Shape[] =>
  [3.2, 6.4, 9.6, 12.8].flatMap((x) => pen.line([at(x, 11.2), at(x, 13.4)]))

const drive = body({ left: 1.4, top: 8.3, right: 14.6, bottom: 13.3 }, 1.5, 1.9)
const driveTop = [at(1.7, 9), at(3.8, 2.8, 1.9), at(12.2, 2.8, 1.9), at(14.3, 9)]
const disk: Icon = {
  name: "disk",
  title: "Disk",
  outlined: (pen) => [
    primary("top", pen.line(driveTop)),
    primary("front", pen.ring(drive)),
    secondary("eye", pen.dot(11.5, 10.8, 0.9))
  ],
  filled: (pen) => [
    primary("top", pen.line(driveTop)),
    primary("front", pen.solid(drive), cut(pen.plain(circle(11.5, 10.8, 1.05))))
  ]
}
const externalDisk = withDetail(
  "disk-external",
  "External disk",
  body({ left: 2.8, top: 1.7, right: 13.2, bottom: 14.3 }, 2.7, 1.9),
  (pen) => [
    ...pen.line([at(5.4, 11.3), at(8.2, 11.3)], { width: DETAIL }),
    ...pen.dot(10.6, 11.3, 0.9)
  ]
)
const networkDisk = withDetail(
  "disk-network",
  "Network disk",
  body({ left: 2, top: 1.9, right: 14, bottom: 7.7 }, 2.4, 1.6),
  (pen) => pen.dot(10.9, 4.8, 0.9),
  (pen) => [
    ...pen.line([at(8, 7.9), at(8, 11.4)]),
    ...pen.line([at(1.8, 13), at(14.2, 13)]),
    ...pen.dot(8, 13, 1.7)
  ]
)

const keysAt = (pen: Pen, y: number): Shape[] =>
  [4, 6.7, 9.3, 12].flatMap((x) => pen.dot(x, y, 0.72))
const keyboard = withDetail(
  "keyboard",
  "Keyboard",
  body({ left: 1.1, top: 3.4, right: 14.9, bottom: 12.6 }, 2.6, 1.9),
  (pen) => [...keysAt(pen, 6.4), ...pen.line([at(5, 9.7), at(11, 9.7)])]
)
const keyboardHide = withDetail(
  "keyboard-hide",
  "Hide the keyboard",
  body({ left: 1.1, top: 1.3, right: 14.9, bottom: 9.7 }, 2.5, 1.8),
  (pen) => [...keysAt(pen, 4), ...pen.line([at(5, 7.1), at(11, 7.1)])],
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

const turningTile = body({ left: 1.9, top: 7.7, right: 10.1, bottom: 14.3 }, 1.8, 1.5)
const turningArrow = [at(14, 12.4), at(14, 3.4, 3.4), at(7.2, 3.4)]
const turningHead = headAt(6.8, 3.4, -90, 2.2)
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
  at(10, 6, 1),
  at(14, 13.9, 1.9),
  at(2, 13.9, 1.9),
  at(6, 6, 1)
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

const crate = body({ left: 1.8, top: 5.6, right: 14.2, bottom: 14 }, 1, 1.9)
const crateLid = [at(2.1, 5.8), at(4, 1.9, 1.3), at(12, 1.9, 1.3), at(13.9, 5.8)]
const tape = (pen: Pen): Shape[] => pen.line([at(8, 2.2), at(8, 8.6)])
const sandbox: Icon = {
  name: "sandbox",
  title: "Sandbox",
  outlined: (pen) => [
    primary("lid", pen.line(crateLid)),
    primary("crate", pen.ring(crate)),
    secondary("tape", tape(pen))
  ],
  filled: (pen) => [
    primary(
      "lid",
      pen.mass([at(1.5, 5, 0.6), at(3.7, 1.3, 1.6), at(7.5, 1.3, 0.3), at(7.5, 5, 0.3)]),
      pen.mass(mirrored([at(1.5, 5, 0.6), at(3.7, 1.3, 1.6), at(7.5, 1.3, 0.3), at(7.5, 5, 0.3)]))
    ),
    primary(
      "crate",
      pen.mass([at(1.2, 6.1, 0.5), at(14.8, 6.1, 0.5), at(14.8, 14.6, 2.5), at(1.2, 14.6, 2.5)]),
      cut(pen.line([at(6.6, 9), at(9.4, 9)]))
    )
  ]
}

export const devices: ReadonlyArray<Icon> = [
  desktop,
  desktopAlert,
  off(desktop, "No machine"),
  withDetail("mini-computer", "Small computer", lowBox, (pen) => pen.dot(11.3, 8.8, 0.95)),
  withDetail("studio-computer", "Studio computer", tallBox, ports),
  withDetail("workstation", "Workstation", tower, grille),
  withDetail("tower", "PC", tower, drives),
  phone,
  off(phone, "No phone"),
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
