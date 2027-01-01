import { createRequire } from "node:module"

const Database = createRequire(import.meta.url)("better-sqlite3")

export default class EagerDatabase extends Database {
  transaction(work) {
    const transaction = super.transaction(work)
    const begin = (...args) => {
      if (this.inTransaction) return transaction(...args)
      return transaction.immediate(...args)
    }
    const { deferred, immediate, exclusive } = transaction
    return Object.assign(begin, { default: begin, deferred, immediate, exclusive })
  }
}
