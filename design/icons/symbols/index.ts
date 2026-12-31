import type { Icon } from "../source/icon.ts"
import { actions } from "./actions.ts"
import { agents } from "./agents.ts"
import { arrows } from "./arrows.ts"
import { messages } from "./chats.ts"
import { connections } from "./connections.ts"
import { content } from "./content.ts"
import { devices } from "./devices.ts"
import { files } from "./files.ts"
import { git } from "./git.ts"
import { keys } from "./keys.ts"
import { lists } from "./lists.ts"
import { machines } from "./machines.ts"
import { media } from "./media.ts"
import { navigation } from "./navigation.ts"
import { people } from "./people.ts"
import { pointers } from "./pointers.ts"
import { status } from "./status.ts"
import { things } from "./things.ts"
import { windows } from "./windows.ts"

export const icons: ReadonlyArray<Icon> = [
  ...windows,
  ...navigation,
  ...arrows,
  ...lists,
  ...messages,
  ...status,
  ...people,
  ...connections,
  ...files,
  ...content,
  ...git,
  ...actions,
  ...machines,
  ...devices,
  ...media,
  ...keys,
  ...pointers,
  ...agents,
  ...things
]
