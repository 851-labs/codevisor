import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, arc, body, circle, lobes } from "../source/shapes.ts"
import { DETAIL, holding, shape, window } from "./shared.ts"
import { CHECKED, marked, off } from "./states.ts"

const head = circle(8, 4.8, 3)
const shoulders = body({ left: 2.4, top: 10.2, right: 13.6, bottom: 14.4 }, 3.4, 1.5)

const person: Icon = {
  name: "person",
  title: "Person",
  outlined: (pen) => [primary("head", pen.ring(head)), primary("shoulders", pen.ring(shoulders))],
  filled: (pen) => [primary("head", pen.solid(head)), primary("shoulders", pen.solid(shoulders))]
}

const disc = circle(8, 8, 6)
const bust = [at(4.2, 12.5), at(4.2, 10.3, 2), at(11.8, 10.3, 2), at(11.8, 12.5)]
const filledBust = [
  at(4.4, 11.8, 0.5),
  at(5.1, 9.9, 1.6),
  at(10.9, 9.9, 1.6),
  at(11.6, 11.8, 0.5),
  at(8, 13.4, 3)
]

const account: Icon = {
  name: "account",
  title: "Account",
  outlined: (pen) => [
    primary("frame", pen.ring(disc)),
    secondary("head", pen.dot(8, 6.2, 1.8)),
    secondary("shoulders", pen.line(bust))
  ],
  filled: (pen) => [
    primary("frame", pen.solid(disc), cut(pen.plain(circle(8, 6, 2.1))), cut(pen.plain(filledBust)))
  ]
}

const tower = body({ left: 2, top: 1.8, right: 9.6, bottom: 14.2 }, 2, 1.2)
const annex = [at(9.6, 6.4), at(14, 6.4, 1.8, EASE), at(14, 14.2, 1.2), at(9.6, 14.2)]
const lights = (pen: Pen): Shape[] =>
  [5.2, 8.4].flatMap((y) => [4.5, 7.1].flatMap((x) => pen.dot(x, y, 0.7)))

const organization: Icon = {
  name: "organization",
  title: "Organization",
  outlined: (pen) => [
    primary("tower", pen.ring(tower)),
    primary("annex", pen.line(annex)),
    secondary("lights", lights(pen), pen.line([at(5.8, 11.4), at(5.8, 14)]))
  ],
  filled: (pen) => [
    primary("tower", pen.solid(tower), cut(lights(pen))),
    primary(
      "annex",
      pen.mass([at(11.2, 5.9, 0.5), at(14.5, 5.9, 2), at(14.5, 14.7, 1.6), at(11.2, 14.7, 0.4)])
    )
  ]
}

const mention: Icon = {
  name: "mention",
  title: "Mention",
  outlined: (pen) => [
    primary("ring", pen.ring(circle(8, 8, 2.6))),
    primary(
      "tail",
      pen.line([at(10.6, 5.1), at(10.6, 10.7, 1.7), at(14, 10.7, 1.7), ...arc(8, 8, 6, 0, -290)])
    )
  ]
}

const flap = [at(2, 5.2), at(8, 9.6, 1.2), at(14, 5.2)]
const email = holding("email", "Email", window, (pen) => pen.line(flap))

const accessibility = holding("accessibility", "Accessibility", disc, (pen) => [
  ...pen.dot(8, 4.7, 1),
  ...pen.line([at(4.9, 7), at(11.1, 7)], { width: DETAIL }),
  ...pen.line([at(6, 11.8), at(8, 7.6, 0.5), at(10, 11.8)], { width: DETAIL })
])

const heart = lobes([
  { x: 4.9, y: 5.7, r: 3.3, hollow: 0.5 },
  { x: 11.1, y: 5.7, r: 3.3 },
  { x: 8, y: 12.7, r: 1 }
])

const POINTS = 5
const starCorners: Corner[] = Array.from({ length: POINTS * 2 }, (_, i) => {
  const [far, r] = i % 2 === 0 ? [7.2, 0.9] : [3.5, 0.5]
  const angle = ((i * 180) / POINTS - 90) * (Math.PI / 180)
  return at(8 + far * Math.cos(angle), 8.5 + far * Math.sin(angle), r)
})
const star = shape("star", "Star", starCorners)

export const people: ReadonlyArray<Icon> = [
  person,
  account,
  marked(account, "account-connected", "Connected account", CHECKED),
  organization,
  mention,
  email,
  accessibility,
  shape("like", "Like", heart),
  star,
  off(star, "Remove the star")
]
