import { eq } from "drizzle-orm"

import type { CloudQueries } from "./database.js"
import { user } from "./schema.js"

export const lockUser = async (db: CloudQueries, userId: string): Promise<void> => {
  await db.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update")
}
