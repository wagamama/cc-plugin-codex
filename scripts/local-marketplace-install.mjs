#!/usr/bin/env node

/**
 * Copyright 2026 Sendbird, Inc.
 * SPDX-License-Identifier: Apache-2.0
 */

import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolvePluginDataRoot } from "./lib/codex-paths.mjs";
import { PLUGIN_NAME } from "./lib/plugin-identity.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const PACKAGE_ROOT = path.resolve(SCRIPT_DIR, "..");
const DEFAULT_LOCAL_MARKETPLACE_NAME = "local-dev";
const DEFAULT_LOCAL_MARKETPLACE_DIR = path.join(resolvePluginDataRoot(), "local-marketplace");
const MARKETPLACE_MANIFEST_PATH = path.join(".agents", "plugins", "marketplace.json");
const MARKETPLACE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SKIPPED_COPY_SEGMENTS = new Set([".git", ".worktrees", "node_modules"]);

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function resolveEnvPath(name, fallback) {
  const value = process.env[name]?.trim();
  return path.resolve(value || fallback);
}

function resolveEnvName(name, fallback) {
  return process.env[name]?.trim() || fallback;
}

function validateMarketplaceName(name) {
  if (!MARKETPLACE_NAME_PATTERN.test(name) || name.includes("..")) {
    throw new Error(
      `Invalid local marketplace name: ${name}. Use letters, numbers, dots, underscores, or hyphens, starting with a letter or number.`
    );
  }
  return name;
}

function isPathWithin(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function normalizePackageFileEntry(relativePath) {
  if (typeof relativePath !== "string" || relativePath.trim() === "") {
    throw new Error("package.json files entries must be non-empty strings.");
  }

  const normalized = path.normalize(relativePath);
  if (path.isAbsolute(normalized) || normalized === ".." || normalized.startsWith(`..${path.sep}`)) {
    throw new Error(`Refusing to copy package file outside the project: ${relativePath}`);
  }
  return normalized;
}

function shouldCopySource(sourcePath, marketplaceRoot) {
  if (isPathWithin(marketplaceRoot, sourcePath)) {
    return false;
  }

  const relative = path.relative(PACKAGE_ROOT, sourcePath);
  return !relative.split(path.sep).some((segment) => SKIPPED_COPY_SEGMENTS.has(segment));
}

function copyPackageFiles(pluginRoot, marketplaceRoot) {
  const packageJson = readJson(path.join(PACKAGE_ROOT, "package.json"));
  if (!Array.isArray(packageJson.files)) {
    throw new Error("package.json must include a files array for local marketplace snapshots.");
  }

  fs.rmSync(pluginRoot, { recursive: true, force: true });
  fs.mkdirSync(pluginRoot, { recursive: true });

  for (const entry of packageJson.files) {
    const relativePath = normalizePackageFileEntry(entry);
    const sourcePath = path.join(PACKAGE_ROOT, relativePath);
    if (!fs.existsSync(sourcePath)) {
      continue;
    }

    const destinationPath = path.join(pluginRoot, relativePath);
    fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
    fs.cpSync(sourcePath, destinationPath, {
      recursive: true,
      force: true,
      filter: (source) => shouldCopySource(source, marketplaceRoot),
    });
  }
}

function buildMarketplaceManifest(marketplaceName) {
  return {
    name: marketplaceName,
    interface: {
      displayName: "Local Dev Plugins",
    },
    plugins: [
      {
        name: PLUGIN_NAME,
        source: {
          source: "local",
          path: `./plugins/${PLUGIN_NAME}`,
        },
        policy: {
          installation: "AVAILABLE",
          authentication: "ON_USE",
        },
        category: "Coding",
      },
    ],
  };
}

function prepareLocalMarketplace() {
  const marketplaceName = validateMarketplaceName(
    resolveEnvName("CC_PLUGIN_CODEX_LOCAL_MARKETPLACE_NAME", DEFAULT_LOCAL_MARKETPLACE_NAME)
  );
  const marketplaceRoot = resolveEnvPath(
    "CC_PLUGIN_CODEX_LOCAL_MARKETPLACE_DIR",
    DEFAULT_LOCAL_MARKETPLACE_DIR
  );
  const pluginRoot = path.join(marketplaceRoot, "plugins", PLUGIN_NAME);

  copyPackageFiles(pluginRoot, marketplaceRoot);
  writeJson(
    path.join(marketplaceRoot, MARKETPLACE_MANIFEST_PATH),
    buildMarketplaceManifest(marketplaceName)
  );

  return { marketplaceName, marketplaceRoot };
}

function runManagedInstaller({ marketplaceName, marketplaceRoot }) {
  const env = { ...process.env };
  delete env.CC_PLUGIN_CODEX_MARKETPLACE_REF;
  delete env.CC_PLUGIN_CODEX_MARKETPLACE_SPARSE_PATHS;
  env.CC_PLUGIN_CODEX_MARKETPLACE_NAME = marketplaceName;
  env.CC_PLUGIN_CODEX_MARKETPLACE_SOURCE = marketplaceRoot;

  const result = spawnSync(process.execPath, [path.join(SCRIPT_DIR, "installer-cli.mjs"), "install"], {
    cwd: PACKAGE_ROOT,
    env,
    encoding: "utf8",
  });

  if (result.stdout) {
    process.stdout.write(result.stdout);
  }
  if (result.stderr) {
    process.stderr.write(result.stderr);
  }
  if (result.error) {
    console.error(`Failed to run Codex marketplace installer: ${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function main() {
  const localMarketplace = prepareLocalMarketplace();
  console.log(`Prepared local Codex marketplace snapshot at ${localMarketplace.marketplaceRoot}.`);

  const status = runManagedInstaller(localMarketplace);
  if (status !== 0) {
    process.exit(status);
  }

  console.log("Installed cc from the local marketplace snapshot.");
  console.log("Restart Codex if hook feature gates were newly enabled, then run `$cc:setup`.");
}

try {
  main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
