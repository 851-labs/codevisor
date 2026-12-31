import {
  fileVNCDesktops as makeRealDesktops,
  type VNCDesktopsOptions
} from "@codevisor/server/src/routes/vnc-desktops.js"
import type { VNCDesktops } from "@codevisor/server/src/server-context-types.js"

export * from "@codevisor/server/src/routes/vnc-desktops.js"

const folders = new WeakMap<VNCDesktops, string>()

export const fileVNCDesktops = (dataDir: string, options: VNCDesktopsOptions = {}): VNCDesktops => {
  const desktops = makeRealDesktops(dataDir, options)
  folders.set(desktops, dataDir)
  return desktops
}

export const desktopSettings = (desktops: VNCDesktops | undefined) => {
  const folder = desktops && folders.get(desktops)
  return folder === undefined ? {} : { desktopFolder: folder }
}
