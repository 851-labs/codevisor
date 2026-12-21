import { DEFAULT_INSTALL_URL, linuxRuntimeInstalled, shellQuote } from "./bootstrap.js"
import { serverArchiveBase } from "./sandbox-release.js"

export const linuxImageInstall = (version: string): string => {
  if (!/^\d+\.\d+\.\d+(?:-alpha\.\d+)?$/.test(version))
    throw new Error("Invalid server image version")
  const installer = [
    "installer=$(mktemp)",
    `curl -fsSL ${shellQuote(DEFAULT_INSTALL_URL)} -o "$installer"`,
    'env -i HOME="$HOME" PATH="$PATH" ' +
      `CODEVISOR_SERVER_ARCHIVE_BASE=${shellQuote(serverArchiveBase(version))} CODEVISOR_VERSION=${shellQuote(version)} sh "$installer" --sandbox-image`,
    'rm -f "$installer"'
  ].join(" && ")
  return `(${linuxRuntimeInstalled(version)}) || (${installer}) || echo 'Codevisor will install at startup'`
}
