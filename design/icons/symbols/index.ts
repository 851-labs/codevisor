import type { Icon } from "../source/icon.ts"
import { actions } from "./actions.ts"
import { agents } from "./agents.ts"
import { arrows } from "./arrows.ts"
import { messages } from "./chats.ts"
import { files } from "./files.ts"
import { git } from "./git.ts"
import { lists } from "./lists.ts"
import { machines } from "./machines.ts"
import { navigation } from "./navigation.ts"
import { status } from "./status.ts"
import { windows } from "./windows.ts"

export const icons: ReadonlyArray<Icon> = [
  ...windows,
  ...navigation,
  ...arrows,
  ...lists,
  ...messages,
  ...status,
  ...files,
  ...git,
  ...actions,
  ...machines,
  ...agents
]
