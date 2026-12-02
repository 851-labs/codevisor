import { readFile, writeFile } from "node:fs/promises"
import { dirname, join } from "node:path"

import {
  makePeerKeyPinStore,
  parsePeerKeyPins,
  serializePeerKeyPins,
  type PeerKeyPinStore
} from "@codevisor/cloud-client"

export const peerPinsPath = (credentialsPath: string): string =>
  join(dirname(credentialsPath), "cloud-peers.json")

export const loadPeerKeyPins = async (options: {
  readonly credentialsPath: string
  readonly log: (line: string) => void
}): Promise<PeerKeyPinStore> => {
  const path = peerPinsPath(options.credentialsPath)
  const initial = parsePeerKeyPins(await readFile(path, "utf8").catch(() => ""))
  return makePeerKeyPinStore({
    initial,
    persist: (peers) => {
      writeFile(path, serializePeerKeyPins(peers), { mode: 0o600 }).catch((cause: unknown) => {
        options.log(
          `Cloud: failed to persist app key pins: ${cause instanceof Error ? cause.message : String(cause)}`
        )
      })
    }
  })
}
