import { closeSync, fstatSync, openSync, readSync } from "node:fs"

const platforms = {
  "apple-darwin": { os: "macos", inspect: machO, x86_64: 0x01000007, aarch64: 0x0100000c },
  "unknown-linux-gnu": { os: "linux", inspect: elf, x86_64: 62, aarch64: 183 },
  "pc-windows-msvc": { os: "windows", inspect: pe, x86_64: 0x8664, aarch64: 0xaa64 }
}

export const targets = new Map(
  Object.entries(platforms).flatMap(([suffix, platform]) =>
    ["x86_64", "aarch64"].map((arch) => [
      arch + "-" + suffix,
      { os: platform.os, inspect: platform.inspect, machine: platform[arch] }
    ])
  )
)

export function checkBinary(path, target, kind = "client") {
  const { inspect, machine } = targets.get(target)
  const fd = openSync(path, "r")
  try {
    const size = fstatSync(fd).size
    const read = (offset, length) => {
      check(offset >= 0 && offset + length <= size, "truncated binary")
      const bytes = Buffer.alloc(length)
      check(readSync(fd, bytes, 0, length, offset) === length, "incomplete read")
      return bytes
    }
    inspect(read, size, machine, kind)
  } catch (error) {
    throw new Error("Expected " + target + " " + kind + ": " + error.message, { cause: error })
  } finally {
    closeSync(fd)
  }
}

function check(valid, reason) {
  if (!valid) throw new Error(reason)
}

function pe(read, size, machine, kind) {
  const dos = read(0, 64)
  check(dos.toString("latin1", 0, 2) === "MZ", "missing DOS header")
  const offset = dos.readUInt32LE(60)
  check(offset >= dos.length, "invalid PE offset")
  const coff = read(offset, 24)
  check(coff.readUInt32LE() === 0x4550, "missing PE signature")
  check(coff.readUInt16LE(4) === machine, "wrong PE architecture")
  const flags = coff.readUInt16LE(22)
  const executableImage = 0x0002
  const dll = 0x2000
  const isModule = kind === "native module"
  check(
    flags & executableImage && !!(flags & dll) === isModule,
    "unexpected PE executable or DLL flag"
  )

  const count = coff.readUInt16LE(6)
  const optionalSize = coff.readUInt16LE(20)
  check(count > 0 && count <= 96 && optionalSize >= 112, "invalid PE header")
  const optional = read(offset + coff.length, optionalSize)
  check(optional.readUInt16LE() === 0x20b, "expected PE32+")
  if (kind === "client") check(optional.readUInt16LE(68) === 2, "expected Windows GUI subsystem")
  if (kind === "Node") check(optional.readUInt16LE(68) === 3, "expected Windows console subsystem")
  const sectionStart = offset + coff.length + optionalSize
  const sections = read(sectionStart, count * 40)
  checkPeEntry(sections, sectionStart + sections.length, size, optional.readUInt32LE(16))
}

function checkPeEntry(sections, headers, size, entry) {
  let executable = false
  for (let i = 0; i < sections.length; i += 40) {
    const start = sections.readUInt32LE(i + 12)
    const length = sections.readUInt32LE(i + 16)
    const file = sections.readUInt32LE(i + 20)
    if (!length) continue
    check(file >= headers && file + length <= size, "invalid or truncated PE section")
    const code = sections.readUInt32LE(i + 36) & 0x20000000
    if (code && entry >= start && entry < start + length) executable = true
  }
  check(entry !== 0 && executable, "missing PE entry point")
}

function elf(read, size, machine, kind) {
  const header = read(0, 64)
  check(header.readUInt32BE() === 0x7f454c46, "missing ELF signature")
  check(header[4] === 2 && header[5] === 1 && header[6] === 1, "expected little-endian ELF64")
  check([0, 3].includes(header[7]), "unsupported ELF operating system")
  check([2, 3].includes(header.readUInt16LE(16)), "expected an ELF executable or PIE")
  check(header.readUInt16LE(18) === machine, "wrong ELF architecture")

  const entry = header.readBigUInt64LE(24)
  const offset = Number(header.readBigUInt64LE(32))
  const count = header.readUInt16LE(56)
  check(header.readUInt16LE(54) === 56 && offset >= header.length, "invalid program header")
  const programs = read(offset, count * 56)
  let executable = false
  for (let i = 0; i < programs.length; i += 56) {
    const type = programs.readUInt32LE(i)
    const file = programs.readBigUInt64LE(i + 8)
    const length = programs.readBigUInt64LE(i + 32)
    check(file + length <= BigInt(size), "truncated ELF segment")
    if (type === 3) checkLoader(read, file, length, machine)
    if (type !== 1 || !(programs.readUInt32LE(i + 4) & 1)) continue
    const start = programs.readBigUInt64LE(i + 16)
    if (entry >= start && entry < start + length) executable = true
  }
  if (kind === "native module") check(header.readUInt16LE(16) === 3, "expected ELF shared library")
  else check(entry !== 0n && executable, "missing ELF entry point")
}

function checkLoader(read, file, length, machine) {
  check(length > 1n && length <= 4096n, "invalid ELF interpreter")
  const path = read(Number(file), Number(length)).toString("latin1")
  const loader = machine === 62 ? "ld-linux-x86-64.so.2" : "ld-linux-aarch64.so.1"
  check(path.endsWith("/" + loader + "\0"), "expected a GNU/Linux interpreter")
}

function machO(read, size, machine, kind) {
  const header = read(0, 32)
  check(header.readUInt32LE() === 0xfeedfacf, "expected a thin 64-bit Mach-O")
  check(header.readUInt32LE(4) === machine, "wrong Mach-O architecture")
  const fileType = header.readUInt32LE(12)
  if (kind === "native module")
    check([6, 8].includes(fileType), "expected a Mach-O bundle or library")
  else check(fileType === 2, "expected a Mach-O executable")
  const count = header.readUInt32LE(16)
  const length = header.readUInt32LE(20)
  check(length <= 1024 * 1024, "oversized Mach-O load commands")
  const commands = machCommands(read(header.length, length), count)
  let macos = false
  let entry = 0n
  const code = []
  for (const command of commands) {
    const type = command.readUInt32LE()
    if (type === 0x32) {
      check(command.length >= 24 && command.readUInt32LE(8) === 1, "expected macOS platform")
      macos = true
    }
    if (type === 0x24 && command.length >= 16) macos = true
    if (type === 0x80000028 && command.length >= 24) entry = command.readBigUInt64LE(8)
    if (type === 0x19) {
      check(command.length >= 72, "invalid Mach-O segment")
      const start = command.readBigUInt64LE(40)
      const end = start + command.readBigUInt64LE(48)
      check(end <= BigInt(size), "truncated Mach-O segment")
      if (command.readUInt32LE(60) & 4) code.push({ start, end })
    }
  }
  if (kind === "native module") {
    check(macos && code.length, "expected a macOS native module")
    return
  }
  check(macos && entry >= BigInt(header.length + length), "expected macOS executable with LC_MAIN")
  check(
    code.some(({ start, end }) => entry >= start && entry < end),
    "invalid Mach-O entry point"
  )
}

function* machCommands(commands, count) {
  let offset = 0
  for (let i = 0; i < count; i++) {
    check(offset + 8 <= commands.length, "missing Mach-O load command")
    const bytes = commands.readUInt32LE(offset + 4)
    check(bytes >= 8 && offset + bytes <= commands.length, "invalid Mach-O load command")
    yield commands.subarray(offset, offset + bytes)
    offset += bytes
  }
  check(offset === commands.length, "invalid Mach-O command count")
}
