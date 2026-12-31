import type { Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE } from "../source/shapes.ts"
import { exclamation, holding, question, shape } from "./shared.ts"
import { UNREAD, marked } from "./states.ts"

const bubble = [
  at(1.8, 2.3, 3.6, EASE),
  at(14.2, 2.3, 3.6, EASE),
  at(14.2, 12, 2.8, EASE),
  at(5.2, 12, 1.2),
  at(1.8, 14.7, 0.9)
]
const chat = shape("chat", "Chat", bubble)

const front = [
  at(1.3, 5.6, 2.9, EASE),
  at(10.6, 5.6, 2.9, EASE),
  at(10.6, 12.7, 2.2, EASE),
  at(4.1, 12.7, 1),
  at(1.3, 15, 0.8)
]
const behind = [at(5.4, 2), at(14.7, 2, 3, EASE), at(14.7, 11.4, 0.9), at(13, 10)]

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
