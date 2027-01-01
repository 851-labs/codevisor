const rounded = (value: number): number => Math.round(value * 1e9) / 1e9

export const sin = (angle: number): number => rounded(Math.sin(angle))
export const cos = (angle: number): number => rounded(Math.cos(angle))
export const atan2 = (y: number, x: number): number => rounded(Math.atan2(y, x))
export const exp = (power: number): number => rounded(Math.exp(power))
export const length = (x: number, y: number): number => Math.sqrt(x * x + y * y)
