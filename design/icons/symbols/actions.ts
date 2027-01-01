import { centered } from "../source/center.ts"
import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, circle } from "../source/shapes.ts"
import { FREE_ARROW, arrowUp, crossed, holding, turned } from "./shared.ts"
import { UNREAD, marked, off, slash } from "./states.ts"

export const add: Icon = {
  name: "add",
  title: "Add",
  outlined: (pen) => [primary("plus", crossed(pen, 8, 8, 5.5, 1.06))]
}

export const send: Icon = {
  ...centered({
    name: "send",
    title: "Send",
    outlined: (pen) => [primary("arrow", arrowUp(pen, FREE_ARROW))]
  }),
  filled: (pen) => [
    primary(
      "disc",
      pen.solid(circle(8, 8, 6.1)),
      cut(arrowUp(pen, { x: 8, tip: 5, end: 11.4, reach: 2.9 }))
    )
  ]
}

export const done = centered({
  name: "done",
  title: "Done",
  outlined: (pen) => [primary("check", pen.line([at(3, 8.7), at(6.3, 12.2), at(13, 3.9)]))]
})

export const more: Icon = {
  name: "more",
  title: "More",
  outlined: (pen) => [primary("dots", ...[3, 8, 13].map((x) => pen.bead(x, 8, 1.28)))]
}

const options = holding("options", "Options", circle(8, 8, 6.2), (pen) =>
  [5, 8, 11].flatMap((x) => pen.bead(x, 8, 0.95))
)

const lid = (pen: Pen): Shape[] => [
  ...pen.line([at(2, 4.3), at(14, 4.3)]),
  ...pen.line([at(5.7, 4.3), at(5.7, 1.9, 1.2), at(10.3, 1.9, 1.2), at(10.3, 4.3)], { width: 0.9 })
]
const ribs = (pen: Pen, top: number, bottom: number): Shape[] => [
  ...pen.line([at(6.4, top), at(6.55, bottom)], { width: 0.8 }),
  ...pen.line([at(9.6, top), at(9.45, bottom)], { width: 0.8 })
]

export const deleted = centered({
  name: "delete",
  title: "Delete",
  outlined: (pen) => [
    primary(
      "can",
      pen.line([at(3.5, 4.3), at(4.1, 14.2, 1.3, EASE), at(11.9, 14.2, 1.3, EASE), at(12.5, 4.3)], {
        width: 0.97
      })
    ),
    primary("lid", lid(pen)),
    secondary("ribs", ribs(pen, 7, 11.4))
  ],
  filled: (pen) => [
    primary(
      "can",
      pen.mass([
        at(3.02, 6, 0.4),
        at(12.98, 6, 0.4),
        at(12.44, 14.78, 1.65, EASE),
        at(3.56, 14.78, 1.65, EASE)
      ]),
      cut(ribs(pen, 7.6, 12.9))
    ),
    primary("lid", lid(pen))
  ]
})

const cover = [at(1.6, 2.8, 1.05), at(14.4, 2.8, 1.05), at(14.4, 6.2, 0.9), at(1.6, 6.2, 0.9)]

export const archive: Icon = {
  name: "archive",
  title: "Archive",
  outlined: (pen) => [
    primary(
      "box",
      pen.line([at(2.9, 6.2), at(2.9, 13.3, 1.45, EASE), at(13.1, 13.3, 1.45, EASE), at(13.1, 6.2)])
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
        at(13.68, 13.88, 1.9, EASE),
        at(2.32, 13.88, 1.9, EASE)
      ]),
      cut(pen.line([at(6.2, 10.3), at(9.8, 10.3)]))
    ),
    primary("cover", pen.solid(cover))
  ]
}

const pinBody = [
  at(5.7, 1.8),
  at(10.3, 1.8),
  at(10.3, 5.8, 1.65),
  at(13, 10, 0.9),
  at(3, 10, 0.9),
  at(5.7, 5.8, 1.65)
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
  at(3.6, 1.5, 4.4),
  at(12.4, 1.5, 4.4),
  at(12.4, 7.8, 2),
  at(14.35, 11.5, 1),
  at(1.65, 11.5, 1),
  at(3.6, 7.8, 2)
]
const clapper = [at(5.9, 14.15), at(10.1, 14.15)]
const CLAPPER = { width: 1.1 }

export const notifications: Icon = {
  name: "notifications",
  title: "Notifications",
  outlined: (pen) => [
    primary("bell", pen.ring(bellBody, { width: 1.02 })),
    secondary("clapper", pen.line(clapper, CLAPPER))
  ],
  filled: (pen) => [
    primary("bell", pen.solid(bellBody)),
    secondary("clapper", pen.line(clapper, CLAPPER))
  ]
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
  outlined: (pen) => [primary("cross", turned(crossed(pen, 8, 8, 5.9, 1.06), 45))],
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
      pen.line([at(2.9, 6.2), at(2.9, 13.3, 1.45, EASE), at(13.1, 13.3, 1.45, EASE), at(13.1, 6.2)])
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
  options,
  send,
  deleted,
  archive,
  unarchive,
  pin,
  off(pin, "Unpin", slash(at(1.8, 2.8), at(13.2, 14.2))),
  notifications,
  marked(notifications, "notifications-unread", "New notifications", UNREAD),
  off(notifications, "Notifications off"),
  microphone,
  off(microphone, "Microphone off")
]
