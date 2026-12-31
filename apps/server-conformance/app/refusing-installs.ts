import { chmodSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const refusal = `#!/bin/sh
if [ "$1" = "-lc" ]; then
  echo "Installers don't run in this kit"
  exit 1
fi
exec /bin/sh "$@"
`

export const withoutInstallers = (folder: string): NodeJS.ProcessEnv => {
  if (process.env["BLOOD_KIT"] !== "server") return process.env
  const shell = join(folder, "shell")
  writeFileSync(shell, refusal)
  chmodSync(shell, 0o755)
  return { ...process.env, SHELL: shell }
}
