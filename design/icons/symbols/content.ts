import { loop, tip, via } from "../source/curve.ts"
import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, arc, body, circle, flipped, mirrored, rotated } from "../source/shapes.ts"
import { DETAIL, crossed, exclamation, headAt, holding, shape } from "./shared.ts"
import { SLASH, off, slash } from "./states.ts"

const picture = body({ left: 1.4, top: 2.6, right: 14.6, bottom: 13.4 }, 2.15, 1.45)
const hill = [at(1.7, 11.6), at(5.4, 8.4, 0.5), at(7.9, 10.6), at(10.4, 7.8, 0.5), at(14.4, 11.4)]
const scene = (pen: Pen): Shape[] => [...pen.bead(5.1, 6, 1.3), ...pen.line(hill)]
const inkedScene = (pen: Pen): Shape[] => [
  ...pen.bead(5.1, 6, 1.35),
  ...pen.line([at(3.4, 10.6), at(5.6, 8.5, 0.5), at(7.9, 10.7), at(10.4, 7.9, 0.5), at(12.7, 10.3)])
]
const image: Icon = {
  ...holding("image", "Image", picture, scene),
  filled: (pen) => [primary("frame", pen.solid(picture), cut(inkedScene(pen)))]
}

const frontPicture = body({ left: 1.4, top: 5.1, right: 11.6, bottom: 13.8 }, 1.8, 1.35)
const pictureBehind = [at(5.2, 2.1), at(14.6, 2.1, 2.15, EASE), at(14.6, 10.4)]
const smallScene = (pen: Pen): Shape[] => [
  ...pen.bead(8.7, 8.1, 1.15),
  ...pen.mass([
    at(1.5, 11.5, 0.2),
    at(4.5, 8.9, 0.6),
    at(7.1, 11.3, 0.3),
    at(8.3, 10.5, 0.5),
    at(11.5, 12.6, 0.2),
    at(11.5, 13.7, 1.3),
    at(1.5, 13.7, 1.3)
  ])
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

const reel = body({ left: 1.2, top: 3.7, right: 10.2, bottom: 12.3 }, 2, 1.45)
const lens = [at(10.2, 7), at(14.7, 4.4, 0.55), at(14.7, 11.6, 0.55), at(10.2, 9)]
const solidLens = [at(12, 7, 0.4), at(15.1, 4.6, 0.7), at(15.1, 11.4, 0.7), at(12, 9, 0.4)]
const video: Icon = {
  name: "video",
  title: "Video",
  outlined: (pen) => [primary("body", pen.ring(reel)), secondary("lens", pen.line(lens))],
  filled: (pen) => [primary("body", pen.solid(reel)), secondary("lens", pen.mass(solidLens))]
}

const casing = [
  at(1.2, 4.5, 1.75, EASE),
  at(4.6, 4.5, 0.6),
  at(5.9, 2.4, 0.85),
  at(10.1, 2.4, 0.85),
  at(11.4, 4.5, 0.6),
  at(14.8, 4.5, 1.75, EASE),
  at(14.8, 13.3, 1.45, EASE),
  at(1.2, 13.3, 1.45, EASE)
]
const camera = holding("camera", "Camera", casing, (pen) => pen.ring(circle(8, 8.7, 2.5)))
const filledCamera: Icon = {
  ...camera,
  filled: (pen) => [primary("frame", pen.solid(casing), cut(pen.plain(circle(8, 8.7, 2.7))))]
}

const finder = [at(2.2, 5.6), at(2.2, 2.2, 2.3, EASE), at(5.6, 2.2)]
const finderLow = [at(2.2, 10.4), at(2.2, 13.8, 1.45, EASE), at(5.6, 13.8)]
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
  outlined: (pen) => [primary("corners", corners(pen)), secondary("record", pen.dot(8, 8, 2.45))]
}

const cube = [
  at(8, 1.2, 0.9),
  at(13.9, 4.5, 0.9),
  at(13.9, 11.5, 0.9),
  at(8, 14.8, 0.9),
  at(2.1, 11.5, 0.9),
  at(2.1, 4.5, 0.9)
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
  at(0.8, 8, 0.85),
  ...arc(8, 11.9, 8.3, 208, 332).slice(1, -1),
  at(15.2, 8, 0.85),
  ...arc(8, 4.1, 8.3, 28, 152).slice(1, -1)
]
const preview = holding("preview", "Preview", eyelid, (pen) => pen.dot(8, 8, 2.1))

const pages = [
  at(8, 4.5, 0.3),
  at(6.3, 2.8, 1.6),
  at(1.5, 2.8, 0.9),
  at(1.5, 12, 0.9),
  at(6.3, 12, 1.6)
]
const bookShape = [...pages, at(8, 13.7, 0.3), ...mirrored(pages.slice(1)).toReversed()]
const spine = [at(8, 4.6), at(8, 13.6)]
const book: Icon = {
  name: "book",
  title: "Book",
  outlined: (pen) => [primary("pages", pen.ring(bookShape)), secondary("spine", pen.line(spine))],
  filled: (pen) => [primary("pages", pen.solid(bookShape), cut(pen.line([at(8, 6), at(8, 12.4)])))]
}

const coverLine = [at(12.9, 11.1), at(3, 11.1, 1.45), at(3, 12.9)]
const closedBook = body({ left: 3, top: 1.7, right: 13, bottom: 14.3 }, 2, 1.45)
const skills: Icon = {
  ...holding("skills", "Skills", closedBook, (pen) => pen.line(coverLine)),
  filled: (pen) => [
    primary("frame", pen.solid(closedBook), cut(pen.line([at(5, 11.1), at(11, 11.1)])))
  ]
}

const letter = [at(1.5, 13.3), at(5.6, 2.6, 0.5), at(6.2, 2.6, 0.5), at(10.3, 13.3)]
const textSize = (name: string, title: string, sign: (pen: Pen) => Shape[]): Icon => ({
  name,
  title,
  outlined: (pen) => [
    primary("letter", pen.line(letter), pen.line([at(3.1, 9.6), at(8.7, 9.6)])),
    secondary("sign", sign(pen))
  ]
})

const brushHandle = rotated([at(7, -1.3, 0.9), at(9, -1.3, 0.9), at(9.5, 7.4), at(6.5, 7.4)], 45)
const bristles = rotated(
  loop([
    tip(6.2, 8.8, 0, 0),
    tip(9.8, 8.8, 0, 62),
    via(10.7, 12.2, 98),
    via(6.4, 16.6, 170),
    via(5.7, 15.6, -70),
    via(5.6, 11.4, -100)
  ]),
  45
)
const brushStick = rotated([at(8, -1.9), at(8, 7)], 45)
const brushTip = rotated(
  loop([via(8, 8.3, 0), via(10.5, 11.1, 90), tip(6.1, 15.1, 172, -50), via(5.7, 10.9, -90)]),
  45
)
const paint: Icon = {
  name: "paint",
  title: "Paint",
  outlined: (pen) => [
    primary("handle", pen.line(brushStick, { width: 1.5 })),
    primary("bristles", pen.ring(brushTip, { width: 0.95 }))
  ],
  filled: (pen) => [
    primary("handle", pen.solid(brushHandle)),
    secondary("bristles", pen.mass(bristles))
  ]
}

const palette = loop([
  via(8, 1.9, 0),
  via(14.2, 7.2, 90),
  via(11.8, 9.8, 180),
  via(9.5, 11.6, 90),
  via(8, 14.1, 180),
  via(1.8, 8, -90)
])
const PAINTS = [
  { x: 4.9, y: 8.6 },
  { x: 6.1, y: 5.4 },
  { x: 9.4, y: 4.8 },
  { x: 11.7, y: 7 }
]
const color: Icon = {
  name: "color",
  title: "Color",
  outlined: (pen) => [
    primary("palette", pen.ring(palette)),
    secondary("paints", ...PAINTS.map(({ x, y }) => pen.dot(x, y, 0.85)))
  ],
  filled: (pen) => [
    primary(
      "palette",
      pen.solid(palette),
      cut(PAINTS.flatMap(({ x, y }) => pen.plain(circle(x, y, 1))))
    )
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

const oval = loop([via(8, 3.2, 0), via(14.5, 8, 90), via(8, 12.8, 180), via(1.5, 8, -90)])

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
  off(video, "Video could not be shown", slash(at(1.4, 2.6), at(12.6, 13.8))),
  filledCamera,
  screenshot,
  recordScreen,
  model,
  preview,
  off(preview, "Hidden", { ...SLASH, closes: { layer: "sign", at: at(8, 8) } }),
  book,
  skills,
  textSize("text-larger", "Larger text", (pen) => crossed(pen, 12.9, 4.5, 2.3, DETAIL)),
  textSize("text-smaller", "Smaller text", (pen) =>
    pen.line([at(10.6, 4.5), at(15.2, 4.5)], { width: DETAIL })
  ),
  paint,
  color,
  shape(
    "rectangle",
    "Rectangle",
    body({ left: 1.6, top: 3.4, right: 14.4, bottom: 12.6 }, 0.75, 0.75)
  ),
  shape("ellipse", "Ellipse", oval),
  move3d,
  selectText,
  replace
]
