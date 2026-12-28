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

function values(key) {
  return glassTaps.map((tap) => tap[key].toFixed(8) + "f").join(", ")
}

export function glassPipeline(source) {
  for (const anchor of [shadow, weights, step]) {
    const at = source.indexOf(anchor)
    if (at < 0 || at !== source.lastIndexOf(anchor)) return ""
  }
  return source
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
