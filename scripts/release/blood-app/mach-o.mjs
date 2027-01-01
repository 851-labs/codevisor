const MACH_O_64 = 0xfeedfacf
const HEADER_BYTES = 32
const COUNT_AT = 16
const SIZE_AT = 20
const LC_SEGMENT_64 = 0x19
const SECTIONS_AT = 72
const SECTION_BYTES = 80

export function commandsOf(file) {
  if (file.length < HEADER_BYTES || file.readUInt32LE(0) !== MACH_O_64) return []
  const commands = []
  let at = HEADER_BYTES
  for (let index = 0; index < file.readUInt32LE(COUNT_AT); index += 1) {
    const size = file.readUInt32LE(at + 4)
    commands.push({ kind: file.readUInt32LE(at), at, size })
    at += size
  }
  return commands
}

export function addCommand(file, command) {
  const end = HEADER_BYTES + file.readUInt32LE(SIZE_AT)
  const room = startOfContents(file) - end
  if (room < command.length)
    throw new Error(
      `The header has room for ${room} bytes, and the command needs ${command.length}`
    )
  command.copy(file, end)
  file.writeUInt32LE(file.readUInt32LE(COUNT_AT) + 1, COUNT_AT)
  file.writeUInt32LE(file.readUInt32LE(SIZE_AT) + command.length, SIZE_AT)
}

function startOfContents(file) {
  const offsets = commandsOf(file)
    .filter(({ kind }) => kind === LC_SEGMENT_64)
    .flatMap(({ at }) => {
      const sections = Array.from({ length: file.readUInt32LE(at + 64) }, (_, index) => index)
      return sections.map((index) =>
        file.readUInt32LE(at + SECTIONS_AT + index * SECTION_BYTES + 48)
      )
    })
  return Math.min(file.length, ...offsets.filter((offset) => offset > 0))
}
