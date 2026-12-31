import { GRID, pathText } from "../render.ts"
import type { Master } from "./master.ts"

export const svg = ({ title, layers }: Master, weight: number): string => {
  const paths = layers.map(
    ({ name, tone, weights }) =>
      `  <path class="${tone} ${name}" d="${pathText(weights[weight]!)}"/>`
  )
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${GRID} ${GRID}" fill="currentColor">`,
    `  <title>${title}</title>`,
    ...paths,
    "</svg>",
    ""
  ].join("\n")
}
