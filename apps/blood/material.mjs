const gaussian = [0.227027027, 0.1945945946, 0.1216216216, 0.0540540541, 0.0162162162]
const halo = 0.29

function taps(radius, amount) {
  return [1, 3].map((i) => {
    const weight = gaussian[i] + gaussian[i + 1]
    const position = i + gaussian[i + 1] / weight
    return { weight: weight * amount, offset: position * radius }
  })
}

export const glassTaps = [...taps(0.12, 1 - halo), ...taps(1.3, halo)]

const shadow = "out_col = float4(0.0f, 0.0f, 0.0f, sh);"
const weights = "0.1945945946f, 0.1216216216f, 0.0540540541f, 0.0162162162f"
const step = "float2 o = texel_step * float(i);"
const stroke = "float cov = clamp((hw + 0.5f * aa - d) / max(aa, 1e-4f), 0.0f, 1.0f) * clip_cov;"

const opticalCoverage = `float cov;
    if ((s.meta.z & 32u) != 0u) {
        float density = max(u.scale, 1.0f);
        float area = min(saturate((hw - d) * density + 0.5f), 2.0f * hw * density);
        float4 paint = float4(s.ink);
        float value = saturate(dot(paint.rgb, float3(0.2126f, 0.7152f, 0.0722f)) / max(paint.a, 0.001f));
        float perceptual = txb_text_coverage(area, value, 0u);
        cov = mix(area, perceptual, 0.58f) * clip_cov;
    } else {
        ${stroke.slice("float ".length)}
    }`

const glassStart = "if (q.kind == 2u || q.kind == 3u) {"
const glassEnd = "if (q.kind == 5u) {"
const normal = "float2 raw_n = exp(-d_pos / k) - exp(-d_neg / k);"
const rimChanges = [
  [
    normal,
    `float2 raw_n;
        if (rad > 0.0f && rad >= min(half_sz.x, half_sz.y) - 0.01f) {
            float2 spine = max(half_sz - rad, float2(0.0f));
            raw_n = (p - clamp(p, -spine, spine)) / max(1.0f, rad);
        } else {
            ${normal.slice("float2 ".length)}
        }`
  ],
  ["float4 out_col = float4(q.fill) * fill_cov;", "float4 out_col = float4(q.fill);"],
  ["* wash * fill_cov;", "* wash;"],
  ["* 0.36f)) * fill_cov;", "* 0.36f));"],
  [
    "float ring = clamp(fill_cov - inner_cov, 0.0f, 1.0f);",
    "float ring = saturate(1.0f - inner_cov / fill_cov);"
  ],
  ["out_col *= clip_cov;", "out_col *= fill_cov * clip_cov;"]
]

function values(key) {
  return glassTaps.map((tap) => tap[key].toFixed(8) + "f").join(", ")
}

export function glassPipeline(source) {
  for (const anchor of [shadow, weights, step, stroke, glassStart, glassEnd]) {
    const at = source.indexOf(anchor)
    if (at < 0 || at !== source.lastIndexOf(anchor)) return ""
  }
  const start = source.indexOf(glassStart)
  const end = source.indexOf(glassEnd)
  let surface = source.slice(start, end)
  for (const [before, after] of rimChanges) {
    const at = surface.indexOf(before)
    if (at < 0 || at !== surface.lastIndexOf(before)) return ""
    surface = surface.replace(before, after)
  }
  const revised = source.slice(0, start) + surface + source.slice(end)
  return revised
    .replace(stroke, opticalCoverage)
    .replace(
      shadow,
      `sh *= 1.0f - fill_cov * (1.0f - float(q.fill.a));
        ${shadow}`
    )
    .replace(weights, values("weight"))
    .replace(
      step,
      `constexpr float offsets[4] = { ${values("offset")} };
        float2 o = texel_step * offsets[i - 1];`
    )
}
