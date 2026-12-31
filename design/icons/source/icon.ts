import type { Layer, Pen } from "./pen.ts"

export type Draw = (pen: Pen) => Layer[]

export interface Drawings {
  readonly outlined: Draw
  readonly filled?: Draw
}

export interface Icon extends Drawings {
  readonly name: string
  readonly title: string
  readonly large?: Drawings
  readonly turnsFrom?: Drawings & { readonly name: string }
}
