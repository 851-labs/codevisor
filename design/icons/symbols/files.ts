import type { Icon } from "../source/icon.ts"
import { cut, primary, secondary } from "../source/pen.ts"
import type { Pen, Shape } from "../source/pen.ts"
import { at } from "../source/polygon.ts"
import { EASE, mirrored, rotated } from "../source/shapes.ts"
import { DETAIL, page } from "./shared.ts"

export const folder: Icon = {
  name: "folder",
  title: "Folder",
  rival: "folder",
  filledRival: "folder.fill",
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
  rival: "folder",
  filledRival: "folder.fill",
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
  rival: "doc.text",
  filledRival: "doc.text.fill",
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
  rival: "chevron.left.forwardslash.chevron.right",
  outlined: (pen) => [primary("page", pen.ring(page)), secondary("code", code(pen))],
  filled: (pen) => [primary("page", pen.solid(page), cut(code(pen)))]
}

export const paperclip: Icon = {
  name: "paperclip",
  title: "Attach",
  rival: "paperclip",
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
