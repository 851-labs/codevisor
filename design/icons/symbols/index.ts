import type { Draw, Drawings, Icon } from "../source/icon.ts"
import { penOf } from "../source/pen.ts"
import { actions } from "./actions.ts"
import { agents, claudeCode } from "./agents.ts"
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
import { WEIGHTS } from "./weights.ts"
import { windows } from "./windows.ts"

const drawings: ReadonlyArray<Icon> = [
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
  ...things,
  claudeCode
]

const withStroke =
  (draw: Draw, share: number): Draw =>
  (pen) =>
    draw(penOf(pen.stroke * share))

const inWeight = <T extends Drawings>(one: T, share: number): T => ({
  ...one,
  outlined: withStroke(one.outlined, share),
  ...(one.filled && { filled: withStroke(one.filled, share) })
})

const balanced = (icon: Icon): Icon => {
  const share = WEIGHTS[icon.name]
  if (share === undefined) return icon
  return {
    ...inWeight(icon, share),
    ...(icon.large && { large: inWeight(icon.large, share) }),
    ...(icon.turnsFrom && { turnsFrom: inWeight(icon.turnsFrom, share) })
  }
}

export const icons: ReadonlyArray<Icon> = drawings.map(balanced)
