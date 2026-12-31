const RINGS = 64

export const ringsOf = (gradient, { cx, cy, rx, ry, r }) => {
  const shape = { x: Number(cx), y: Number(cy), wide: Number(rx ?? r), high: Number(ry ?? r) }
  const { cx: left, cy: top, r: reach } = gradient.attributes
  const middle = {
    x: shape.x + (Number(left) * 2 - 1) * shape.wide,
    y: shape.y + (Number(top) * 2 - 1) * shape.high
  }
  const stops = gradient.children.map(({ attributes }) => ({
    offset: Number(attributes.offset),
    color: channelsOf(attributes["stop-color"])
  }))
  const rings = [ellipse(shape, shape.wide, shape.high, stops.at(-1).color)]
  for (let ring = RINGS; ring > 0; ring--) {
    const share = (ring / RINGS) * Number(reach) * 2
    const color = colorAt(stops, (ring - 0.5) / RINGS)
    rings.push(ellipse(middle, share * shape.wide, share * shape.high, color))
  }
  return rings
}

const ellipse = ({ x, y }, rx, ry, color) => ({
  tag: "ellipse",
  attributes: { cx: x, cy: y, rx, ry, fill: `rgb(${color.map(Math.round).join(",")})` },
  children: []
})

const colorAt = (stops, at) => {
  const next = stops.findIndex(({ offset }) => offset >= at)
  if (next === -1) return stops.at(-1).color
  if (next === 0) return stops[0].color
  const [before, after] = [stops[next - 1], stops[next]]
  const share = (at - before.offset) / (after.offset - before.offset)
  return before.color.map((channel, index) => channel + (after.color[index] - channel) * share)
}

const channelsOf = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16))
