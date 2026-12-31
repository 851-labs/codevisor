export class Bytes {
  private readonly data: number[] = []

  get length(): number {
    return this.data.length
  }

  u8(...values: number[]): this {
    for (const value of values) this.data.push(value & 255)
    return this
  }

  u16(...values: number[]): this {
    for (const value of values) this.u8(value >> 8, value)
    return this
  }

  u32(...values: number[]): this {
    for (const value of values) this.u16(Math.floor(value / 65536) & 65535, value & 65535)
    return this
  }

  text(value: string): this {
    return this.u8(...Array.from(value, (c) => c.charCodeAt(0)))
  }

  add(other: Bytes): this {
    for (const value of other.data) this.data.push(value)
    return this
  }

  padTo(multiple: number): this {
    while (this.length % multiple !== 0) this.u8(0)
    return this
  }

  sum(): number {
    let sum = 0
    for (let i = 0; i < this.length; i += 4) {
      const word = [0, 1, 2, 3].reduce((all, k) => all * 256 + (this.data[i + k] ?? 0), 0)
      sum = (sum + word) % 2 ** 32
    }
    return sum
  }

  done(): Uint8Array {
    return Uint8Array.from(this.data)
  }
}
