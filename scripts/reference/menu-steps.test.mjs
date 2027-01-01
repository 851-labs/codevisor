import assert from "node:assert/strict"
import { test } from "node:test"

import { runSteps } from "./menu-steps.mjs"

test("a menu is open before asking the driver how to select its entry", () => {
  for (const [tree, action] of [
    ["menu, waits for `pick N`, or `pick 0` to close it", "pick 2"],
    ['#1 list "Menu" (focused)', "press Add MCP…"]
  ]) {
    const calls = []
    runSteps(
      ["press Plugins", "press Add Plugin", { menu: "Add MCP…", index: 2 }, "move 600 22"],
      (...steps) => calls.push(steps),
      () => {
        assert.deepEqual(calls, [["press Plugins", "press Add Plugin"]])
        return tree
      }
    )
    assert.deepEqual(calls[1], [action, "move 600 22"])
  }
})
