import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, body, circle, mirrored, rotated } from "../source/shapes.ts"
import { DETAIL, arrowUp, holding, page, question, shape, turned } from "./shared.ts"
import { ADDED, SEARCHED, UNKNOWN, marked } from "./states.ts"

export const folder: Icon = {
  name: "folder",
  title: "Folder",
  outlined: (pen) => [
    primary(
      "folder",
      pen.ring([
        at(1.5, 3, 2.4, EASE),
        at(6.1, 3, 1.2),
        at(7.9, 4.9, 1.2),
        at(14.5, 4.9, 2.4, EASE),
        at(14.5, 13, 1.9, EASE),
        at(1.5, 13, 1.9, EASE)
      ])
    )
  ],
  filled: (pen) => [
    secondary(
      "back",
      pen.mass([
        at(0.92, 2.42, 2.6, EASE),
        at(6.35, 2.42, 1.7),
        at(8.15, 4.32, 0.7),
        at(15.08, 4.32, 1),
        at(15.08, 5.45, 0.2),
        at(0.92, 5.45, 0.2)
      ])
    ),
    primary(
      "front",
      pen.mass([
        at(0.92, 6.6, 0.6),
        at(15.08, 6.6, 0.6),
        at(15.08, 13.58, 2.5, EASE),
        at(0.92, 13.58, 2.5, EASE)
      ])
    )
  ]
}

const flap = [at(4.25, 7.4, 1.3), at(15.35, 7.4, 1.2), at(13.35, 13, 1.8), at(1.95, 13, 1)]

export const folderOpen: Icon = {
  name: "folder-open",
  title: "Open folder",
  outlined: (pen) => [
    secondary(
      "back",
      pen.line([
        at(4.75, 13),
        at(1.15, 13, 1.7),
        at(1.15, 3, 2.4, EASE),
        at(5.55, 3, 1.2),
        at(7.35, 4.9, 1.2),
        at(12.65, 4.9, 2, EASE),
        at(12.65, 7.4)
      ])
    ),
    primary("front", pen.ring(flap))
  ],
  filled: (pen) => [
    secondary(
      "back",
      pen.mass([
        at(0.57, 2.42, 2.9, EASE),
        at(5.8, 2.42, 1.7),
        at(7.6, 4.32, 0.7),
        at(13.23, 4.32, 1.2),
        at(13.23, 5.7, 0.2),
        at(3.05, 5.7, 1.4),
        at(0.57, 12.7, 0.1)
      ])
    ),
    primary("front", pen.solid(flap))
  ]
}

const text = (pen: Pen): Shape[] => [
  ...pen.line([at(5.6, 8.3), at(10.4, 8.3)], { width: DETAIL }),
  ...pen.line([at(5.6, 11), at(9, 11)], { width: DETAIL })
]

export const fileText: Icon = {
  name: "file-text",
  title: "Text file",
  outlined: (pen) => [primary("page", pen.ring(page)), secondary("text", text(pen))],
  filled: (pen) => [primary("page", pen.solid(page), cut(text(pen)))]
}

const bracket = [at(6.8, 7.4), at(5.2, 9.4), at(6.8, 11.4)]
const code = (pen: Pen): Shape[] => [
  ...pen.line(bracket, { width: DETAIL }),
  ...pen.line(mirrored(bracket), { width: DETAIL })
]

export const fileCode: Icon = {
  name: "file-code",
  title: "Code file",
  outlined: (pen) => [primary("page", pen.ring(page)), secondary("code", code(pen))],
  filled: (pen) => [primary("page", pen.solid(page), cut(code(pen)))]
}

export const attach: Icon = {
  name: "attach",
  title: "Attach",
  outlined: (pen) => [
    primary(
      "clip",
      pen.line(
        rotated(
          [
            at(11, 4.6),
            at(11, 14.9, 2.9),
            at(5.2, 14.9, 2.9),
            at(5.2, 1.1, 1.9),
            at(9, 1.1, 1.9),
            at(9, 11)
          ],
          42,
          { x: 8.2, y: 8.1 }
        )
      )
    )
  ]
}

const file = shape("file", "File", page)

const commit = (pen: Pen): Shape[] => [
  ...pen.dot(8, 9, 1.7),
  ...pen.line([at(3.9, 9), at(12.1, 9)], { width: DETAIL })
]

const repository: Icon = {
  name: "repository",
  title: "Git repository",
  outlined: (pen) => [...folder.outlined(pen), secondary("commit", commit(pen))]
}

const frontPage = body({ left: 1.9, top: 4.8, right: 10.5, bottom: 14.4 }, 2.5, 1.7)
const pageBehind = [at(5.7, 1.6), at(14.1, 1.6, 2.6, EASE), at(14.1, 11.2, 0.9), at(13.2, 11.2)]

const copy: Icon = {
  name: "copy",
  title: "Copy",
  outlined: (pen) => [
    secondary("behind", pen.line(pageBehind)),
    primary("front", pen.ring(frontPage))
  ],
  filled: (pen) => [
    secondary("behind", pen.line(pageBehind)),
    primary("front", pen.solid(frontPage))
  ]
}

const board = body({ left: 3, top: 3, right: 13, bottom: 14.3 }, 2.6, 1.9)
const clip = [at(5.6, 1.2, 1.1), at(10.4, 1.2, 1.1), at(10.4, 4.6, 1.1), at(5.6, 4.6, 1.1)]

const paste: Icon = {
  name: "paste",
  title: "Paste",
  outlined: (pen) => [
    primary("board", pen.ring(board)),
    secondary("clip", pen.plain(clip)),
    secondary(
      "arrow",
      turned(arrowUp(pen, { x: 8, tip: 6.8, end: 12, reach: 2.1 }), 180, { x: 8, y: 9.4 })
    )
  ]
}

const blade = [at(5.2, 10.4), at(11.4, 1.8)]
const grip = circle(4, 12.2, 2.1)

const cutOut: Icon = {
  name: "cut",
  title: "Cut",
  outlined: (pen) => [
    primary("grips", pen.ring(grip), pen.ring(mirrored(grip))),
    secondary("blades", pen.line(blade), pen.line(mirrored(blade)))
  ]
}

const pencil = rotated(
  [
    at(6.2, -0.4, 1.3),
    at(9.8, -0.4, 1.3),
    at(9.8, 11.5, 0.5),
    at(8, 15.2, 0.8),
    at(6.2, 11.5, 0.5)
  ],
  45
)
const collar = rotated([at(6.4, 3.1), at(9.6, 3.1)], 45)

const edit: Icon = {
  name: "edit",
  title: "Edit",
  outlined: (pen) => [
    primary("pencil", pen.ring(pencil)),
    secondary("collar", pen.line(collar, { width: DETAIL }))
  ],
  filled: (pen) => [primary("pencil", pen.solid(pencil), cut(pen.line(collar, { width: DETAIL })))]
}

const aside = (pen: Pen): Shape[] =>
  turned(arrowUp(pen, { x: 8, tip: 5.6, end: 11.2, reach: 2.4 }), 90, { x: 8, y: 8.6 })

export const files: ReadonlyArray<Icon> = [
  file,
  fileText,
  fileCode,
  holding("file-missing", "File not found", page, (pen) => question(pen, 8, 5.7)),
  marked(file, "file-search", "Find a file", SEARCHED),
  holding("file-move", "Move the file", page, aside),
  folder,
  folderOpen,
  marked(folder, "folder-new", "New folder", ADDED),
  marked(folder, "folder-missing", "Folder not found", UNKNOWN),
  repository,
  attach,
  copy,
  paste,
  cutOut,
  edit
]
