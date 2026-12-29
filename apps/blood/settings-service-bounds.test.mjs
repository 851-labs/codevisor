import assert from "node:assert/strict"
import { test } from "node:test"

import { open, load, expectFailure } from "./settings-service-fixture.mjs"
import { settingsService } from "./settings-service.mjs"

const run = () => ({ title: "Skills" })
const service = (page) => settingsService({ skills: () => ({ title: "Skills", ...page }) }, {})

test("invalid field definitions and ambiguous or unsafe actions fail the whole panel", async () => {
  const field = { key: "name", title: "Name" }
  const remove = { title: "Remove", destructive: true, change: run }
  const cases = {
    "duplicate key": { fields: [field, field] },
    "invalid key": { fields: [{ ...field, key: "bad key" }] },
    "long key": { fields: [{ ...field, key: "a".repeat(65) }] },
    "blank title": { fields: [{ ...field, title: " " }] },
    "long placeholder": { fields: [{ ...field, placeholder: "x".repeat(513) }] },
    "line break": { fields: [{ ...field, value: "a\nb" }] },
    "long input": { fields: [{ ...field, value: "é".repeat(2049) }] },
    "long instructions": { fields: [{ ...field, multiline: true, value: "🪴".repeat(32769) }] },
    "too many fields": {
      fields: Array.from({ length: 13 }, (_, i) => ({ ...field, key: "part" + i }))
    },
    "missing handler": { actions: [{ title: "Edit" }] },
    "both handlers": { actions: [{ title: "Save", run, change: run }] },
    "missing confirmation": { actions: [remove] },
    "blank confirmation": { actions: [{ ...remove, confirm: "  " }] },
    "destructive read": {
      actions: [{ title: "Remove", destructive: true, confirm: "Remove?", run }]
    }
  }
  for (const [label, invalid] of Object.entries(cases)) {
    const reader = settingsService(
      { skills: () => ({ title: "Skills", ...invalid }) },
      { write() {} }
    )
    await expectFailure(reader, open, "unavailable", label)
  }
})

test("group, row, and action counts stay within the panel wire limits", async () => {
  const action = { title: "View", run: () => ({ title: "Details" }) }
  const row = { title: "Review" }
  const rows = (n) => Array.from({ length: n }, () => ({ ...row }))
  const actions = (n) => Array.from({ length: n }, () => ({ ...action }))
  const groups = [{ rows: rows(200) }, { rows: rows(39).concat({ ...row, actions: actions(3) }) }]
  const full = await load(service({ groups, actions: actions(6) }))
  assert.equal(full.groups[1].rows[39].actions.length, 3)
  assert.equal(full.actions.length, 6)
  for (const invalid of [
    { groups: Array.from({ length: 201 }, () => ({ title: "Installed" })) },
    { groups: [{ rows: rows(201) }] },
    { groups: [...groups, { rows: [row] }] },
    { groups: [{ rows: [{ ...row, actions: actions(4) }] }] },
    { actions: actions(7) }
  ])
    await expectFailure(service(invalid), open, "unavailable")
})

test("the encoded panel budget applies across individually valid multiline fields", async () => {
  const fields = Array.from({ length: 8 }, (_, i) => ({
    key: "part" + i,
    title: "Instructions " + i,
    multiline: true,
    value: "é".repeat(65536)
  }))
  const skills = () => ({ title: "Large skill", fields })
  const reader = settingsService({ skills }, {})
  await expectFailure(reader, open, "unavailable")
  fields[7].value = "\n".repeat(2048)
  await expectFailure(
    reader,
    open,
    "unavailable",
    "escaped newlines exceed the serialized byte budget"
  )
  fields[7].value = "\n".repeat(1024)
  const page = await load(reader)
  assert.equal(page.fields.length, 8)
  assert.equal(page.fields[6].value, fields[6].value)
})
