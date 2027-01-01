import { execFileSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { parseArgs } from "node:util"

import { bloodArtifactsRoot } from "../../../devtools/src/blood-artifact.ts"
import { findClang, pinnedBytes } from "../../../devtools/src/blood-linux.ts"
import { OLDEST_CLANG, smallWgpu } from "./wgpu.mjs"

const NFPM = {
  version: "2.49.2",
  x64: { name: "x86_64", sha256: "494554fc9105c0bcea5c5e8e6cb9b4ac155ff5b22f27501c9e9e8d8803ca1c15" },
  arm64: { name: "arm64", sha256: "c8fbda66464c76d0dff238ac6edbca5d818c14b333a10611f7dd9a492b7cefde" }
}
const APP_ID = "dev.codevisor.Codevisor"
const ICON_SIZES = [32, 64, 128, 256]
const DEBIAN_PACKAGES = [
  "libc6 (>= 2.30)",
  "libasound2t64 | libasound2",
  "gstreamer1.0-plugins-base",
  "gstreamer1.0-libav",
  "libdbus-1-3",
  "libfontconfig1",
  "libwayland-client0 (>= 1.20)",
  "libwayland-cursor0",
  "libx11-6",
  "libxcb1",
  "libxkbcommon0 (>= 1.0)",
  "libxkbcommon-x11-0 (>= 1.0)",
  "libgdk-pixbuf-2.0-0",
  "libunwind8",
  "libvulkan1"
]
const LIBRARIES_FOR_RPM = [
  "libc.so.6(GLIBC_2.30)",
  "libasound.so.2()",
  "libgstapp-1.0.so.0()",
  "libgstvideo-1.0.so.0()",
  "libdbus-1.so.3()",
  "libfontconfig.so.1()",
  "libwayland-client.so.0()",
  "libwayland-cursor.so.0()",
  "libX11.so.6()",
  "libxcb.so.1()",
  "libxkbcommon.so.0()",
  "libxkbcommon-x11.so.0()",
  "libgdk_pixbuf-2.0.so.0()",
  "libunwind.so.8()",
  "libvulkan.so.1()"
].map((name) => `${name}(64bit)`)
const EMOJI_FOR_RPM = ["google-noto-color-emoji-fonts", "google-noto-emoji-color-fonts", "google-noto-coloremoji-fonts"]
const ARCH_PACKAGES = ["glibc", "alsa-lib", "gst-plugins-base", "gst-libav", "dbus", "fontconfig", "wayland", "libx11", "libxcb", "libxkbcommon", "libxkbcommon-x11", "gdk-pixbuf2", "noto-fonts-emoji", "libunwind", "vulkan-icd-loader"]

const root = join(import.meta.dirname, "../../../..")
const { values } = parseArgs({ options: { version: { type: "string", default: "0.0.1-dev" }, build: { type: "string", default: "1" } } })
if (!/^[1-9]\d{0,17}$/.test(values.build)) throw new Error("Expected a whole number for --build")
const output = join(root, "build/packages")
const staged = join(output, "root")

if ((await smallWgpu(await findClang(OLDEST_CLANG))) === undefined) throw new Error("A package needs Rust and libclang, for a wgpu that takes little memory")
rmSync(output, { recursive: true, force: true })
stage()
const config = join(output, "nfpm.json")
writeFileSync(config, JSON.stringify(configuration(), undefined, 2))
const nfpm = await packager()
for (const kind of ["deb", "rpm", "archlinux"]) {
  execFileSync(nfpm, ["package", "--config", config, "--packager", kind, "--target", output], { cwd: root, stdio: "inherit" })
}
rmSync(staged, { recursive: true })
cpSync(join(dirname(process.env.BLOOD_CC), "fonts"), join(output, "fonts"), { recursive: true })

function stage() {
  const own = join(root, "apps/client/linux")
  put(join(root, "build/client"), "usr/lib/codevisor/codevisor-app", 0o755)
  execFileSync("strip", ["--strip-debug", join(staged, "usr/lib/codevisor/codevisor-app")])
  put(join(root, "build/libscreen_channel.so"), "usr/lib/codevisor/libscreen_channel.so", 0o755)
  writeFileSync(join(staged, "usr/lib/codevisor/build"), `${values.build}\n`)
  writeFileSync(join(staged, "usr/lib/codevisor/report-build.json"), JSON.stringify({ version: values.version.split(/[+-]/)[0], number: values.build, system: "Linux" }))
  put(join(own, `${APP_ID}.desktop`), `usr/share/applications/${APP_ID}.desktop`)
  put(join(own, `${APP_ID}.metainfo.xml`), `usr/share/metainfo/${APP_ID}.metainfo.xml`)
  for (const size of ICON_SIZES) {
    const icon = `usr/share/icons/hicolor/${size}x${size}/apps/${APP_ID}.png`
    put(join(root, `apps/cloud/assets/icons/codevisor-${size}.png`), icon)
  }
  put(join(root, "LICENSE"), "usr/share/licenses/codevisor/LICENSE")
  put(join(root, "packages/blood/THIRD_PARTY_NOTICES.md"), "usr/share/licenses/codevisor/THIRD_PARTY_NOTICES.md")
}

function put(from, to, mode = 0o644) {
  const file = join(staged, to)
  mkdirSync(dirname(file), { recursive: true })
  cpSync(from, file)
  chmodSync(file, mode)
}

function configuration() {
  return {
    name: "codevisor",
    arch: { x64: "amd64", arm64: "arm64" }[process.arch],
    platform: "linux",
    version: values.version,
    maintainer: "851 Labs <hello@codevisor.dev>",
    vendor: "851 Labs",
    homepage: "https://www.codevisor.dev",
    license: "AGPL-3.0-only",
    section: "devel",
    description: "Work with coding agents on all your machines\nChats, terminals, files and changes of every machine are in one window.",
    contents: [
      { src: staged, dst: "/", type: "tree" },
      { src: "/usr/lib/codevisor/codevisor-app", dst: "/usr/bin/codevisor-app", type: "symlink" }
    ],
    overrides: {
      deb: { depends: DEBIAN_PACKAGES, recommends: ["mesa-vulkan-drivers", "xdg-desktop-portal", "fonts-noto-color-emoji"] },
      rpm: { depends: LIBRARIES_FOR_RPM, recommends: ["mesa-vulkan-drivers", "xdg-desktop-portal", ...EMOJI_FOR_RPM, "gstreamer1-plugin-libav", "gstreamer-plugins-libav"] },
      archlinux: { depends: ARCH_PACKAGES }
    },
    rpm: { summary: "Work with coding agents on all your machines", group: "Development/Tools" }
  }
}

async function packager() {
  const { name, sha256 } = NFPM[process.arch]
  const folder = join(bloodArtifactsRoot(), "nfpm", `${NFPM.version}-${process.arch}`)
  if (existsSync(folder)) return join(folder, "nfpm")

  mkdirSync(dirname(folder), { recursive: true })
  const staging = mkdtempSync(`${folder}-`)
  const archive = join(staging, "nfpm.tar.gz")
  const base = `https://github.com/goreleaser/nfpm/releases/download/v${NFPM.version}`
  writeFileSync(archive, await pinnedBytes([`${base}/nfpm_${NFPM.version}_Linux_${name}.tar.gz`], sha256))
  execFileSync("tar", ["-xzf", archive, "-C", staging, "nfpm"])
  rmSync(archive)
  if (existsSync(folder)) rmSync(staging, { recursive: true })
  else renameSync(staging, folder)
  return join(folder, "nfpm")
}
