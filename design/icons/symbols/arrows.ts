import { centered } from "../source/center.ts"
import type { Draw, Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, circle, flipped, mirrored, moved, rotated } from "../source/shapes.ts"
import { FREE_ARROW, arrowUp, headAt, turned } from "./shared.ts"

const lines = (pen: Pen, ...all: ReadonlyArray<ReadonlyArray<Corner>>): Shape[] =>
  all.flatMap((points) => pen.line(points))

const chevron = (name: string, title: string, degrees: number): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary(
      "chevron",
      pen.line(rotated([at(5.65, 3.2), at(10.35, 8), at(5.65, 12.8)], degrees), { width: 1.12 })
    )
  ]
})

export const forward = centered(chevron("forward", "Forward", 0))
export const back = centered(chevron("back", "Back", 180))
export const unfold = centered(chevron("unfold", "Show what is inside", 90))
export const fold = centered(chevron("fold", "Hide what is inside", -90))

const upper = [at(4.7, 6.2), at(8, 2.9), at(11.3, 6.2)]

const choose: Icon = {
  name: "choose",
  title: "Choose",
  outlined: (pen) => [primary("chevrons", lines(pen, upper, flipped(upper)))]
}

const arrow = (name: string, title: string, degrees: number): Icon =>
  centered({
    name,
    title,
    outlined: (pen) => [primary("arrow", turned(arrowUp(pen, FREE_ARROW), degrees))]
  })

const strokes = (name: string, title: string, ...all: ReadonlyArray<Corner>[]): Icon => ({
  name,
  title,
  outlined: (pen) => [primary("arrow", lines(pen, ...all))]
})

const aroundAndBack = [at(6, 13.1), at(13.3, 13.1, 3.8), at(13.3, 5.6, 3.8), at(2.7, 5.6)]
const headBack = headAt(2.4, 5.6, -90, 3.2)
const turnUp = [at(2.6, 12.6), at(10.6, 12.6, 2.45), at(10.6, 2.8)]
const turnRight = [at(3.4, 2.6), at(3.4, 10.6, 2.45), at(13.2, 10.6)]

const ROUND = { x: 8, y: 8.2, r: 5.6 }
const around = [...arc(ROUND.x, ROUND.y, ROUND.r, 12, 332)]
const aroundHead = [at(13.3, 2), at(13.3, 5.9), at(9.4, 5.9)]
const hands = [at(8, 5.3), at(8, 8.6), at(10.4, 10)]

const history = centered({
  name: "history",
  title: "History",
  outlined: (pen) => [
    primary("arrow", lines(pen, mirrored(around), mirrored(aroundHead))),
    secondary("hands", pen.line(hands))
  ]
})

const outside = [
  at(7.2, 3.4),
  at(2.4, 3.4, 2.3, EASE),
  at(2.4, 13.7, 1.45, EASE),
  at(12.6, 13.7, 1.45, EASE),
  at(12.6, 8.9)
]

const external: Icon = {
  name: "open-external",
  title: "Open outside",
  outlined: (pen) => [
    primary("frame", pen.line(outside)),
    secondary(
      "arrow",
      lines(pen, [at(7.3, 8.7), at(13.6, 2.4)], [at(9.6, 2.2), at(13.8, 2.2), at(13.8, 6.4)])
    )
  ]
}

const DOWN = { shaft: [at(8, 1.8), at(8, 10.4)], head: headAt(8, 10.6, 180, 3.4) }
const base = [at(2.8, 13.9), at(13.2, 13.9)]

const transfer = (
  name: string,
  title: string,
  way: (points: ReadonlyArray<Corner>) => Corner[]
): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("arrow", lines(pen, way(DOWN.shaft), way(DOWN.head))),
    secondary("base", pen.line(base))
  ],
  filled: (pen) => [
    primary(
      "disc",
      pen.solid(circle(8, 8, 6.1)),
      cut(
        turned(
          arrowUp(pen, { x: 8, tip: 4.6, end: 11.2, reach: 2.9 }),
          name === "download" ? 180 : 0
        )
      )
    )
  ]
})

const upsideDown = (points: ReadonlyArray<Corner>): Corner[] => moved(flipped(points), 0, -3.6)

const box = [at(2.4, 8.6), at(2.4, 14, 1.45, EASE), at(13.6, 14, 1.45, EASE), at(13.6, 8.6)]
const boxWith =
  (shaft: ReadonlyArray<Corner>, head: ReadonlyArray<Corner>): Draw =>
  (pen) => [primary("box", pen.line(box)), secondary("arrow", lines(pen, shaft, head))]

const share: Icon = {
  name: "share",
  title: "Share",
  outlined: boxWith([at(8, 1.8), at(8, 10.4)], headAt(8, 1.6, 0, 3.4))
}
const save: Icon = {
  name: "save",
  title: "Save",
  outlined: boxWith([at(8, 1.4), at(8, 10)], headAt(8, 10.4, 180, 3.4)),
  turnsFrom: share
}

const door = [at(8.8, 2.4), at(2.4, 2.4, 2.15, EASE), at(2.4, 13.6, 1.45, EASE), at(8.8, 13.6)]
const account = (name: string, title: string, shift: number, way: number): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("door", pen.line(door)),
    secondary("arrow", lines(pen, [at(6.2, 8), at(13.8, 8)], headAt(shift, 8, way, 3)))
  ]
})

const bracket = [at(2.5, 6.6), at(2.5, 2.5), at(6.6, 2.5)]
const stem = [at(2.7, 2.7), at(6.7, 6.7)]
const inward = [at(6.7, 2.6), at(6.7, 6.7), at(2.6, 6.7)]
const inwardStem = [at(6.5, 6.5), at(2.5, 2.5)]
const opposite = (points: ReadonlyArray<Corner>): Corner[] => mirrored(flipped(points))

const fullscreen = strokes(
  "fullscreen",
  "Full screen",
  bracket,
  stem,
  opposite(bracket),
  opposite(stem)
)
const fullscreenExit: Icon = {
  ...strokes(
    "fullscreen-exit",
    "Leave full screen",
    inward.toReversed(),
    inwardStem.toReversed(),
    opposite(inward.toReversed()),
    opposite(inwardStem.toReversed())
  ),
  turnsFrom: fullscreen
}

const heads = [0, 90, 180, 270].map((degrees) =>
  rotated(headAt(8, 1.8, 0, 2.2), degrees, { x: 8, y: 8 })
)
const move = strokes("move", "Move", [at(8, 2), at(8, 14)], [at(2, 8), at(14, 8)], ...heads)

const LINES = [2.6, 6.4]
const reveal = (name: string, title: string, way: (points: ReadonlyArray<Corner>) => Corner[]) =>
  strokes(
    name,
    title,
    ...LINES.map((y) => way([at(2.6, y), at(13.4, y)])),
    way(headAt(8, 13.3, 180, 3))
  )
const between = strokes(
  "show-between",
  "Show the lines between",
  [at(2.6, 2), at(13.4, 2)],
  headAt(8, 4.5, 0, 2.7),
  headAt(8, 11.5, 180, 2.7),
  [at(2.6, 14), at(13.4, 14)]
)

const middle = [at(2.4, 8), at(13.6, 8)]
const unfoldAll = strokes(
  "unfold-all",
  "Show everything",
  middle,
  headAt(8, 1.9, 0, 2.9),
  headAt(8, 14.1, 180, 2.9)
)
const foldAll: Icon = {
  ...strokes(
    "fold-all",
    "Hide everything",
    middle,
    headAt(8, 4.8, 180, 2.9).toReversed(),
    headAt(8, 11.2, 0, 2.9).toReversed()
  ),
  turnsFrom: unfoldAll
}

export const arrows: ReadonlyArray<Icon> = [
  forward,
  back,
  unfold,
  fold,
  choose,
  arrow("previous", "Previous", -90),
  arrow("next", "Next", 90),
  arrow("move-up", "Move up", 0),
  arrow("move-down", "Move down", 180),
  centered(strokes("undo", "Undo", aroundAndBack, headBack)),
  centered(strokes("redo", "Redo", mirrored(aroundAndBack), mirrored(headBack))),
  centered(strokes("reload", "Reload", around, aroundHead)),
  history,
  strokes("send-now", "Send now", turnUp, headAt(10.6, 2.6, 0, 3.4)),
  strokes("go-to", "Go to", turnRight, headAt(13.4, 10.6, 90, 3.4)),
  external,
  transfer("download", "Download", (points) => [...points]),
  transfer("upload", "Upload", upsideDown),
  share,
  save,
  account("sign-out", "Sign out", 14, 90),
  account("sign-in", "Sign in", 6, -90),
  fullscreen,
  fullscreenExit,
  move,
  reveal("show-above", "Show the lines above", flipped),
  reveal("show-below", "Show the lines below", (points) => [...points]),
  between,
  unfoldAll,
  foldAll
]
