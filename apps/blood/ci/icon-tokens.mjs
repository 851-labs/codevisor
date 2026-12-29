const lexeme =
  /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"(?:\\[\s\S]|[^"\n\\])*"|'(?:\\[\s\S]|[^'\n\\])*'|`(?:\\[\s\S]|[^`\\])*`|\w+|=>|->|==|!=|\?\?|\|\||\?\.|\n|\S/g

export function tokenize(file, source) {
  const stack = [[]]
  const blood = /\.blood$/i.test(file)
  let line = 1
  for (const [text] of source.matchAll(lexeme)) {
    const at = file + ":" + line
    if (text.includes("\n")) line += text.split("\n").length - 1
    if (text === "\n" || text.startsWith("//") || text.startsWith("/*")) continue
    if (")]}".includes(text) && stack.length > 1) {
      stack.pop()
      const root = stack[0]
      const test = blood && stack.length === 1 && text === "}" && root.at(-3)?.text === "test"
      if (test && root.at(-2)?.value != null) root.splice(-3)
      continue
    }

    const token = { at, text }
    stack.at(-1).push(token)
    if (/^["'`]/.test(text)) token.value = decode(text.slice(1, -1))
    if ("([{".includes(text)) {
      token.body = []
      stack.push(token.body)
    }
  }
  return stack[0]
}

function decode(text) {
  const escapes = /\\(?:u\{([\da-fA-F]+)\}|u([\da-fA-F]{4})|U([\da-fA-F]{8})|x([\da-fA-F]{2})|(.))/g
  return text.replace(escapes, (_, scalar, unit, wide, byte, literal) => {
    if (literal) return literal
    const code = Number.parseInt(scalar ?? wide ?? unit ?? byte, 16)
    return String.fromCodePoint(Math.min(code, 0x10ffff))
  })
}

export function* groups(tokens) {
  yield tokens
  for (const token of tokens) if (token.body) yield* groups(token.body)
}

export function parts(tokens) {
  const values = [[]]
  for (const token of tokens) {
    if (token.text === ",") values.push([])
    else values.at(-1).push(token)
  }
  return values
}

const systemAsset =
  /sf[ ._/-]?symbols?|\.symbolset\b|Symbols\.framework|ui_icons\.h|Segoe\s*(?:Fluent\s*Icons|MDL2\s*Assets)|Apple\s*Symbols/i
const nativeSymbol =
  /(?:systemSymbol(?:Name|Image)?|imageWithSymbolConfiguration|NSImageSymbolConfiguration|NSImageName\w*Template|SymbolIcon|FontIcon)/i
const sdkSymbol =
  /^(?:system_symbol(?:_styled)?|icon_symbol|icon_run|IconRun|ui_icons|(?:UI_)?ICON_(?:SYMBOL|MULTICOLOR)|(?:UI_)?FACE_ICON)$/
const privateBytes = /\\x(?:ee\\x[89ab][\da-f]|ef\\x(?:[89][\da-f]|a[0-3]))\\x[89ab][\da-f]/i
const textViews =
  /^(?:text|text_styled|text_box|button|button_box|label|middle_label|compact|truncated)$/

export function checkSystemSymbols(tokens, file, report) {
  const blood = /\.blood$/i.test(file)
  for (const [i, token] of tokens.entries()) {
    if (token.value !== undefined) {
      const value = joinedLiteral(tokens, i)
      if (/\p{Co}/u.test(value) || privateBytes.test(token.text))
        report(token, "Private-use glyph, draw an app-owned mark instead")
      const source = value.match(systemAsset) ?? value.match(nativeSymbol)
      if (source) report(token, "System symbol reference " + source[0])
      continue
    }

    const name = token.text
    if (blood && tokens[i + 1]?.text === "(" && textViews.test(name))
      checkIconText(tokens[i + 1].body, report)
    const label = /^(systemImage|systemName)$/.test(name) && tokens[i + 1]?.text === ":"
    const swiftLabel = label && /\.swift$/i.test(file) && (i === 0 || tokens[i - 1].text === ",")
    const imported = name === "Symbols" && ["import", "<"].includes(tokens[i - 1]?.text)
    if (/^(fromCodePoint|fromCharCode|UnicodeScalar)$/.test(name)) {
      const scalar = Number(tokens[i + 1]?.body?.[0]?.text)
      if (scalar >= 0 && scalar <= 0x10ffff && /\p{Co}/u.test(String.fromCodePoint(scalar)))
        report(token, "Private-use glyph, draw an app-owned mark instead")
    }
    const system = swiftLabel || imported || systemAsset.test(name) || nativeSymbol.test(name)
    if (name === "SF" && tokens[i + 1]?.text === "Symbols") report(token, "SF Symbols import")
    if (system || sdkSymbol.test(name) || (blood && usesDefaultSymbol(tokens, i)))
      report(token, "System symbol API " + name + ", use codevisor_mark")
  }
}

function checkIconText(tokens, report) {
  const index = tokens[0]?.text === "mut" ? 1 : 0
  const args = parts(tokens)
  const key = args[index]?.[0]?.value
  const text = args[index + 1]?.[0]
  if (!/^(icon|symbol|glyph|mark)$/.test(key) || !text?.value) return
  if (/^[\p{S}\p{Extended_Pictographic}][\uFE0E\uFE0F]?$/u.test(text.value))
    report(text, "Text glyph in an icon slot, use codevisor_mark")
}

function joinedLiteral(tokens, i) {
  let value = ""
  while (tokens[i]?.value !== undefined) {
    value += tokens[i++].value
    if (tokens[i]?.text === "+") i++
    if (tokens[i]?.text === "@") i++
  }
  return value
}

function usesDefaultSymbol(tokens, i) {
  const name = tokens[i].text
  const next = tokens[i + 1]
  const owner = tokens[i - 2]?.text
  if (owner === "Kind" && name === "Icon") return true
  if (owner === "icons" && name === "push") return tokens[i - 4]?.text === "decl"
  if (name === "Symbol" && tokens[i - 1]?.text === ".") return true
  if (owner === "kit" && /^(icon_button|checkbox|accordion|select)$/.test(name)) return true
  if (name === "IconSpec" && next?.text === "{") {
    const kind = next.body.findIndex((token) => token.text === "kind")
    const field = next.body
      .slice(kind + 1, kind + 8)
      .map((token) => token.text)
      .join(" ")
    return kind < 0 || !/^: (?:(?:ui \. )?IconKind )?\. (File|Emoji|Prewarm)\b/.test(field)
  }
  if (name !== "icon" && name !== "icon_styled") return false
  if (next?.text !== "(") return owner === "View" || next?.text === "<"
  const arg = parts(next.body)[3] ?? []
  const spec = arg[0]?.binding?.expr ?? arg
  const index = spec[0]?.text === "ui" ? 2 : 0
  return spec[index]?.text !== "IconSpec" || spec[index + 1]?.text !== "{"
}
