import type { Icon } from "../source/icon.ts"
import {
  archive,
  notifications,
  done,
  more,
  microphone,
  pin,
  add,
  send,
  stop,
  deleted
} from "./actions.ts"
import { bot, reasoning, subagents } from "./agents.ts"
import { fileCode, fileText, folder, folderOpen, attach } from "./files.ts"
import { branch, changes, pullRequest } from "./git.ts"
import { cloud, laptop, plugin, server, terminal } from "./machines.ts"
import {
  back,
  fold,
  forward,
  newChat,
  search,
  settings,
  sidebar,
  unfold,
  web
} from "./navigation.ts"

export const icons: ReadonlyArray<Icon> = [
  sidebar,
  newChat,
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
  web,
  add,
  attach,
  send,
  stop,
  forward,
  back,
  unfold,
  fold,
  done,
  more,
  deleted,
  archive,
  pin,
  notifications,
  laptop,
  cloud,
  server,
  bot,
  microphone,
  plugin,
  reasoning,
  subagents
]
