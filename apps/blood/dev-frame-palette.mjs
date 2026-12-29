const maxQueryBytes = 256

export const paletteOptions = {
  palette: { type: "boolean", multiple: true },
  "palette-query": { type: "string", multiple: true }
}

export function validatePaletteQuery(values) {
  const queries = values["palette-query"]
  if (queries === undefined) return
  if (!singleFlag(values.worktree) || !singleFlag(values.palette))
    throw new Error("--palette-query requires --worktree --palette.")
  if (!Array.isArray(queries) || queries.length !== 1 || typeof queries[0] !== "string")
    throw new Error("Use --palette-query once with a string.")

  const [query] = queries
  const invalid = !query.trim() || /[\p{Cc}\p{Cs}\u2028\u2029]/u.test(query)
  if (invalid || Buffer.byteLength(query) > maxQueryBytes)
    throw new Error(
      `--palette-query needs nonblank single-line UTF-8 text without controls, up to ${maxQueryBytes} bytes.`
    )
}

function singleFlag(value) {
  if (!Array.isArray(value)) return value === true
  return value.length === 1 && value[0] === true
}
