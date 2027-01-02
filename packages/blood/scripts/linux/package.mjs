import { execFileSync } from "node:child_process"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { dirname, join, resolve } from "node:path"
import { parseArgs } from "node:util"

import { bloodArtifactsRoot } from "../../../devtools/src/blood-artifact.ts"
import { findClang, pinnedBytes } from "../../../devtools/src/blood-linux.ts"
import { archPackages, checkLibraries, debianPackages, rpmCapabilities } from "./libraries.mjs"
import { OLDEST_CLANG, smallWgpu } from "./wgpu.mjs"

const NFPM = {
  version: "2.49.2",
  x64: { name: "x86_64", sha256: "494554fc9105c0bcea5c5e8e6cb9b4ac155ff5b22f27501c9e9e8d8803ca1c15" },
  arm64: { name: "arm64", sha256: "c8fbda66464c76d0dff238ac6edbca5d818c14b333a10611f7dd9a492b7cefde" }
}
const APP_ID = "dev.codevisor.Codevisor"
const HOME = "usr/lib/codevisor"
const SANDBOX = `${HOME}/browser/chrome-sandbox`
const SERVICE = "usr/lib/systemd/user/codevisor-server.service"
const ICON_SIZES = [32, 64, 128, 256]
const TOOLS_FOR_RPM = ["/usr/bin/curl", "/usr/bin/git", "/usr/bin/tar", "/usr/bin/gzip", "/usr/bin/update-desktop-database"]
const VIDEO_FOR_RPM = ["gstreamer1(element-playbin)()(64bit)", "gstreamer1(element-qtdemux)()(64bit)"]
const EMOJI_FOR_RPM = ["google-noto-color-emoji-fonts", "google-noto-emoji-color-fonts", "google-noto-coloremoji-fonts"]

const root = join(import.meta.dirname, "../../../..")
const { values } = parseArgs({
  options: {
    version: { type: "string", default: "0.0.1-dev" },
    build: { type: "string", default: "1" },
    server: { type: "string" }
  }
})
if (!/^[1-9]\d{0,8}$/.test(values.build)) throw new Error("Expected a whole number for --build")
const output = join(root, "build/packages")
const staged = join(output, "root")
const app = join(staged, HOME, "package")

if ((await smallWgpu(await findClang(OLDEST_CLANG))) === undefined) throw new Error("A package needs Rust and libclang, for a wgpu that takes little memory")
rmSync(output, { recursive: true, force: true })
mkdirSync(join(staged, HOME), { recursive: true })
const { version, buildNumber, reportingChannel } = stageServer()
stage()
checkLibraries(join(staged, HOME))
const scripts = writeScripts()
const config = join(output, "nfpm.json")
writeFileSync(config, JSON.stringify(configuration(), undefined, 2))
const nfpm = await packager()
for (const kind of ["deb", "rpm", "archlinux"]) {
  execFileSync(nfpm, ["package", "--config", config, "--packager", kind, "--target", output], { cwd: root, stdio: "inherit" })
}
archiveForUpdates()
rmSync(staged, { recursive: true })
for (const script of Object.values(scripts)) rmSync(script)
cpSync(join(dirname(process.env.BLOOD_CC), "fonts"), join(output, "fonts"), { recursive: true })

function stage() {
  const own = join(root, "apps/client/linux")
  for (const [name, program] of Object.entries({ client: "codevisor-app", "libscreen_channel.so": "libscreen_channel.so", "libpdfium.so": "libpdfium.so" })) {
    put(join(root, "build", name), `${HOME}/package/bin/${program}`, 0o755)
    execFileSync("strip", ["--strip-debug", join(app, "bin", program)])
  }
  const browser = join(app, "bin/browser")
  cpSync(join(root, "build/browser"), browser, { recursive: true })
  rmSync(join(browser, "chrome-sandbox"))
  const starter = join(root, "apps/client/installed/linux/starter.c")
  execFileSync(process.env.BLOOD_CC, ["-std=c23", "-O2", "-Wall", "-Wextra", "-Werror", starter, "-s", "-o", join(staged, HOME, "codevisor-app")], { stdio: "inherit" })
  put(join(own, "codevisor-server.service"), SERVICE)
  writeFileSync(join(app, "bin/report-build.json"), JSON.stringify({ version: version.split(/[+-]/)[0], number: String(buildNumber), system: "Linux", reportingChannel }))
  put(join(own, `${APP_ID}.desktop`), `usr/share/applications/${APP_ID}.desktop`)
  put(join(own, `${APP_ID}.metainfo.xml`), `usr/share/metainfo/${APP_ID}.metainfo.xml`)
  for (const size of ICON_SIZES) {
    const icon = `usr/share/icons/hicolor/${size}x${size}/apps/${APP_ID}.png`
    put(join(root, `apps/cloud/assets/icons/codevisor-${size}.png`), icon)
  }
  put(join(own, `${APP_ID}-symbolic.svg`), `usr/share/icons/hicolor/symbolic/apps/${APP_ID}-symbolic.svg`)
  cpSync(join(root, "build/pdfium-licenses"), join(staged, "usr/share/licenses/codevisor/pdfium"), { recursive: true })
  put(join(root, "LICENSE"), "usr/share/licenses/codevisor/LICENSE")
  put(join(root, "packages/blood/THIRD_PARTY_NOTICES.md"), "usr/share/licenses/codevisor/THIRD_PARTY_NOTICES.md")
}

function stageServer() {
  const runtime = values.server === undefined ? join(output, "server") : resolve(values.server)
  if (values.server === undefined) {
    execFileSync("bash", [join(root, "scripts/release/build-server-runtime.sh"), values.version, runtime], {
      cwd: root,
      stdio: "inherit",
      env: { ...process.env, BLOOD_CC: undefined, CODEVISOR_BUILD_NUMBER: values.build, CODEVISOR_SERVER_LANGUAGE: "blood", CODEVISOR_UPDATE_GUARD: "1" }
    })
  }
  const built = JSON.parse(readFileSync(join(runtime, "BUILD.json"), "utf8"))
  if (!Number.isSafeInteger(built.buildNumber)) throw new Error(`${runtime} doesn't say which build it is`)
  execFileSync("cp", ["-a", runtime, app])
  if (values.server === undefined) rmSync(runtime, { recursive: true })
  return built
}

function archiveForUpdates() {
  symlinkSync(`/${SANDBOX}`, join(app, "bin/browser/chrome-sandbox"))
  const archive = join(output, `Codevisor-Linux-${process.arch}.tar.gz`)
  const nobody = ["--owner=0", "--group=0", "--numeric-owner"]
  execFileSync("tar", ["-czf", archive, ...nobody, "--transform=s,^package,app,S", "-C", dirname(app), "package"], { stdio: "inherit" })
}

function writeScripts() {
  const files = { postinstall: "installed.sh", preremove: "removed.sh" }
  for (const [moment, name] of Object.entries(files)) {
    files[moment] = join(output, name)
    writeFileSync(files[moment], `#!/bin/sh\n${beside("people.sh")}${beside(name)}`, { mode: 0o755 })
  }
  return files
}

function beside(name) {
  return readFileSync(join(import.meta.dirname, name), "utf8")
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
    version,
    maintainer: "851 Labs <hello@codevisor.dev>",
    vendor: "851 Labs",
    homepage: "https://www.codevisor.dev",
    license: "AGPL-3.0-only",
    section: "devel",
    description: "Work with coding agents on all your machines\nChats, terminals, files and changes of every machine are in one window.",
    contents: [
      { src: staged, dst: "/", type: "tree" },
      { dst: `/${dirname(SANDBOX)}`, type: "dir" },
      { src: join(root, "build/browser/chrome-sandbox"), dst: `/${SANDBOX}`, file_info: { mode: 0o4755 } },
      { src: `/${SANDBOX}`, dst: `/${HOME}/package/bin/browser/chrome-sandbox`, type: "symlink" },
      { src: "package", dst: `/${HOME}/app`, type: "symlink" },
      ...["codevisor-app", "codevisor"].map((name) => ({ src: `/${HOME}/codevisor-app`, dst: `/usr/bin/${name}`, type: "symlink" }))
    ],
    overrides: {
      deb: { scripts, depends: [...debianPackages, "gstreamer1.0-plugins-good", "gstreamer1.0-libav", "desktop-file-utils", "curl", "git"], recommends: ["mesa-vulkan-drivers", "xdg-desktop-portal", "fonts-noto-color-emoji"] },
      rpm: { scripts, depends: [...rpmCapabilities, ...TOOLS_FOR_RPM, ...VIDEO_FOR_RPM], recommends: ["mesa-vulkan-drivers", "xdg-desktop-portal", ...EMOJI_FOR_RPM, "gstreamer1-plugin-libav", "gstreamer-plugins-libav"] },
      archlinux: { scripts, depends: [...archPackages, "gst-plugins-good", "gst-libav", "desktop-file-utils", "noto-fonts-emoji", "curl", "git"] }
    },
    deb: { compression: "zstd" },
    rpm: { summary: "Work with coding agents on all your machines", group: "Development/Tools", compression: "zstd" },
    archlinux: { scripts: { postupgrade: scripts.postinstall } }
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
