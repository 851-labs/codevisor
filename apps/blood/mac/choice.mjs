export function connectionChoice(command, options, values, platform = process.platform) {
  if (values.local === undefined) return undefined
  const explicit = options.filter((opt) => /^--local(?:=|$)/.test(opt))
  if (platform !== "darwin" || command !== "run")
    throw new Error("Local app connections are available with run on macOS.")
  if (explicit.length !== 1 || !["interactive", "read-only"].includes(values.local))
    throw new Error("Choose one --local=read-only or --local=interactive.")
  for (const key of Object.keys(values))
    if (!["local", "light", "dark", "no-build"].includes(key))
      throw new Error("Cannot combine --local with --" + key)
  return values.local
}
