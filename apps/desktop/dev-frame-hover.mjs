export const hoverHelp =
  "Use --hover X,Y with unsigned integers, no spaces or leading zeros, e.g. --hover 109,207."

export function frameHover(values) {
  if (values === undefined) return undefined
  if (!Array.isArray(values) || values.length !== 1) throw new Error("Use --hover once.")

  const match = typeof values[0] === "string" && /^(0|[1-9]\d*),(0|[1-9]\d*)$/.exec(values[0])
  if (!match) throw new Error(hoverHelp)
  return { x: Number(match[1]), y: Number(match[2]) }
}

export function checkHoverBounds({ x, y }, { width, height }) {
  if (x < width && y < height) return
  throw new Error(
    `Use --hover X,Y inside ${width}x${height} with X from 0 to ${width - 1} and Y from 0 to ${height - 1}.`
  )
}

export function withHover(options, hover) {
  if (!hover) return options
  const { spec } = options
  for (const display of [spec, ...(spec.variants ?? [])]) checkHoverBounds(hover, display)
  spec.hover = hover
  return options
}
