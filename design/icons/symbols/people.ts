import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, lobes, mirrored } from "../source/shapes.ts"
import { END_ROUND } from "../source/stroke.ts"
import { DETAIL, holding, shape, window } from "./shared.ts"
import { CHECKED, marked, off, slash } from "./states.ts"

const head = circle(8, 4.6, 2.9)
const shoulders = body({ left: 2.3, top: 9.6, right: 13.7, bottom: 14.2 }, 3.3, 1.05)

const person: Icon = {
  name: "person",
  title: "Person",
  outlined: (pen) => [primary("head", pen.ring(head)), primary("shoulders", pen.ring(shoulders))],
  filled: (pen) => [primary("head", pen.solid(head)), primary("shoulders", pen.solid(shoulders))]
}

const disc = circle(8, 8, 6)
const bust = arc(8, 14.2, 4.3, 203, 337)
const filledBust = [...arc(8, 14.3, 4.1, 216.2, 323.8), ...arc(8, 8, 5.1, 49.5, 130.5).slice(1, -1)]

const account: Icon = {
  name: "account",
  title: "Account",
  outlined: (pen) => [
    primary("frame", pen.ring(disc)),
    secondary("head", pen.dot(8, 6.3, 1.85)),
    secondary("shoulders", pen.line(bust))
  ],
  filled: (pen) => [
    primary("frame", pen.solid(disc), cut(pen.plain(circle(8, 6, 2.1))), cut(pen.plain(filledBust)))
  ]
}

const tower = [at(2.9, 14.1), at(2.9, 2, 1.3), at(9.5, 2, 1.3), at(9.5, 14.1)]
const annex = [at(9.5, 6.8), at(13.2, 6.8, 1.2), at(13.2, 14.1)]
const ground = [at(1.2, 14.1), at(14.8, 14.1)]
const lights = (pen: Pen): Shape[] =>
  [5.1, 8].flatMap((y) => [5.1, 7.3].flatMap((x) => pen.dot(x, y, 0.65)))
const door = [at(6.2, 11.2), at(6.2, 14)]

const organization: Icon = {
  name: "organization",
  title: "Organization",
  outlined: (pen) => [
    primary("tower", pen.line(tower), pen.line(ground)),
    primary("annex", pen.line(annex)),
    secondary("lights", lights(pen), pen.line(door, { width: DETAIL }))
  ],
  filled: (pen) => [
    primary(
      "tower",
      pen.solid(tower),
      cut(lights(pen)),
      cut(pen.line([at(6.2, 11.2), at(6.2, 13)]))
    ),
    primary(
      "annex",
      pen.mass([at(11.2, 6.2, 0.4), at(13.8, 6.2, 1.5), at(13.8, 14.4, 0.2), at(11.2, 14.4, 0.2)])
    ),
    primary("ground", pen.line(ground))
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

const flap = [at(1.7, 4.9), at(8, 9.5, 0.5), at(14.3, 4.9)]
const email: Icon = {
  ...holding("email", "Email", window, (pen) => pen.line(flap)),
  filled: (pen) => [
    primary("frame", pen.solid(window), cut(pen.line([at(3.3, 6), at(8, 9.5, 0.5), at(12.7, 6)])))
  ]
}

const LEG = { x: 0.56, y: 0.83 }
const figure = (pen: Pen): Shape[] => {
  const h = (pen.stroke * DETAIL) / 2
  const soft = h * END_ROUND
  const side = [
    at(11.4, 6.7 - h, soft),
    at(11.4, 6.7 + h, soft),
    at(8 + h * 1.1, 7.35 + h),
    at(8 + h * 1.1, 9.5 - h * 0.16),
    at(9.9 + h * LEG.y, 12.3 - h * LEG.x, soft),
    at(9.9 - h * LEG.y, 12.3 + h * LEG.x, soft)
  ]
  return [
    ...pen.dot(8, 4.7, 1.05),
    ...pen.plain([at(8, 7.35 - h), ...side, at(8, 9.5 + h * 1.78), ...mirrored(side).toReversed()])
  ]
}
const accessibility = holding("accessibility", "Accessibility", disc, figure)

const heart = lobes([
  { x: 4.9, y: 5.7, r: 3.3, hollow: 0.5 },
  { x: 11.1, y: 5.7, r: 3.3 },
  { x: 8, y: 12.7, r: 1 }
])

const POINTS = 5
const starCorners: Corner[] = Array.from({ length: POINTS * 2 }, (_, i) => {
  const [far, r] = i % 2 === 0 ? [7.4, 1.15] : [3.6, 0.6]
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
  off(star, "Remove the star", slash(at(2.7, 1.7), at(14.1, 13.1)))
]
