import type { Layer, Pen } from "./pen.ts"

export interface Icon {
  readonly name: string
  readonly title: string
  readonly outlined: (pen: Pen) => Layer[]
  readonly filled?: (pen: Pen) => Layer[]
  readonly rival: string
  readonly filledRival?: string
}
