import { lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { isAbsolute, join, resolve, sep } from "node:path"

const product = "Codevisor Blood"
const bundle = product + ".app"
const notices = "ThirdPartyNotices.txt"
const executableMode = 0o755

export function stageBlood({
  root = process.cwd(),
  platform = process.platform,
  arch = process.arch,
  env = process.env
} = {}) {
  const target = `${platform}-${arch}`
  if (target === "darwin-arm64") return stageMac(root, env)
  if (target === "win32-x64") return stageWindows(root, env)
  throw new Error(`Unsupported Blood preview target: ${target}`)
}

function stageMac(root, env) {
  const plist = releasePlist(env)
  const sdk = sdkRoot(env, "blood")
  const source = directory(root, "tmp", "blood", "preview", bundle, "Contents")
  const binary = input(directory(source, "MacOS"), product)
  checkMachO(binary)
  const resources = directory(source, "Resources")
  const files = documents(root, sdk, resources)
  const icon = input(resources, "Preview.icns")
  const original = input(directory(root, "apps", "blood", "brand"), "Preview.icns")
  if (
    icon.toString("ascii", 0, 4) !== "icns" ||
    icon.length < 8 ||
    icon.readUInt32BE(4) !== icon.length ||
    !icon.equals(original)
  )
    throw new Error("Expected the Blood application icon")
  files["Preview.icns"] = icon

  const output = freshOutput(root)
  const contents = createDirectory(createDirectory(output, bundle), "Contents")
  write(contents, "Info.plist", plist)
  write(createDirectory(contents, "MacOS"), product, binary, executableMode)
  writeDocuments(createDirectory(contents, "Resources"), files)
  return output
}

function stageWindows(root, env) {
  const sdk = sdkRoot(env, join("bin", "blood.exe"))
  const source = directory(root, "tmp", "blood", "preview")
  const binary = input(source, "codevisor-blood.exe")
  checkPE(binary)
  const files = documents(root, sdk, source)

  const output = freshOutput(root)
  write(output, product + ".exe", binary, executableMode)
  writeDocuments(output, files)
  return output
}

function sdkRoot({ BLOOD_BIN }, compiler) {
  const valid =
    BLOOD_BIN &&
    isAbsolute(BLOOD_BIN) &&
    !/[\r\n]/.test(BLOOD_BIN) &&
    BLOOD_BIN.endsWith(sep + compiler)
  if (!valid) throw new Error(`Expected an absolute BLOOD_BIN ending in ${compiler}`)
  const sdk = resolve(BLOOD_BIN.slice(0, -compiler.length))
  if (!lstatSync(sdk).isDirectory()) throw new Error(`Expected a Blood SDK directory: ${sdk}`)
  return sdk
}

function documents(root, sdk, resources) {
  return {
    [notices]: input(resources, notices),
    ...licenseFiles(root, sdk)
  }
}

export function licenseFiles(root, sdk) {
  return {
    LICENSE: input(root, "LICENSE"),
    "Blood-LICENSE.txt": input(sdk, "LICENSE"),
    "THIRD-PARTY-NOTICES.md": input(sdk, "THIRD-PARTY-NOTICES.md")
      .toString("utf8")
      .replace("[LICENSE](LICENSE)", "[LICENSE](Blood-LICENSE.txt)"),
    "UNICODE-LICENSE.txt": input(sdk, "UNICODE-LICENSE.txt")
  }
}

function directory(root, ...parts) {
  let path = root
  for (const part of parts) {
    path = join(path, part)
    if (!lstatSync(path).isDirectory()) throw new Error(`Expected a directory: ${path}`)
  }
  return path
}

function input(folder, name) {
  const path = join(folder, name)
  const info = lstatSync(path)
  const regular = info.isFile() && info.size > 0
  if (!regular) throw new Error(`Expected a nonempty regular file: ${path}`)
  return readFileSync(path)
}

function freshOutput(root) {
  mkdirSync(join(root, "dist"), { recursive: true })
  return createDirectory(directory(root, "dist"), "blood")
}

function createDirectory(parent, name) {
  const path = join(parent, name)
  mkdirSync(path)
  return path
}

function writeDocuments(folder, files) {
  for (const [name, bytes] of Object.entries(files)) write(folder, name, bytes)
}

function write(folder, name, bytes, mode = 0o644) {
  writeFileSync(join(folder, name), bytes, { flag: "wx", mode })
}

export function releasePlist(env) {
  return applicationPlist(env, "com.851labs.Codevisor.Blood.Preview")
}

export function connectedPlist(env) {
  return applicationPlist(env, "com.851labs.Codevisor.Blood")
}

function applicationPlist(env, identifier) {
  const run = runValue(env, "GITHUB_RUN_NUMBER")
  const attempt = runValue(env, "GITHUB_RUN_ATTEMPT")
  const microphone =
    identifier === "com.851labs.Codevisor.Blood"
      ? "  <key>NSMicrophoneUsageDescription</key><string>Use your microphone when you start a voice call with a bot.</string>\n"
      : ""
  return `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleExecutable</key><string>${product}</string>
  <key>CFBundleIdentifier</key><string>${identifier}</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>${product}</string>
  <key>CFBundleIconFile</key><string>Preview.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.${run}</string>
  <key>CFBundleVersion</key><string>${run}.${attempt}</string>
  <key>NSHighResolutionCapable</key><true/>
${microphone}  <key>NSDownloadsFolderUsageDescription</key><string>${product} saves images here when you choose Download.</string>
</dict>
</plist>
`
}

function runValue(env, name) {
  const value = env[name]
  if (!/^[1-9]\d*$/.test(value)) throw new Error(`Expected a positive integer in ${name}`)
  return value
}

export function checkMachO(bytes) {
  const headerSize = 32
  const arm64 = 0x0100000c
  const executable = 2
  const valid =
    bytes.length >= headerSize &&
    bytes.readUInt32LE() === 0xfeedfacf &&
    bytes.readUInt32LE(4) === arm64 &&
    bytes.readUInt32LE(12) === executable
  if (!valid) throw new Error("Expected an arm64 Mach-O executable")

  const end = headerSize + bytes.readUInt32LE(20)
  const count = bytes.readUInt32LE(16)
  if (end > bytes.length) throw new Error("Truncated Mach-O load commands")
  const commands = machCommands(bytes.subarray(headerSize, end), count)
  if (!commands.some(macPlatform)) throw new Error("Expected a macOS Mach-O executable")

  const main = commands.find((command) => command.readUInt32LE() === 0x80000028)
  if (!(main?.length >= 24)) throw new Error("Missing Mach-O entry point")
  const entry = main.readBigUInt64LE(8)
  const segments = commands.filter((command) => command.readUInt32LE() === 0x19)
  const code = segments.map((command) => machSegment(command, bytes.length))
  const mapped = code.some(
    (segment) => segment.executable && entry >= segment.start && entry < segment.end
  )
  if (entry < BigInt(end) || !mapped) throw new Error("Invalid Mach-O entry point")
}

function machCommands(bytes, count) {
  const commands = []
  let offset = 0
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error("Truncated Mach-O command")
    const size = bytes.readUInt32LE(offset + 4)
    const valid = size >= 8 && size % 8 === 0 && offset + size <= bytes.length
    if (!valid) throw new Error("Invalid Mach-O command size")
    commands.push(bytes.subarray(offset, offset + size))
    offset += size
  }
  if (commands.length !== count) throw new Error("Invalid Mach-O command count")
  return commands
}

function macPlatform(command) {
  const type = command.readUInt32LE()
  if (type === 0x24) return command.length >= 16
  return type === 0x32 && command.length >= 24 && command.readUInt32LE(8) === 1
}

function machSegment(command, length) {
  if (command.length < 72) throw new Error("Truncated Mach-O segment command")
  const start = command.readBigUInt64LE(40)
  const end = start + command.readBigUInt64LE(48)
  if (end > BigInt(length)) throw new Error("Truncated Mach-O segment")
  return { start, end, executable: Boolean(command.readUInt32LE(60) & 4) }
}

function checkPE(bytes) {
  const dosSize = 64
  const headerSize = 24
  const hasDOS = bytes.length >= dosSize && bytes.toString("latin1", 0, 2) === "MZ"
  if (!hasDOS) throw new Error("Expected an x64 PE executable")
  const offset = bytes.readUInt32LE(60)
  const optional = offset + headerSize
  const validOffset = offset >= dosSize && optional <= bytes.length
  if (!validOffset) throw new Error("Invalid PE header offset")

  const header = bytes.subarray(offset, optional)
  const x64 = 0x8664
  const executable = 0x0002
  const dll = 0x2000
  const valid =
    header.readUInt32LE() === 0x4550 &&
    header.readUInt16LE(4) === x64 &&
    (header.readUInt16LE(22) & (executable | dll)) === executable
  if (!valid) throw new Error("Expected an x64 PE executable")

  const count = header.readUInt16LE(6)
  const size = header.readUInt16LE(20)
  const validOptional =
    count > 0 &&
    count <= 96 &&
    size >= 112 &&
    optional + size <= bytes.length &&
    bytes.readUInt16LE(optional) === 0x20b
  if (!validOptional) throw new Error("Invalid PE32+ header")
  if (bytes.readUInt16LE(optional + 68) !== 2) throw new Error("Expected the Windows GUI subsystem")
  checkPESections(bytes, optional + size, count, bytes.readUInt32LE(optional + 16))
}

function checkPESections(bytes, start, count, entry) {
  const sectionSize = 40
  const end = start + count * sectionSize
  if (end > bytes.length) throw new Error("Truncated PE section table")

  let mapped = false
  for (let offset = start; offset < end; offset += sectionSize) {
    const length = bytes.readUInt32LE(offset + 16)
    if (!length) continue
    const file = bytes.readUInt32LE(offset + 20)
    const valid = file >= end && file + length <= bytes.length
    if (!valid) throw new Error("Invalid or truncated PE section")

    const rva = bytes.readUInt32LE(offset + 12)
    const executable = bytes.readUInt32LE(offset + 36) & 0x20000000
    const containsEntry = executable && entry >= rva && entry < rva + length
    if (containsEntry) mapped = true
  }
  if (!entry || !mapped) throw new Error("Invalid PE entry point")
}

if (import.meta.main ?? process.argv[1] === import.meta.filename) stageBlood()
