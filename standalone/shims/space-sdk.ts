/* Standalone (self-hosted) replacement for "@hatch/space-sdk".
 *
 * The Muse-hosted build resolves "@hatch/space-sdk" to the Muse runtime
 * SDK. On a VPS there is no Muse runtime, so standalone/build.mjs aliases
 * that import to this file. It implements exactly the surface
 * server/src/actions.ts uses: `z` (Zod), `defineAction`, and the `Ctx` /
 * `ActionsModule` types. Business logic stays in server/src/actions.ts —
 * this shim contains no gym logic.
 */
import { z } from "zod";
import type { BunSQLiteDatabase } from "drizzle-orm/bun-sqlite";

export { z };

/** Drizzle handle plus the `batch` helper the hosted SDK provides.
 *  standalone/server.ts implements batch by executing the statements in
 *  order inside one SQLite transaction. */
export type SpaceDb<TSchema extends Record<string, unknown> = Record<string, never>> =
  BunSQLiteDatabase<TSchema> & {
    batch<T extends readonly unknown[]>(statements: T): Promise<{ [K in keyof T]: Awaited<T[K]> }>;
  };

/** Context handed to every action handler by standalone/server.ts. */
export interface Ctx {
  /** Drizzle database handle (bun:sqlite). The generic mirrors the hosted
   *  SDK call shape `ctx.db<typeof schema>()`. */
  db<TSchema extends Record<string, unknown> = Record<string, never>>(): SpaceDb<TSchema>;
  /** Hosted build invalidates client queries across open clients. The
   *  standalone client invalidates its own queries after each mutation,
   *  so this is a no-op here. */
  invalidateQueries(): void;
}

export interface ActionDefinition<
  TRequestSchema extends z.ZodType = z.ZodType,
  TResponseSchema extends z.ZodType = z.ZodType,
> {
  description: string;
  request: TRequestSchema;
  response: TResponseSchema;
  handler(ctx: Ctx, args: z.output<TRequestSchema>): Promise<z.output<TResponseSchema>>;
}

export type ActionsModule = Record<string, ActionDefinition>;

export function defineAction<
  TRequestSchema extends z.ZodType,
  TResponseSchema extends z.ZodType,
>(
  def: ActionDefinition<TRequestSchema, TResponseSchema>,
): ActionDefinition<TRequestSchema, TResponseSchema> {
  return def;
}
