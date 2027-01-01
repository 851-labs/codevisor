import { readFileSync } from "node:fs"
import { join } from "node:path"

const APP = join(import.meta.dirname, "../../../apps/macos/Info.plist")

export function updateKey(env) {
  return env.CODEVISOR_SPARKLE_PUBLIC_KEY ?? keyOfTheApp()
}

function keyOfTheApp() {
  const found = /<key>SUPublicEDKey<\/key>\s*<string>([^<]+)<\/string>/.exec(
    readFileSync(APP, "utf8")
  )
  if (found === null) throw new Error(`${APP} has no key for updates`)
  return found[1]
}
