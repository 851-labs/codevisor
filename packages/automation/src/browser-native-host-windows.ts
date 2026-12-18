import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const browsers = ["Google\\Chrome", "Chromium", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser"]

export const windowsNativeLauncher = (directory: string, hostName: string): string => {
  const executable = fileURLToPath(new URL("../dist/codevisor-browser-host.exe", import.meta.url))
  const contents = readFileSync(executable)
  const version = createHash("sha256").update(contents).digest("hex").slice(0, 16)
  const launcher = join(directory, hostName + "-" + version + ".exe")
  if (!existsSync(launcher) || !readFileSync(launcher).equals(contents)) {
    writeFileSync(launcher, contents)
  }
  return launcher
}

export const registerWindowsNativeHost = (host: string, manifest: string): void => {
  const registry = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "reg.exe")
  for (const browser of browsers) {
    const key = ["HKCU", "Software", browser, "NativeMessagingHosts", host].join("\\")
    execFileSync(registry, ["add", key, "/ve", "/t", "REG_SZ", "/d", manifest, "/f"], {
      windowsHide: true,
      stdio: "pipe",
      timeout: 5000
    })
  }
}
