export function windows(machine = 0x8664, offset = 0x78) {
  const bytes = Buffer.alloc(256 * 1024)
  bytes.write("MZ")
  bytes.writeUInt32LE(offset, 60)
  bytes.write("PE\0\0", offset)
  bytes.writeUInt16LE(machine, offset + 4)
  bytes.writeUInt16LE(1, offset + 6)
  bytes.writeUInt16LE(240, offset + 20)
  bytes.writeUInt16LE(0x22, offset + 22)
  const optional = offset + 24
  bytes.writeUInt16LE(0x20b, optional)
  bytes.writeUInt32LE(0x1000, optional + 16)
  bytes.writeUInt16LE(2, optional + 68)
  const section = optional + 240
  bytes.write(".text", section)
  bytes.writeUInt32LE(0x1000, section + 12)
  bytes.writeUInt32LE(512, section + 16)
  bytes.writeUInt32LE(0x20000, section + 20)
  bytes.writeUInt32LE(0x60000020, section + 36)
  bytes.write("test", 0x20000)
  return bytes
}

export function linux(machine = 62) {
  const bytes = Buffer.alloc(256)
  bytes.set([0x7f, 69, 76, 70, 2, 1, 1])
  bytes.writeUInt16LE(3, 16)
  bytes.writeUInt16LE(machine, 18)
  bytes.writeUInt32LE(1, 20)
  bytes.writeBigUInt64LE(240n, 24)
  bytes.writeBigUInt64LE(64n, 32)
  bytes.writeUInt16LE(64, 52)
  bytes.writeUInt16LE(56, 54)
  bytes.writeUInt16LE(2, 56)
  bytes.writeUInt32LE(1, 64)
  bytes.writeUInt32LE(5, 68)
  bytes.writeBigUInt64LE(256n, 96)
  bytes.writeBigUInt64LE(256n, 104)
  const loader = machine === 62 ? "/lib64/ld-linux-x86-64.so.2" : "/lib/ld-linux-aarch64.so.1"
  bytes.writeUInt32LE(3, 120)
  bytes.writeBigUInt64LE(176n, 128)
  bytes.writeBigUInt64LE(BigInt(loader.length + 1), 152)
  bytes.write(loader, 176)
  return bytes
}

export function mac(machine = 0x0100000c) {
  const bytes = Buffer.alloc(256)
  bytes.writeUInt32LE(0xfeedfacf)
  bytes.writeUInt32LE(machine, 4)
  bytes.writeUInt32LE(2, 12)
  bytes.writeUInt32LE(3, 16)
  bytes.writeUInt32LE(120, 20)
  bytes.writeUInt32LE(0x32, 32)
  bytes.writeUInt32LE(24, 36)
  bytes.writeUInt32LE(1, 40)
  bytes.writeUInt32LE(0x80000028, 56)
  bytes.writeUInt32LE(24, 60)
  bytes.writeBigUInt64LE(192n, 64)
  bytes.writeUInt32LE(0x19, 80)
  bytes.writeUInt32LE(72, 84)
  bytes.write("__TEXT", 88)
  bytes.writeBigUInt64LE(256n, 128)
  bytes.writeUInt32LE(5, 140)
  return bytes
}
