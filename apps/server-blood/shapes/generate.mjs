import { writeFileSync } from "node:fs"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const folder = fileURLToPath(new URL(".", import.meta.url))
const repo = resolve(folder, "../../..")
const api = await import(join(repo, "packages/api/dist/index.js"))

const linesPerFile = 400
const plain = {
  String: "s",
  Number: "n",
  Boolean: "b",
  Null: "0",
  Unknown: "?",
  Any: "?",
  Undefined: "-"
}

const schemas = Object.entries(api).filter(([, value]) => value?.ast !== undefined)
const nameOf = new Map()
for (const [name, schema] of schemas) {
  if (!(schema.ast._tag in plain) && !nameOf.has(schema.ast)) nameOf.set(schema.ast, name)
}

const checkOf = (check) => {
  const { _tag, ...limits } = check.annotations?.meta ?? {}
  if (check.checks !== undefined) return check.checks.map(checkOf)
  if (limits.regExp !== undefined) return [_tag, limits.regExp.source, limits.regExp.flags]
  return [_tag, ...Object.values(limits)]
}

const bare = (ast) => {
  if (ast._tag in plain) return plain[ast._tag]
  if (ast._tag === "Literal") return ["l", ast.literal]
  if (ast._tag === "Arrays") return ["a", ...ast.elements.map(shapeOf), ...ast.rest.map(shapeOf)]
  if (ast._tag === "Suspend") return shapeOf(ast.thunk())
  if (ast._tag === "Union") return unionOf(ast.types)
  if (ast._tag === "Objects") return objectOf(ast)
  throw new Error(`Unknown shape ${ast._tag}`)
}

const unionOf = (types) => {
  const known = types.filter((type) => type._tag !== "Undefined")
  if (known.length === 1) return shapeOf(known[0])
  if (known.every((type) => type._tag === "Literal"))
    return ["l", ...known.map((type) => type.literal)]
  return ["|", ...known.map(shapeOf)]
}

const objectOf = (ast) => {
  if (ast.indexSignatures.length > 0) return ["r", shapeOf(ast.indexSignatures[0].type)]
  const fields = ast.propertySignatures.map((field) => [
    field.type.context?.isOptional === true ? `${String(field.name)}?` : String(field.name),
    shapeOf(field.type)
  ])
  return ["o", ...fields]
}

const checked = (ast) => {
  const checks = (ast.checks ?? []).map(checkOf)
  if (checks.length === 0) return bare(ast)
  return ["c", bare(ast), ...checks]
}

const shapeOf = (ast) => (nameOf.has(ast) ? `@${nameOf.get(ast)}` : checked(ast))

const definitions = schemas
  .map(([name, schema]) => [
    name,
    nameOf.get(schema.ast) === name ? checked(schema.ast) : shapeOf(schema.ast)
  ])
  .toSorted(([left], [right]) => (left < right ? -1 : 1))

const pages = []
for (let start = 0; start < definitions.length; start += linesPerFile) {
  pages.push(definitions.slice(start, start + linesPerFile))
}

const written = ([name, shape]) => `        "${name}" => r##"${JSON.stringify(shape)}"##,`

pages.forEach((page, index) => {
  const next = index + 1 < pages.length ? `definition_${index + 2}(name)` : `""`
  const visible =
    index === 0
      ? `pub fn definition(name: str) -> str {\n    match name {`
      : `priv fn definition_${index + 1}(name: str) -> str {\n    match name {`
  const text = `namespace server.shapes\n\n${visible}\n${page.map(written).join("\n")}\n        _ => ${next},\n    }\n}\n`
  writeFileSync(join(folder, `definitions_${index + 1}.blood`), text)
})
