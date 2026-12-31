import { readdirSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { Schema, type SchemaAST } from "effect"

import { endpoints, noContent, websocketEndpoints } from "../src/openapi-endpoints.ts"
import { queryParameters } from "../src/openapi-query-parameters.ts"
import { requestSchemas, responseSchemas } from "../src/openapi-schemas.ts"
import { json, nothing, type Definition } from "./model.ts"
import { typeName } from "./names.ts"
import { makeSchemaReader, type NamedSchema, type SchemaReader } from "./read-schemas.ts"
import { callName, type Call, type QueryField } from "./write-calls.ts"

export interface ApiModule {
  readonly name: string
  readonly definitions: ReadonlyArray<Definition>
}

export interface Api {
  readonly modules: ReadonlyArray<ApiModule>
  readonly calls: ReadonlyArray<Call>
}

interface ExportedSchema {
  readonly name: string
  readonly module: string
  readonly schema: Schema.Constraint
}

const sources = fileURLToPath(new URL("../src/", import.meta.url))

const callsModule = "calls"

export const readApi = async (): Promise<Api> => {
  const schemas = await exportedSchemas()
  const reader = makeSchemaReader(namesOf(schemas), callsModule)
  for (const { schema, name } of schemas) reader.shapeOf(schema, name)
  const calls = readCalls(reader)

  const modules = [...new Set(schemas.map(({ module }) => module)), callsModule]
  return {
    modules: modules.map((name) => ({ name, definitions: reader.definitionsIn(name) })),
    calls
  }
}

const exportedSchemas = async (): Promise<ReadonlyArray<ExportedSchema>> => {
  const files = readdirSync(sources).filter(
    (file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !/^(index|openapi)/.test(file)
  )
  const modules = await Promise.all(files.toSorted().map(schemasIn))
  return modules.flat()
}

const schemasIn = async (file: string): Promise<ReadonlyArray<ExportedSchema>> => {
  const module = file.replace(/\.ts$/, "").replaceAll("-", "_")
  const exported: Record<string, unknown> = await import(`${sources}${file}`)
  return Object.entries(exported).flatMap(([name, schema]) =>
    Schema.isSchema(schema) ? [{ name, module, schema }] : []
  )
}

const plainTags = new Set(["String", "Number", "Boolean", "Unknown", "Any"])

const namesOf = (
  schemas: ReadonlyArray<ExportedSchema>
): ReadonlyMap<SchemaAST.AST, NamedSchema> => {
  const names = new Map<SchemaAST.AST, NamedSchema>()
  for (const { schema, name, module } of schemas) {
    if (plainTags.has(schema.ast._tag) || names.has(schema.ast)) continue
    names.set(schema.ast, { name, module })
  }
  return names
}

const readCalls = (reader: SchemaReader): ReadonlyArray<Call> => {
  const requests = requestSchemas()
  const responses = responseSchemas()
  return endpoints
    .filter((endpoint) => !websocketEndpoints.has(endpoint))
    .map((endpoint) => {
      const [method = "", path = ""] = endpoint.split(" ")
      const bare: Call = { method, path, query: queryOf(endpoint), answer: nothing }
      const name = typeName(callName(bare))
      const request = requests[endpoint]
      const response = responses[endpoint]
      const answer =
        response === undefined
          ? noAnswer(noContent.has(endpoint))
          : reader.shapeOf(response, `${name}Answer`)
      if (request === undefined) return { ...bare, answer }

      return { ...bare, answer, body: reader.shapeOf(request, `${name}Body`) }
    })
}

const noAnswer = (isEmpty: boolean) => (isEmpty ? nothing : json)

const queryOf = (endpoint: (typeof endpoints)[number]): ReadonlyArray<QueryField> =>
  queryParameters(endpoint).map(({ name, required, schema }) => ({
    name: String(name),
    isRequired: required === true,
    type: queryType(schema)
  }))

const queryType = (schema: unknown): QueryField["type"] => {
  const type = typeof schema === "object" && schema !== null && "type" in schema && schema.type
  if (type === "integer") return "i64"
  return type === "boolean" ? "bool" : "str"
}
