import { centered } from "../source/center.ts"
import { curve, via } from "../source/curve.ts"
import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { circle, mirrored } from "../source/shapes.ts"
import { DETAIL, crossed, holding, turned, window } from "./shared.ts"
import { CHECKED, FAILED, RUNNING, marked } from "./states.ts"

const NODE = 1.6

const trunk = (pen: Pen, x: number, node: (y: number) => Shape[]): Shape[] => [
  ...node(3.4),
  ...node(12.6),
  ...pen.line([at(x, 5), at(x, 11)])
]
const branched = (pen: Pen): Shape[] => [
  ...pen.dot(11.7, 4.2, 1.85),
  ...pen.line([at(11.7, 5), at(11.7, 8.7, 2), at(4.3, 8.7)])
]

export const branch: Icon = {
  name: "branch",
  title: "Git branch",
  outlined: (pen) => [
    primary(
      "trunk",
      trunk(pen, 4.3, (y) => pen.ring(circle(4.3, y, NODE)))
    ),
    secondary("branch", branched(pen))
  ],
  filled: (pen) => [
    primary(
      "trunk",
      trunk(pen, 4.3, (y) => pen.solid(circle(4.3, y, NODE)))
    ),
    secondary("branch", branched(pen))
  ]
}

const raised = (pen: Pen): Shape[] => [
  ...pen.dot(11.7, 3.4, 1.85),
  ...pen.line([at(11.7, 4), at(11.7, 7.4, 2), at(4.3, 7.4)])
]
const checkedOut: Icon = {
  ...branch,
  outlined: (pen) => [branch.outlined(pen)[0]!, secondary("branch", raised(pen))],
  filled: (pen) => [branch.filled!(pen)[0]!, secondary("branch", raised(pen))]
}

const merged: Icon = {
  name: "pull-request-merged",
  title: "Merged pull request",
  outlined: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.ring(circle(3.9, y, NODE)))
    ),
    secondary(
      "merge",
      pen.line([at(3.9, 5), at(3.9, 9.3, 3.4), at(10.5, 9.3)]),
      pen.ring(circle(12.1, 9.3, NODE))
    )
  ]
}
const closed: Icon = {
  name: "pull-request-closed",
  title: "Closed pull request",
  outlined: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.ring(circle(3.9, y, NODE)))
    ),
    secondary(
      "request",
      turned(crossed(pen, 12.1, 3.4, 2.5), 45, { x: 12.1, y: 3.4 }),
      pen.line([at(12.1, 7.4), at(12.1, 11)]),
      pen.ring(circle(12.1, 12.6, NODE))
    )
  ]
}
const draft: Icon = {
  name: "pull-request-draft",
  title: "Draft pull request",
  outlined: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.ring(circle(3.9, y, NODE)))
    ),
    secondary(
      "request",
      pen.dot(12.1, 3.4, 1),
      pen.dot(12.1, 7.6, 1),
      pen.ring(circle(12.1, 12.6, NODE))
    )
  ]
}

const request = (pen: Pen): Shape[] => [
  ...pen.line([at(12.1, 11.6), at(12.1, 3.6, 1.8), at(8.2, 3.6)]),
  ...pen.line([at(10, 1.4), at(7.8, 3.6), at(10, 5.8)])
]

export const pullRequest: Icon = {
  name: "pull-request",
  title: "Pull request",
  outlined: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.ring(circle(3.9, y, NODE)))
    ),
    secondary(
      "request",
      pen.line([at(12.1, 11), at(12.1, 3.6, 1.8), at(8.2, 3.6)]),
      pen.line([at(10, 1.4), at(7.8, 3.6), at(10, 5.8)]),
      pen.ring(circle(12.1, 12.6, NODE))
    )
  ],
  filled: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.solid(circle(3.9, y, NODE)))
    ),
    secondary("request", request(pen), pen.solid(circle(12.1, 12.6, NODE)))
  ]
}

const SIGN = 4.1
const signs = (pen: Pen): Shape[] => [
  ...crossed(pen, 8, 6, SIGN),
  ...pen.line([at(8 - SIGN, 13.2), at(8 + SIGN, 13.2)])
]

export const changes: Icon = {
  name: "changes",
  title: "Changes",
  outlined: (pen) => [primary("signs", signs(pen))]
}

const bracket = [at(5.1, 4.2), at(1.3, 8), at(5.1, 11.8)]

const code: Icon = {
  name: "code",
  title: "Code",
  outlined: (pen) => [
    primary("brackets", pen.line(bracket), pen.line(mirrored(bracket))),
    secondary("slash", pen.line([at(9.3, 3.2), at(6.7, 12.8)]))
  ]
}

const letter = curve([
  via(12, 2.4, 180),
  via(9.3, 4.9, 103),
  via(7.1, 11.1, 103),
  via(4.4, 13.6, 180)
])

const functionIcon = centered({
  name: "function",
  title: "Function",
  outlined: (pen) => [
    primary("letter", pen.line(letter)),
    secondary("bar", pen.line([at(5, 7), at(11.2, 7)]))
  ]
})

const LINES = [6.4, 9.6]

const unified = holding(
  "unified",
  "Changes in one column",
  window,
  (pen) => LINES.flatMap((y) => pen.line([at(4.4, y), at(11.6, y)], { width: DETAIL })),
  { width: 0.95 }
)

export const git: ReadonlyArray<Icon> = [
  branch,
  pullRequest,
  draft,
  marked(checkedOut, "pull-request-running", "Pull request, its checks are running", RUNNING),
  marked(checkedOut, "pull-request-passed", "Pull request, its checks passed", CHECKED),
  marked(checkedOut, "pull-request-failed", "Pull request, a check failed", FAILED),
  merged,
  closed,
  changes,
  unified,
  code,
  functionIcon
]
