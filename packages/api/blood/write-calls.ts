import type { Shape } from "./model.ts"
import { fieldName, singular, typeName } from "./names.ts"
import { bloodType } from "./write-types.ts"

export interface QueryField {
  readonly name: string
  readonly isRequired: boolean
  readonly type: "str" | "i64" | "bool"
}

export interface Call {
  readonly method: string
  readonly path: string
  readonly query: ReadonlyArray<QueryField>
  readonly body?: Shape
  readonly answer: Shape
}

interface Parameter {
  readonly name: string
  readonly type: string
}

const parameterOf = (part: string): string | undefined =>
  part.startsWith(":") ? part.slice(1) : undefined

const partsOf = (call: Call): ReadonlyArray<string> => call.path.replace(/^\/v1\//, "").split("/")

export const callName = (call: Call): string => {
  const parts = partsOf(call)
  const words = parts.flatMap((part, i) => {
    if (parameterOf(part) !== undefined) return []
    const isOfOne = parts[i + 1]?.startsWith(":") ?? false
    return [fieldName(isOfOne ? singular(part) : part)]
  })
  return [call.method.toLowerCase(), ...words].join("_")
}

export const writeCall = (call: Call): string => {
  const name = callName(call)
  const query = queryType(call, name)
  const parameters = parametersOf(call, query).map((one) => `${one.name}: ${one.type}`)
  return [
    ...(query === undefined ? [] : [writeQueryType(query, call)]),
    `/// ${call.method} ${call.path}${answerNote(call)}`,
    `pub fn ${name}(${parameters.join(", ")}) -> Request ${writeBody(call)}`
  ].join("\n")
}

const writeBody = (call: Call): string => {
  const request = `Request.new(.${typeName(call.method.toLowerCase())}, "${pathText(call)}")`
  const steps = [
    ...queryLines(call),
    ...(call.body === undefined ? [] : ["    r.body = std.json.encode(body)"])
  ]
  if (steps.length === 0) return `{ ${request} }`
  return ["{", `    let r = ${request}`, ...steps, "    r", "}"].join("\n")
}

const answerNote = ({ answer }: Call): string => {
  if (answer.is === "nothing") return ""
  return `. Answers ${bloodType(answer)}.`
}

const optionalQuery = (call: Call): ReadonlyArray<QueryField> =>
  call.query.filter((field) => !field.isRequired)

const queryType = (call: Call, name: string): string | undefined =>
  optionalQuery(call).length === 0 ? undefined : `${typeName(name)}Query`

const writeQueryType = (name: string, call: Call): string => {
  const fields = optionalQuery(call).map(
    (field) => `pub ${fieldName(field.name)}: Option<${field.type}> = .None`
  )
  return `pub struct ${name} { ${fields.join(", ")} }`
}

const parametersOf = (call: Call, query: string | undefined): ReadonlyArray<Parameter> => [
  ...partsOf(call).flatMap((part) => {
    const name = parameterOf(part)
    return name === undefined ? [] : [{ name: fieldName(name), type: "str" }]
  }),
  ...call.query
    .filter((field) => field.isRequired)
    .map((field) => ({ name: fieldName(field.name), type: field.type })),
  ...(call.body === undefined ? [] : [{ name: "body", type: bloodType(call.body) }]),
  ...(query === undefined ? [] : [{ name: "query", type: query }])
]

const pathText = (call: Call): string =>
  call.path.replace(/:([A-Za-z]+)/g, (_, name: string) => `\${segment(${fieldName(name)})}`)

const queryLines = (call: Call): ReadonlyArray<string> =>
  call.query.map((field) => {
    const name = fieldName(field.name)
    if (field.isRequired) return `    r.add_query("${field.name}", "$${name}")`
    return `    if query.${name} is .Some(it) { r.add_query("${field.name}", "$it") }`
  })
