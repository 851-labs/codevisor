export function launchPacket(settings) {
  const assets = settings.assets ?? []
  if (!Array.isArray(assets) || assets.length > 10) throw new Error("Too many attachments")
  const allowance = assets.reduce((size, asset) => {
    const { width, height, rgba } = asset
    if (!rgba) return size
    if (
      !Number.isInteger(width) ||
      width < 1 ||
      width > 320 ||
      !Number.isInteger(height) ||
      height < 1 ||
      height > 280 ||
      typeof rgba !== "string" ||
      rgba.length !== Math.ceil((width * height * 4) / 3) * 4
    )
      throw new Error("Invalid thumbnail")
    return size + rgba.length
  }, 0)
  const crew = settings.bots?.crew
  const extra =
    typeof crew === "string" && crew.length === Math.ceil((608 * 304 * 4) / 3) * 4 && !assets.length
      ? crew.length
      : 0
  const limit = 2 ** 20 + allowance + extra
  const packet = JSON.stringify(settings)
  if (Buffer.byteLength(packet) + 1 < limit) return packet
  if (settings.navigation?.dark_files?.length) {
    const navigation = { ...settings.navigation, dark_files: undefined }
    return launchPacket({ ...settings, navigation })
  }
  throw new Error("Worktree snapshot too large")
}
