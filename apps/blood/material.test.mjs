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

const surface = [
  "if (q.kind == 2u || q.kind == 3u) {",
  "float2 raw_n = exp(-d_pos / k) - exp(-d_neg / k);",
  "float4 out_col = float4(q.fill) * fill_cov;",
  "float sheen = exp(-max(pt.y - q.rect.y, 0.0f) / wash_span) * wash * fill_cov;",
  "float fresnel = exp(-inset / (glow_spread * 0.36f)) * fill_cov;",
  "float ring = clamp(fill_cov - inner_cov, 0.0f, 1.0f);",
  "out_col *= clip_cov;",
  "if (q.kind == 5u) {"
]

test("a missing or ambiguous shader anchor cannot load a partial material", () => {
  const anchors = [
    ...surface,
    "out_col = float4(0.0f, 0.0f, 0.0f, sh);",
    "0.1945945946f, 0.1216216216f, 0.0540540541f, 0.0162162162f",
    "float2 o = texel_step * float(i);",
    "float cov = clamp((hw + 0.5f * aa - d) / max(aa, 1e-4f), 0.0f, 1.0f) * clip_cov;"
  ]
  const source = anchors.join("\n")
  const revised = glassPipeline(source)
  assert.ok(revised.length && revised !== source)
  const flat = surface.slice(5, -1).join("\n")
  const withFlatShape = glassPipeline(source + "\n" + flat)
  assert.equal(withFlatShape.slice(-flat.length), flat)
  assert.ok(withFlatShape.includes("out_col *= fill_cov * clip_cov;"))
  assert.ok(withFlatShape.includes("float ring = saturate(1.0f - inner_cov / fill_cov);"))
  assert.equal(withFlatShape.includes("float4(q.fill) * fill_cov"), false)
  for (const anchor of anchors) {
    assert.equal(glassPipeline(source.replace(anchor, "")), "")
    assert.equal(glassPipeline(source.replace(anchor, anchor + "\n" + anchor)), "")
  }
})
