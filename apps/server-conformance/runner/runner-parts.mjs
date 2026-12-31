export const runnerPart = (name) =>
  import(new URL(`../../../packages/runner/dist/${name}.js`, import.meta.url).href)
