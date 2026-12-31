import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, circle } from "../source/shapes.ts"
import { DETAIL, arrowUp, crossed, turned } from "./shared.ts"
import { UNREAD, marked, off } from "./states.ts"

export const add: Icon = {
  name: "add",
  title: "Add",
  outlined: (pen) => [primary("plus", crossed(pen, 8, 8, 5.3))]
}

export const send: Icon = {
  name: "send",
  title: "Send",
  outlined: (pen) => [primary("arrow", arrowUp(pen, { x: 8, tip: 2.9, end: 13.6, reach: 4.4 }))],
  filled: (pen) => [
    primary(
      "disc",
      pen.solid(circle(8, 8, 6.1)),
      cut(arrowUp(pen, { x: 8, tip: 5, end: 11.4, reach: 2.9 }))
    )
  ]
}

export const done: Icon = {
  name: "done",
  title: "Done",
  outlined: (pen) => [primary("check", pen.line([at(3, 8.7), at(6.3, 12.2), at(13, 3.9)]))]
}

export const more: Icon = {
  name: "more",
  title: "More",
  outlined: (pen) => [primary("dots", ...[3.2, 8, 12.8].map((x) => pen.dot(x, 8, 1.25)))]
}

const lid = (pen: Pen): Shape[] => [
  ...pen.line([at(2, 4.3), at(14, 4.3)]),
  ...pen.line([at(5.5, 4.3), at(5.5, 1.7, 1.8), at(10.5, 1.7, 1.8), at(10.5, 4.3)])
]
const ribs = (pen: Pen, top: number, bottom: number): Shape[] => [
  ...pen.line([at(6.3, top), at(6.5, bottom)], { width: DETAIL }),
  ...pen.line([at(9.7, top), at(9.5, bottom)], { width: DETAIL })
]

export const deleted: Icon = {
  name: "delete",
  title: "Delete",
  outlined: (pen) => [
    primary(
      "can",
      pen.line([at(3.5, 4.3), at(4.1, 14.2, 1.7, EASE), at(11.9, 14.2, 1.7, EASE), at(12.5, 4.3)])
    ),
    primary("lid", lid(pen)),
    secondary("ribs", ribs(pen, 6.7, 11.8))
  ],
  filled: (pen) => [
    primary(
      "can",
      pen.mass([
        at(3.02, 6, 0.4),
        at(12.98, 6, 0.4),
        at(12.44, 14.78, 2.2, EASE),
        at(3.56, 14.78, 2.2, EASE)
      ]),
      cut(ribs(pen, 7.6, 12.9))
    ),
    primary("lid", lid(pen))
  ]
}

const cover = [at(1.6, 2.8, 1.4), at(14.4, 2.8, 1.4), at(14.4, 6.2, 1.2), at(1.6, 6.2, 1.2)]

export const archive: Icon = {
  name: "archive",
  title: "Archive",
  outlined: (pen) => [
    primary(
      "box",
      pen.line([at(2.9, 6.2), at(2.9, 13.3, 1.9, EASE), at(13.1, 13.3, 1.9, EASE), at(13.1, 6.2)])
    ),
    primary("cover", pen.ring(cover)),
    secondary("slot", pen.line([at(6.2, 9.3), at(9.8, 9.3)]))
  ],
  filled: (pen) => [
    primary(
      "box",
      pen.mass([
        at(2.32, 7.95, 0.4),
        at(13.68, 7.95, 0.4),
        at(13.68, 13.88, 2.5, EASE),
        at(2.32, 13.88, 2.5, EASE)
      ]),
      cut(pen.line([at(6.2, 10.3), at(9.8, 10.3)]))
    ),
    primary("cover", pen.solid(cover))
  ]
}

const pinBody = [
  at(5.7, 1.8),
  at(10.3, 1.8),
  at(10.3, 5.8, 2.2),
  at(13, 10, 1.2),
  at(3, 10, 1.2),
  at(5.7, 5.8, 2.2)
]
const pinHead = [at(4.4, 1.8), at(11.6, 1.8)]
const needle = [at(8, 10), at(8, 14.9)]

export const pin: Icon = {
  name: "pin",
  title: "Pin",
  outlined: (pen) => [
    secondary("needle", pen.line(needle)),
    primary("pin", pen.ring(pinBody), pen.line(pinHead))
  ],
  filled: (pen) => [
    secondary("needle", pen.line(needle)),
    primary("pin", pen.solid(pinBody), pen.line(pinHead))
  ]
}

const bellBody = [
  at(3.8, 1.7, 4.2),
  at(12.2, 1.7, 4.2),
  at(12.2, 7.8, 2.6),
  at(14.1, 11.4, 1.3),
  at(1.9, 11.4, 1.3),
  at(3.8, 7.8, 2.6)
]
const clapper = [at(6.2, 14), at(9.8, 14)]

export const notifications: Icon = {
  name: "notifications",
  title: "Notifications",
  outlined: (pen) => [primary("bell", pen.ring(bellBody)), secondary("clapper", pen.line(clapper))],
  filled: (pen) => [primary("bell", pen.solid(bellBody)), secondary("clapper", pen.line(clapper))]
}

const capsule = [at(5.6, 1.5, 2.4), at(10.4, 1.5, 2.4), at(10.4, 9.7, 2.4), at(5.6, 9.7, 2.4)]
const stand = (pen: Pen): Shape[] => [
  ...pen.line([at(3, 7.4), at(3, 12.3, 4.9), at(13, 12.3, 4.9), at(13, 7.4)]),
  ...pen.line([at(8, 12.3), at(8, 15.1)])
]

export const microphone: Icon = {
  name: "microphone",
  title: "Dictate",
  outlined: (pen) => [primary("capsule", pen.ring(capsule)), secondary("stand", stand(pen))],
  filled: (pen) => [primary("capsule", pen.solid(capsule)), secondary("stand", stand(pen))]
}

const close: Icon = {
  name: "close",
  title: "Close",
  outlined: (pen) => [primary("cross", turned(crossed(pen, 8, 8, 5.6), 45))],
  turnsFrom: add
}
const remove: Icon = {
  name: "remove",
  title: "Remove",
  outlined: (pen) => [primary("minus", pen.line([at(2.7, 8), at(13.3, 8)]))]
}
const unarchive: Icon = {
  name: "unarchive",
  title: "Take out of the archive",
  outlined: (pen) => [
    primary(
      "box",
      pen.line([at(2.9, 6.2), at(2.9, 13.3, 1.9, EASE), at(13.1, 13.3, 1.9, EASE), at(13.1, 6.2)])
    ),
    primary("cover", pen.ring(cover)),
    secondary("arrow", arrowUp(pen, { x: 8, tip: 7.7, end: 11.9, reach: 1.9 }))
  ]
}

export const actions: ReadonlyArray<Icon> = [
  add,
  close,
  remove,
  done,
  more,
  send,
  deleted,
  archive,
  unarchive,
  pin,
  off(pin, "Unpin"),
  notifications,
  marked(notifications, "notifications-unread", "New notifications", UNREAD),
  off(notifications, "Notifications off"),
  microphone,
  off(microphone, "Microphone off")
]
