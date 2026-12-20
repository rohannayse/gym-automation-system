/* Standalone replacement for the "@hatch/space-sdk/fields" macro.
 *
 * In the Muse-hosted build, `actionFields<typeof Actions>()` is a Bun macro
 * that expands to per-field input attributes (maxLength, min/max, required…)
 * derived from the server Zod schemas. Macros cannot run against the shim,
 * so the standalone build aliases the import here: every field access
 * returns an empty attribute object, and the server still enforces every
 * limit with the same Zod schemas (validation errors are shown in the UI).
 * Inputs keep their explicit type/inputMode/aria-label attributes.
 */
type FieldAttrs = Record<string, string | number | boolean>;

const fieldProxy: unknown = new Proxy(
  {},
  {
    get: (_target, prop) => {
      if (prop === Symbol.iterator || prop === "then") return undefined;
      return fieldProxy;
    },
    ownKeys: () => [],
    getOwnPropertyDescriptor: () => undefined,
  },
);

export function actionFields<TActions>(): {
  [K in keyof TActions]: Record<string, FieldAttrs>;
} {
  return fieldProxy as { [K in keyof TActions]: Record<string, FieldAttrs> };
}
