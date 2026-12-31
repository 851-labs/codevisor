import type { Icon } from "../source/icon.ts"
import { WEIGHTS } from "../source/render.ts"
import type { Variant } from "../source/render.ts"
import { icons } from "../symbols/index.ts"
import { iconAt, paintPage, pixelIconAt, symbolAt } from "./page.ts"
import type { Item, Page } from "./page.ts"

const [, , painter, mode, out, shown = "outlined", only] = process.argv
const variant: Variant = shown === "filled" ? "filled" : "outlined"
const chosenWeight = WEIGHTS.find((weight) => weight === process.env.WEIGHT) ?? "regular"
const chosen = icons.filter((i) => !only || only.split(",").includes(i.name))
const INK = "1d1d1f"
const rivalOf = (icon: Icon): string =>
  variant === "filled" ? (icon.filledRival ?? icon.rival) : icon.rival

const big = () => {
  const [cols, cw, ch] = [8, 200, 175]
  const items: Item[] = []
  chosen.forEach((icon, n) => {
    const [x, y] = [(n % cols) * cw, Math.floor(n / cols) * ch]
    items.push(...iconAt(icon, x + 50, y + 50, { size: 64, ink: INK, variant }))
    items.push(symbolAt(rivalOf(icon), x + 145, y + 50, { size: 64, ink: INK }))
    for (const [i, weight] of WEIGHTS.entries()) {
      const cx = x + 14 + i * 42
      items.push(...iconAt(icon, cx, y + 110, { size: 13, ink: INK, weight, variant }))
      items.push(symbolAt(rivalOf(icon), cx, y + 130, { size: 13, ink: INK, weight }))
      for (const row of [110, 130])
        items.push({
          kind: "text",
          text: "Ag",
          x: cx + 11,
          y: y + row + 4.6,
          size: 13,
          weight,
          fill: INK
        })
    }
    items.push({ kind: "text", text: icon.name, x: x + 6, y: y + 158, size: 10, fill: "999999" })
  })
  return { width: cols * cw, height: Math.ceil(chosen.length / cols) * ch, items }
}

const sizes = (): Omit<Page, "scale"> => {
  const all = [11, 12, 13, 14, 15, 16]
  const cell = 23
  const small: Item[] = []
  chosen.forEach((icon, n) => {
    all.forEach((size, i) => {
      const y = i * 2 * cell + 12
      small.push(
        ...pixelIconAt(icon, n * cell + 12, y, { size, ink: INK, variant, weight: chosenWeight })
      )
      small.push(
        ...iconAt(icon, n * cell + 12, y + cell, {
          size,
          ink: "2050a0",
          variant,
          weight: chosenWeight
        })
      )
    })
  })
  const [w, h] = [chosen.length * cell, all.length * 2 * cell]
  const white: Item = { kind: "rect", x: 0, y: 0, w, h, fill: "ffffff" }
  return {
    width: w * 4,
    height: h * 4,
    items: [{ kind: "pixels", x: 0, y: 0, w, h, zoom: 4, items: [white, ...small] }]
  }
}

const page = mode === "sizes" ? sizes() : big()
const white: Item = { kind: "rect", x: 0, y: 0, w: page.width, h: page.height, fill: "ffffff" }
await paintPage(
  painter!,
  { ...page, scale: mode === "sizes" ? 1 : 2, items: [white, ...page.items] },
  out!
)
