import { turn } from "../page.ts"
import type { Item } from "../page.ts"
import { box, icon, labeled, middleAbove, text } from "./draw.ts"
import type { Theme } from "./theme.ts"

const SIDEBAR = 256
const down = (_: string, p: { x: number; y: number }) => turn(90)(p)
const back = (_: string, p: { x: number; y: number }) => turn(180)(p)

export const mockWindow = (theme: Theme, x: number, y: number, w: number, h: number): Item[] => [
  box(x, y, w, h, { fill: theme.surface, line: theme.border, r: 18 }),
  box(x + 8, y + 8, SIDEBAR - 8, h - 16, { fill: theme.panel, line: theme.border, r: 12 }),
  ...sidebar(theme, x + 8, y + 8, h - 16),
  ...toolbar(theme, x + SIDEBAR + 24, y + 36, w - SIDEBAR - 48),
  ...transcript(theme, x + SIDEBAR + 60, y + 86, w - SIDEBAR - 120),
  ...composer(theme, x + SIDEBAR + 60, y + h - 122, w - SIDEBAR - 120)
]

interface Row {
  readonly icon: string
  readonly title: string
  readonly inset?: number
  readonly selected?: boolean
  readonly heading?: boolean
  readonly end?: string
}

const rows: ReadonlyArray<Row> = [
  { icon: "compose", title: "New chat" },
  { icon: "search", title: "Search" },
  { icon: "bell", title: "Notifications" },
  { icon: "chevron", title: "Pinned", heading: true },
  { icon: "bot", title: "Release helper", end: "pin" },
  { icon: "chevron", title: "daylight", heading: true, end: "laptop" },
  { icon: "folder-open", title: "Build a focus timer", selected: true, end: "ellipsis" },
  { icon: "terminal", title: "Development server", inset: 16 },
  { icon: "globe", title: "localhost:3000", inset: 16 },
  { icon: "file-code", title: "timer.ts", inset: 16 },
  { icon: "file-text", title: "README.md", inset: 16 },
  { icon: "changes", title: "Changes", inset: 16 },
  { icon: "folder", title: "Polish the mobile layout" },
  { icon: "chevron", title: "api", heading: true, end: "cloud" },
  { icon: "server", title: "Add search to the API" },
  { icon: "subagents", title: "Review the test coverage" }
]

const sidebar = (theme: Theme, x: number, y: number, h: number): Item[] => {
  const w = SIDEBAR - 8
  const lights = ["ff5f57", "febc2e", "28c840"].map((fill, i) =>
    box(x + 14 + i * 20, y + 14, 12, 12, { fill, r: 6 })
  )
  const items: Item[] = [
    ...lights,
    ...icon("sidebar", x + w - 24, y + 20, { size: 14, ink: theme.secondary, variant: "filled" })
  ]
  let at = y + 60
  for (const row of rows) {
    if (row.heading) at += 8
    items.push(...sidebarRow(theme, row, x, at, w))
    at += row.heading ? 24 : 28
  }
  const foot = y + h - 16
  items.push(
    ...labeled("settings", "Settings", x + 22, foot, {
      size: 13,
      ink: theme.body,
      icon: { ink: theme.secondary }
    })
  )
  items.push(
    ...icon("plugin", x + w - 48, foot - middleAbove(13), { size: 13, ink: theme.secondary })
  )
  items.push(
    ...icon("archive", x + w - 22, foot - middleAbove(13), { size: 13, ink: theme.secondary })
  )
  return items
}

const sidebarRow = (theme: Theme, row: Row, x: number, y: number, w: number): Item[] => {
  const end = row.end
    ? icon(row.end, x + w - 22, y - middleAbove(12), { size: 12, ink: theme.secondary })
    : []
  if (row.heading) {
    return [
      ...icon("chevron", x + 21, y - middleAbove(11), {
        size: 9,
        ink: theme.secondary,
        weight: "semibold",
        move: down
      }),
      text(row.title, x + 36, y, { size: 11, ink: theme.secondary, weight: "semibold" }),
      ...end
    ]
  }
  const left = x + 22 + (row.inset ?? 0)
  const marked = row.selected
    ? [box(x + 8, y - 18, w - 16, 26, { fill: theme.selected, r: 7 })]
    : []
  const look = row.selected
    ? { ink: theme.label, variant: "filled" as const }
    : { ink: theme.secondary }
  return [
    ...marked,
    ...labeled(row.icon, row.title, left, y, { size: 13, ink: theme.body, icon: look }),
    ...end
  ]
}

const toolbar = (theme: Theme, x: number, y: number, w: number): Item[] => {
  const middle = y - middleAbove(14)
  const items: Item[] = [
    ...icon("chevron", x + 8, middle, { size: 13, ink: theme.body, weight: "medium", move: back }),
    ...icon("chevron", x + 32, middle, { size: 13, ink: theme.placeholder, weight: "medium" }),
    text("Build a focus timer", x + 54, y, { size: 14, ink: theme.label, weight: "semibold" }),
    ...labeled("branch", "focus-timer", x + 206, y, { size: 12, ink: theme.secondary }),
    ...labeled("pull-request", "#128", x + 304, y, { size: 12, ink: theme.secondary })
  ]
  const buttons = ["pin", "trash", "terminal", "changes", "search", "ellipsis"]
  buttons.forEach((name, i) =>
    items.push(
      ...icon(name, x + w - 8 - (buttons.length - 1 - i) * 30, middle, {
        size: 14,
        ink: theme.body,
        weight: "medium"
      })
    )
  )
  return items
}

const transcript = (theme: Theme, x: number, y: number, w: number): Item[] => {
  const say = "Add a focus timer. Keep it simple and run the tests."
  const steps = [
    {
      name: "reasoning",
      title: "Thought about where the timer belongs",
      end: "chevron",
      width: 239
    },
    { name: "search", title: "Searched for “timer” in 48 files", end: "chevron", width: 188 },
    { name: "file-code", title: "Edited timer.ts", end: "chevron", width: 87 },
    { name: "terminal", title: "Ran bun test", end: "checkmark", width: 76 },
    { name: "subagents", title: "Two subagents reviewed the layout", end: "checkmark", width: 212 }
  ]
  const wide = 336
  const items: Item[] = [
    box(x + w - wide, y - 12, wide, 32, { fill: theme.bubble, r: 12 }),
    text(say, x + w - wide + 14, y + 8.5, { size: 13, ink: theme.body })
  ]
  steps.forEach(({ name, title, end, width }, i) => {
    const line = y + 58 + i * 27
    items.push(...labeled(name, title, x + 8, line, { size: 13, ink: theme.secondary }))
    items.push(
      ...icon(end, x + 24.25 + width + 12, line - middleAbove(13), {
        size: 10,
        ink: theme.placeholder,
        weight: "semibold"
      })
    )
  })
  items.push(
    text("The focus timer is ready to try.", x, y + 206, {
      size: 15,
      ink: theme.label,
      weight: "semibold"
    })
  )
  items.push(
    text("All 12 tests pass. The preview runs at localhost:3000.", x, y + 230, {
      size: 13,
      ink: theme.body
    })
  )
  return items
}

const composer = (theme: Theme, x: number, y: number, w: number): Item[] => {
  const base = y + 82
  const middle = base - middleAbove(13)
  return [
    box(x, y, w, 104, { fill: theme.card, line: theme.border, r: 20 }),
    text("Do something", x + 20, y + 32, { size: 14, ink: theme.placeholder }),
    ...icon("plus", x + 26, middle, { size: 14, ink: theme.secondary, weight: "medium" }),
    ...icon("paperclip", x + 54, middle, { size: 14, ink: theme.secondary, weight: "medium" }),
    ...pill(theme, "reasoning", "High", x + 78, base, 84),
    ...pill(theme, "cloud", "Sandbox", x + 168, base, 108),
    ...icon("microphone", x + w - 92, middle, { size: 14, ink: theme.secondary, weight: "medium" }),
    box(x + w - 73, middle - 13, 26, 26, { fill: theme.pill, r: 13 }),
    ...icon("stop", x + w - 60, middle, { size: 11, ink: theme.body, variant: "filled" }),
    ...icon("send", x + w - 27, middle, {
      size: 26,
      ink: theme.accent,
      variant: "filled",
      weight: "medium"
    })
  ]
}

const pill = (
  theme: Theme,
  name: string,
  title: string,
  x: number,
  base: number,
  w: number
): Item[] => {
  const middle = base - middleAbove(13)
  return [
    box(x, middle - 13, w, 26, { fill: theme.pill, r: 13 }),
    ...labeled(name, title, x + 16, base, {
      size: 13,
      ink: theme.body,
      icon: { ink: theme.secondary }
    }),
    ...icon("chevron", x + w - 14, middle, {
      size: 8.5,
      ink: theme.secondary,
      weight: "semibold",
      move: down
    })
  ]
}
