import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, body, flipped, mirrored } from "../source/shapes.ts"
import type { Box } from "../source/shapes.ts"
import { arrowUp, crossed, holding, tile, turned, window } from "./shared.ts"
import { ADDED, marked } from "./states.ts"

const withPanel = (name: string, title: string, panel: ReadonlyArray<Corner>): Icon => ({
  name,
  title,
  outlined: (pen) => [secondary("panel", pen.plain(panel)), primary("window", pen.ring(window))],
  filled: (pen) => [primary("window", pen.solid(window), cut(pen.plain(panel)))]
})

const openPanel = [at(3, 4.8, 1.2), at(6, 4.8, 0.6), at(6, 11.2, 0.6), at(3, 11.2, 0.7)]
const closedPanel = [at(3, 4.8, 0.55), at(4.2, 4.8, 0.55), at(4.2, 11.2, 0.55), at(3, 11.2, 0.55)]

const panelPair = (name: string, title: string, side: (panel: Corner[]) => Corner[]): Icon[] => {
  const open = withPanel(name, title, side(openPanel))
  const closed = withPanel(`${name}-closed`, `${title}, closed`, side(closedPanel))
  return [open, { ...closed, turnsFrom: open }]
}

const LEFT = { left: 3, right: 7.5 }
const RIGHT = { left: 8.5, right: 13 }
const WIDE = { left: 3, right: 13 }
const TOP = { top: 4.8, bottom: 7.5 }
const BOTTOM = { top: 8.5, bottom: 11.2 }
const HIGH = { top: 4.8, bottom: 11.2 }

const half = (box: Box): Corner[] => [
  at(box.left, box.top, box.left === 3 && box.top === 4.8 ? 1.2 : 0.6),
  at(box.right, box.top, box.right === 13 && box.top === 4.8 ? 1.2 : 0.6),
  at(box.right, box.bottom, 0.6),
  at(box.left, box.bottom, 0.6)
]

const splits: Icon[] = [
  withPanel("split-left", "Split to the left", half({ ...LEFT, ...HIGH })),
  withPanel("split-right", "Split to the right", half({ ...RIGHT, ...HIGH })),
  withPanel("split-up", "Split above", half({ ...WIDE, ...TOP })),
  withPanel("split-down", "Split below", half({ ...WIDE, ...BOTTOM })),
  withPanel("corner-top-left", "Top left corner", half({ ...LEFT, ...TOP })),
  withPanel("corner-top-right", "Top right corner", half({ ...RIGHT, ...TOP })),
  withPanel("corner-bottom-left", "Bottom left corner", half({ ...LEFT, ...BOTTOM })),
  withPanel("corner-bottom-right", "Bottom right corner", half({ ...RIGHT, ...BOTTOM }))
]

const upright = (pen: Pen): Shape[] => pen.line([at(8, 4.6), at(8, 11.4)])
const level = (pen: Pen): Shape[] => pen.line([at(2.8, 8), at(13.2, 8)])
const cross = (pen: Pen): Shape[] => turned(crossed(pen, 8, 8, 3.1), 45)
const arrow = (degrees: number) => (pen: Pen) =>
  turned(arrowUp(pen, { x: 8, tip: 4.7, end: 11.4, reach: 2.7 }), degrees)
const beside = (points: ReadonlyArray<Corner>) => (pen: Pen) => pen.line(points)

const nextPane = [at(4.2, 6), at(6.2, 8), at(4.2, 10)]
const otherHalf = half({ ...LEFT, ...HIGH })

const neighbour = (
  name: string,
  title: string,
  side: (points: ReadonlyArray<Corner>) => Corner[]
): Icon => ({
  name,
  title,
  outlined: (pen) => [
    secondary("panel", pen.plain(side(otherHalf))),
    primary("chevron", beside(side(mirrored(nextPane)))(pen)),
    primary("window", pen.ring(window))
  ],
  filled: (pen) => [
    primary(
      "window",
      pen.solid(window),
      cut(pen.plain(side(otherHalf))),
      cut(beside(side(mirrored(nextPane)))(pen))
    )
  ]
})

const DASH = 1.2
const corner = [at(2.6, 5.4), at(2.6, 2.6, 2.9, EASE), at(5.4, 2.6)]
const low = [at(2.6, 10.6), at(2.6, 13.4, 1.9, EASE), at(5.4, 13.4)]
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

const frontTab = body({ left: 1.6, top: 4.8, right: 11.2, bottom: 14.4 }, 2.8, 1.8)
const tabBehind = [at(5.4, 1.7), at(14.3, 1.7, 3, EASE), at(14.3, 11)]

const newTab: Icon = {
  name: "tab-new",
  title: "New tab",
  outlined: (pen) => [
    secondary("behind", pen.line(tabBehind)),
    primary("tab", pen.ring(frontTab)),
    primary("plus", crossed(pen, 6.4, 9.6, 2.6))
  ],
  filled: (pen) => [
    secondary("behind", pen.line(tabBehind)),
    primary("tab", pen.solid(frontTab), cut(crossed(pen, 6.4, 9.6, 2.8)))
  ]
}

const titleBar = [at(3, 4.8, 1.2), at(13, 4.8, 1.2), at(13, 6.3, 0.4), at(3, 6.3, 0.4)]
export const plainWindow = withPanel("window", "Window", titleBar)

const inset = [at(8.3, 8, 0.9), at(12.9, 8, 0.9), at(12.9, 11.1, 0.7), at(8.3, 11.1, 0.9)]
const pictureInPicture = withPanel("picture-in-picture", "Picture in picture", inset)

const openTo = (x: number): Corner[] => [
  at(14.9, 6.3),
  at(14.9, 2.9, 3.1, EASE),
  at(1.1, 2.9, 3.1, EASE),
  at(1.1, 13.1, 1.9, EASE),
  at(x, 13.1)
]
const floating = body({ left: 9.2, top: 8.6, right: 15.5, bottom: 13.7 }, 1.6, 1.1)

const float: Icon = {
  name: "float",
  title: "Float",
  outlined: (pen) => [
    primary("window", pen.line(openTo(7))),
    secondary("floating", pen.mass(floating))
  ]
}

const wayBack = (pen: Pen): Shape[] => [
  ...pen.line([at(13.6, 13.4), at(8.4, 8.2)]),
  ...pen.line([at(8.3, 11.9), at(8.3, 8.1), at(12.1, 8.1)])
]

const pictureInPictureExit: Icon = {
  name: "picture-in-picture-exit",
  title: "Back from picture in picture",
  outlined: (pen) => [primary("window", pen.line(openTo(5.6))), secondary("arrow", wayBack(pen))]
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
  holding("split", "Side by side", window, upright),
  holding("split-stacked", "One above the other", window, level),
  ...splits,
  neighbour("split-previous", "Previous split", (points) => [...points]),
  neighbour("split-next", "Next split", mirrored),
  holding("split-close", "Close split", window, cross)
]
