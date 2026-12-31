import { readerSession } from "../reader-session.mjs"
import { managedClient } from "../worktree.mjs"
import { installedPalette } from "./palette.mjs"

const launchLimit = 1048576 + 10 * 478000

export function localPacket(options) {
  const packet = JSON.stringify(options)
  if (Buffer.byteLength(packet) + 1 >= launchLimit) throw new Error("Local navigation is too large")
  return packet
}

export async function localSession(home, mode, art, cloud, connect) {
  const client = await managedClient(home, mode, cloud, connect)
  try {
    const { harnesses, artwork } = art
    const { workspaces } = client.snapshot
    const palette = installedPalette(art, workspaces)
    const { options, open, callbacks } = readerSession(client, {
      profiles: client.profiles,
      palette,
      icons: { harnesses, artwork },
      interactive: true
    })
    const input = localPacket(options)
    await client.verify()
    return { input, open, callbacks }
  } catch (error) {
    await client.close()
    throw error
  }
}
