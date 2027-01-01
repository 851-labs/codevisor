export interface Color {
  readonly ink: number
  readonly alpha: number
}

const NAMES: Readonly<Record<string, number>> = {
  black: 0x000000,
  white: 0xffffff,
  red: 0xff0000,
  green: 0x008000,
  lime: 0x00ff00,
  blue: 0x0000ff,
  yellow: 0xffff00,
  gray: 0x808080,
  grey: 0x808080,
  silver: 0xc0c0c0,
  orange: 0xffa500,
  purple: 0x800080,
  navy: 0x000080,
  teal: 0x008080,
  maroon: 0x800000,
  olive: 0x808000,
  aqua: 0x00ffff,
  cyan: 0x00ffff,
  fuchsia: 0xff00ff,
  magenta: 0xff00ff,
  gold: 0xffd700,
  crimson: 0xdc143c,
  azure: 0xf0ffff,
  tomato: 0xff6347
}

export const readColor = (source: string): Color | undefined => {
  const text = source.trim().toLowerCase()
  if (text === "none" || text === "transparent") return undefined
  if (text in NAMES) return { ink: NAMES[text]!, alpha: 1 }
  if (text.startsWith("#")) return hexColor(text.slice(1))
  const values = text
    .match(/^rgba?\(([^)]*)\)/)?.[1]
    ?.split(/[\s,/]+/)
    .filter(Boolean)
  if (!values) throw new Error(`no such color: ${source}`)
  const [r, g, b] = values
    .slice(0, 3)
    .map((v) => Math.round(v.endsWith("%") ? Number.parseFloat(v) * 2.55 : Number(v)))
  return { ink: (r! << 16) | (g! << 8) | b!, alpha: fraction(values[3] ?? "1") }
}

export const fraction = (source: string): number =>
  source.endsWith("%") ? Number.parseFloat(source) / 100 : Number.parseFloat(source)

const hexColor = (digits: string): Color => {
  const long = digits.length < 6 ? Array.from(digits, (d) => d + d).join("") : digits
  const alpha = long.length > 6 ? Number.parseInt(long.slice(6), 16) / 255 : 1
  return { ink: Number.parseInt(long.slice(0, 6), 16), alpha }
}

export const channels = (ink: number): [number, number, number] => [
  ink >> 16,
  (ink >> 8) & 255,
  ink & 255
]
export const inkOf = (values: ReadonlyArray<number>): number =>
  values.reduce((sum, v) => sum * 256 + Math.round(Math.min(255, Math.max(0, v))), 0)
