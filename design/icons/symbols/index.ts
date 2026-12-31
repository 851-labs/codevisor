import type { Icon } from "../source/icon.ts"
import {
  archive,
  bell,
  checkmark,
  ellipsis,
  microphone,
  pin,
  plus,
  send,
  stop,
  trash
} from "./actions.ts"
import { bot, reasoning, subagents } from "./agents.ts"
import { fileCode, fileText, folder, folderOpen, paperclip } from "./files.ts"
import { branch, changes, pullRequest } from "./git.ts"
import { cloud, laptop, plugin, server, terminal } from "./machines.ts"
import { chevron, compose, globe, search, settings, sidebar } from "./navigation.ts"

export const icons: ReadonlyArray<Icon> = [
  sidebar,
  compose,
  search,
  settings,
  terminal,
  folder,
  folderOpen,
  fileText,
  fileCode,
  branch,
  pullRequest,
  changes,
  globe,
  plus,
  paperclip,
  send,
  stop,
  chevron,
  checkmark,
  ellipsis,
  trash,
  archive,
  pin,
  bell,
  laptop,
  cloud,
  server,
  bot,
  microphone,
  plugin,
  reasoning,
  subagents
]
