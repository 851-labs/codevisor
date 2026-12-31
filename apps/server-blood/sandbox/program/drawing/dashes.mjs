const COMMAND = /([MLQCZ])([^MLQCZ]*)/g
const CURVE_STEPS = 24
const ROUND_STEPS = 180

export const dashedPath = ({ tag, attributes }) => {
  const pattern = numbersIn(attributes["stroke-dasharray"])
  const lines = tag === "path" ? linesIn(attributes.d) : [outlineOf(attributes)]
  return lines.map((line) => dashesAlong(line, pattern)).join("")
}

const outlineOf = ({ cx, cy, rx, ry, r }) => {
  const points = []
  for (let step = 0; step <= ROUND_STEPS; step++) {
    const angle = (step / ROUND_STEPS) * 2 * Math.PI
    points.push([
      Number(cx) + Math.cos(angle) * Number(rx ?? r),
      Number(cy) + Math.sin(angle) * Number(ry ?? r)
    ])
  }
  return points
}

const linesIn = (path) => {
  const lines = []
  for (const [, command, rest] of path.matchAll(COMMAND)) {
    const line = lines.at(-1)
    if (command === "Z") {
      line.push(line[0])
      continue
    }
    const points = pairsOf(numbersIn(rest))
    if (command === "M") lines.push([points[0], ...points.slice(1)])
    if (command === "L") line.push(...points)
    if (command === "Q") addCurves(line, points, 2)
    if (command === "C") addCurves(line, points, 3)
  }
  return lines
}

const addCurves = (line, points, degree) => {
  for (let start = 0; start < points.length; start += degree) {
    const controls = [line.at(-1), ...points.slice(start, start + degree)]
    for (let step = 1; step <= CURVE_STEPS; step++) {
      line.push(pointOn(controls, step / CURVE_STEPS))
    }
  }
}

const pointOn = (controls, at) => {
  let points = controls
  while (points.length > 1) {
    points = points.slice(1).map((point, index) => between(points[index], point, at))
  }
  return points[0]
}

const dashesAlong = (line, pattern) => {
  let text = ""
  let index = 0
  let left = pattern[0]
  let from = line[0]
  text += moveTo(from)
  for (const to of line.slice(1)) {
    let length = distance(from, to)
    while (length > left) {
      from = between(from, to, left / length)
      length -= left
      text += index % 2 === 0 ? lineTo(from) : moveTo(from)
      index++
      left = pattern[index % pattern.length]
    }
    left -= length
    from = to
    if (index % 2 === 0) text += lineTo(from)
  }
  return text
}

const numbersIn = (text) => (text.match(/-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? []).map(Number)

const pairsOf = (numbers) => {
  const pairs = []
  for (let at = 0; at + 1 < numbers.length; at += 2) pairs.push([numbers[at], numbers[at + 1]])
  return pairs
}

const between = (from, to, at) => [
  from[0] + (to[0] - from[0]) * at,
  from[1] + (to[1] - from[1]) * at
]

const distance = (from, to) => Math.hypot(to[0] - from[0], to[1] - from[1])

const moveTo = (point) => `M${shown(point)}`

const lineTo = (point) => `L${shown(point)}`

const shown = ([x, y]) => `${x.toFixed(3)} ${y.toFixed(3)}`
