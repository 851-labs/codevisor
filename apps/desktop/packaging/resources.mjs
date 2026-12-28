import { lstatSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { alpha } from "../dev-bundle.mjs"
import { macInfoPlist } from "../dev-config.mjs"
import { syntaxNotices } from "../syntax/grammars.mjs"
import { macIcon, pngIcon, windowsIcon } from "./icons.mjs"

const repo = fileURLToPath(new URL("../../../", import.meta.url))
const macIconName = "AppIcon.icns"
const windowsIconName = "codevisor-desktop.ico"
const linuxId = "dev.codevisor.desktop.alpha"
const iconSizes = [32, 64, 128, 256]

export function desktopResources(os, bundle = alpha) {
  switch (os) {
    case "darwin":
    case "macos":
      return macResources(bundle)
    case "linux":
      return linuxResources()
    case "win32":
    case "windows":
      return windowsResources()
    default:
      throw new Error("Unsupported desktop platform: " + os)
  }
}

function macResources({ name, identifier, scheme }) {
  const plist = macInfoPlist(name, identifier, scheme)
  const icon = macIcon(projectFile("apps/www/public/codevisor-icon.png"))
  const entitlement = projectFile("apps/desktop/packaging/audio-input.plist")
  return [
    ["Contents/Info.plist", withMacIcon(plist)],
    ["Contents/Resources/" + macIconName, icon],
    ["Contents/Resources/audio-input.plist", entitlement],
    ...notices("Contents/Resources/")
  ]
}

function withMacIcon(plist) {
  const root = /<plist\b[^>]*>\s*<dict>/
  if (!root.test(plist) || plist.includes("<key>CFBundleIconFile</key>")) {
    throw new Error("Unexpected desktop Info.plist icon configuration")
  }
  return plist.replace(root, "$&\n<key>CFBundleIconFile</key><string>" + macIconName + "</string>")
}

function windowsResources() {
  const metadata = [
    "\ufeff[.ShellClassInfo]",
    "IconResource=.\\" + windowsIconName + ",0",
    "InfoTip=" + alpha.name,
    ""
  ].join("\r\n")
  return [
    [windowsIconName, windowsIcon(iconSizes.map(appIcon))],
    ["desktop.ini", Buffer.from(metadata, "utf16le")],
    ...notices()
  ]
}

function linuxResources() {
  const icons = iconSizes
    .map(appIcon)
    .map(({ size, bytes }) => [`share/icons/hicolor/${size}x${size}/apps/${linuxId}.png`, bytes])
  return [["share/applications/" + linuxId + ".desktop", linuxLauncher()], ...icons, ...notices()]
}

function linuxLauncher() {
  const command = [
    "case $1 in /*/share/applications/*.desktop)",
    'dir=$(command -p dirname -- "$1") && exec "$dir/../../codevisor-desktop" ;;',
    "*) exit 1 ;; esac"
  ].join(" ")
  const quoted = command.replaceAll(/["$]/g, "\\\\$&")
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=" + alpha.name,
    'Exec=/bin/sh -c "' + quoted + '" sh %k',
    "Icon=" + linuxId,
    "StartupWMClass=" + linuxId,
    "Categories=Development;",
    "Terminal=false",
    ""
  ].join("\n")
}

function appIcon(size) {
  const path = `apps/cloud/assets/icons/codevisor-${size}.png`
  return pngIcon(projectFile(path), size)
}

function notices(prefix = "") {
  const fonts = "apps/ios/Codevisor/Resources/"
  const artwork = "apps/macos/Codevisor/Resources/"
  const icons = "packages/swift/CodevisorUI/Sources/CodevisorUI/Resources/"
  const sources = [
    ["LICENSE", ""],
    ["PdfFonts-LICENSE.txt", "apps/desktop/packaging/"],
    ["PdfCMaps-LICENSE.txt", "apps/desktop/packaging/"],
    ["JetBrainsMono-LICENSE.txt", fonts],
    ["NerdFontsSymbols-LICENSE.txt", fonts],
    ["HarnessIcons-NOTICES.txt", artwork],
    ["LobeIcons-LICENSE.txt", artwork],
    ["FileIcons/NOTICE.md", icons],
    ["FileIcons/vscode-icons-MIT.txt", icons]
  ]
  const syntax = syntaxNotices((name) => projectFile("packages/swift/CodeHighlighter/" + name))
  return [
    ...sources.map(([name, directory]) => [prefix + name, projectFile(directory + name)]),
    [prefix + "ThirdPartyNotices.txt", syntax]
  ]
}

function projectFile(relative) {
  const parts = relative.split("/")
  const name = parts.pop()
  let path = repo
  for (const directory of parts) {
    path = join(path, directory)
    if (!lstatSync(path).isDirectory()) throw new Error("Expected a directory: " + directory)
  }
  const source = join(path, name)
  const stat = lstatSync(source)
  if (!stat.isFile() || !stat.size) throw new Error("Missing regular app resource: " + relative)
  return readFileSync(source)
}
