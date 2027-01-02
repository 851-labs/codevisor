import { execFileSync } from "node:child_process"
import { closeSync, openSync, readFileSync, readSync, readdirSync } from "node:fs"
import { basename, join, relative } from "node:path"

const OLDEST_GLIBC = [2, 30]
const GLIBC = /^(?:libc|libm|libdl|libpthread|librt|libnss_[a-z]+|ld-linux-[a-z0-9-]+)\.so/
const ON_EVERY_SYSTEM = {
  "libasound.so.2": { debian: "libasound2t64 | libasound2", arch: "alsa-lib" },
  "libatk-1.0.so.0": { debian: "libatk1.0-0t64 | libatk1.0-0", arch: "at-spi2-core" },
  "libatk-bridge-2.0.so.0": { debian: "libatk-bridge2.0-0t64 | libatk-bridge2.0-0", arch: "at-spi2-core" },
  "libatspi.so.0": { debian: "libatspi2.0-0t64 | libatspi2.0-0", arch: "at-spi2-core" },
  "libcairo.so.2": { debian: "libcairo2", arch: "cairo" },
  "libcups.so.2": { debian: "libcups2t64 | libcups2", arch: "libcups" },
  "libdbus-1.so.3": { debian: "libdbus-1-3", arch: "dbus" },
  "libexpat.so.1": { debian: "libexpat1", arch: "expat" },
  "libfontconfig.so.1": { debian: "libfontconfig1", arch: "fontconfig" },
  "libgbm.so.1": { debian: "libgbm1", arch: "mesa" },
  "libgcc_s.so.1": { debian: "libgcc-s1", arch: "gcc-libs" },
  "libgdk_pixbuf-2.0.so.0": { debian: "libgdk-pixbuf-2.0-0", arch: "gdk-pixbuf2" },
  "libgio-2.0.so.0": { debian: "libglib2.0-0t64 | libglib2.0-0", arch: "glib2" },
  "libglib-2.0.so.0": { debian: "libglib2.0-0t64 | libglib2.0-0", arch: "glib2" },
  "libgobject-2.0.so.0": { debian: "libglib2.0-0t64 | libglib2.0-0", arch: "glib2" },
  "libgstapp-1.0.so.0": { debian: "gstreamer1.0-plugins-base", arch: "gst-plugins-base" },
  "libnspr4.so": { debian: "libnspr4", arch: "nspr" },
  "libnss3.so": { debian: "libnss3", arch: "nss" },
  "libnssutil3.so": { debian: "libnss3", arch: "nss" },
  "libpango-1.0.so.0": { debian: "libpango-1.0-0", arch: "pango" },
  "libpulse-simple.so.0": { debian: "libpulse0", arch: "libpulse" },
  "libpulse.so.0": { debian: "libpulse0", arch: "libpulse" },
  "libsmime3.so": { debian: "libnss3", arch: "nss" },
  "libsndfile.so.1": { debian: "libsndfile1", arch: "libsndfile" },
  "libsqlite3.so.0": { debian: "libsqlite3-0", arch: "sqlite" },
  "libstdc++.so.6": { debian: "libstdc++6", arch: "gcc-libs" },
  "libudev.so.1": { debian: "libudev1", arch: "systemd-libs" },
  "libvulkan.so.1": { debian: "libvulkan1", arch: "vulkan-icd-loader" },
  "libwayland-client.so.0": { debian: "libwayland-client0 (>= 1.20)", arch: "wayland" },
  "libwayland-cursor.so.0": { debian: "libwayland-cursor0", arch: "wayland" },
  "libX11.so.6": { debian: "libx11-6", arch: "libx11" },
  "libXcomposite.so.1": { debian: "libxcomposite1", arch: "libxcomposite" },
  "libXdamage.so.1": { debian: "libxdamage1", arch: "libxdamage" },
  "libXext.so.6": { debian: "libxext6", arch: "libxext" },
  "libXfixes.so.3": { debian: "libxfixes3", arch: "libxfixes" },
  "libXrandr.so.2": { debian: "libxrandr2", arch: "libxrandr" },
  "libxcb.so.1": { debian: "libxcb1", arch: "libxcb" },
  "libxkbcommon.so.0": { debian: "libxkbcommon0 (>= 1.0)", arch: "libxkbcommon" },
  "libxkbcommon-x11.so.0": { debian: "libxkbcommon-x11-0 (>= 1.0)", arch: "libxkbcommon-x11" }
}
const WORKS_WITHOUT = {
  "codevisor-app": ["libEGL.so", "libEGL.so.1", "libvulkan.so", "libwayland-egl.so", "libwayland-egl.so.1"],
  ffmpeg: ["libXcursor.so.1", "libidn2.so.0"]
}
const OPENS_ONLY_WHAT_IS_THERE = new Set(["libcef.so"])

const known = Object.entries(ON_EVERY_SYSTEM)
export const debianPackages = [`libc6 (>= ${OLDEST_GLIBC.join(".")})`, ...new Set(known.map(([, { debian }]) => debian))]
export const archPackages = ["glibc", ...new Set(known.map(([, { arch }]) => arch))]
export const rpmCapabilities = [
  `libc.so.6(GLIBC_${OLDEST_GLIBC.join(".")})(64bit)`,
  ...known.map(([name]) => `${name}()(64bit)`)
]

export function checkLibraries(folder) {
  const files = filesIn(folder)
  const own = new Set(files.map((file) => basename(file)))
  const problems = []
  for (const file of files.filter(isProgram)) {
    const optional = new Set(WORKS_WITHOUT[basename(file)])
    for (const name of librariesOf(file)) {
      if (!(name in ON_EVERY_SYSTEM) && !GLIBC.test(name) && !own.has(name) && !optional.has(name)) problems.push(`${relative(folder, file)} needs ${name}`)
    }
    const version = newestGlibc(file)
    if (version[0] > OLDEST_GLIBC[0] || version[1] > OLDEST_GLIBC[1]) problems.push(`${relative(folder, file)} needs glibc ${version.join(".")}`)
  }
  if (problems.length === 0) return
  throw new Error(
    `A plain Debian, Fedora or Rocky Linux couldn't run this package:\n  ${problems.join("\n  ")}\n` +
      "Link the library into the program or do without it. Only what all of them have without another source goes into libraries.mjs."
  )
}

function filesIn(folder) {
  const entries = readdirSync(folder, { withFileTypes: true, recursive: true })
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name))
}

function isProgram(file) {
  const start = Buffer.alloc(4)
  const handle = openSync(file)
  readSync(handle, start, 0, 4, 0)
  closeSync(handle)
  return start.equals(Buffer.from("\u007fELF", "latin1"))
}

function librariesOf(file) {
  const linked = Array.from(tool("objdump", "-p", file).matchAll(/^\s+NEEDED\s+(\S+)/gm), (found) => found[1])
  if (OPENS_ONLY_WHAT_IS_THERE.has(basename(file))) return new Set(linked)
  const opened = readFileSync(file, "latin1").matchAll(/lib[A-Za-z0-9_+-]+(?:-\d+\.\d+)?\.so(?:\.\d+)*(?!\.?[a-z])/g)
  return new Set([...linked, ...Array.from(opened, (found) => found[0])])
}

function newestGlibc(file) {
  const versions = Array.from(tool("objdump", "-T", file).matchAll(/GLIBC_(\d+)\.(\d+)/g), (found) => [Number(found[1]), Number(found[2])])
  return versions.reduce((newest, one) => (one[0] > newest[0] || (one[0] === newest[0] && one[1] > newest[1]) ? one : newest), [2, 0])
}

function tool(name, ...words) {
  try {
    return execFileSync(name, words, { encoding: "utf8", maxBuffer: 1 << 28, stdio: ["ignore", "pipe", "ignore"] })
  } catch (error) {
    return error.stdout ?? ""
  }
}
