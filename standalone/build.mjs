/* Production build for the self-hosted (VPS / Docker) deployment.
 *
 *   bun run build            (or: bun standalone/build.mjs)
 *
 * Produces:
 *   server/dist/standalone.js   Bun server entrypoint (Docker CMD runs this)
 *   client/dist/index.html      React client shell
 *   client/dist/assets/*        Hashed JS/CSS bundles
 *
 * The client and server source import "@hatch/space-sdk" (the Muse-hosted
 * runtime). This build aliases those imports to the local shims in
 * standalone/shims/, which implement the same contract over plain HTTP +
 * bun:sqlite. No business logic is duplicated or changed.
 */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import tailwind from "bun-plugin-tailwind";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const shims = join(root, "standalone", "shims");

const aliasPlugin = {
  name: "space-sdk-alias",
  setup(build) {
    // The hosted client imports actionFields as a Bun macro
    // (`with { type: "macro" }`), which only exists in the Muse runtime.
    // Strip the macro attribute so the import resolves to the local shim.
    build.onLoad({ filter: /\.(tsx?|jsx?)$/ }, async (args) => {
      const text = readFileSync(args.path, "utf8");
      if (!text.includes('type: "macro"')) return undefined;
      return {
        contents: text.replace(/\s*with\s*\{\s*type:\s*"macro"\s*\}/g, ""),
        loader: args.path.endsWith(".tsx") ? "tsx" : "ts",
      };
    });
    build.onResolve({ filter: /^@hatch\/space-sdk$/ }, () => ({
      path: join(shims, "space-sdk.ts"),
    }));
    build.onResolve({ filter: /^@hatch\/space-sdk\/client$/ }, () => ({
      path: join(shims, "space-sdk-client.tsx"),
    }));
    build.onResolve({ filter: /^@hatch\/space-sdk\/fields$/ }, () => ({
      path: join(shims, "fields.ts"),
    }));
  },
};

function fail(label, result) {
  for (const log of result.logs) console.error(log);
  throw new Error(`${label} build failed`);
}

/* ---- server: standalone/server.ts -> server/dist/standalone.js ---- */
mkdirSync(join(root, "server", "dist"), { recursive: true });
const serverBuild = await Bun.build({
  entrypoints: [join(root, "standalone", "server.ts")],
  outdir: join(root, "server", "dist"),
  naming: "standalone.js",
  target: "bun",
  format: "esm",
  minify: false,
  sourcemap: "none",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [aliasPlugin],
});
if (!serverBuild.success) fail("server", serverBuild);
const standaloneJs = join(root, "server", "dist", "standalone.js");
if (!existsSync(standaloneJs)) throw new Error(`Missing ${standaloneJs} after build`);
console.log(`✓ server/dist/standalone.js (${(readFileSync(standaloneJs).length / 1024).toFixed(0)} KB)`);

/* ---- client: client/src/main.tsx -> client/dist/assets/* ---- */
const clientDist = join(root, "client", "dist");
rmSync(clientDist, { recursive: true, force: true });
mkdirSync(join(clientDist, "assets"), { recursive: true });
const clientBuild = await Bun.build({
  entrypoints: [join(root, "client", "src", "main.tsx")],
  outdir: join(clientDist, "assets"),
  naming: "[name]-[hash].[ext]",
  target: "browser",
  format: "esm",
  minify: true,
  sourcemap: "none",
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  plugins: [aliasPlugin, tailwind],
});
if (!clientBuild.success) fail("client", clientBuild);

const js = clientBuild.outputs.find((o) => o.path.endsWith(".js"));
const css = clientBuild.outputs.find((o) => o.path.endsWith(".css"));
if (!js) throw new Error("Client JS bundle was not produced");
const jsName = js.path.split("/").pop();
const cssName = css ? css.path.split("/").pop() : null;
for (const o of clientBuild.outputs) {
  console.log(`✓ client/dist/assets/${o.path.split("/").pop()} (${(o.size / 1024).toFixed(0)} KB)`);
}

const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <meta name="color-scheme" content="light dark" />
    <meta name="description" content="Gym member automation: QR sign-up, member CRM, WhatsApp renewal reminders with UPI payment links." />
    <link rel="icon" href="data:," />
    <title>Gym Automation System</title>
    ${cssName ? `<link rel="stylesheet" href="./assets/${cssName}" />` : ""}
  </head>
  <body>
    <div data-generated-space-root="" class="hatch-space-root"></div>
    <script type="module" src="./assets/${jsName}"></script>
  </body>
</html>
`;
writeFileSync(join(clientDist, "index.html"), html);
console.log("✓ client/dist/index.html");
console.log("Build complete. Start with: bun run server/dist/standalone.js");
