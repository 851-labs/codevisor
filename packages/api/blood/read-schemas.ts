import type { Schema, SchemaAST } from "effect"

import { json, type Definition, type Field, type Shape } from "./model.ts"
import { singular, typeName } from "./names.ts"

type Objects = SchemaAST.Objects
type AST = SchemaAST.AST

export interface NamedSchema {
  readonly name: string
  readonly module: string
}

export interface SchemaReader {
  readonly shapeOf: (schema: Schema.Constraint, name: string) => Shape
  readonly definitionsIn: (module: string) => ReadonlyArray<Definition>
}

const fractions =
  /^(fractions|percent|usedPercent|progress|value|min|max|fallbackMax|scale|volume|liquidGlass|x|y|t|srtt|costAmount|hourlyRateUSD|uptimeSeconds|cpu|load|fps)$/

const plainShapes: Readonly<Partial<Record<AST["_tag"], Shape>>> = {
  String: { is: "text" },
  TemplateLiteral: { is: "text" },
  Boolean: { is: "flag" },
  Unknown: json,
  Any: json,
  Undefined: { is: "nothing" },
  Void: { is: "nothing" }
}

const isAbsent = (ast: AST): boolean => ast._tag === "Undefined"

const scalarTags = new Set<AST["_tag"]>(["String", "Number", "Boolean", "Null"])

const literalText = (ast: AST): string | undefined =>
  ast._tag === "Literal" && typeof ast.literal === "string" ? ast.literal : undefined

const literalTexts = (types: ReadonlyArray<AST>): ReadonlyArray<string> | undefined => {
  const texts = types.map(literalText)
  return texts.every((text) => text !== undefined) ? [...new Set(texts)] : undefined
}

const tagOf = (cases: ReadonlyArray<Objects>): string | undefined => {
  const names = cases[0]?.propertySignatures.map((property) => String(property.name)) ?? []
  return names.find((name) => {
    const values = cases.map((one) => literalOf(one, name))
    return values.every((value) => value !== undefined) && new Set(values).size === cases.length
  })
}

const literalOf = (record: Objects, name: string): string | undefined => {
  const property = record.propertySignatures.find((one) => one.name === name)
  return property === undefined ? undefined : literalText(property.type)
}

const readLiteral = (ast: SchemaAST.Literal): Shape => {
  if (typeof ast.literal === "string") return { is: "text" }
  return { is: typeof ast.literal === "boolean" ? "flag" : "whole" }
}

export const makeSchemaReader = (
  names: ReadonlyMap<AST, NamedSchema>,
  lastModule: string
): SchemaReader => {
  const definitions = new Map<string, Definition>()
  const reading = new Map<AST, string>()
  const modules = new Map<string, string>()
  let module = lastModule

  const define = (ast: AST, suggestion: string, read: (name: string) => Definition): Shape => {
    const outer = module
    const known = names.get(ast)
    const name = known?.name ?? suggestion
    if (modules.has(name)) throw new Error(`Two types want the name ${name}`)

    module = known?.module ?? outer
    reading.set(ast, name)
    modules.set(name, module)
    definitions.set(name, read(name))
    module = outer
    return { is: "named", name }
  }

  const read = (ast: AST, suggestion: string, field = ""): Shape => {
    const known = reading.get(ast)
    if (known !== undefined) return { is: "named", name: known }
    switch (ast._tag) {
      case "Number":
        const windowSize =
          suggestion === "ClientWindowContextWidth" || suggestion === "ClientWindowContextHeight"
        return { is: fractions.test(field) || windowSize ? "fraction" : "whole" }
      case "Literal":
        return readLiteral(ast)
      case "Arrays":
        return readList(ast, suggestion, field)
      case "Objects":
        return readObject(ast, suggestion)
      case "Union":
        return readUnion(ast, suggestion, field)
      case "Suspend":
        return read(ast.thunk(), suggestion, field)
      default:
        return plainShapes[ast._tag] ?? unsupported(ast, suggestion)
    }
  }

  const readList = (ast: SchemaAST.Arrays, suggestion: string, field: string): Shape => {
    const [item] = ast.rest
    if (item === undefined || ast.elements.length > 0) return json
    return { is: "list", of: read(item, names.has(ast) ? suggestion : itemName(suggestion), field) }
  }

  const readObject = (ast: Objects, suggestion: string): Shape => {
    const [index] = ast.indexSignatures
    if (index !== undefined) {
      if (ast.propertySignatures.length > 0) return json
      return { is: "map", of: read(index.type, itemName(suggestion)) }
    }
    return define(ast, suggestion, (name) => ({
      is: "record",
      name,
      fields: readFields(ast, name)
    }))
  }

  const readFields = (ast: Objects, owner: string): ReadonlyArray<Field> =>
    ast.propertySignatures.map(({ name, type }) => {
      const key = String(name)
      const literal = literalText(type)
      return {
        key,
        shape: read(type, `${owner}${typeName(key)}`, key),
        isOptional: type.context?.isOptional ?? false,
        ...(literal === undefined ? {} : { literal })
      }
    })

  const readUnion = (ast: SchemaAST.Union, suggestion: string, field: string): Shape => {
    const present = ast.types.filter((type) => !isAbsent(type))
    const filled = present.filter((type) => type._tag !== "Null")
    if (filled.length === 1) {
      const shape = read(filled[0]!, suggestion, field)
      return filled.length === present.length ? shape : { is: "nullable", of: shape }
    }
    if (filled.length < present.length)
      return { is: "nullable", of: readCases(ast, filled, suggestion) }
    return readCases(ast, filled, suggestion)
  }

  const readCases = (ast: AST, cases: ReadonlyArray<AST>, suggestion: string): Shape => {
    const values = literalTexts(cases)
    if (values !== undefined) return defineChoice(ast, suggestion, values)
    if (cases.every((one) => one._tag === "Objects")) return defineUnion(ast, suggestion, cases)
    if (cases.every((one) => scalarTags.has(one._tag))) return { is: "scalar" }
    return json
  }

  const defineChoice = (ast: AST, suggestion: string, values: ReadonlyArray<string>): Shape =>
    define(ast, suggestion, (name) => ({ is: "choice", name, values }))

  const defineUnion = (ast: AST, suggestion: string, cases: ReadonlyArray<Objects>): Shape => {
    const tag = tagOf(cases)
    if (tag === undefined) return json

    return define(ast, suggestion, (name) => ({
      is: "union",
      name,
      tag,
      cases: cases.map((one) => readCase(one, name, tag))
    }))
  }

  const readCase = (one: Objects, union: string, tag: string) => {
    const value = literalOf(one, tag)!
    const shape = read(one, `${union}${typeName(value)}`)
    if (shape.is !== "named") throw new Error(`A case of ${union} has no fields of its own`)
    return { value, record: shape.name }
  }

  return {
    shapeOf: (schema, name) => read(schema.ast, name),
    definitionsIn: (wanted) =>
      [...definitions].filter(([name]) => modules.get(name) === wanted).map(([, one]) => one)
  }
}

const itemName = (name: string): string => singular(name)

const unsupported = (ast: AST, name: string): never => {
  throw new Error(`${name} uses ${ast._tag}, which the Blood types don't have`)
}
