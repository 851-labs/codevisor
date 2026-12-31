import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, arc, body, circle, flipped, mirrored, rotated } from "../source/shapes.ts"
import { crossed, exclamation, headAt, holding, shape } from "./shared.ts"
import { off } from "./states.ts"

const picture = body({ left: 1.4, top: 2.6, right: 14.6, bottom: 13.4 }, 2.8, 1.9)
const hill = [at(1.7, 11.6), at(5.4, 8.4, 0.9), at(7.9, 10.6), at(10.4, 7.8, 0.9), at(14.4, 11.4)]
const scene = (pen: Pen): Shape[] => [...pen.dot(5, 5.9, 1.05), ...pen.line(hill)]
const image = holding("image", "Image", picture, scene)

const frontPicture = body({ left: 1.2, top: 5, right: 11.8, bottom: 13.9 }, 2.4, 1.8)
const pictureBehind = [at(5, 1.9), at(14.8, 1.9, 2.8, EASE), at(14.8, 10.6)]
const smallScene = (pen: Pen): Shape[] => [
  ...pen.dot(4.4, 8, 0.9),
  ...pen.line([at(3.2, 13.4), at(7.6, 9.4, 0.8), at(11.4, 12.6)])
]
const images: Icon = {
  name: "images",
  title: "Images",
  outlined: (pen) => [
    secondary("behind", pen.line(pictureBehind)),
    primary("front", pen.ring(frontPicture)),
    secondary("scene", smallScene(pen))
  ]
}

const reel = body({ left: 1.2, top: 3.7, right: 10.2, bottom: 12.3 }, 2.6, 1.9)
const lens = [at(12.3, 7, 0.4), at(15, 4.9, 0.7), at(15, 11.1, 0.7), at(12.3, 9, 0.4)]
const video: Icon = {
  name: "video",
  title: "Video",
  outlined: (pen) => [primary("body", pen.ring(reel)), secondary("lens", pen.mass(lens))],
  filled: (pen) => [primary("body", pen.solid(reel)), secondary("lens", pen.mass(lens))]
}

const casing = [
  at(1.2, 4.5, 2.3, EASE),
  at(4.6, 4.5, 0.8),
  at(5.9, 2.4, 1.1),
  at(10.1, 2.4, 1.1),
  at(11.4, 4.5, 0.8),
  at(14.8, 4.5, 2.3, EASE),
  at(14.8, 13.3, 1.9, EASE),
  at(1.2, 13.3, 1.9, EASE)
]
const camera = holding("camera", "Camera", casing, (pen) => pen.ring(circle(8, 8.7, 2.5)))
const filledCamera: Icon = {
  ...camera,
  filled: (pen) => [primary("frame", pen.solid(casing), cut(pen.plain(circle(8, 8.7, 2.7))))]
}

const finder = [at(2.2, 5.6), at(2.2, 2.2, 3, EASE), at(5.6, 2.2)]
const finderLow = [at(2.2, 10.4), at(2.2, 13.8, 1.9, EASE), at(5.6, 13.8)]
const corners = (pen: Pen): Shape[] =>
  [finder, mirrored(finder), finderLow, mirrored(finderLow)].flatMap((line) => pen.line(line))

const screenshot: Icon = {
  name: "screenshot",
  title: "Screenshot",
  outlined: (pen) => [
    primary("corners", corners(pen)),
    secondary("lens", pen.ring(circle(8, 8, 2.4)))
  ]
}
const recordScreen: Icon = {
  name: "record-screen",
  title: "Record the screen",
  outlined: (pen) => [primary("corners", corners(pen)), secondary("record", pen.dot(8, 8, 2.9))]
}

const cube = [
  at(8, 1.2, 1.2),
  at(13.9, 4.5, 1.2),
  at(13.9, 11.5, 1.2),
  at(8, 14.8, 1.2),
  at(2.1, 11.5, 1.2),
  at(2.1, 4.5, 1.2)
]
const cubeEdges = (pen: Pen): Shape[] => [
  ...pen.line([at(2.5, 4.9), at(8, 8, 0.4), at(13.5, 4.9)]),
  ...pen.line([at(8, 8), at(8, 14.4)])
]
const model: Icon = {
  name: "model-3d",
  title: "3D model",
  outlined: (pen) => [primary("cube", pen.ring(cube)), secondary("edges", cubeEdges(pen))]
}

const eyelid = [
  at(0.8, 8, 1.1),
  ...arc(8, 11.9, 8.3, 208, 332).slice(1, -1),
  at(15.2, 8, 1.1),
  ...arc(8, 4.1, 8.3, 28, 152).slice(1, -1)
]
const preview = holding("preview", "Preview", eyelid, (pen) => pen.dot(8, 8, 2.1))

const pages = [
  at(8, 4.4),
  at(6.2, 2.7, 1.2),
  at(1.4, 2.7, 1.2),
  at(1.4, 12, 1.2),
  at(6.2, 12, 1.2),
  at(8, 13.7)
]
const book: Icon = {
  name: "book",
  title: "Book",
  outlined: (pen) => [
    primary("pages", pen.line(pages), pen.line(mirrored(pages))),
    secondary("spine", pen.line([at(8, 4.4), at(8, 13.7)]))
  ]
}

const coverLine = [at(12.9, 11.1), at(4.8, 11.1, 1.6), at(3.1, 12.7)]
const skills = holding(
  "skills",
  "Skills",
  body({ left: 3, top: 1.7, right: 13, bottom: 14.3 }, 2.6, 1.9),
  (pen) => pen.line(coverLine)
)

const letter = [at(1.9, 13.2), at(6, 1.2, 0.9), at(10.1, 13.2)]
const textSize = (name: string, title: string, sign: (pen: Pen) => Shape[]): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("letter", pen.line(letter), pen.line([at(3.3, 9.6), at(8.7, 9.6)])),
    secondary("sign", sign(pen))
  ]
})

const bristles = [
  at(6, 8.6, 0.6),
  at(10, 8.6, 0.6),
  at(10.4, 12, 1.6),
  at(8, 16.2, 0.8),
  at(5.6, 12, 1.6)
]
const paint: Icon = {
  name: "paint",
  title: "Paint",
  outlined: (pen) => [
    primary("handle", pen.line(rotated([at(8, -0.6), at(8, 6.6)], 45), { width: 1.7 })),
    secondary("bristles", pen.mass(rotated(bristles, 45)))
  ]
}

const paints = (pen: Pen): Shape[] => [
  ...pen.dot(5.2, 6.4, 1),
  ...pen.dot(8.6, 4.9, 1),
  ...pen.dot(11.2, 7.4, 1)
]
const color: Icon = {
  name: "color",
  title: "Color",
  outlined: (pen) => [
    primary(
      "palette",
      pen.line([
        ...arc(8, 8, 6, 100, 368).slice(0, -1),
        at(13.8, 9.6, 1.3),
        at(9.9, 9.6, 1.3),
        at(9.9, 12),
        at(8.6, 13.9)
      ])
    ),
    secondary("paints", paints(pen))
  ]
}

const AXES = [
  { x: 8, y: 1.5, turn: 0 },
  { x: 14, y: 12.4, turn: 121 },
  { x: 2, y: 12.4, turn: -121 }
]
const move3d: Icon = {
  name: "move-3d",
  title: "Move in space",
  outlined: (pen) => [
    primary("axes", ...AXES.map(({ x, y }) => pen.line([at(8, 8.8), at(x, y)]))),
    secondary("heads", ...AXES.map(({ x, y, turn }) => pen.line(headAt(x, y, turn, 2.3))))
  ]
}

const serif = [at(5, 1.9), at(8, 1.9, 1.4), at(8, 5)]
const selectText: Icon = {
  name: "select-text",
  title: "Select text",
  outlined: (pen) => [
    primary(
      "cursor",
      ...[serif, mirrored(serif), flipped(serif), mirrored(flipped(serif))].map((line) =>
        pen.line(line)
      ),
      pen.line([at(8, 4), at(8, 12)])
    ),
    secondary("bar", pen.line([at(6.2, 8.6), at(9.8, 8.6)]))
  ]
}

const FLAT = { r: 7.71, away: 2.81, half: 46.9 }
const ROUND = { r: 3.6, away: 3, half: 43.1 }
const tips = (...values: Parameters<typeof arc>) => arc(...values).slice(1, -1)
const oval = [
  ...tips(8, 8 + FLAT.away, FLAT.r, 270 - FLAT.half, 270 + FLAT.half),
  ...tips(8 + ROUND.away, 8, ROUND.r, -ROUND.half, ROUND.half),
  ...tips(8, 8 - FLAT.away, FLAT.r, 90 - FLAT.half, 90 + FLAT.half),
  ...tips(8 - ROUND.away, 8, ROUND.r, 180 - ROUND.half, 180 + ROUND.half)
]

const replace: Icon = {
  name: "replace",
  title: "Replace",
  outlined: (pen) => [
    primary("arrows", pen.line([at(2.4, 5), at(13.2, 5)]), pen.line(headAt(13.6, 5, 90, 3))),
    secondary("back", pen.line([at(13.6, 11), at(2.8, 11)]), pen.line(headAt(2.4, 11, -90, 3)))
  ]
}

export const content: ReadonlyArray<Icon> = [
  image,
  images,
  holding("image-alert", "Image could not be shown", picture, (pen) => exclamation(pen, 8, 5)),
  video,
  off(video, "Video could not be shown"),
  filledCamera,
  screenshot,
  recordScreen,
  model,
  preview,
  off(preview, "Hidden"),
  book,
  skills,
  textSize("text-larger", "Larger text", (pen) => crossed(pen, 12.6, 5, 2.3)),
  textSize("text-smaller", "Smaller text", (pen) => pen.line([at(10.3, 5), at(14.9, 5)])),
  paint,
  color,
  shape("rectangle", "Rectangle", body({ left: 1.6, top: 3.4, right: 14.4, bottom: 12.6 }, 1, 1)),
  shape("ellipse", "Ellipse", oval),
  move3d,
  selectText,
  replace
]
