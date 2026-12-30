import assert from "node:assert/strict"
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

import { prepareCopy, prepareStreamCopy } from "./save-copy.mjs"

const bytes = Buffer.from("original data")
async function directory(t) {
  const folder = await realpath(await mkdtemp(join(tmpdir(), "blood-save-copy-")))
  t.after(() => rm(folder, { recursive: true, force: true }))
  return folder
}
test("existing byte copies retain exclusive publication and exact view semantics", async (t) => {
  const root = await directory(t)
  const path = join(root, "existing")
  const publish = prepareCopy(path)
  assert.equal(await publish(bytes.subarray(1)), undefined)
  assert.equal(prepareCopy(path), undefined)
  await assert.rejects(publish(bytes))
  assert.deepEqual(await readFile(path), bytes.subarray(1))
  assert.deepEqual(await readdir(root), ["existing"])
})

test("a staged stream cannot be published with a different byte count", async (t) => {
  const root = await directory(t)
  const publish = prepareStreamCopy(join(root, "truncated"))
  await assert.rejects(
    publish({ length: bytes.length, write: (file) => file.writeFile(bytes.subarray(1)) }),
    /Incomplete copy/
  )
  assert.deepEqual(await readdir(root), [])
})
