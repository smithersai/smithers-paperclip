/**
 * Shared Hono environment types for all route handlers.
 *
 * Declares the Variables available on context via c.get()/c.set().
 */

import type { Actor } from "./middleware/auth.js";

export type AppEnv = {
  Variables: {
    actor: Actor;
    companyId: string;
  };
};
