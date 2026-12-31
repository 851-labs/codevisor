export type Shape =
  | { readonly is: "text" | "whole" | "fraction" | "flag" | "json" | "scalar" | "nothing" }
  | { readonly is: "list" | "map" | "nullable"; readonly of: Shape }
  | { readonly is: "named"; readonly name: string }

export interface Field {
  readonly key: string
  readonly shape: Shape
  readonly isOptional: boolean
  readonly literal?: string
}

export interface RecordType {
  readonly is: "record"
  readonly name: string
  readonly fields: ReadonlyArray<Field>
}

export interface ChoiceType {
  readonly is: "choice"
  readonly name: string
  readonly values: ReadonlyArray<string>
}

export interface UnionType {
  readonly is: "union"
  readonly name: string
  readonly tag: string
  readonly cases: ReadonlyArray<{ readonly value: string; readonly record: string }>
}

export type Definition = RecordType | ChoiceType | UnionType

export const json: Shape = { is: "json" }
export const nothing: Shape = { is: "nothing" }
