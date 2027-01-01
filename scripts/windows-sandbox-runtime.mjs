import { execFileSync } from "node:child_process"
import { join } from "node:path"

export function allowSandboxRuntime(runtime) {
  const icacls = join(process.env.SystemRoot, "System32", "icacls.exe")
  const allApplicationPackages = "*S-1-15-2-1"
  execFileSync(icacls, [runtime, "/grant", allApplicationPackages + ":RX"], {
    stdio: "pipe",
    windowsHide: true
  })
}
