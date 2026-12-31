import { parse } from "@babel/parser"
import { transform } from "sucrase"

const FENCED_CODE = /```(?:[^\n`]*)?\s*\n([\s\S]*?)```/i
const FUNCTION_DECLARATION = /^(?:async\s+)?function(?:\s+([a-zA-Z_$][a-zA-Z0-9_$]*))?\s*\(/
const NOT_A_FUNCTION = "Code must evaluate to a function"
const WRAPPERS = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSInstantiationExpression"
])

export const scriptBody = (code) =>
  transform(calledBody(code), {
    transforms: ["typescript"],
    disableESTransforms: true,
    keepUnusedImports: true
  }).code

const calledBody = (code) => {
  const source = candidateSource(code)
  if (source.length === 0) return ""
  try {
    return parsedBody(source)
  } catch {
    return guessedBody(source.replace(/^export\s+default\s+/, "").trim())
  }
}

const candidateSource = (code) => {
  const trimmed = code.trim()
  return (trimmed.match(FENCED_CODE)?.[1] ?? trimmed).trim()
}

const parsedBody = (source) => {
  const { program } = parse(source, {
    sourceType: "module",
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    allowImportExportEverywhere: true,
    plugins: ["typescript"]
  })
  const statements = program.body.filter((node) => node.type !== "EmptyStatement")
  if (statements.length !== 1) return source
  return statementBody(source, statements[0])
}

const statementBody = (source, statement) => {
  if (statement.type === "ExpressionStatement") {
    if (!isFunctionExpression(unwrapped(statement.expression))) return source
    return callOf(sliceOf(source, statement.expression))
  }
  if (statement.type === "FunctionDeclaration") {
    return statement.id?.name === undefined ? source : callByName(source, statement.id.name)
  }
  if (statement.type === "ExportDefaultDeclaration") {
    return exportedBody(source, statement.declaration)
  }
  return source
}

const exportedBody = (source, declaration) => {
  const text = sliceOf(source, declaration)
  if (declaration.type === "FunctionDeclaration") {
    const name = declaration.id?.name
    return name ? callByName(text, name) : callInPlace(text)
  }
  return isFunctionExpression(unwrapped(declaration)) ? callOf(text) : `return (${text});`
}

const guessedBody = (source) => {
  if (looksLikeArrow(source)) return callOf(source)
  if (!FUNCTION_DECLARATION.test(source)) return source
  const name = source.match(FUNCTION_DECLARATION)?.[1]
  return name === undefined ? callInPlace(source) : callByName(source, name)
}

const looksLikeArrow = (source) =>
  (source.startsWith("async") || source.startsWith("(")) && source.includes("=>")

const isFunctionExpression = (node) =>
  node.type === "ArrowFunctionExpression" || node.type === "FunctionExpression"

const unwrapped = (node) =>
  WRAPPERS.has(node.type) && node.expression ? unwrapped(node.expression) : node

const callOf = (source) =>
  [
    "const __fn = (",
    source,
    ");",
    `if (typeof __fn !== "function") throw new Error(${JSON.stringify(NOT_A_FUNCTION)});`,
    "return await __fn();"
  ].join("\n")

const callByName = (source, name) => [source, `return await ${name}();`].join("\n")

const callInPlace = (source) => `return await (${source})();`

const sliceOf = (source, node) => source.slice(node.start ?? 0, node.end ?? source.length)
