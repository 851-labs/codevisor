import { z } from "zod"

import { type GitHubApi, type Row, repository, row } from "./github-api.js"
import snapshot from "./operations.json" with { type: "json" }

interface Operation {
  method: string
  path: string
  summary: string
  required: string[]
  query: string[]
  args: Record<string, Row>
  wrapped: boolean
}
const catalog: ReadonlyMap<string, Operation> = new Map(Object.entries(snapshot))
const opName = {
  type: "string",
  description: "Operation ID from search_operations, e.g. issues/create."
}
const searchInput = z.object({
  query: z.string().min(1),
  page: z.number().int().positive().default(1)
})
const pageSize = 25
const searchOperations = async (_api: GitHubApi, input: Row) => {
  const { query, page } = searchInput.parse(input)
  const words = query.toLowerCase().split(/\s+/)
  const matches = []
  for (const [operation, op] of catalog) {
    const haystack = [operation, op.summary, op.path].join(" ").toLowerCase()
    if (words.every((w) => haystack.includes(w)))
      matches.push({ operation, description: op.summary, method: op.method })
  }
  return { total: matches.length, items: matches.slice((page - 1) * pageSize, page * pageSize) }
}
export interface Action {
  description: string
  properties: Row
  required: string[]
  read: boolean
  run: (api: GitHubApi, input: Row) => Promise<unknown>
}
const operationFor = (name: unknown) => {
  const op = catalog.get(String(name))
  if (!op) throw new Error("Unknown GitHub operation. Use search_operations.")
  return op
}

export const restAction = (name: string): Action => {
  const op = operationFor(name)
  const properties = { ...op.args }
  if (op.path.includes("{owner}/{repo}"))
    properties.repo = { type: "string", description: "owner/repository" }
  const required = [...op.required]
  if (name === "pulls/merge") required.push("sha")
  return {
    description: op.summary,
    properties,
    required,
    read: op.method === "GET",
    run: (api, args) => execute(api, op, args, required)
  }
}

const describeOperation = async (_api: GitHubApi, input: Row) => {
  const { description, properties, required, read } = restAction(String(input.operation))
  return { description, properties, required, read }
}

const invoke = (read: boolean): Action => ({
  description:
    (read ? "Read from" : "Change") +
    " GitHub using a named " +
    (read ? "read" : "write") +
    " operation. Call describe_operation for its arguments first.",
  properties: { operation: opName, arguments: { type: "object", additionalProperties: true } },
  required: ["operation", "arguments"],
  read,
  run: async (api, input) => {
    const action = restAction(String(input.operation))
    if (action.read !== read)
      throw new Error("Use the matching read_operation or write_operation tool.")
    return action.run(api, row(input.arguments))
  }
})

export const operationTools: Record<string, Action> = {
  search_operations: {
    description:
      "Search GitHub REST operations by words, including teams, projects, labels, environments, security and administration.",
    read: true,
    properties: { query: { type: "string" }, page: { type: "integer" } },
    required: ["query"],
    run: searchOperations
  },
  describe_operation: {
    description: "Look up the inputs and effect of one GitHub operation.",
    read: true,
    properties: { operation: opName },
    required: ["operation"],
    run: describeOperation
  },
  read_operation: invoke(true),
  write_operation: invoke(false)
}

const checkField = (op: Operation, key: string, value: unknown) => {
  const field = op.args[key]
  if (!Object.hasOwn(op.args, key) || !field) throw new Error("Unknown field " + key)
  const types = new Set([field.type].flat())
  const type = fieldType(value)
  if (field.type && !types.has(type) && !(type === "integer" && types.has("number")))
    throw new Error("Invalid type for " + key)
  if (Array.isArray(field.enum) && !field.enum.includes(value))
    throw new Error("Invalid value for " + key)
}
const fieldType = (v: unknown) => {
  if (v === null) return "null"
  if (Array.isArray(v)) return "array"
  if (Number.isInteger(v)) return "integer"
  return typeof v
}

const segment = (v: string) => {
  if (!v || v === "." || v === "..") throw new Error("Invalid GitHub path")
  return encodeURIComponent(v)
}
const pathValue = (name: string, value: unknown) => {
  const text = String(value)
  if (name === "path" || name === "ref") return text.split("/").map(segment).join("/")
  return segment(text)
}

const execute = async (api: GitHubApi, op: Operation, args: Row, required: string[]) => {
  for (const key of required)
    if (args[key] === undefined || args[key] === "") throw new Error("Missing " + key)
  const query = new URLSearchParams()
  const body: Row = {}
  let path = op.path
  for (const [key, value] of Object.entries(args)) {
    checkField(op, key, value)
    if (op.query.includes(key)) {
      if (Array.isArray(value)) for (const item of value) query.append(key + "[]", String(item))
      else query.set(key, String(value))
    } else if (key === "repo" && path.includes("{owner}/{repo}")) {
      path = path.replace("{owner}/{repo}", repository.parse(value))
    } else if (path.includes("{" + key + "}")) {
      path = path.replace("{" + key + "}", pathValue(key, value))
    } else body[key] = value
  }
  if (path.includes("{")) throw new Error("Missing GitHub path parameter")
  if (query.size) path += "?" + query.toString()
  const result = await api.request(path, op.method, requestData(op, body))
  if (op.path.endsWith("/pulls") && op.method === "POST") return { ...row(result), repo: args.repo }
  return result
}
const requestData = (op: Operation, body: Row) => {
  if (op.wrapped) return body.data
  if (Object.keys(body).length) return body
  return undefined
}
