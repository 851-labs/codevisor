import type { Variant } from "../source/render.ts"

export const FROM_SF_SYMBOLS: Readonly<Record<string, string>> = {
  archivebox: "archive",
  "arrow.triangle.branch": "branch",
  "arrow.triangle.pull": "pull-request",
  "arrow.up": "send",
  bell: "notifications",
  brain: "reasoning",
  "brain.fill": "reasoning.fill",
  checkmark: "done",
  "chevron.backward": "back",
  "chevron.down": "unfold",
  "chevron.forward": "forward",
  "chevron.left": "back",
  "chevron.left.forwardslash.chevron.right": "file-code",
  "chevron.right": "forward",
  "chevron.up": "fold",
  cloud: "cloud",
  "cloud.fill": "cloud.fill",
  "doc.text": "file-text",
  ellipsis: "more",
  folder: "folder",
  "folder.fill": "folder.fill",
  gearshape: "settings",
  "gearshape.fill": "settings.fill",
  globe: "web",
  laptopcomputer: "laptop",
  magnifyingglass: "search",
  "mic.fill": "microphone.fill",
  paperclip: "attach",
  pin: "pin",
  plus: "add",
  plusminus: "changes",
  "puzzlepiece.extension": "plugin",
  "puzzlepiece.fill": "plugin.fill",
  "server.rack": "server",
  "sidebar.leading": "sidebar",
  "square.and.pencil": "new-chat",
  "stop.fill": "stop.fill",
  terminal: "terminal",
  trash: "delete",
  "wand.and.sparkles": "subagents"
}

export const appleSymbolFor = (name: string, variant: Variant): string | undefined => {
  const ours = variant === "filled" ? `${name}.fill` : name
  return Object.keys(FROM_SF_SYMBOLS).find((symbol) => FROM_SF_SYMBOLS[symbol] === ours)
}
