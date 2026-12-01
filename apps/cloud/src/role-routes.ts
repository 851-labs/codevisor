import { Hono } from "hono"

import { requireMachine, type MachineEnv } from "./machine-auth.js"
import { forwardToRealtime } from "./realtime-forward.js"

export const roleRoutes = new Hono<MachineEnv>()

roleRoutes.use("/api/machine/roles", requireMachine)

roleRoutes.get("/api/machine/roles", (c) => forwardToRealtime(c, c.var.machine.userId, "/roles"))
