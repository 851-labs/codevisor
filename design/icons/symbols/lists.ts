import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, body, circle } from "../source/shapes.ts"
import { DETAIL, crossed, turned, window } from "./shared.ts"

const ROWS = [3, 8, 13]
const BULLET = 1.3

const row = (from: number, to: number, y: number): Corner[] => [at(from, y), at(to, y)]

const list: Icon = {
  name: "list",
  title: "List",
  outlined: (pen) => [
    primary("lines", ...ROWS.map((y) => pen.line(row(6.1, 14, y)))),
    secondary("dots", ...ROWS.map((y) => pen.bead(2.8, y, BULLET)))
  ]
}

const data: Icon = {
  name: "data",
  title: "Data",
  outlined: (pen) => [
    primary("lines", ...ROWS.map((y, i) => pen.line(row(i === 0 ? 5.6 : 9.4, 14.4, y)))),
    secondary("dots", ...ROWS.map((y, i) => pen.bead(i === 0 ? 2.3 : 6.1, y, BULLET)))
  ]
}

const filter: Icon = {
  name: "filter",
  title: "Filter",
  outlined: (pen) => [
    primary(
      "lines",
      pen.line(row(1.8, 14.2, 3.5)),
      pen.line(row(4, 12, 8)),
      pen.line(row(6.2, 9.8, 12.5))
    )
  ]
}

const queue: Icon = {
  name: "queue",
  title: "Add to the queue",
  outlined: (pen) => [
    primary(
      "lines",
      pen.line(row(2, 14, 3.5)),
      pen.line(row(2, 14, 7.5)),
      pen.line(row(2, 7.2, 11.5))
    ),
    secondary("plus", crossed(pen, 11.5, 11.5, 2.5))
  ]
}

const triangle = [at(1.7, 1.2, 0.55), at(6.2, 3.9, 0.55), at(1.7, 6.6, 0.55)]

const queued: Icon = {
  name: "queued",
  title: "Queued",
  outlined: (pen) => [
    primary(
      "lines",
      pen.line(row(8.6, 14, 3.9)),
      pen.line(row(2, 14, 8.6)),
      pen.line(row(2, 14, 12.9))
    ),
    secondary("next", pen.plain(triangle))
  ]
}

const goToLine: Icon = {
  name: "go-to-line",
  title: "Go to line",
  outlined: (pen) => [
    primary(
      "number",
      pen.line([at(6.7, 2.2), at(5.1, 13.8)]),
      pen.line([at(10.9, 2.2), at(9.3, 13.8)]),
      pen.line(row(3, 13.6, 5.7)),
      pen.line(row(2.4, 13, 10.3))
    )
  ]
}

const KNOBS = [10.6, 5.2, 9.4]

const controls: Icon = {
  name: "controls",
  title: "Controls",
  outlined: (pen) => [
    primary("tracks", ...ROWS.map((y) => pen.line(row(1.8, 14.2, y)))),
    secondary("knobs", ...KNOBS.map((x, i) => pen.dot(x, ROWS[i]!, 1.6)))
  ]
}

const POINT = 2
const pointAt = (pen: Pen, y: number): Shape[] => pen.ring(circle(3.6, y, POINT), { width: 0.85 })

const tasks: Icon = {
  name: "tasks",
  title: "Tasks",
  outlined: (pen) => [
    primary(
      "lines",
      pen.line(row(8.3, 14.6, 4.3), { width: 0.9 }),
      pen.line(row(8.3, 14.6, 11.7), { width: 0.9 })
    ),
    secondary("points", pointAt(pen, 4.3), pointAt(pen, 11.7))
  ]
}

const board = body({ left: 3, top: 3, right: 13, bottom: 14.3 }, 2, 1.45)
const clip = [at(5.8, 1.4, 0.8), at(10.2, 1.4, 0.8), at(10.2, 4.3, 0.8), at(5.8, 4.3, 0.8)]
const openBoard = [
  at(3, 3, 1.05),
  at(4.2, 3, 0.1),
  at(4.2, 5.85, 0.3),
  at(11.8, 5.85, 0.3),
  at(11.8, 3, 0.1),
  at(13, 3, 1.05),
  at(13, 14.3, 1.45, EASE),
  at(3, 14.3, 1.45, EASE)
]
const steps = (pen: Pen): Shape[] =>
  [7.8, 11].flatMap((y) => [
    ...pen.dot(5.9, y, 0.75),
    ...pen.line(row(7.9, 10.6, y), { width: DETAIL })
  ])

const plan: Icon = {
  name: "plan",
  title: "Plan",
  outlined: (pen) => [
    primary("board", pen.ring(board)),
    secondary("clip", pen.plain(clip)),
    secondary("steps", steps(pen))
  ],
  filled: (pen) => [
    primary("board", pen.solid(openBoard), cut(steps(pen))),
    secondary("clip", pen.plain(clip))
  ]
}

const sheet = body({ left: 1.4, top: 2.6, right: 14.6, bottom: 13.4 }, 2, 1.45)
const story = (pen: Pen): Shape[] => [
  ...pen.plain([at(4.1, 5.3, 0.5), at(7.3, 5.3, 0.5), at(7.3, 8.5, 0.5), at(4.1, 8.5, 0.5)]),
  ...pen.line(row(9.6, 12, 5.8), { width: DETAIL }),
  ...pen.line(row(9.6, 12, 8.2), { width: DETAIL }),
  ...pen.line(row(4.2, 12, 10.9), { width: DETAIL })
]

const feed: Icon = {
  name: "feed",
  title: "Feed",
  outlined: (pen) => [primary("sheet", pen.ring(sheet)), secondary("story", story(pen))],
  filled: (pen) => [primary("sheet", pen.solid(sheet), cut(story(pen)))]
}

const cover = body({ left: 1.9, top: 2.3, right: 14.1, bottom: 6.6 }, 1.15, 1.15)
const below = [1.9, 9.6].map((left) =>
  body({ left, top: 9.4, right: left + 4.5, bottom: 13.7 }, 1.15, 1.15)
)

const grouping: Icon = {
  name: "grouping",
  title: "Grouping",
  outlined: (pen) => [
    primary("group", pen.ring(cover)),
    secondary("members", ...below.map((member) => pen.ring(member)))
  ],
  filled: (pen) => [
    primary("group", pen.solid(cover)),
    secondary("members", ...below.map((member) => pen.solid(member)))
  ]
}

const TILE = 4.5
const tiles = [
  { left: 2.2, top: 2.2 },
  { left: 9.3, top: 2.2 },
  { left: 2.2, top: 9.3 },
  { left: 9.3, top: 9.3 }
].map(({ left, top }) => body({ left, top, right: left + TILE, bottom: top + TILE }, 1.15, 1.15))

const workspace: Icon = {
  name: "workspace",
  title: "Workspace",
  outlined: (pen) => [primary("tiles", ...tiles.map((tile) => pen.ring(tile)))],
  filled: (pen) => [primary("tiles", ...tiles.map((tile) => pen.solid(tile)))]
}

const missingTile = (pen: Pen): Shape[] =>
  turned(crossed(pen, 11.6, 11.6, 3.3), 45, { x: 11.6, y: 11.6 })

const workspaceMissing: Icon = {
  name: "workspace-missing",
  title: "Workspace is gone",
  outlined: (pen) => [
    primary("tiles", ...tiles.slice(0, 3).map((tile) => pen.ring(tile))),
    secondary("missing", missingTile(pen))
  ],
  filled: (pen) => [
    primary("tiles", ...tiles.slice(0, 3).map((tile) => pen.solid(tile))),
    secondary("missing", missingTile(pen))
  ]
}

const PLACES = [3.3, 8, 12.7]

const apps: Icon = {
  name: "apps",
  title: "All apps",
  outlined: (pen) => [
    primary(
      "apps",
      ...PLACES.flatMap((y) =>
        PLACES.map((x) =>
          pen.mass(
            body({ left: x - 1.2, top: y - 1.2, right: x + 1.2, bottom: y + 1.2 }, 0.55, 0.55)
          )
        )
      )
    )
  ]
}

const house: Corner[] = [
  at(8, 1.5, 1.2),
  at(13.8, 6.4, 1.5),
  at(13.8, 14.1, 1.45, EASE),
  at(10.4, 14.1),
  at(10.4, 9.7, 1.35),
  at(5.6, 9.7, 1.35),
  at(5.6, 14.1),
  at(2.2, 14.1, 1.45, EASE),
  at(2.2, 6.4, 1.5)
]

const home: Icon = {
  name: "home",
  title: "Home",
  outlined: (pen) => [primary("house", pen.ring(house))],
  filled: (pen) => [primary("house", pen.solid(house))]
}

const showDesktop: Icon = {
  name: "show-desktop",
  title: "Show the desktop",
  outlined: (pen) => [
    primary("screen", pen.ring(window)),
    secondary("dock", pen.line(row(5, 11, 10.6), { width: 1.3 }))
  ],
  filled: (pen) => [
    primary("screen", pen.solid(window), cut(pen.line(row(5, 11, 10.6), { width: 1.3 })))
  ]
}

export const lists: ReadonlyArray<Icon> = [
  list,
  data,
  filter,
  queue,
  queued,
  goToLine,
  controls,
  tasks,
  plan,
  feed,
  grouping,
  workspace,
  workspaceMissing,
  apps,
  home,
  showDesktop
]
