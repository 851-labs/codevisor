import { assert, describe, expect, it } from "vitest"

import { SimulatorSettings, SimulatorSettingsChange } from "../src/simulators.ts"
import { fieldName, singular, typeName } from "./names.ts"
import { makeSchemaReader } from "./read-schemas.ts"
import { writeDefinition } from "./write-types.ts"

describe("the names of Blood", () => {
  it("makes types, fields and single things of what the API calls them", () => {
    expect(typeName("claude-code")).toBe("ClaudeCode")
    expect(typeName("5h")).toBe("V5h")
    expect(fieldName("previousEventId")).toBe("previous_event_id")
    expect(fieldName("type")).toBe("type_")
    expect(["sessions", "histories", "media"].map(singular)).toEqual([
      "session",
      "history",
      "media"
    ])
  })
})

describe("a type of the API in Blood", () => {
  it("keeps the names of the JSON and marks what may be missing", () => {
    const text = writeDefinition({
      is: "record",
      name: "Tab",
      fields: [
        { key: "type", shape: { is: "text" }, isOptional: false, literal: "tab" },
        { key: "openPaneIds", shape: { is: "list", of: { is: "text" } }, isOptional: true }
      ]
    })
    expect(text).toContain('    pub type_: str = "tab"')
    expect(text).toContain(
      "@std.Json(omit_empty: true) pub open_pane_ids: Option<Vec<str>> = .None"
    )
  })

  it("preserves fractional Liquid Glass values when reading and changing simulator settings", () => {
    for (const [name, schema] of Object.entries({ SimulatorSettings, SimulatorSettingsChange })) {
      const reader = makeSchemaReader(new Map(), "simulators")
      reader.shapeOf(schema, name)
      const definitions = reader.definitionsIn("simulators")
      const settings = definitions.find((definition) => definition.name === name)
      assert(settings)
      expect(writeDefinition(settings)).toContain(
        "@std.Json(omit_empty: true) pub liquid_glass: Option<f64> = .None"
      )
    }
  })

  it("has a case for a value that a newer server may send", () => {
    const text = writeDefinition({ is: "choice", name: "Kind", values: ["chat", "sub-agent"] })
    expect(text).toContain("enum Kind { Chat, SubAgent, Unrecognized(str) }")
  })

  it("refuses two values that would get one name", () => {
    const definition = { is: "choice", name: "Kind", values: ["sub-agent", "subAgent"] } as const
    expect(() => writeDefinition(definition)).toThrow("Two cases want one name")
  })
})
