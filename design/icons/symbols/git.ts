import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { circle } from "../source/shapes.ts"
import { crossed, tile } from "./shared.ts"

const NODE = 1.6

const trunk = (pen: Pen, x: number, node: (y: number) => Shape[]): Shape[] => [
  ...node(3.4),
  ...node(12.6),
  ...pen.line([at(x, 5), at(x, 11)])
]
const branched = (pen: Pen): Shape[] => [
  ...pen.dot(11.7, 4.4, 2),
  ...pen.line([at(11.7, 5), at(11.7, 8.7, 2.6), at(4.3, 8.7)])
]

export const branch: Icon = {
  name: "branch",
  title: "Git branch",
  rival: "arrow.triangle.branch",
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

const request = (pen: Pen): Shape[] => [
  ...pen.line([at(12.1, 11.6), at(12.1, 3.6, 2.4), at(8.2, 3.6)]),
  ...pen.line([at(10, 1.4), at(7.8, 3.6), at(10, 5.8)])
]

export const pullRequest: Icon = {
  name: "pull-request",
  title: "Pull request",
  rival: "arrow.triangle.pull",
  outlined: (pen) => [
    primary(
      "base",
      trunk(pen, 3.9, (y) => pen.ring(circle(3.9, y, NODE)))
    ),
    secondary(
      "request",
      pen.line([at(12.1, 11), at(12.1, 3.6, 2.4), at(8.2, 3.6)]),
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

const signs = (pen: Pen): Shape[] => [
  ...crossed(pen, 8, 6.4, 2.2),
  ...pen.line([at(5.8, 11), at(10.2, 11)])
]

export const changes: Icon = {
  name: "changes",
  title: "Changes",
  rival: "plus.forwardslash.minus",
  outlined: (pen) => [primary("tile", pen.ring(tile)), secondary("signs", signs(pen))],
  filled: (pen) => [primary("tile", pen.solid(tile), cut(signs(pen)))]
}
