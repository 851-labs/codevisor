import { readFile, writeFile } from "node:fs/promises"

const specUrl =
  "https://raw.githubusercontent.com/github/rest-api-description/main/descriptions/api.github.com/api.github.com.json"
let spec
if (process.argv[2]) spec = JSON.parse(await readFile(process.argv[2], "utf8"))
else spec = await (await fetch(specUrl)).json()
const resolve = (value) =>
  value?.$ref
    ?.split("/")
    .slice(1)
    .reduce((parent, key) => parent[key], spec) ?? value
const domains = new Set([
  "actions",
  "activity",
  "checks",
  "code-scanning",
  "dependabot",
  "git",
  "gists",
  "issues",
  "licenses",
  "orgs",
  "projects",
  "pulls",
  "reactions",
  "repos",
  "search",
  "teams",
  "users",
  "secret-scanning",
  "security-advisories",
  "packages",
  "markdown",
  "emojis",
  "rate-limit"
])
const permitted = (path, op) => {
  if (!op.operationId || op.deprecated || !domains.has(op.operationId.split("/")[0])) return false
  if (
    /^\/enterprises|\/(tokens?|secrets|keys|hooks|runners|registration-token|remove-token|downloads|zipball|tarball|notifications|deliveries)(\/|$)/.test(
      path
    )
  )
    return false
  if (
    /secret-scanning.*(locations|bypass)|archives|private-registries|passphrase|generate.*token/.test(
      op.operationId
    )
  )
    return false
  return !op.requestBody || Boolean(op.requestBody.content?.["application/json"])
}
const property = (raw) => {
  const schema = resolve(raw)
  if (!schema || schema.anyOf || schema.oneOf || schema.allOf) return {}
  if (schema.type === "array") return { type: "array", items: property(schema.items) }
  const type = schema.nullable ? [schema.type, "null"] : schema.type
  return { type, enum: schema.enum }
}
const extract = (path, method, op) => {
  const args = {}
  const required = []
  const query = []
  for (const original of op.parameters ?? []) {
    const param = resolve(original)
    if (param.name === "owner" && path.includes("{owner}/{repo}")) continue
    if (param.in !== "path" && param.in !== "query") continue
    args[param.name] = property(param.schema)
    if (param.required) required.push(param.name)
    if (param.in === "query") query.push(param.name)
  }
  const body = resolve(op.requestBody?.content?.["application/json"]?.schema)
  if (body) {
    if (
      !body.properties ||
      body.oneOf ||
      body.anyOf ||
      Object.keys(body.properties).some((key) => Object.hasOwn(args, key))
    ) {
      args.data = property(body)
      if (op.requestBody.required) required.push("data")
    } else {
      for (const [key, field] of Object.entries(body.properties)) args[key] = property(field)
      required.push(...(body.required ?? []))
    }
  }
  return {
    method: method.toUpperCase(),
    path,
    summary: op.summary,
    query,
    required,
    args,
    wrapped: Boolean(body && Object.hasOwn(args, "data") && !body.properties?.data)
  }
}
const operations = {}
for (const [path, entries] of Object.entries(spec.paths))
  for (const [method, op] of Object.entries(entries))
    if (permitted(path, op)) operations[op.operationId] = extract(path, method, op)
await writeFile(
  new URL("../src/operations.json", import.meta.url),
  JSON.stringify(operations, null, 2) + "\n"
)
console.log("Saved", Object.keys(operations).length, "REST operations")
