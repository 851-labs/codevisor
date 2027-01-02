import { centered } from "../source/center.ts"
import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import type { Corner } from "../source/polygon.ts"
import { EASE, body, circle, mirrored, rotated } from "../source/shapes.ts"
import { DETAIL, arrowUp, holding, page, question, shape, turned } from "./shared.ts"
import { ADDED, SEARCHED, UNKNOWN, marked } from "./states.ts"

const folderOf = (top: number, bottom: number): Corner[] => [
  at(1.4, top, 1.8, EASE),
  at(6.1, top, 0.9),
  at(8, top + 2, 0.9),
  at(14.6, top + 2, 1.8, EASE),
  at(14.6, bottom, 1.45, EASE),
  at(1.4, bottom, 1.45, EASE)
]

const bareFolder = centered({
  name: "folder",
  title: "Folder",
  outlined: (pen) => [primary("folder", pen.ring(folderOf(2.8, 13), { width: 0.98 }))],
  filled: (pen) => [
    secondary(
      "back",
      pen.mass([
        at(0.92, 2.42, 2, EASE),
        at(6.35, 2.42, 1.3),
        at(8.15, 4.32, 0.55),
        at(15.08, 4.32, 0.75),
        at(15.08, 5.45, 0.2),
        at(0.92, 5.45, 0.2)
      ])
    ),
    primary(
      "front",
      pen.mass([
        at(0.92, 6.6, 0.45),
        at(15.08, 6.6, 0.45),
        at(15.08, 13.58, 1.9, EASE),
        at(0.92, 13.58, 1.9, EASE)
      ])
    )
  ]
})

export const folder: Icon = {
  ...bareFolder,
  outlined: (pen) => [
    ...bareFolder.outlined(pen),
    secondary("fold", pen.line([at(1.9, 7), at(14.1, 7)], { width: 0.8 }))
  ]
}

const flap = [at(4.7, 7.4, 0.9), at(15.1, 7.4, 0.9), at(13.15, 13, 1.35), at(1.95, 13, 0.75)]

const openFlap = [
  at(1.4, 12.75),
  at(4.7, 7.4, 0.9),
  at(15.1, 7.4, 0.9),
  at(13.15, 13, 1.35),
  at(2.4, 13)
]

export const folderOpen: Icon = {
  name: "folder-open",
  title: "Open folder",
  outlined: (pen) => [
    secondary(
      "back",
      pen.line([
        at(4.75, 13),
        at(1.15, 13, 1.3),
        at(1.15, 3, 1.8, EASE),
        at(5.55, 3, 0.9),
        at(7.35, 4.9, 0.9),
        at(12.65, 4.9, 1.5, EASE),
        at(12.65, 7.4)
      ])
    ),
    primary("front", pen.line(openFlap))
  ],
  filled: (pen) => [
    secondary(
      "back",
      pen.mass([
        at(0.57, 2.42, 2.2, EASE),
        at(5.8, 2.42, 1.3),
        at(7.6, 4.32, 0.55),
        at(13.23, 4.32, 0.9),
        at(13.23, 5.7, 0.2),
        at(3.05, 5.7, 1.05),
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

const bracket = [at(6.8, 7.2), at(5.2, 9.2), at(6.8, 11.2)]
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

export const attach = centered({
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
            at(5.2, 1.1, 1.45),
            at(9, 1.1, 1.45),
            at(9, 11)
          ],
          42,
          { x: 8.2, y: 8.1 }
        )
      )
    )
  ]
})

const file = shape("file", "File", page)

const THREAD = { width: 0.8 }
const NODES = [at(5.5, 5.5), at(5.5, 10.9), at(11, 6.9)]
const branch = (pen: Pen): Shape[] => [
  ...NODES.flatMap(({ x, y }) => pen.bead(x, y, 1.2)),
  ...pen.line([at(5.5, 5.5), at(5.5, 10.9)], THREAD),
  ...pen.line([at(11, 6.9), at(11, 8.7, 0.9), at(5.5, 8.7)], THREAD)
]
const repository: Icon = {
  name: "repository",
  title: "Git repository",
  outlined: (pen) => [
    primary("folder", pen.ring(folderOf(2.4, 13.4))),
    secondary("branch", branch(pen))
  ]
}

const frontPage = body({ left: 1.5, top: 4.9, right: 10.7, bottom: 14.6 }, 1.9, 1.3)
const pageBehind = [
  at(5.3, 3.2),
  at(5.3, 1.4, 1.8),
  at(14.5, 1.4, 1.8),
  at(14.5, 11.1, 1.45),
  at(12.9, 11.1)
]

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

const board = body({ left: 3, top: 3, right: 13, bottom: 14.3 }, 2, 1.45)
const clip = [at(5.8, 1.4, 0.8), at(10.2, 1.4, 0.8), at(10.2, 4.3, 0.8), at(5.8, 4.3, 0.8)]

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

const grip = circle(4, 12.2, 2.05)
const blade = [at(5.2, 10.5), at(11.5, 1.7)]

const cutOut: Icon = {
  name: "cut",
  title: "Cut",
  outlined: (pen) => [
    primary("grips", pen.ring(grip), pen.ring(mirrored(grip))),
    secondary("blades", pen.line(blade), pen.line(mirrored(blade)))
  ]
}

const pencil = rotated(
  [at(6.2, -0.4, 1), at(9.8, -0.4, 1), at(9.8, 11.5, 0.4), at(8, 15.2, 0.5), at(6.2, 11.5, 0.4)],
  45
)
const collar = rotated([at(6.4, 3.1), at(9.6, 3.1)], 45)

const SLIM = 0.85
const shaft = [
  at(8 - SLIM, 0.9, 0.45),
  at(8 + SLIM, 0.9, 0.45),
  at(8 + SLIM, 10.9, 0.15),
  at(8 - SLIM, 10.9, 0.15)
]
const lead = [at(8 - SLIM, 12, 0.15), at(8 + SLIM, 12, 0.15), at(8, 15.2, 0.25)]

const edit: Icon = {
  name: "edit",
  title: "Edit",
  outlined: (pen) => [
    primary("shaft", pen.mass(rotated(shaft, 45))),
    secondary("lead", pen.mass(rotated(lead, 45)))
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
  marked(bareFolder, "folder-new", "New folder", ADDED),
  marked(bareFolder, "folder-missing", "Folder not found", UNKNOWN),
  repository,
  attach,
  copy,
  paste,
  cutOut,
  edit
]
