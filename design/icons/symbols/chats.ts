import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE } from "../source/shapes.ts"
import { exclamation, holding, question, shape } from "./shared.ts"
import { UNREAD, marked } from "./states.ts"

const bubble = [
  at(1.7, 2.3, 2.75, EASE),
  at(14.3, 2.3, 2.75, EASE),
  at(14.3, 12.1, 2.15, EASE),
  at(5.1, 12.1, 0.9),
  at(1.7, 14.8, 0.55)
]
const chat = shape("chat", "Chat", bubble, { width: 1.03 })

const front = [
  at(1.5, 5.5, 2.15, EASE),
  at(10.8, 5.5, 2.15, EASE),
  at(10.8, 12.5, 1.65, EASE),
  at(4.3, 12.5, 0.75),
  at(1.5, 14.8, 0.55)
]
const behind = [at(5.6, 2.1), at(14.4, 2.1, 2.3, EASE), at(14.4, 10.6)]

const chats: Icon = {
  name: "chats",
  title: "Chats",
  outlined: (pen) => [secondary("behind", pen.line(behind)), primary("front", pen.ring(front))],
  filled: (pen) => [secondary("behind", pen.line(behind)), primary("front", pen.solid(front))]
}

const quote: Icon = {
  name: "quote",
  title: "Quote",
  outlined: (pen) => [
    secondary("bar", pen.line([at(2.6, 2.6), at(2.6, 13.4)], { width: 1.5 })),
    primary(
      "lines",
      pen.line([at(6, 3.5), at(14, 3.5)]),
      pen.line([at(6, 8), at(14, 8)]),
      pen.line([at(6, 12.5), at(11, 12.5)])
    )
  ]
}

export const messages: ReadonlyArray<Icon> = [
  chat,
  marked(chat, "chat-unread", "Unread chat", UNREAD),
  holding("chat-question", "Needs an answer", bubble, (pen) => question(pen, 8, 4.1)),
  holding("chat-alert", "Chat failed", bubble, (pen) => exclamation(pen, 8, 4.2)),
  chats,
  quote
]
