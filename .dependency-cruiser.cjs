/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  extends: "dependency-cruiser/configs/recommended",
  forbidden: [
    {
      // Override the recommended no-circular rule: ignore cycles that only
      // close through an `import type` edge. These are erased at compile time
      // (e.g. pmcrypto.js barrel <-> submodule type imports) and are not real
      // runtime cycles.
      name: "no-circular",
      severity: "error",
      from: {},
      to: {
        circular: true,
        viaOnly: { dependencyTypesNot: ["type-only"] },
      },
    },
    // @protontech/account's parts, see packages/account/docs/architecture.md
    {
      name: "account-session-imports-no-other-part",
      comment:
        "session/ is the base of @protontech/account: it imports nothing from authorize/, account-sessions/, legacy/ or client/",
      severity: "error",
      from: { path: "^packages/account/src/session/" },
      to: {
        path: "^packages/account/src/(authorize|account-sessions|legacy|client)/",
      },
    },
    {
      name: "account-parts-import-only-session",
      comment:
        "authorize/, account-sessions/ and legacy/ of @protontech/account import only from session/, never from each other or client/",
      severity: "error",
      from: {
        path: "^packages/account/src/(authorize|account-sessions|legacy)/",
      },
      to: {
        path: "^packages/account/src/(authorize|account-sessions|legacy|client)/",
        pathNot: "^packages/account/src/$1/",
      },
    },
    {
      name: "account-test-helpers-only-in-tests",
      comment:
        "packages/account/src/test-helpers.ts is for the unit tests: the package's code must not import it",
      severity: "error",
      from: { path: "^packages/account/", pathNot: "\\.test\\.ts$" },
      to: { path: "^packages/account/src/test-helpers\\.ts$" },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    // Count `import type` edges; several modules are consumed type-only and
    // would otherwise show up as false "orphans".
    tsPreCompilationDeps: true,
    // dist/ is generated build output; oxlint/eslint config files are tooling
    // config, neither belongs in the source dependency graph.
    exclude: "(^|/)(dist|oxlint\\.config\\.ts$|eslint\\.config\\.js$)",
    enhancedResolveOptions: {
      // Honor package.json "exports" maps (workspace packages + subpath deps
      // like openpgp/lightweight are exposed through them).
      exportsFields: ["exports"],
      // "browser"/"types" are needed for deps like openpgp whose subpaths
      // (openpgp/lightweight) are only exposed under those conditions.
      conditionNames: ["import", "require", "browser", "types", "default"],
      extensions: [".ts", ".tsx", ".js", ".jsx", ".d.ts"],
    },
  },
};
