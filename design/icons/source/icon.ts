import type { Layer, Pen, Shape } from "./pen.ts"

export type Draw = (pen: Pen) => Layer[]

export interface Drawings {
  readonly outlined: Draw
  readonly filled?: Draw
}

export interface Shade {
  readonly percent: number
  readonly draw: (pen: Pen) => Shape[]
}

export interface Icon extends Drawings {
  readonly name: string
  readonly title: string
  readonly large?: Drawings
  readonly shade?: Shade
  readonly turnsFrom?: Drawings & { readonly name: string }
}
