import { worktreesRoot } from "@codevisor/db"
import { diskHolding, storagePlace } from "@codevisor/worktrees"

import { HttpFailure } from "../server-http.js"

export const isStorageConnected = (): boolean => storagePlace(worktreesRoot()).connected

export const requireStorage = (): void => {
  const place = storagePlace(worktreesRoot())
  if (place.connected) return

  const { name } = diskHolding(place, [])
  throw new HttpFailure(409, `Connect “${name}” first. Your workspaces are stored on it.`)
}
