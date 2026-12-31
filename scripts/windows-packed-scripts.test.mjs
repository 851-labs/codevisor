import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { posix } from "node:path"
import { test } from "node:test"

import { packedScripts } from "./windows-packed-scripts.mjs"

const importedScripts = (script) => {
  const source = readFileSync(new URL(`../${script}`, import.meta.url), "utf8")
  return [...source.matchAll(/^(?:import|\} from) .*?"(\.{1,2}\/[^"]+)"$/gm)].map(([, path]) =>
    posix.join(posix.dirname(script), path)
  )
}

for (const script of packedScripts.filter((name) => name.endsWith(".mjs"))) {
  test(`the Windows package has every script that ${script} imports`, () => {
    assert.deepEqual(
      importedScripts(script).filter((path) => !packedScripts.includes(path)),
      []
    )
  })
}
