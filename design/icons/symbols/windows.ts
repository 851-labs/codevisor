import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Layer, Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, body, circle, flipped, mirrored } from "../source/shapes.ts"
import type { Box } from "../source/shapes.ts"
import { DETAIL, arrowUp, crossed, holding, tile, turned, window } from "./shared.ts"
import { ADDED, marked } from "./states.ts"

export const FRAME = { width: 0.95 }

const withPanel = (name: string, title: string, panel: ReadonlyArray<Corner>): Icon => ({
  name,
  title,
  outlined: (pen) => [
    secondary("panel", pen.plain(panel)),
    primary("window", pen.ring(window, FRAME))
  ],
  filled: (pen) => [primary("window", pen.solid(window), cut(pen.plain(panel)))]
})

const slab = ({ left, top, right, bottom }: Box, r = 0.46): Corner[] => [
  at(left, top, r),
  at(right, top, r),
  at(right, bottom, r),
  at(left, bottom, r)
]
const openPanel = slab({ left: 3.3, top: 5, right: 5.4, bottom: 11 })
const closedPanel = slab({ left: 5, top: 3.4, right: 5.95, bottom: 12.6 }, 0.2)
const PANELS = body({ left: 1, top: 2.8, right: 15, bottom: 13.2 }, 2.35, 1.45)
const DIVIDER = 6
const ENTRIES = [5.6, 7.85, 10.1]

const listed = (
  name: string,
  title: string,
  side: Side,
  panel: Corner[],
  isOpen: boolean
): Icon => ({
  ...withPanel(name, title, side(panel)),
  outlined: (pen) => [
    primary("window", pen.ring(PANELS, FRAME)),
    secondary("divider", pen.line(side([at(DIVIDER, 2.9), at(DIVIDER, 13.1)]), { width: DETAIL })),
    entries(pen, side, isOpen)
  ]
})

const entries = (pen: Pen, side: Side, isOpen: boolean): Layer => {
  const lines = ENTRIES.flatMap((y) => pen.line(side([at(2.75, y), at(4.35, y)]), { width: 0.8 }))
  const layer = secondary("entries", lines)
  if (isOpen) return layer
  const [behind] = side([at(DIVIDER, 8)])
  return {
    ...layer,
    finish: (all) => all.map((c) => ({ ...c, points: c.points.map(() => behind!) }))
  }
}

type Side = (points: Corner[]) => Corner[]

const panelPair = (name: string, title: string, side: Side): Icon[] => {
  const open = listed(name, title, side, openPanel, true)
  const closed = listed(`${name}-closed`, `${title}, closed`, side, closedPanel, false)
  return [open, { ...closed, turnsFrom: open }]
}

const LEFT = { left: 3.4, right: 6.6 }
const RIGHT = { left: 9.4, right: 12.6 }
const TOP = { top: 5.1, bottom: 7.2 }
const BOTTOM = { top: 8.8, bottom: 10.9 }

const half = (box: Box): Corner[] => slab(box, 0.6)

const corners: Icon[] = [
  withPanel("corner-top-left", "Top left corner", half({ ...LEFT, ...TOP })),
  withPanel("corner-top-right", "Top right corner", half({ ...RIGHT, ...TOP })),
  withPanel("corner-bottom-left", "Bottom left corner", half({ ...LEFT, ...BOTTOM })),
  withPanel("corner-bottom-right", "Bottom right corner", half({ ...RIGHT, ...BOTTOM }))
]

const upright = (pen: Pen): Shape[] => pen.line([at(8, 3.3), at(8, 12.7)], { width: DETAIL })
const level = (pen: Pen): Shape[] => pen.line([at(1.6, 8), at(14.4, 8)], { width: DETAIL })

const EDGES = { left: 0.9, top: 2.6, right: 15.1, bottom: 13.4 }
const SEAM = 0.5
const HIGH_CORNER = 2.8
const LOW_CORNER = 1.9
const leftSide = [
  at(EDGES.left, EDGES.top, HIGH_CORNER, EASE),
  at(8 - SEAM, EDGES.top, 0.4),
  at(8 - SEAM, EDGES.bottom, 0.4),
  at(EDGES.left, EDGES.bottom, LOW_CORNER, EASE)
]
const SIDES = [leftSide, mirrored(leftSide)]
const FLOORS = [
  [
    at(EDGES.left, EDGES.top, HIGH_CORNER, EASE),
    at(EDGES.right, EDGES.top, HIGH_CORNER, EASE),
    at(EDGES.right, 8 - SEAM, 0.4),
    at(EDGES.left, 8 - SEAM, 0.4)
  ],
  [
    at(EDGES.left, 8 + SEAM, 0.4),
    at(EDGES.right, 8 + SEAM, 0.4),
    at(EDGES.right, EDGES.bottom, LOW_CORNER, EASE),
    at(EDGES.left, EDGES.bottom, LOW_CORNER, EASE)
  ]
]
const parted = (
  name: string,
  title: string,
  line: (pen: Pen) => Shape[],
  parts: ReadonlyArray<ReadonlyArray<Corner>>
): Icon => ({
  ...holding(name, title, window, line),
  filled: (pen) => [primary("panes", ...parts.map((part) => pen.mass(part)))]
})

const cross = (pen: Pen): Shape[] => turned(crossed(pen, 8, 8, 3, 0.94), 45)
const arrow = (degrees: number) => (pen: Pen) =>
  turned(arrowUp(pen, { x: 8, tip: 4.7, end: 11.4, reach: 2.7 }), degrees)
const EYE = { side: circle(4.75, 8, 1.2), floor: circle(8, 5.6, 1.05) }
const splitTo = (
  name: string,
  title: string,
  [chosen, other]: ReadonlyArray<ReadonlyArray<Corner>>,
  eye: ReadonlyArray<Corner>
): Icon => {
  const line = chosen === leftSide || other === leftSide ? upright : level
  return {
    ...holding(name, title, window, (pen) => [...line(pen), ...pen.plain(eye)], FRAME),
    filled: (pen) => [
      primary("chosen", pen.mass(chosen!), cut(pen.plain(eye))),
      secondary("other", pen.mass(other!))
    ]
  }
}

const nextPane = [at(9.1, 5.4), at(6.5, 8), at(9.1, 10.6)]
const neighbour = (
  name: string,
  title: string,
  side: (points: ReadonlyArray<Corner>) => Corner[]
): Icon => holding(name, title, window, (pen) => pen.line(side(nextPane)), FRAME)

const DASH = 1.2
const corner = [at(2.6, 5.4), at(2.6, 2.6, 2.2, EASE), at(5.4, 2.6)]
const low = [at(2.6, 10.6), at(2.6, 13.4, 1.45, EASE), at(5.4, 13.4)]
const dash = [at(8 - DASH, 2.6), at(8 + DASH, 2.6)]
const post = [at(2.6, 8 - DASH), at(2.6, 8 + DASH)]

const emptyTab: Icon = {
  name: "tab-empty",
  title: "Empty tab",
  outlined: (pen) => [
    primary(
      "corners",
      ...[corner, mirrored(corner), low, mirrored(low)].map((points) => pen.line(points))
    ),
    secondary(
      "dashes",
      ...[dash, flipped(dash), post, mirrored(post)].map((points) => pen.line(points))
    )
  ]
}

const frontTab = body({ left: 1.9, top: 5.1, right: 10.9, bottom: 14.1 }, 2.15, 1.35)
const tabBehind = [at(5.8, 1.95), at(14.05, 1.95, 2.3, EASE), at(14.05, 10.2)]

const newTab: Icon = {
  name: "tab-new",
  title: "New tab",
  outlined: (pen) => [
    secondary("behind", pen.line(tabBehind, { width: DETAIL })),
    primary("tab", pen.ring(frontTab, { width: 0.97 })),
    primary("plus", crossed(pen, 6.4, 9.6, 2.15, DETAIL))
  ],
  filled: (pen) => [
    secondary("behind", pen.line(tabBehind, { width: DETAIL })),
    primary("tab", pen.solid(frontTab), cut(crossed(pen, 6.4, 9.6, 2.6)))
  ]
}

const titleBar = slab({ left: 3.3, top: 5, right: 12.7, bottom: 6.4 }, 0.4)
export const plainWindow = withPanel("window", "Window", titleBar)

const inset = slab({ left: 8.4, top: 8.1, right: 12.7, bottom: 11 })
const pictureInPicture = withPanel("picture-in-picture", "Picture in picture", inset)

export const openTo = (x: number): Corner[] => [
  at(14.55, 6.3),
  at(14.55, 3.15, 2.35, EASE),
  at(1.45, 3.15, 2.35, EASE),
  at(1.45, 12.85, 1.45, EASE),
  at(x, 12.85)
]
const floating = body({ left: 9.2, top: 8.5, right: 14.9, bottom: 13.4 }, 1.1, 1.1)

const float: Icon = {
  name: "float",
  title: "Float",
  outlined: (pen) => [
    primary("window", pen.line(openTo(7.1), FRAME)),
    secondary("floating", pen.ring(floating, FRAME))
  ]
}

const wayBack = (pen: Pen): Shape[] => [
  ...pen.line([at(13.6, 13.4), at(8.4, 8.2)]),
  ...pen.line([at(8.3, 11.9), at(8.3, 8.1), at(12.1, 8.1)])
]

const pictureInPictureExit: Icon = {
  name: "picture-in-picture-exit",
  title: "Back from picture in picture",
  outlined: (pen) => [
    primary("window", pen.line(openTo(5.6), FRAME)),
    secondary("arrow", wayBack(pen))
  ]
}

export const windows: ReadonlyArray<Icon> = [
  ...panelPair("sidebar", "Sidebar", (panel) => panel),
  ...panelPair("inspector", "Inspector", mirrored),
  newTab,
  emptyTab,
  holding("tab-previous", "Previous tab", tile, arrow(-90)),
  holding("tab-next", "Next tab", tile, arrow(90)),
  holding("tab-close", "Close tab", tile, cross),
  plainWindow,
  marked(plainWindow, "window-new", "New window", ADDED),
  float,
  pictureInPicture,
  pictureInPictureExit,
  parted("split", "Side by side", upright, SIDES),
  parted("split-stacked", "One above the other", level, FLOORS),
  splitTo("split-left", "Split to the left", SIDES, EYE.side),
  splitTo("split-right", "Split to the right", SIDES.toReversed(), mirrored(EYE.side)),
  splitTo("split-up", "Split above", FLOORS, EYE.floor),
  splitTo("split-down", "Split below", FLOORS.toReversed(), flipped(EYE.floor)),
  ...corners,
  neighbour("split-previous", "Previous split", (points) => [...points]),
  neighbour("split-next", "Next split", mirrored),
  holding("split-close", "Close split", window, cross)
]
