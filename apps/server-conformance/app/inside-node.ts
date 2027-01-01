import { readFileSync } from "node:fs"
import { relative } from "node:path"

import type { RunnerTask, RunnerTestCase } from "vitest"

interface Area {
  readonly tests: Readonly<Record<string, ReadonlyArray<string>>>
}

const { areas } = JSON.parse(
  readFileSync(new URL("inside-node.json", import.meta.url), "utf8")
) as { readonly areas: ReadonlyArray<Area> }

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
