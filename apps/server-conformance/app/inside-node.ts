import { readFileSync } from "node:fs"
import { relative } from "node:path"

import { decode } from "@codevisor/api"
import { Schema } from "effect"
import type { RunnerTask, RunnerTestCase } from "vitest"

const Listed = Schema.Struct({
  areas: Schema.Array(
    Schema.Struct({ tests: Schema.Record(Schema.String, Schema.Array(Schema.String)) })
  )
})

const { areas } = decode(Listed)(
  JSON.parse(readFileSync(new URL("inside-node.json", import.meta.url), "utf8"))
)

const listed = new Map<string, Set<string>>()
for (const { tests } of areas) {
  for (const [file, names] of Object.entries(tests)) {
    listed.set(file, new Set([...(listed.get(file) ?? []), ...names]))
  }
}

export const worksOnlyInsideNode = (test: RunnerTestCase): boolean => {
  const file = relative("src", test.file.filepath).replaceAll("\\", "/").replace(".test.ts", "")
  return listed.get(file)?.has(namesOf(test).join(" > ")) ?? false
}

const namesOf = (task: RunnerTask): ReadonlyArray<string> =>
  task.suite === undefined ? [task.name] : [...namesOf(task.suite), task.name]
