// @ts-check
// .dependency-cruiser.cjs — Epic E3 deep-module & acyclic DAG ratchet.
// Advance ACTIVE_WAVE from 1 -> 2 -> 3 as Waves 1..3 land.

const PACKAGES_ROOT = "src";
const ACTIVE_WAVE = 3; // 1 = E31 | 2 = E32 | 3 = E33 (global, zero legacy scope)
const R = PACKAGES_ROOT;
const PACKAGE_INTERNALS = `^${R}/[^/]+/[^/]+/`;

const WAVE_SCOPES = {
  1: `^${R}/(core|store|git-intel|cli)/`,
  2: `^${R}/(core|store|git-intel|observers|daemon|cli|surfaces)/`,
  3: `^${R}/([^/]+)/`,
};
const ACTIVE_PKG_RE = WAVE_SCOPES[ACTIVE_WAVE];
const ACTIVE_INTERNALS_RE =
  ACTIVE_WAVE === 3
    ? PACKAGE_INTERNALS
    : `${ACTIVE_PKG_RE}[^/]+/`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // --- 1. Deep-module entrypoint boundaries (Rule 1 fixed with ^src/[^/]+/) ---
    {
      name: "entrypoint-boundary-from-app",
      comment:
        "Code outside any depth-2 package (root files, flat src/*.ts files, scripts, bin, root test/) may import only depth-2 entrypoints, never subfolders.",
      severity: "error",
      from: { pathNot: `^${R}/[^/]+/` },
      to: { path: ACTIVE_INTERNALS_RE },
    },
    {
      name: "entrypoint-boundary-across-packages",
      comment:
        "A package's internals import each other freely, but cross-package imports into active E3 packages must target depth-2 entrypoints only.",
      severity: "error",
      from: { path: `^${R}/([^/]+)/`, pathNot: `^${R}/[^/]+/tests/` },
      to: { path: ACTIVE_INTERNALS_RE, pathNot: `^${R}/$1/` },
    },
    {
      name: "tests-through-entrypoints",
      comment:
        "Co-located package tests exercise only depth-2 entrypoints and their own tests/ fixtures.",
      severity: "error",
      from: { path: `^${R}/([^/]+)/tests/` },
      to: { path: ACTIVE_INTERNALS_RE, pathNot: `^${R}/$1/tests/` },
    },
    {
      name: "tests-folder-is-private",
      comment: "Package tests/ folders are unreachable from production code.",
      severity: "error",
      from: { pathNot: `(^${R}/[^/]+/tests/|^test/)` },
      to: { path: `^${R}/[^/]+/tests/` },
    },

    // --- 2. Acyclic graph ratchet ---
    {
      name: "no-circular",
      comment: "Zero dependency cycles across active E3 packages (global in Wave 3).",
      severity: "error",
      from: ACTIVE_WAVE === 3 ? {} : { path: `(${ACTIVE_PKG_RE}|^packages/acp-contract/)` },
      to: { circular: true },
    },

    // --- 3. Flat zero-dep leaf & browser-safe core ---
    {
      name: "acp-contract-zero-deps",
      severity: "error",
      from: { path: "^packages/acp-contract/" },
      to: { pathNot: "^packages/acp-contract/" },
    },
    {
      name: "core-index-browser-safe",
      comment:
        "src/core/index.ts and src/core/lib/** must remain 100% browser-safe (0 node:*, 0 bun:*, 0 electron, 0 sibling packages).",
      severity: "error",
      from: { path: `^${R}/core/(index\\.ts|lib/)` },
      to: { pathNot: `^${R}/core/(index\\.ts|lib/)` },
    },
    {
      name: "core-crypto-only-node-crypto",
      comment: "src/core/crypto.ts may import only node:crypto and pure src/core/ internals.",
      severity: "error",
      from: { path: `^${R}/core/crypto\\.ts$` },
      to: { pathNot: `(^${R}/core/(index\\.ts|lib/)|^(?:node:)?crypto$)` },
    },

    // --- 4. Strict 7-module acyclic layering matrix ---
    {
      name: "layer-store-deps",
      severity: "error",
      from: { path: `^${R}/store/` },
      to: { path: `^${R}/(git-intel|observers|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-git-intel-deps",
      severity: "error",
      from: { path: `^${R}/git-intel/` },
      to: { path: `^${R}/(observers|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-observers-deps",
      severity: "error",
      from: { path: `^${R}/observers/` },
      to: { path: `^${R}/(git-intel|daemon|cli|surfaces)/` },
    },
    {
      name: "layer-daemon-deps",
      severity: "error",
      from: { path: `^${R}/daemon/` },
      to: { path: `^${R}/(cli|surfaces)/` },
    },
    {
      name: "daemon-client-no-sqlite-or-server",
      severity: "error",
      from: { path: `^${R}/daemon/(?:client|lib/client-autostart)\\.ts$` },
      to: {
        path: `(^bun:sqlite$|^${R}/(store|git-intel|observers)/|^${R}/daemon/index\\.ts$|^${R}/daemon/lib/(?!client-autostart\\.ts$))`,
      },
    },
    {
      name: "layer-cli-no-surfaces",
      severity: "error",
      from: { path: `^${R}/cli/` },
      to: { path: `^${R}/surfaces/` },
    },

    // --- 5. Surface isolation & mutually forbidden opencode <-> gui cross-imports ---
    {
      name: "surfaces-opencode-narrow-deps",
      severity: "error",
      from: { path: `^${R}/surfaces/(opencode\\.ts|lib/opencode/)` },
      to: {
        path: `(^bun:sqlite$|^${R}/(store|git-intel|observers|cli)/|^${R}/daemon/index\\.ts$|^${R}/core/crypto\\.ts$|^${R}/surfaces/(?:gui[^/]*\\.tsx?|lib/gui/))`,
      },
    },
    {
      name: "surfaces-gui-narrow-deps",
      severity: "error",
      from: { path: `^${R}/surfaces/(?:gui[^/]*\\.tsx?|lib/gui/)` },
      to: {
        path: `(^bun:sqlite$|^electron$|(?:^|/)@opentui/|^${R}/(store|git-intel|observers|daemon|cli)/|^${R}/core/crypto\\.ts$|^${R}/surfaces/(opencode\\.ts|lib/opencode/))`,
      },
    },
    {
      name: "surfaces-gui-renderer-no-node-core",
      comment:
        "Browser GUI renderer files (all src/surfaces/gui*.ts(x) and src/surfaces/lib/gui/** except main-bridge.ts) forbid Node core modules (bare or node:*).",
      severity: "error",
      from: { path: `^${R}/surfaces/(?:gui[^/]*\\.tsx?|lib/gui/(?!main-bridge\\.ts$).*)` },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "surfaces-opencode-type-only",
      comment: "src/surfaces/opencode.ts and lib/opencode/** must keep @opencode/* imports strictly type-only.",
      severity: "error",
      from: { path: `^${R}/surfaces/(opencode\\.ts|lib/opencode/)` },
      to: { path: "(?:^|/)@opencode/", dependencyTypesNot: ["type-only"] },
    },
    {
      name: "no-opencode-runtime-in-backend",
      severity: "error",
      from: { path: `^${R}/(core|store|git-intel|observers|daemon|cli)/` },
      to: { path: "(?:^|/)@opencode/", dependencyTypesNot: ["type-only"] },
    },
  ],
  options: {
    cache: false,
    tsPreCompilationDeps: "specify",
    doNotFollow: { path: ["node_modules", "^bun:", "^electron$"] },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs", ".json"],
    },
  },
};
