import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"

import { connectChildHelper, type HelperClient } from "./desktop-helper.js"

export const windowsDesktopHelper = fileURLToPath(
  new URL("../dist/codevisor-desktop.exe", import.meta.url)
)

type DesktopStatus =
  | {
      readonly available: true
      readonly width: number
      readonly height: number
      readonly audio: boolean
    }
  | { readonly available: false; readonly detail: string }

let cached: { readonly at: number; readonly status: DesktopStatus } | undefined

export const windowsDesktopStatus = (): DesktopStatus => {
  if (process.env.CODEVISOR_WINDOWS_DESKTOP !== "1") {
    return {
      available: false,
      detail:
        "Start the server with CODEVISOR_WINDOWS_DESKTOP=1 in the signed-in Windows session to allow desktop access."
    }
  }
  const at = performance.now()
  if (cached !== undefined && at - cached.at < 5000) return cached.status
  const probe = spawnSync(windowsDesktopHelper, ["status"], {
    encoding: "utf8",
    windowsHide: true,
    timeout: 3000
  })
  const size =
    probe.status === 0 ? /^([1-9]\d*)x([1-9]\d*)(\+audio)?$/.exec(probe.stdout.trim()) : null
  const status: DesktopStatus =
    size !== null
      ? {
          available: true,
          width: Number(size[1]),
          height: Number(size[2]),
          audio: size[3] !== undefined
        }
      : {
          available: false,
          detail:
            probe.stderr?.trim() ||
            "The Windows desktop helper is unavailable. Run the Windows server build."
        }
  cached = { at, status }
  return status
}

export const connectWindowsClipboard = (
  changed: () => void
): Pick<HelperClient, "request" | "close"> => {
  const status = windowsDesktopStatus()
  if (!status.available) throw new Error(status.detail)
  return connectChildHelper(windowsDesktopHelper, ["clipboard"], process.env, changed)
}
