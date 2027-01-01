import { curve, via } from "../source/curve.ts"
import type { Draw, Icon } from "../source/icon.ts"
import { REGULAR_STROKE, cut, primary, secondary } from "../source/pen.ts"
import type { Pen } from "../source/pen.ts"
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
  at(3.1, 1.9, 3.75, EASE),
  at(12.9, 1.9, 3.75, EASE),
  at(12.9, 14.1, 0.9),
  at(10.3, 14.1),
  at(10.3, 10.6, 1.95),
  at(5.7, 10.6, 1.95),
  at(5.7, 14.1),
  at(3.1, 14.1, 0.9)
]

export const bot: Icon = {
  name: "bot",
  title: "Bot",
  outlined: (pen) => [
    primary("body", pen.ring(figure, { width: 0.95 })),
    secondary("eye", pen.dot(8, 6.3, 1.45))
  ],
  filled: (pen) => [primary("body", pen.solid(figure), cut(pen.plain(circle(8, 6.3, 1.75))))]
}

const figureBehind: Corner[] = [
  at(6.6, 1.8),
  at(14.7, 1.8, 2.9, EASE),
  at(14.7, 11.2, 0.9),
  at(12.7, 11.2)
]
const openFigure: Corner[] = [
  at(4.3, 14.2),
  at(1.4, 14.2, 0.9),
  at(1.4, 4.9, 2.95, EASE),
  at(10.6, 4.9, 2.95, EASE),
  at(10.6, 14.2, 0.9),
  at(7.7, 14.2)
]
const front: Corner[] = [
  at(1.3, 4.9, 2.95, EASE),
  at(10.3, 4.9, 2.95, EASE),
  at(10.3, 14.2, 0.9),
  at(7.9, 14.2),
  at(7.9, 11.7, 1.6),
  at(3.7, 11.7, 1.6),
  at(3.7, 14.2),
  at(1.3, 14.2, 0.9)
]
const SHOULDER = { x: 9.4, y: 5.5, r: 3.8 }

const behind: Corner[] = [
  ...arc(SHOULDER.x, SHOULDER.y, SHOULDER.r, 222, 270).slice(0, -1),
  at(14.7, 1.7, 2.9, EASE),
  at(14.7, 11.2, 1),
  at(12.6, 11.2)
]

const hidden = (): Corner[] => {
  const outer = { ...SHOULDER, r: SHOULDER.r + REGULAR_STROKE / 2 }
  const inner = { x: 6.4, y: 8.8, r: 5.58 }
  const start = meeting(inner, outer)
  return [
    ...arc(outer.x, outer.y, outer.r, angleAt(outer, start), 270).slice(0, -1),
    at(15.28, 1.12, 3.35, EASE),
    at(15.28, 11.78, 1.45),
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

const FOLD = { width: 0.8 }
const CORTEX = { width: 0.95 }
const bothHalves = (half: ReadonlyArray<Lobe>): Corner[] =>
  lobes([...half, ...half.toReversed().map((lobe) => ({ ...lobe, x: 16 - lobe.x }))])
const between = [at(8, 2.4), at(8, 13.5)]
const brainWith = (cortex: ReadonlyArray<Corner>, fold: ReadonlyArray<Corner>): Draw => {
  const folds = [fold, mirrored(fold)]
  return (pen) => [
    primary("brain", pen.ring(cortex, CORTEX)),
    secondary("folds", pen.line(between, FOLD), ...folds.map((line) => pen.line(line, FOLD)))
  ]
}

const halfBrain = [
  { x: 9.9, y: 4, r: 2.1, hollow: 1.1 },
  { x: 11.5, y: 6.7, r: 2.4, hollow: 1.1 },
  { x: 11.3, y: 10, r: 2.4, hollow: 1.1 },
  { x: 9.8, y: 12.1, r: 2.1, hollow: 1.1 }
]
const fold = curve([via(13.8, 8.4, 180), via(11.5, 8.7, 155), via(10.6, 10.6, 95)])

const largeHalf = [
  { x: 10, y: 4.1, r: 1.95, hollow: 0.45 },
  { x: 11.9, y: 6.6, r: 1.95, hollow: 0.45 },
  { x: 11.9, y: 9.7, r: 1.95, hollow: 0.45 },
  { x: 9.8, y: 12, r: 1.95, hollow: 0.45 }
]
const largeFold = curve([via(13.6, 8.15, 180), via(11.2, 8.4, 155), via(10.3, 10.1, 95)])

const HALF_STROKE = 0.52
const filledHalf = lobesAlong(
  halfBrain.map(({ x, y, r, hollow }) => ({
    x,
    y,
    r: r + HALF_STROKE,
    hollow: hollow - HALF_STROKE
  })),
  236.4,
  121
)
const filledFolds = [
  curve([via(10.6, 4.4, 100), via(11.2, 6, 40), via(12.4, 6.5, 0)]),
  curve([via(12.6, 9.4, 180), via(11.2, 9.9, 140), via(10.7, 11.2, 95)])
]
const cutFolds = (folds: ReadonlyArray<ReadonlyArray<Corner>>) => (pen: Pen) =>
  cut(folds.flatMap((line) => pen.line(line, FOLD)))

export const reasoning: Icon = {
  name: "reasoning",
  title: "Model and reasoning",
  outlined: brainWith(bothHalves(halfBrain), fold),
  filled: (pen) => [
    primary("right", pen.mass(filledHalf), cutFolds(filledFolds)(pen)),
    primary("left", pen.mass(mirrored(filledHalf)), cutFolds(filledFolds.map(mirrored))(pen))
  ],
  large: { outlined: brainWith(bothHalves(largeHalf), largeFold) }
}

export const agents: ReadonlyArray<Icon> = [bot, reasoning, subagents]

export const claudeCode: Icon = {
  name: "claude-code",
  title: "Claude Code",
  outlined: (pen) => [
    primary(
      "body",
      pen.plain([
        at(14, 7),
        at(16, 7),
        at(16, 9),
        at(14, 9),
        at(14, 11),
        at(13, 11),
        at(13, 13),
        at(12, 13),
        at(12, 11),
        at(11, 11),
        at(11, 13),
        at(10, 13),
        at(10, 11),
        at(6, 11),
        at(6, 13),
        at(5, 13),
        at(5, 11),
        at(4, 11),
        at(4, 13),
        at(3, 13),
        at(3, 11),
        at(2, 11),
        at(2, 9),
        at(0, 9),
        at(0, 7),
        at(2, 7),
        at(2, 3),
        at(14, 3)
      ]),
      cut(pen.plain([at(4, 5), at(5, 5), at(5, 7), at(4, 7)])),
      cut(pen.plain([at(11, 5), at(12, 5), at(12, 7), at(11, 7)]))
    )
  ]
}
