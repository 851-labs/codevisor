import type { ChoiceType, Definition, Field, RecordType, Shape, UnionType } from "./model.ts"
import { camelCased, fieldName, typeName } from "./names.ts"

const plainNames = {
  text: "str",
  whole: "i64",
  fraction: "f64",
  flag: "bool",
  json: "Json",
  scalar: "std.json.Value",
  nothing: "()"
} as const

export const bloodType = (shape: Shape): string => {
  switch (shape.is) {
    case "list":
      return `Vec<${bloodType(shape.of)}>`
    case "map":
      return `std.Map<str, ${bloodType(shape.of)}>`
    case "nullable":
      return `Option<${bloodType(shape.of)}>`
    case "named":
      return shape.name
    default:
      return plainNames[shape.is]
  }
}

export const writeDefinition = (definition: Definition): string => {
  if (definition.is === "record") return writeRecord(definition)
  if (definition.is === "choice") return writeChoice(definition)
  return writeUnion(definition)
}

const writeRecord = ({ name, fields }: RecordType): string =>
  [
    `@derive(Eq, std.Json) @std.Json(rename_all: "camelCase") pub struct ${name} {`,
    ...fields.map(writeField),
    "}"
  ].join("\n")

const writeField = (field: Field): string => {
  const name = fieldName(field.key)
  const settings = [
    ...(camelCased(name) === field.key ? [] : [`rename: "${field.key}"`]),
    ...(field.isOptional ? ["omit_empty: true"] : [])
  ]
  const attribute = settings.length === 0 ? "" : `@std.Json(${settings.join(", ")}) `
  return `    ${attribute}pub ${name}: ${fieldType(field)}${fieldDefault(field)}`
}

const fieldType = ({ shape, isOptional }: Field): string =>
  isOptional ? `Option<${bloodType(shape)}>` : bloodType(shape)

const fieldDefault = (field: Field): string => {
  if (field.isOptional) return " = .None"
  return field.literal === undefined ? "" : ` = "${field.literal}"`
}

const caseNames = (values: ReadonlyArray<string>): ReadonlyArray<string> => {
  const names = values.map((value) => typeName(value) || "Empty")
  if (new Set(names).size < names.length)
    throw new Error(`Two cases want one name: ${values.join(", ")}`)
  return names
}

const writeChoice = ({ name, values }: ChoiceType): string => {
  const cases = caseNames(values)
  return [
    `@derive(Eq, Show) pub enum ${name} { ${[...cases, "Unrecognized(str)"].join(", ")} }`,
    `pub fn ${name}.text(x: ${name}) -> str {`,
    `    match x { ${cases.map((one, i) => `.${one} => "${values[i]}"`).join(", ")}, .Unrecognized(text) => text.clone() }`,
    "}",
    `pub fn ${name}.from_text(text: str) -> ${name} {`,
    `    match text { ${cases.map((one, i) => `"${values[i]}" => .${one}`).join(", ")}, _ => .Unrecognized(text.clone()) }`,
    "}",
    ...jsonImplementation(
      name,
      "x.text()",
      `${name}.from_text(std.Json.from_json_at<str>(bytes, mut at, depth)?)`
    )
  ].join("\n")
}

const writeUnion = ({ name, tag, cases }: UnionType): string => {
  const names = caseNames(cases.map((one) => one.value))
  const members = names.map((one, i) => `${one}(${cases[i]!.record})`)
  return [
    `@derive(Eq) pub enum ${name} { ${members.join(", ")}, Unrecognized(Json) }`,
    `fn ${name}.to_text(x: ${name}) -> Json {`,
    "    match x {",
    ...names.map((one) => `        .${one}(it) => Json { text: std.json.encode(it) }`),
    "        .Unrecognized(it) => it.clone()",
    "    }",
    "}",
    `fn ${name}.from_text(move it: Json) -> ${name} fails { std.json.Bad } {`,
    `    match it.text_field("${tag}") {`,
    ...names.map((one, i) => `        "${cases[i]!.value}" => .${one}(std.json.decode(it.text)?)`),
    "        _ => .Unrecognized(move it)",
    "    }",
    "}",
    ...jsonImplementation(
      name,
      "x.to_text()",
      `${name}.from_text(std.Json.from_json_at<Json>(bytes, mut at, depth)?)?`
    )
  ].join("\n")
}

const jsonImplementation = (name: string, written: string, read: string): ReadonlyArray<string> => [
  `impl std.Json for ${name} {`,
  `    fn to_json(x: Self, mut out: [u8], mut at: u64) { ${written}.to_json(mut out, mut at) }`,
  `    fn from_json(bytes: [u8], mut at: u64) -> Self fails { std.json.Bad } { std.Json.from_json_at<${name}>(bytes, mut at, 0)? }`,
  `    fn from_json_at(bytes: [u8], mut at: u64, depth: u64) -> Self fails { std.json.Bad } { ${read} }`,
  `    fn absent() -> Self fails { std.json.Bad } { missing("${name}")? }`,
  "}"
]
