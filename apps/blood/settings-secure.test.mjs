import assert from "node:assert/strict"
import { test } from "node:test"

import { click, line, load, rejected, expectFailure, open } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

function form(input, mode = true) {
  const writes = []
  const service = settingsService(
    {
      sandboxes: () => ({
        title: "Set Up",
        fields: [{ key: "apiKey", title: "API key", required: true, secret: true, ...input }],
        back: () => ({ title: "Back" }),
        actions: [
          {
            title: "Save",
            confirm: "Save account?",
            change: (value) => {
              writes.push(value.apiKey)
              return { title: "Saved" }
            }
          }
        ]
      })
    },
    { secureFields: mode, write: () => {} }
  )
  return { service, writes }
}

const start = { ...open, tab: "sandboxes" }
test("secret fields require explicit support and cannot carry saved text", async () => {
  for (const [input, supported] of [
    [{}, false],
    [{}, 1],
    [{ multiline: true }, true],
    [{ value: "already set" }, true],
    [{ secret: "true" }, true]
  ]) {
    const { service, writes } = form(input, supported)
    await expectFailure(service, start, "unavailable")
    assert.deepEqual(writes, [])
  }
})

test("only the confirmed matching action can receive a new secret once", async () => {
  const { service, writes } = form({})
  const edit = await load(service, start)
  assert.equal(edit.fields[0].secret, true)
  assert.equal(edit.fields[0].value, "")
  const fields = [{ key: "apiKey", value: "synthetic-sample" }]
  assert.deepEqual(service(line(click(edit, 0, { fields }))), rejected)
  const save = click(edit, edit.actions[0].id, { fields })
  assert.deepEqual(service(line(save)), rejected)
  assert.deepEqual(writes, [])
  save.confirmed = true
  const page = await load(service, save)
  assert.doesNotMatch(JSON.stringify(page), /synthetic-sample/)
  assert.deepEqual(service(line(save)), rejected)
  assert.deepEqual(writes, ["synthetic-sample"])
})
