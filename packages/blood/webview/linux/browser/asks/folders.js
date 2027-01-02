const sendWithFolders = ({ target, formData }) => {
  for (const input of target.elements) {
    if (!input.webkitdirectory || !formData.has(input.name)) continue
    const files = [...input.files]
    if (files.some((file) => file.webkitRelativePath === "")) continue
    formData.delete(input.name)
    for (const file of files) formData.append(input.name, file, file.webkitRelativePath)
  }
}

const paths = JSON.parse(text)
const isSingle = paths.length === 1
const own = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "files")
const isThis = (files) =>
  files.length === (isSingle ? 2 : paths.length) && paths.every((path, i) => path.endsWith(`/${files[i].name}`))
const keepFirst = (input, files) => {
  const transfer = new DataTransfer()
  transfer.items.add(files[0])
  own.set.call(input, transfer.files)
  return own.get.call(input)
}
const get = new Proxy(Reflect.get(own, "get"), {
  apply(read, input, given) {
    const files = Reflect.apply(read, input, given)
    if (files === null || !input.webkitdirectory || !isThis(files)) return files
    Object.defineProperty(HTMLInputElement.prototype, "files", own)
    const all = isSingle ? keepFirst(input, files) : files
    paths.forEach((value, i) => Object.defineProperty(all[i], "webkitRelativePath", { value, configurable: true }))
    return all
  }
})
Object.defineProperty(HTMLInputElement.prototype, "files", { ...own, get })

window.addEventListener("formdata", sendWithFolders, { capture: true })
