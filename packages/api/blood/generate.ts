import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { fileURLToPath } from "node:url"

import { readApi, type Api } from "./read-api.ts"
import { callName, writeCall } from "./write-calls.ts"
import { writeDefinition } from "./write-types.ts"

const folder = fileURLToPath(new URL("../../blood/api/generated/", import.meta.url))

const main = async (): Promise<void> => {
  const files = filesOf(await readApi())
  if (!process.argv.includes("--check")) return writeFiles(files)

  const outdated = outdatedFiles(files)
  if (outdated.length === 0) return
  console.error(
    `packages/blood/api/generated is outdated. Run ./b api. Different: ${outdated.join(", ")}`
  )
  process.exitCode = 1
}

const filesOf = (api: Api): ReadonlyMap<string, string> => {
  const files = new Map<string, string>()
  for (const { name, definitions } of api.modules) {
    if (definitions.length === 0) continue
    files.set(`${name}.blood`, fileText(definitions.map(writeDefinition)))
  }
  const calls = files.get("calls.blood")
  files.set("calls.blood", fileText(uniqueCalls(api).map(writeCall)) + bodyOf(calls))
  return files
}

const uniqueCalls = ({ calls }: Api): Api["calls"] => {
  const names = calls.map(callName)
  const repeated = names.filter((name, i) => names.indexOf(name) !== i)
  if (repeated.length > 0) throw new Error(`Several calls want these names: ${repeated.join(", ")}`)
  return calls
}

const head = `/// Written by ./b api from packages/api. Change it there.
namespace api
`

const fileText = (parts: ReadonlyArray<string>): string => `${head}\n${parts.join("\n\n")}\n`

const bodyOf = (text: string | undefined): string =>
  text === undefined ? "" : text.slice(head.length)

const writeFiles = (files: ReadonlyMap<string, string>): void => {
  rmSync(folder, { recursive: true, force: true })
  mkdirSync(folder, { recursive: true })
  for (const [name, text] of files) writeFileSync(`${folder}${name}`, text)
}

const outdatedFiles = (files: ReadonlyMap<string, string>): ReadonlyArray<string> => {
  const present = existsSync(folder) ? readdirSync(folder) : []
  const gone = present.filter((name) => !files.has(name))
  const changed = [...files].filter(([name, text]) => textOf(name) !== text).map(([name]) => name)
  return [...gone, ...changed]
}

const textOf = (name: string): string | undefined =>
  existsSync(`${folder}${name}`) ? readFileSync(`${folder}${name}`, "utf8") : undefined

await main()
