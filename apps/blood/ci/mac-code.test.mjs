import assert from "node:assert/strict"
import { test } from "node:test"

import { verifyMacCode } from "./mac-code.mjs"

const page = 0x4000
const base = 0x100000000
const textStart = 0x1000
const textLength = 0x80
const linkStart = 3 * page
const linkSize = 512
const system = "/usr/lib/libSystem.B.dylib"
const appKit = "/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit"

test("accepts a macOS 15 Blood executable with the entry at either end of __text", () => {
  for (const entry of [textStart, textStart + textLength - 4]) {
    const commands = fixture()
    commands.main.writeBigUInt64LE(BigInt(entry), 8)
    assert.doesNotThrow(() => verifyMacCode(encode(commands), "executable"))
  }
})

test("accepts a macOS 13.5 Node SEA with a short read-only blob and padded segment", () => {
  const commands = fixture("sea")
  commands.cpp = pathCommand(0xc, "/usr/lib/libc++.1.dylib")
  assert.doesNotThrow(() => verifyMacCode(encode(commands), "executable"))
})

test("accepts a clang bundle with dyld info, no main, and a newer macOS SDK", () => {
  const commands = fixture("bundle")
  commands.appKit = pathCommand(0x80000018, appKit)
  assert.doesNotThrow(() => verifyMacCode(encode(commands, "bundle"), "bundle"))
})

test("accepts unsigned code and the minimal dynamic executable flags", () => {
  const commands = fixture()
  delete commands.signature
  const bytes = encode(commands)
  bytes.writeUInt32LE(0x200085, 24)
  assert.doesNotThrow(() => verifyMacCode(bytes, "executable"))
})

test("requires a Buffer and an explicit matching release role", () => {
  const executable = encode(fixture())
  const bundle = encode(fixture("bundle"), "bundle")
  assert.throws(() => verifyMacCode(new Uint8Array(executable), "executable"), /Buffer/)
  for (const kind of [undefined, "dylib", "__proto__", 2]) {
    assert.throws(() => verifyMacCode(executable, kind), /executable or bundle/)
  }
  assert.throws(() => verifyMacCode(executable, "bundle"), /arm64 bundle/)
  assert.throws(() => verifyMacCode(bundle, "executable"), /arm64 executable/)
  assert.throws(() => verifyMacCode(executable.subarray(0, 31), "executable"), /header size/)
})

test("rejects fat, swapped, 32-bit, other CPUs, wrong file types and reserved fields", () => {
  for (const [offset, values] of [
    [0, [0xbebafeca, 0xbfbafeca, 0xcffaedfe, 0xfeedface]],
    [4, [0x01000007, 0x0200000c]],
    [8, [2, 0x80000000]],
    [12, [1, 6, 11]],
    [28, [1]]
  ]) {
    for (const value of values) rejectsWord(offset, value, /arm64 executable/)
  }
})

test("rejects missing dynamic flags, non-PIE executables and dangerous or foreign flags", () => {
  for (const flags of [0, 0x200084, 0x200081, 0x200005, 0x85, 0x200185, 0x220085, 0x80200085]) {
    rejectsWord(24, flags, /flags/)
  }
  for (const flags of [0x200085, 0x20085, 0x100085, 0x8000085, 0x81]) {
    rejectsWord(24, flags, /flags/, "bundle")
  }
})

test("command count and byte extent must agree even when more bytes follow the table", () => {
  const bytes = encode(fixture())
  const count = bytes.readUInt32LE(16)
  const size = bytes.readUInt32LE(20)
  for (const value of [0, count - 1, count + 1, 0xffffffff]) rejectsWord(16, value, /command/)
  for (const value of [size - 8, size + 8, size + 1, 0xfffffff8]) rejectsWord(20, value, /command/)
  for (const value of [0, 4, 68, size + 8]) rejectsWord(36, value, /command size/)
  assert.throws(() => verifyMacCode(bytes.subarray(0, size + 31), "executable"), /command table/)
})

test("rejects truncated and extended fixed commands and inconsistent embedded counts", () => {
  for (const length of [8, 16, 32]) {
    rejects((c) => {
      c.main = command(0x80000028, length)
    }, /command size/)
  }
  rejects((c) => {
    c.text = command(0x19, 64)
  }, /truncated segment/)
  for (const count of [0, 2, 4, 0xffffffff]) {
    rejects((c) => c.text.writeUInt32LE(count, 64), /section count/)
  }
  rejects((c) => {
    c.build = command(0x32, 16)
  }, /truncated macOS/)
  rejects((c) => c.build.writeUInt32LE(0xffffffff, 20), /tool count/)
})

test("requires one unambiguous macOS target with a compatible SDK", () => {
  rejects((c) => {
    delete c.build
  }, /macOS/)
  rejects((c) => {
    c.extra = c.build
  }, /duplicate/)
  for (const platform of [0, 2, 6, 7, 10]) {
    rejects((c) => c.build.writeUInt32LE(platform, 8), /macOS/, "bundle")
  }
  rejects((c) => c.build.writeUInt32LE(0, 12), /version/)
  rejects((c) => c.build.writeUInt32LE(0x0f0001, 12), /version/)
  rejects((c) => c.build.writeUInt32LE(0x1b0000, 12), /version/, "bundle")
  rejects((c) => c.build.writeUInt32LE(0x0e0000, 16), /version/)
  rejects((c) => {
    c.ios = command(0x25, 16)
  }, /unsupported/)
})

test("only executables can have LC_MAIN and the system dynamic linker, exactly once each", () => {
  rejects((c) => {
    delete c.main
  }, /missing LC_MAIN/)
  rejects((c) => {
    delete c.linker
  }, /dynamic linker/)
  rejects((c) => {
    c.linker = pathCommand(0xe, "/tmp/dyld")
  }, /dynamic linker/)
  rejects((c) => c.linker.writeUInt32LE(16, 8), /path offset/)
  for (const name of ["linker", "main"]) {
    rejects((c) => {
      c.extra = c[name]
    }, /duplicate/)
    rejects(
      (c) => {
        c.extra = fixture()[name]
      },
      /in bundle/,
      "bundle"
    )
  }
})

test("entry must cover an aligned arm64 instruction inside file-backed __text", () => {
  for (const entry of [0, 32, textStart - 4, textStart + 2, textStart + textLength, page, base]) {
    rejects((c) => c.main.writeBigUInt64LE(BigInt(entry), 8), /entry point/)
  }
  rejects((c) => c.main.writeBigUInt64LE(0xffffffffffffffffn, 8), /64-bit/)
  rejects((c) => c.main.writeBigUInt64LE(1n, 16), /stack size/)
})

test("rejects unsafe protections, unexpected segment flags and malformed page zero", () => {
  rejects((c) => {
    delete c.guard
  }, /PAGEZERO/)
  rejects((c) => c.guard.writeUInt32LE(1, 48), /PAGEZERO/)
  rejects((c) => c.text.writeUInt32LE(7, 56), /protection/)
  rejects((c) => c.text.writeUInt32LE(1, 68), /flags/)
  for (const [name, protection] of [
    ["text", 1],
    ["text", 7],
    ["data", 5],
    ["link", 3]
  ]) {
    rejects((c) => {
      c[name].writeUInt32LE(protection, 56)
      c[name].writeUInt32LE(protection, 60)
    }, /mapping|protection/)
  }
})

test("file and virtual mappings must fit without overlaps, aliasing or integer truncation", () => {
  const bytes = encode(fixture())
  assert.throws(() => verifyMacCode(bytes.subarray(0, -1), "executable"), /segment range/)
  rejects((c) => {
    c.copy = c.text
  }, /duplicate segment/)
  rejects((c) => c.text.writeBigUInt64LE(1n, 32), /segment range/)
  rejects((c) => c.data.writeBigUInt64LE(0n, 40), /overlapping segments/)
  rejects((c) => c.data.writeBigUInt64LE(BigInt(base), 24), /overlapping segments/)
  rejects((c) => c.link.writeBigUInt64LE(0x20000000000001n, 48), /64-bit/)
  rejects((c) => c.link.writeBigUInt64LE(1n, 40), /segment range/)
  rejects((c) => c.link.writeBigUInt64LE(64n, 48), /LINKEDIT extent/)
})

test("a section cannot redirect code into the header, a sibling or zero-fill memory", () => {
  const first = 72
  const second = first + 80
  rejects((c) => c.text.write("__DATA", first + 16), /section parent/)
  rejects((c) => c.text.writeUInt32LE(0, first + 64), /instructions/, "bundle")
  rejects((c) => c.text.writeUInt32LE(0x84000400, first + 64), /section flags/)
  rejects((c) => c.data.writeUInt32LE(0x80000400, first + 64), /instructions in data/)
  rejects((c) => c.text.writeUInt32LE(1, first + 64), /zero-fill/)
  rejects((c) => c.text.writeUInt32LE(32, first + 52), /memory range/)
  rejects((c) => c.text.writeUInt32LE(0, first + 48), /file range/)
  rejects((c) => c.text.writeBigUInt64LE(BigInt(page), first + 40), /memory range/)
  rejects((c) => c.text.writeUInt32LE(1, first + 60), /relocation/)
  rejects((c) => c.data.writeUInt32LE(8, second + 48), /zero-fill/)
  for (const [section, offset, error] of [
    [first, 32, /file range/],
    [second, textStart, /overlapping sections/]
  ]) {
    rejects((c) => {
      c.text.writeBigUInt64LE(BigInt(base + offset), section + 32)
      c.text.writeUInt32LE(offset, section + 48)
    }, error)
  }
})

test("checks every strong and weak library against canonical system roots", () => {
  for (const path of [
    "@loader_path/addon",
    "@executable_path/other",
    "@rpath/other",
    "relative.dylib",
    "/usr/local/lib/a",
    "/usr/lib/../local/lib/a",
    "/usr/lib//a",
    "/usr/lib/./a",
    "/usr/lib/a\\b",
    "/usr/lib/a\n",
    "/usr/lib/λ.dylib",
    "/usr/library/a",
    "/System/Library/PrivateFrameworks/A",
    "/System/Library/Frameworks-extra/A"
  ]) {
    for (const type of [0xc, 0x80000018]) {
      rejects(
        (c) => {
          c.extra = pathCommand(type, path)
        },
        /non-system library/,
        "bundle"
      )
    }
  }
  rejects((c) => {
    c.extra = c.system
  }, /duplicate library/)
  rejects((c) => {
    delete c.system
    delete c.appKit
  }, /without system libraries/)
})

test("library strings cannot borrow bytes, mask high bits or hide trailing content", () => {
  for (const offset of [0, 12, 25, 0xffffffff]) {
    rejects((c) => c.system.writeUInt32LE(offset, 8), /path offset/)
  }
  rejects((c) => {
    c.system = command(0xc, 8)
  }, /path offset/)
  rejects((c) => {
    c.system = pathCommand(0xc, "/usr/lib/" + "a".repeat(1024) + ".dylib")
  }, /path length/)
  rejects((c) => c.system.fill(0x61, 24), /path terminator/)
  rejects((c) => c.system.writeUInt8(0xaf, 24), /non-system/)
  rejects((c) => c.system.writeUInt8(1, c.system.length - 1), /padding/)
})

test("rejects alternate entry, search, environment and unsupported dependency commands", () => {
  for (const type of [4, 5, 0xd, 0x8000001c, 0x27, 0x8000001f, 0x20, 0x80000023, 0xdeadbeef]) {
    rejects((c) => {
      c.extra = pathCommand(type, "/tmp/injected.dylib")
    }, /unsupported/)
  }
})

test("bounds fixups, signatures, symbol tables and all dyld info within __LINKEDIT", () => {
  rejects((c) => {
    delete c.fixups
  }, /fixup/)
  rejects((c) => {
    c.info = fixture("bundle").info
  }, /fixup/)
  rejects((c) => c.fixups.writeUInt32LE(32, 8), /table range/)
  rejects((c) => c.fixups.writeUInt32LE(0, 12), /empty chained fixups/)
  rejects((c) => c.dataInCode.writeUInt32LE(1, 12), /data-in-code/)
  rejects((c) => c.signature.writeUInt32LE(0xffffffff, 12), /table range/)
  rejects((c) => c.signature.writeUInt32LE(16, 12), /signature extent/)
  rejects((c) => c.exports.writeUInt32LE(linkStart, 8), /overlapping/)
  rejects((c) => c.symbols.writeUInt32LE(0xffffffff, 12), /table range/)
  rejects((c) => c.dynamic.writeUInt32LE(0xffffffff, 60), /table range/)
  rejects((c) => c.dynamic.writeUInt32LE(7, 24), /symbol group/)
  rejects((c) => c.dynamic.writeUInt32LE(0, 28), /symbol count/)
  rejects((c) => c.info.writeUInt32LE(0xffffffff, 44), /table range/, "bundle")
})

test("pointer and stub sections must fit the declared indirect symbol count", () => {
  const first = 72
  const stubs = first + 80
  rejects((c) => c.constants.writeUInt32LE(3, first + 68), /indirect symbol/)
  rejects((c) => c.dynamic.writeUInt32LE(3, 60), /indirect symbol/)
  for (const width of [0, 4, 16]) {
    rejects((c) => c.text.writeUInt32LE(width, stubs + 72), /indirect symbol/)
  }
})

function rejectsWord(offset, value, error, kind = "executable") {
  const bytes = encode(fixture(kind), kind)
  bytes.writeUInt32LE(value, offset)
  assert.throws(() => verifyMacCode(bytes, kind), error)
}

function rejects(change, error, kind = "executable") {
  const commands = fixture(kind)
  change(commands)
  const bytes = encode(commands, kind)
  assert.throws(() => verifyMacCode(bytes, kind), error)
}

function encode(commands, kind = "executable") {
  const bundle = kind === "bundle"
  const size = linkStart + linkSize + (commands.sea ? page : 0)
  const bytes = Buffer.alloc(size)
  const table = Buffer.concat(Object.values(commands))
  bytes.writeUInt32LE(0xfeedfacf)
  bytes.writeUInt32LE(0x0100000c, 4)
  bytes.writeUInt32LE(bundle ? 8 : 2, 12)
  bytes.writeUInt32LE(Object.keys(commands).length, 16)
  bytes.writeUInt32LE(table.length, 20)
  bytes.writeUInt32LE(bundle ? 0x85 : 0xa18085, 24)
  table.copy(bytes, 32)
  return bytes
}

function fixture(flavor = "executable") {
  const bundle = flavor === "bundle"
  const sea = flavor === "sea"
  const address = bundle ? 0 : base
  const link = linkStart + (sea ? page : 0)
  const commands = {}
  if (!bundle) commands.guard = segment("__PAGEZERO", 0, 0, base, 0, 0)
  commands.text = segment("__TEXT", address, 0, page, page, 5, [
    ["__text", textStart, textLength, 0x80000400],
    ["__stubs", textStart + textLength, 24, 0x80000408],
    ["__const", textStart + textLength + 24, 32, 0]
  ])
  commands.text.writeUInt32LE(12, 72 + 80 + 72)
  commands.constants = segment("__DATA_CONST", address + page, page, page, page, 3, [
    ["__got", 0, 16, 6]
  ])
  commands.constants.writeUInt32LE(0x10, 68)
  commands.constants.writeUInt32LE(2, 72 + 68)
  commands.data = segment("__DATA", address + 2 * page, 2 * page, 2 * page, page, 3, [
    ["__data", 0, 64, 0],
    ["__thread_bss", page, 16, 0x12]
  ])
  if (sea) {
    commands.sea = segment("NODE_SEA", address + 4 * page, linkStart, page, 463, 1, [
      ["__NODE_SEA_BLOB", 0, 463, 0]
    ])
  }
  commands.link = segment("__LINKEDIT", address + link + page, link, page, linkSize, 1)
  addTables(commands, link, bundle)
  if (!bundle) {
    commands.linker = pathCommand(0xe, "/usr/lib/dyld")
    commands.main = command(0x80000028, 24, [textStart])
  }
  const minimum = sea ? 0x0d0500 : 0x0f0000
  const sdk = sea ? 0x0f0500 : 0x1b0300
  commands.build = command(0x32, 32, [1, sea ? 0x0d0500 : minimum, sdk, 1, 3, 1])
  commands.uuid = command(0x1b, 24)
  commands.source = command(0x2a, 16)
  commands.system = pathCommand(0xc, system)
  commands.appKit = pathCommand(0xc, appKit)
  return commands
}

function addTables(commands, link, bundle) {
  if (bundle) {
    commands.info = command(0x80000022, 48, [
      link,
      8,
      link + 8,
      16,
      0,
      0,
      link + 24,
      8,
      link + 32,
      32
    ])
  } else {
    commands.fixups = command(0x80000034, 16, [link, 32])
    commands.exports = command(0x80000033, 16, [link + 32, 32])
  }
  commands.functions = command(0x26, 16, [link + 64, 16])
  commands.dataInCode = command(0x29, 16, [link + 80, 0])
  commands.symbols = command(2, 24, [link + 80, 3, link + 144, 16])
  commands.dynamic = command(0xb, 80, [0, 1, 1, 1, 2, 1])
  commands.dynamic.writeUInt32LE(link + 128, 56)
  commands.dynamic.writeUInt32LE(4, 60)
  commands.signature = command(0x1d, 16, [link + 160, linkSize - 160])
}

function segment(name, address, offset, memory, size, protection, sections = []) {
  const bytes = command(0x19, 72 + sections.length * 80)
  bytes.write(name, 8)
  bytes.writeBigUInt64LE(BigInt(address), 24)
  bytes.writeBigUInt64LE(BigInt(memory), 32)
  bytes.writeBigUInt64LE(BigInt(offset), 40)
  bytes.writeBigUInt64LE(BigInt(size), 48)
  bytes.writeUInt32LE(protection, 56)
  bytes.writeUInt32LE(protection, 60)
  bytes.writeUInt32LE(sections.length, 64)
  sections.forEach(([section, delta, length, flags], index) => {
    const start = 72 + index * 80
    bytes.write(section, start)
    bytes.write(name, start + 16)
    bytes.writeBigUInt64LE(BigInt(address + delta), start + 32)
    bytes.writeBigUInt64LE(BigInt(length), start + 40)
    if (flags !== 0x12) bytes.writeUInt32LE(offset + delta, start + 48)
    bytes.writeUInt32LE(2, start + 52)
    bytes.writeUInt32LE(flags, start + 64)
  })
  return bytes
}

function pathCommand(type, name) {
  const offset = type === 0xe ? 12 : 24
  const length = Math.ceil((offset + Buffer.byteLength(name) + 1) / 8) * 8
  const bytes = command(type, length, [offset])
  bytes.write(name, offset)
  return bytes
}

function command(type, length, words = []) {
  const bytes = Buffer.alloc(length)
  bytes.writeUInt32LE(type)
  bytes.writeUInt32LE(length, 4)
  words.forEach((word, index) => bytes.writeUInt32LE(word, 8 + index * 4))
  return bytes
}
