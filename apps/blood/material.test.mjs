import assert from "node:assert/strict"
import { test } from "node:test"

import { glassPipeline, glassTaps } from "./material.mjs"

test("the backdrop filter preserves flat colors with the SDK's four pairs of samples", () => {
  const center = 0.227027027
  let energy = center
  assert.equal(glassTaps.length, 4)
  for (const tap of glassTaps) {
    assert.ok(tap.weight > 0 && tap.offset > 0)
    energy += 2 * Number(tap.weight.toFixed(8))
  }
  assert.ok(Math.abs(1 - energy) < 0.0000001)
  assert.equal(glassTaps.filter((tap) => tap.offset < 1).length, 2)
  assert.ok(glassTaps.some((tap) => tap.offset > 3))
})

test("a missing or ambiguous shader anchor cannot load a partial material", () => {
  const anchors = [
    "out_col = float4(0.0f, 0.0f, 0.0f, sh);",
    "0.1945945946f, 0.1216216216f, 0.0540540541f, 0.0162162162f",
    "float2 o = texel_step * float(i);",
    "float cov = clamp((hw + 0.5f * aa - d) / max(aa, 1e-4f), 0.0f, 1.0f) * clip_cov;"
  ]
  const source = anchors.join("\n")
  const revised = glassPipeline(source)
  assert.ok(revised.length && revised !== source)
  for (const anchor of anchors) {
    assert.equal(glassPipeline(source.replace(anchor, "")), "")
    assert.equal(glassPipeline(source + "\n" + anchor), "")
  }
})
