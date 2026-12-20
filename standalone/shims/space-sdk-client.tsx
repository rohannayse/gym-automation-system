/* Standalone (self-hosted) replacement for "@hatch/space-sdk/client".
 *
 * Implements the three things the React client imports:
 *  - createActionClient: typed RPC proxy POSTing {action, args} to ./actions
 *    (served by standalone/server.ts on the same origin).
 *  - spaceQueryClient: a TanStack Query client that refetches after
 *    mutations, mirroring the hosted SDK behaviour.
 *  - SafeAreaTopScrim: on a plain web page there is no host chrome, so this
 *    renders nothing (the layout already uses safe-area padding).
 */
import { MutationCache, QueryClient } from "@tanstack/react-query";
import type { z } from "zod";

export type ApiResponse<TClient, TAction extends keyof TClient> =
  TClient[TAction] extends (...args: never[]) => Promise<infer R> ? R : never;
export type ApiRequest<TClient, TAction extends keyof TClient> =
  TClient[TAction] extends (args: infer A) => unknown ? A : never;

export class SpaceActionError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "SpaceActionError";
    this.status = status;
  }
}

async function callAction(action: string, args: unknown): Promise<unknown> {
  let res: Response;
  try {
    res = await fetch("actions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, args: args ?? {} }),
    });
  } catch {
    throw new SpaceActionError("Could not reach the server. Check your connection and try again.", 0);
  }
  const body = (await res.json().catch(() => null)) as
    | { result?: unknown; error?: string }
    | null;
  if (!res.ok) {
    throw new SpaceActionError(body?.error ?? `Request failed (${res.status}). Please try again.`, res.status);
  }
  return body?.result;
}

// The generic is the server Actions map type; at runtime every property
// access becomes an RPC call with that action name. The mapped type below
// gives callers the handler's argument/result types.
type ActionClient<TActions> = {
  [K in keyof TActions]: TActions[K] extends {
    request: infer S extends z.ZodType;
    handler: (ctx: never, args: never) => Promise<infer R>;
  }
    ? (args: z.input<S>) => Promise<R>
    : never;
};

export function createActionClient<TActions>(): ActionClient<TActions> {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        if (typeof prop !== "string") return undefined;
        return (args: unknown) => callAction(prop, args);
      },
    },
  ) as ActionClient<TActions>;
}

export const spaceQueryClient = new QueryClient({
  mutationCache: new MutationCache({
    onSuccess: () => {
      void spaceQueryClient.invalidateQueries();
    },
  }),
  defaultOptions: {
    queries: { retry: 1, staleTime: 5_000 },
  },
});

export function SafeAreaTopScrim(_props: { backgroundColor?: string }) {
  return null;
}
