import type { Icon } from "../source/icon.ts"
import { REGULAR_STROKE, cut, primary, secondary } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import {
  EASE,
  angleAt,
  arc,
  circle,
  lobes,
  lobesAlong,
  meeting,
  mirrored
} from "../source/shapes.ts"
import type { Lobe } from "../source/shapes.ts"

const figure: Corner[] = [
  at(3, 1.8, 4.4, EASE),
  at(13, 1.8, 4.4, EASE),
  at(13, 14.1, 1.2),
  at(10.3, 14.1),
  at(10.3, 10.5, 2.3),
  at(5.7, 10.5, 2.3),
  at(5.7, 14.1),
  at(3, 14.1, 1.2)
]

export const bot: Icon = {
  name: "bot",
  title: "Bot",
  outlined: (pen) => [primary("body", pen.ring(figure)), secondary("eye", pen.dot(8, 6.2, 1.6))],
  filled: (pen) => [primary("body", pen.solid(figure), cut(pen.plain(circle(8, 6.2, 1.8))))]
}

const figureBehind: Corner[] = [
  at(6.6, 1.8),
  at(14.7, 1.8, 3.8, EASE),
  at(14.7, 11.2, 1.3),
  at(13.1, 11.2)
]
const openFigure: Corner[] = [
  at(4.3, 14.2),
  at(1.4, 14.2, 1.2),
  at(1.4, 4.9, 3.9, EASE),
  at(10.6, 4.9, 3.9, EASE),
  at(10.6, 14.2, 1.2),
  at(7.7, 14.2)
]
const front: Corner[] = [
  at(1.3, 4.9, 3.9, EASE),
  at(10.3, 4.9, 3.9, EASE),
  at(10.3, 14.2, 1.2),
  at(7.9, 14.2),
  at(7.9, 11.7, 2.1),
  at(3.7, 11.7, 2.1),
  at(3.7, 14.2),
  at(1.3, 14.2, 1.2)
]
const SHOULDER = { x: 9.4, y: 5.5, r: 3.8 }

const behind: Corner[] = [
  ...arc(SHOULDER.x, SHOULDER.y, SHOULDER.r, 222, 270).slice(0, -1),
  at(14.7, 1.7, 3.8, EASE),
  at(14.7, 11.2, 1.3),
  at(12.6, 11.2)
]

const hidden = (): Corner[] => {
  const outer = { ...SHOULDER, r: SHOULDER.r + REGULAR_STROKE / 2 }
  const inner = { x: 6.4, y: 8.8, r: 5.58 }
  const start = meeting(inner, outer)
  return [
    ...arc(outer.x, outer.y, outer.r, angleAt(outer, start), 270).slice(0, -1),
    at(15.28, 1.12, 4.38, EASE),
    at(15.28, 11.78, 1.9),
    at(11.98, 11.78, 0.3),
    ...arc(inner.x, inner.y, inner.r, 360, angleAt(inner, start)).slice(0, -1)
  ]
}

export const subagents: Icon = {
  name: "subagents",
  title: "Subagents",
  outlined: (pen) => [
    secondary("behind", pen.line(figureBehind)),
    primary("front", pen.line(openFigure)),
    primary("eye", pen.dot(6, 8.8, 1.5))
  ],
  filled: (pen) => [
    secondary("behind", pen.mass(hidden())),
    primary("front", pen.solid(front), cut(pen.plain(circle(5.8, 8.3, 1.55))))
  ],
  large: {
    outlined: (pen) => [
      secondary("behind", pen.line(behind)),
      primary("front", pen.ring(front)),
      primary("eye", pen.dot(5.8, 8.3, 1.4))
    ]
  }
}

const HOLLOW = 0.9
const half: Lobe[] = [
  { x: 10.1, y: 4.5, r: 2.65, hollow: HOLLOW },
  { x: 12, y: 8.9, r: 2.75, hollow: HOLLOW },
  { x: 9.8, y: 12, r: 2.05, hollow: HOLLOW }
]
const brain = lobes([...half, ...half.toReversed().map((lobe) => ({ ...lobe, x: 16 - lobe.x }))])

const CHANNEL = 0.55
const angleWhere = (lobe: Lobe): number =>
  (Math.acos((8 + CHANNEL - lobe.x) / (lobe.r + REGULAR_STROKE / 2)) * 180) / Math.PI
const filledHalf = lobesAlong(
  half.map((lobe) => ({
    ...lobe,
    r: lobe.r + REGULAR_STROKE / 2,
    hollow: HOLLOW - REGULAR_STROKE / 2
  })),
  360 - angleWhere(half[0]!),
  angleWhere(half.at(-1)!)
)
const FOLD = 6.6

export const reasoning: Icon = {
  name: "reasoning",
  title: "Model and reasoning",
  outlined: (pen) => [
    secondary(
      "folds",
      pen.line([at(8, 2.6), at(8, 13.4)]),
      pen.line([at(13, FOLD), at(10.6, FOLD)]),
      pen.line([at(3, FOLD), at(5.4, FOLD)])
    ),
    primary("brain", pen.ring(brain))
  ],
  filled: (pen) => [
    primary("right", pen.mass(filledHalf)),
    primary("left", pen.mass(mirrored(filledHalf)))
  ]
}

export const agents: ReadonlyArray<Icon> = [bot, reasoning, subagents]
