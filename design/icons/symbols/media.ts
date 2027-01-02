import { curve, via } from "../source/curve.ts"
import type { Drawings, Icon } from "../source/icon.ts"
import { primary, secondary } from "../source/pen.ts"
import type { Layer, Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { arc, body, circle, mirrored, moved, rotated } from "../source/shapes.ts"
import { holding, shape } from "./shared.ts"

const triangle = [at(4.2, 1.8, 1.2), at(14, 8, 1.05), at(9.1, 11.1, 0), at(4.2, 14.2, 1.2)]
const play = shape("play", "Play", triangle)
const stop: Icon = {
  ...shape("stop", "Stop", body({ left: 3.75, top: 3.75, right: 12.25, bottom: 12.25 }, 1.5, 1.5)),
  turnsFrom: play
}

const bar = (left: number): Corner[] =>
  body({ left, top: 3.2, right: left + 2.5, bottom: 12.8 }, 0.8, 0.8)
const second = (shapes: Shape[]): Layer => primary("second", shapes)
const gathered = (layer: Layer): Layer => ({
  ...layer,
  finish: (commands) => commands.map((c) => ({ ...c, points: c.points.map(() => at(9, 8)) }))
})
const playInTwo: Drawings = {
  outlined: (pen) => [primary("shape", pen.ring(triangle)), gathered(second(pen.ring(bar(9.7))))],
  filled: (pen) => [primary("shape", pen.solid(triangle)), gathered(second(pen.solid(bar(9.7))))]
}
const pause: Icon = {
  name: "pause",
  title: "Pause",
  outlined: (pen) => [primary("shape", pen.ring(bar(3.8))), second(pen.ring(bar(9.7)))],
  filled: (pen) => [primary("shape", pen.solid(bar(3.8))), second(pen.solid(bar(9.7)))],
  turnsFrom: { name: "play", ...playInTwo }
}

const hear = holding(
  "play-sound",
  "Play the sound",
  circle(8, 8, 7),
  (pen) => pen.mass([at(5.9, 4.3, 0.6), at(11.9, 8, 0.6), at(5.9, 11.7, 0.6)]),
  { width: 0.7 }
)

const smallPlay = [at(1.6, 3.3, 0.9), at(8.6, 8, 0.8), at(1.6, 12.7, 0.9)]
const PAUSE = [11, 14.2]

const playPause: Icon = {
  name: "play-pause",
  title: "Play or pause",
  outlined: (pen) => [
    primary("play", pen.ring(smallPlay)),
    secondary("pause", ...PAUSE.map((x) => pen.line([at(x, 3.2), at(x, 12.8)], { width: 1.1 })))
  ]
}

const step = [at(2.8, 2.6, 1), at(11.4, 8, 0.9), at(2.8, 13.4, 1)]
const edge = [at(14.1, 2.6), at(14.1, 13.4)]
const frame = (
  name: string,
  title: string,
  side: (points: ReadonlyArray<Corner>) => Corner[]
): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("step", pen.ring(side(step))),
    secondary("edge", pen.line(side(edge), { width: 1.1 }))
  ],
  filled: (pen) => [
    primary("step", pen.solid(side(step))),
    secondary("edge", pen.line(side(edge), { width: 1.1 }))
  ]
})

const handset = [
  ...curve([via(1.2, 8.8, -88), via(8, 4.2, 0), via(14.8, 8.8, 88)]),
  at(14.9, 11.5, 1.1),
  at(10.8, 11.5, 1.1),
  at(10.5, 8.3, 0.8),
  at(5.5, 8.3, 0.8),
  at(5.2, 11.5, 1.1),
  at(1.1, 11.5, 1.1)
]
const hangUp = shape("hang-up", "Hang up", handset)
const call: Icon = shape("call", "Call", moved(rotated(handset, -135), 0, 0))

const HEIGHTS = [1.6, 4, 5.8, 3.2, 1.6]
const voice: Icon = {
  name: "voice",
  title: "Voice",
  outlined: (pen) => [
    primary(
      "wave",
      ...HEIGHTS.map((height, i) =>
        pen.line([at(2 + i * 3, 8 - height), at(2 + i * 3, 8 + height)], { width: 1.1 })
      )
    )
  ]
}

const speaker = [
  at(1.2, 5.5, 0.9),
  at(3.8, 5.5, 0.45),
  at(7.6, 2.3, 0.55),
  at(7.6, 13.7, 0.55),
  at(3.8, 10.5, 0.45),
  at(1.2, 10.5, 0.9)
]
const waves = (pen: Pen): Shape[] => [
  ...pen.line(arc(5.6, 8, 5.2, -36, 36)),
  ...pen.line(arc(5.6, 8, 8.8, -40, 40))
]
const volumeLow = shape("volume-low", "Quieter", speaker)
const volumeHigh: Icon = {
  name: "volume-high",
  title: "Louder",
  outlined: (pen) => [primary("speaker", pen.ring(speaker)), secondary("waves", waves(pen))],
  filled: (pen) => [primary("speaker", pen.solid(speaker)), secondary("waves", waves(pen))]
}

const silence = (pen: Pen): Shape[] => [
  ...pen.line([at(10.6, 5.7), at(15.2, 10.3)]),
  ...pen.line([at(15.2, 5.7), at(10.6, 10.3)])
]
const volumeOff: Icon = {
  name: "volume-off",
  title: "Sound off",
  outlined: (pen) => [primary("speaker", pen.ring(speaker)), secondary("silence", silence(pen))],
  filled: (pen) => [primary("speaker", pen.solid(speaker)), secondary("silence", silence(pen))]
}

export const media: ReadonlyArray<Icon> = [
  play,
  hear,
  pause,
  stop,
  playPause,
  frame("frame-previous", "Previous frame", mirrored),
  frame("frame-next", "Next frame", (points) => [...points]),
  call,
  { ...hangUp, turnsFrom: call },
  voice,
  volumeLow,
  volumeHigh,
  volumeOff
]
