export function verifyMacCode(bytes, kind) {
  const executable = verifyHeader(bytes, kind)
  const image = readCommands(bytes)
  const { commands } = image
  verifyPlatform(commands.get(lc.buildVersion))

  const { code, linkedit } = verifySegments(image, bytes.length, executable)
  verifyEntry(commands, executable, code)
  verifyLinkedit(commands, linkedit)
}

const headerSize = 32
const maxHeaderSize = 64 * 1024
const commandAlignment = 8
const arm64 = 0x0100000c
const mach64 = 0xfeedfacf
const noUndefined = 0x1
const dyldLink = 0x4
const twoLevel = 0x80
const dynamicFlags = noUndefined | dyldLink | twoLevel
const pie = 0x200000
const noHeapExecution = 0x1000000
const weakSymbols = 0x8000 | 0x10000
const threadLocals = 0x800000

function invalid(detail) {
  throw new Error("Invalid Mach-O " + detail)
}

function verifyHeader(bytes, kind) {
  const executable = kind === "executable"
  if (!executable && kind !== "bundle") throw new TypeError("Expected executable or bundle")
  if (!Buffer.isBuffer(bytes)) throw new TypeError("Expected a Mach-O Buffer")
  if (bytes.length < headerSize) invalid("header size")

  const fileType = executable ? 2 : 8
  const matches =
    bytes.readUInt32LE() === mach64 &&
    bytes.readUInt32LE(4) === arm64 &&
    bytes.readUInt32LE(8) === 0 &&
    bytes.readUInt32LE(12) === fileType &&
    bytes.readUInt32LE(28) === 0
  if (!matches) invalid("header for arm64 " + kind)

  const required = dynamicFlags | (executable ? pie : 0)
  const allowed = required | weakSymbols | threadLocals | (executable ? noHeapExecution : 0)
  const flags = bytes.readUInt32LE(24)
  const validFlags = (flags & required) === required && (flags & ~allowed) === 0
  if (!validFlags) invalid("header flags")
  return executable
}

const lc = {
  symtab: 0x2,
  dysymtab: 0xb,
  library: 0xc,
  linker: 0xe,
  weakLibrary: 0x80000018,
  segment: 0x19,
  uuid: 0x1b,
  signature: 0x1d,
  dyldInfoOnly: 0x80000022,
  functions: 0x26,
  main: 0x80000028,
  dataInCode: 0x29,
  sourceVersion: 0x2a,
  buildVersion: 0x32,
  exportsTrie: 0x80000033,
  chainedFixups: 0x80000034
}

const linkeditCommands = [
  lc.signature,
  lc.functions,
  lc.dataInCode,
  lc.exportsTrie,
  lc.chainedFixups
]
const fixedSizes = new Map([
  [lc.symtab, 24],
  [lc.dysymtab, 80],
  [lc.uuid, 24],
  [lc.dyldInfoOnly, 48],
  [lc.main, 24],
  [lc.sourceVersion, 16],
  ...linkeditCommands.map((type) => [type, 16])
])

function readCommands(bytes) {
  const count = bytes.readUInt32LE(16)
  const size = bytes.readUInt32LE(20)
  const headerEnd = headerSize + size
  const bounded =
    count > 0 &&
    count * commandAlignment <= size &&
    size % commandAlignment === 0 &&
    headerEnd <= bytes.length &&
    headerEnd <= maxHeaderSize
  if (!bounded) invalid("load command table")

  const commands = new Map()
  const segments = []
  const libraries = new Set()
  let offset = headerSize
  for (let index = 0; index < count; index++) {
    const command = readCommand(bytes, offset, headerEnd)
    const type = command.readUInt32LE()
    if (type === lc.segment) segments.push(command)
    else if (type === lc.library || type === lc.weakLibrary) addLibrary(libraries, command)
    else addSingleton(commands, type, command)
    offset += command.length
  }
  if (offset !== headerEnd) invalid("load command count")
  if (!libraries.size) invalid("image without system libraries")
  return { commands, segments, headerEnd }
}

function readCommand(bytes, start, end) {
  if (start + commandAlignment > end) invalid("truncated load command")
  const size = bytes.readUInt32LE(start + 4)
  const valid = size >= commandAlignment && size % commandAlignment === 0 && start + size <= end
  if (!valid) invalid("load command size")
  return bytes.subarray(start, start + size)
}

function addSingleton(commands, type, command) {
  if (commands.has(type)) invalid("duplicate load command")
  const variable = type === lc.buildVersion || type === lc.linker
  if (!variable && !fixedSizes.has(type)) invalid("unsupported load command 0x" + type.toString(16))
  if (!variable && fixedSizes.get(type) !== command.length) invalid("fixed load command size")
  commands.set(type, command)
}

function verifyPlatform(command) {
  if (!command || command.length < 24) invalid("missing or truncated macOS build version")
  const tools = command.readUInt32LE(20)
  if (command.length !== 24 + tools * 8) invalid("build version tool count")

  const minimum = command.readUInt32LE(12)
  const sdk = command.readUInt32LE(16)
  const macOS =
    command.readUInt32LE(8) === 1 && minimum >= 0x0b0000 && minimum <= 0x0f0000 && sdk >= minimum
  if (!macOS) invalid("macOS platform or version")
}

const pathMax = 1024
const systemLibrary =
  /^\/(?:usr\/lib|System\/Library\/Frameworks)\/(?:[\w+][\w.+-]*\/)*[\w+][\w.+-]*$/

function addLibrary(libraries, command) {
  const name = commandPath(command, 24)
  if (!systemLibrary.test(name)) invalid("non-system library")
  if (libraries.has(name)) invalid("duplicate library")
  libraries.add(name)
}

function commandPath(command, start) {
  if (command.length <= start || command.readUInt32LE(8) !== start) invalid("path offset")
  const end = command.indexOf(0, start)
  if (end <= start || command.length - end > commandAlignment) invalid("path terminator")
  if (end - start >= pathMax) invalid("path length")
  if (command.subarray(end).some((byte) => byte !== 0)) invalid("path padding")
  return command.toString("latin1", start, end)
}

function verifyEntry(commands, executable, code) {
  const linker = commands.get(lc.linker)
  const main = commands.get(lc.main)
  if (!executable) {
    if (main || linker) invalid("executable commands in bundle")
    return
  }
  if (!linker || commandPath(linker, 12) !== "/usr/lib/dyld") invalid("dynamic linker")
  if (!main) invalid("missing LC_MAIN")

  const entry = uint64(main, 8)
  const mapped = entry % 4 === 0 && entry >= code.start && entry + 4 <= code.end
  if (!mapped) invalid("LC_MAIN entry point")
  if (uint64(main, 16) % pageSize !== 0) invalid("LC_MAIN stack size")
}

function uint64(bytes, offset) {
  const value = Number(bytes.readBigUInt64LE(offset))
  if (!Number.isSafeInteger(value)) invalid("64-bit value")
  return value
}

const segmentSize = 72
const sectionSize = 80
const pageSize = 16384
const readOnly = 1
const readWrite = 3
const readExecute = 5
const readOnlyAfterFixups = 0x10

function verifySegments({ segments, commands, headerEnd }, fileSize, executable) {
  const indirectCount = commands.get(lc.dysymtab)?.readUInt32LE(60) ?? 0
  const names = new Set()
  let fileEnd = 0
  let vmEnd = 0
  let code
  let linkedit
  for (const command of segments) {
    const segment = readSegment(command, fileSize)
    if (names.has(segment.name)) invalid("duplicate segment")
    if (segment.start < fileEnd || segment.address < vmEnd) invalid("overlapping segments")
    if (segment.name === "__TEXT" && segment.address !== vmEnd) invalid("__PAGEZERO extent")
    if (linkedit) invalid("segment after __LINKEDIT")
    names.add(segment.name)
    fileEnd = segment.end
    vmEnd = segment.vmEnd

    const text = verifySections(command, segment, headerEnd, indirectCount)
    if (segment.name === "__TEXT") code = text
    if (segment.name === "__LINKEDIT") linkedit = segment
  }
  if (names.has("__PAGEZERO") !== executable) invalid("__PAGEZERO for file type")
  if (!code) invalid("missing __TEXT,__text instructions")
  if (linkedit?.end !== fileSize) invalid("__LINKEDIT extent")
  return { code, linkedit }
}

function readSegment(command, fileSize) {
  if (command.length < segmentSize) invalid("truncated segment")
  const count = command.readUInt32LE(64)
  if (command.length !== segmentSize + count * sectionSize) invalid("segment section count")

  const name = fixedName(command, 8)
  const address = uint64(command, 24)
  const memory = uint64(command, 32)
  const start = uint64(command, 40)
  const size = uint64(command, 48)
  const aligned = address % pageSize === 0 && start % pageSize === 0 && memory % pageSize === 0
  const bounded =
    memory > 0 &&
    Number.isSafeInteger(address + memory) &&
    size <= memory &&
    start + size <= fileSize
  if (!aligned || !bounded) invalid("segment range")

  const segment = { name, address, vmEnd: address + memory, start, end: start + size, count }
  verifyProtection(command, segment)
  return segment
}

function verifyProtection(command, segment) {
  const { name, address, start, end, count } = segment
  const maximum = command.readUInt32LE(56)
  const initial = command.readUInt32LE(60)
  const flags = command.readUInt32LE(68)
  const fixups = initial === readWrite && flags === readOnlyAfterFixups
  if (initial !== maximum || (flags && !fixups)) invalid("segment protection or flags")

  if (name === "__PAGEZERO") {
    if (address || end || initial || count) invalid("__PAGEZERO segment")
  } else if (name === "__TEXT") {
    if (start || initial !== readExecute) invalid("__TEXT mapping")
  } else if (name === "__LINKEDIT") {
    if (count || end === start || initial !== readOnly) invalid("__LINKEDIT mapping")
  } else if (initial !== readOnly && initial !== readWrite) invalid("data segment protection")
}

function fixedName(bytes, offset) {
  const name = bytes.toString("latin1", offset, offset + 16).replace(/\0+$/, "")
  if (!/^[\x21-\x7e]+$/.test(name)) invalid("segment or section name")
  return name
}

const zeroFill = new Set([0x1, 0xc, 0x12])
const pureInstructions = 0x80000000
const someInstructions = 0x400
const sectionType = 0xff
const lastSectionType = 0x16
const linkerAttributes = 0x78000000
const allowedSectionFlags = pureInstructions | someInstructions | linkerAttributes | sectionType

function verifySections(command, segment, headerEnd, indirectCount) {
  let previousEnd = segment.address
  let code
  for (let offset = segmentSize; offset < command.length; offset += sectionSize) {
    const section = command.subarray(offset, offset + sectionSize)
    const range = readSection(section, segment, headerEnd)
    if (range.address < previousEnd) invalid("overlapping sections")
    verifyIndirectSymbols(section, range, indirectCount)
    previousEnd = range.address + range.size
    if (range.name !== "__text" || segment.name !== "__TEXT") continue

    const valid =
      !code &&
      range.type === 0 &&
      (range.flags & pureInstructions) !== 0 &&
      range.start % 4 === 0 &&
      range.size >= 4 &&
      range.size % 4 === 0
    if (!valid) invalid("__text instructions")
    code = { start: range.start, end: range.start + range.size }
  }
  return code
}

function readSection(section, segment, headerEnd) {
  const name = fixedName(section, 0)
  if (fixedName(section, 16) !== segment.name) invalid("section parent")
  const address = uint64(section, 32)
  const size = uint64(section, 40)
  const start = section.readUInt32LE(48)
  const align = section.readUInt32LE(52)
  const flags = section.readUInt32LE(64)
  const type = flags & sectionType
  const containsCode = (flags & (pureInstructions | someInstructions)) !== 0
  if (type > lastSectionType || (flags & ~allowedSectionFlags) !== 0) invalid("section flags")
  if (containsCode && segment.name !== "__TEXT") invalid("instructions in data")

  const aligned = align <= 31 && address % 2 ** align === 0
  if (!aligned || address + size > segment.vmEnd) invalid("section memory range")
  const relocations = section.readUInt32LE(56) || section.readUInt32LE(60)
  if (relocations || section.readUInt32LE(76)) invalid("section relocation or reserved field")

  if (zeroFill.has(type)) {
    if (start || segment.name === "__TEXT") invalid("zero-fill section")
  } else {
    const mapped =
      start >= headerEnd &&
      start + size <= segment.end &&
      start - segment.start === address - segment.address
    if (!mapped) invalid("section file range")
  }
  return { name, address, size, start, flags, type }
}

const symbolStubs = 0x8
const symbolPointers = new Set([0x6, 0x7, 0x10])

function verifyIndirectSymbols(section, { size, type }, count) {
  if (type !== symbolStubs && !symbolPointers.has(type)) return
  const index = section.readUInt32LE(68)
  const stride = type === symbolStubs ? section.readUInt32LE(72) : 8
  const valid = stride > 0 && size % stride === 0 && index + size / stride <= count
  if (!valid) invalid("indirect symbol range")
}

function verifyLinkedit(commands, linkedit) {
  const info = commands.get(lc.dyldInfoOnly)
  if (Boolean(info) === commands.has(lc.chainedFixups)) invalid("dyld fixup commands")
  if (info && commands.has(lc.exportsTrie)) invalid("conflicting dyld exports")

  const ranges = []
  function table(command, offset, width = 1) {
    const start = command.readUInt32LE(offset)
    const size = command.readUInt32LE(offset + 4) * width
    if (!start && !size) return
    if (start < linkedit.start || start + size > linkedit.end) invalid("__LINKEDIT table range")
    if (size) ranges.push({ start, end: start + size })
  }

  for (const type of linkeditCommands) {
    const command = commands.get(type)
    if (!command) continue
    table(command, 8)
    const size = command.readUInt32LE(12)
    if (type === lc.dataInCode && size % 8 !== 0) invalid("data-in-code table size")
    if (type === lc.chainedFixups && !size) invalid("empty chained fixups")
    if (type === lc.signature && (!size || command.readUInt32LE(8) + size !== linkedit.end))
      invalid("code signature extent")
  }
  if (info) {
    for (let offset = 8; offset < info.length; offset += 8) table(info, offset)
  }
  verifySymbolTables(commands, table)

  ranges.sort((a, b) => a.start - b.start)
  for (let i = 1; i < ranges.length; i++) {
    if (ranges[i].start < ranges[i - 1].end) invalid("overlapping __LINKEDIT tables")
  }
}

function verifySymbolTables(commands, table) {
  const symbols = commands.get(lc.symtab)
  const dynamic = commands.get(lc.dysymtab)
  if (!symbols || !dynamic) invalid("missing symbol tables")
  table(symbols, 8, 16)
  table(symbols, 16)

  let index = 0
  for (const offset of [8, 16, 24]) {
    if (dynamic.readUInt32LE(offset) !== index) invalid("symbol group offset")
    index += dynamic.readUInt32LE(offset + 4)
  }
  if (index !== symbols.readUInt32LE(12)) invalid("symbol count")
  if (dynamic.subarray(32, 56).some((byte) => byte !== 0)) invalid("dylib symbol tables")
  table(dynamic, 56, 4)
  table(dynamic, 64, 8)
  table(dynamic, 72, 8)
}
