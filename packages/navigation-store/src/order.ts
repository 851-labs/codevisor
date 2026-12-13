export const compareText = (left: string, right: string): number => {
  if (left === right) return 0
  return left < right ? -1 : 1
}

export const compareBy =
  <A>(...keys: ReadonlyArray<(row: A) => string>) =>
  (left: A, right: A): number => {
    for (const key of keys) {
      const order = compareText(key(left), key(right))
      if (order !== 0) return order
    }
    return 0
  }
