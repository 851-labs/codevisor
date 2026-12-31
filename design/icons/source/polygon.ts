export interface Point {
  readonly x: number
  readonly y: number
}

export interface Corner extends Point {
  readonly r?: number
  readonly ease?: number
}

export interface Command {
  readonly letter: "M" | "L" | "C" | "Z"
  readonly points: ReadonlyArray<Point>
}

export const at = (x: number, y: number, r?: number, ease?: number): Corner => ({
  x,
  y,
  ...(r !== undefined && { r }),
  ...(ease !== undefined && { ease })
})
export const plus = (p: Point, q: Point): Point => ({ x: p.x + q.x, y: p.y + q.y })
export const minus = (p: Point, q: Point): Point => ({ x: p.x - q.x, y: p.y - q.y })
export const times = (p: Point, k: number): Point => ({ x: p.x * k, y: p.y * k })
export const length = (p: Point): number => Math.hypot(p.x, p.y)
export const unit = (p: Point): Point => times(p, 1 / length(p))
export const aside = (p: Point): Point => ({ x: p.y, y: -p.x })
export const cross = (p: Point, q: Point): number => p.x * q.y - p.y * q.x
export const dot = (p: Point, q: Point): number => p.x * q.x + p.y * q.y

export const signedArea = (corners: ReadonlyArray<Point>): number =>
  corners.reduce((sum, p, i) => sum + cross(p, corners[(i + 1) % corners.length]!), 0) / 2

export const outline = (corners: ReadonlyArray<Corner>): Command[] => {
  const turns = corners.map((_, i) => turnAt(corners, i))
  const commands: Command[] = [{ letter: "M", points: [turns[0]!.end] }]

  for (const turn of [...turns.slice(1), turns[0]!]) {
    commands.push({ letter: "L", points: [turn.start] })
    if (turn.handles) commands.push({ letter: "C", points: [...turn.handles, turn.end] })
  }
  return [...commands, { letter: "Z", points: [] }]
}

interface Turn {
  readonly start: Point
  readonly end: Point
  readonly handles?: readonly [Point, Point]
}

const turnAt = (corners: ReadonlyArray<Corner>, i: number): Turn => {
  const corner = corners[i]!
  if (corner.r === undefined) return { start: corner, end: corner }

  const back = unit(minus(corners[(i + corners.length - 1) % corners.length]!, corner))
  const ahead = unit(minus(corners[(i + 1) % corners.length]!, corner))
  const half = Math.acos(Math.max(-1, Math.min(1, -dot(back, ahead)))) / 2
  if (half < 1e-6) return { start: corner, end: corner, handles: [corner, corner] }

  const reach = corner.r * Math.tan(half) * (1 + (corner.ease ?? 0))
  const apex = corner.r * (1 / Math.cos(half) - 1)
  const handle = (4 * reach - (4 * apex) / Math.sin(half)) / 3
  return {
    start: plus(corner, times(back, reach)),
    end: plus(corner, times(ahead, reach)),
    handles: [plus(corner, times(back, reach - handle)), plus(corner, times(ahead, reach - handle))]
  }
}
