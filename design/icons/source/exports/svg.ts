import type { Icon } from "../icon.ts"
import { GRID, drawn, pathText } from "../render.ts"
import type { Variant, Weight } from "../render.ts"

export const svg = (icon: Icon, variant: Variant, weight: Weight): string => {
  const paths = drawn(icon, variant, weight).map(
    (layer) => `  <path class="${layer.tone} ${layer.name}" d="${pathText(layer.commands)}"/>`
  )
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}" fill="currentColor">`,
    `  <title>${icon.title}</title>`,
    ...paths,
    "</svg>",
    ""
  ].join("\n")
}
