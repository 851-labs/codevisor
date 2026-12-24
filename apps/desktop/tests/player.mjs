import assert from "node:assert/strict"
import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

const preview = new URL("../crates/media/src/preview/", import.meta.url)
const script = readFileSync(new URL("player.js", preview), "utf8")
const template = readFileSync(new URL("local.rs", preview), "utf8")

test("the offline media player only admits the bundled feedback script", () => {
  const hash = createHash("sha256").update(script).digest("base64")
  assert.equal(template.match(/script-src ([^"]+)"/)?.[1], "'sha256-" + hash + "'")
  assert.ok(template.includes("<script>{script}</script>"))
})

test("playable media keeps controls and both early and late errors show recovery", () => {
  for (const error of [null, { code: 4 }]) {
    const status = { hidden: true }
    let fail
    const media = {
      hidden: false,
      error,
      addEventListener(event, listener) {
        assert.equal(event, "error")
        fail = listener
      }
    }
    const document = {
      querySelector(selector) {
        if (selector === "video, audio") return media
        assert.equal(selector, "[role=status]")
        return status
      }
    }
    runInNewContext(script, { document })
    assert.equal(media.hidden, !!error)
    assert.equal(status.hidden, !error)
    fail()
    assert.equal(media.hidden, true)
    assert.equal(status.hidden, false)
  }
})
