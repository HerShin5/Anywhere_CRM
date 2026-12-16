#!/usr/bin/env node
// Ensure-baseline guard (see docs/schema-migrations.md).
//
// Why: backend schema changes historically landed as new ensure*Schema /
// ensureColumn / ensureIndex calls that run at startup or in
// migrateMysqlSchema(). That is frozen: new tables/columns must go through a
// formal, versioned migration instead. This script counts the existing
// ensure/DDL surface in backend/src (non-test) and fails CI when any count
// differs from scripts/ensure-baseline.json, so adding (or removing) schema
// DDL is always a deliberate, reviewed baseline change in the same commit.
//
// The counting/comparison logic below is pure (strings in, numbers out) and
// unit-tested in check-ensure-baseline.test.mjs; only collectSources() and
// main() touch the filesystem.
//
// Usage:
//   node scripts/check-ensure-baseline.mjs           # check (CI)
//   node scripts/check-ensure-baseline.mjs --json    # print current metrics
//   node scripts/check-ensure-baseline.mjs --update  # rewrite baseline
//     (--update is only for reviewed changes: a decrease from deleting
//      ensure code, or an approved exception documented in
//      docs/schema-migrations.md and AGENTS.md. Never to silence CI.)

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCHEMA_ENSURE_DEF = /\bfunction\s+ensure\w*(?:Schema|Tables|Indexes)\s*\(/g;
const SCHEMA_ENSURE_CALL =
  /\bensure\w*(?:Schema|Tables|Indexes|Projection)\s*\(/g;
const DDL_HELPER = /\bensure\w*(?:Column|Index|Constraint|ForeignKey)\s*\(/g;
const DDL_HELPER_DEF =
  /\bfunction\s+ensure\w*(?:Column|Index|Constraint|ForeignKey)\s*\(/g;
const CREATE_TABLE = /\bCREATE TABLE IF NOT EXISTS\b/gi;
const ALTER_TABLE = /\bALTER TABLE\b/gi;

function countMatches(text, pattern) {
  return [...text.matchAll(pattern)].length;
}

/** Pure: is this repo-relative path part of the counted ensure surface? */
export function isCountedSourcePath(path) {
  const normalized = path.replaceAll("\\", "/");
  return (
    normalized.startsWith("backend/src/") &&
    normalized.endsWith(".ts") &&
    !normalized.endsWith("-test.ts")
  );
}

/**
 * Pure: count the ensure/DDL metrics for a list of { path, text } sources.
 * Call-site metrics exclude the function definitions themselves.
 */
export function countEnsureMetrics(sources) {
  const metrics = {
    schemaEnsureDefinitions: 0,
    schemaEnsureCallSites: 0,
    ddlHelperCallSites: 0,
    createTableIfNotExists: 0,
    alterTableStatements: 0,
  };
  for (const { text } of sources) {
    const definitions = countMatches(text, SCHEMA_ENSURE_DEF);
    metrics.schemaEnsureDefinitions += definitions;
    metrics.schemaEnsureCallSites +=
      countMatches(text, SCHEMA_ENSURE_CALL) - definitions;
    metrics.ddlHelperCallSites +=
      countMatches(text, DDL_HELPER) - countMatches(text, DDL_HELPER_DEF);
    metrics.createTableIfNotExists += countMatches(text, CREATE_TABLE);
    metrics.alterTableStatements += countMatches(text, ALTER_TABLE);
  }
  return metrics;
}

/** Pure: list of { metric, baseline, current } where the two differ. */
export function diffMetrics(baseline, current) {
  const keys = new Set([...Object.keys(baseline), ...Object.keys(current)]);
  return [...keys]
    .sort()
    .filter((key) => baseline[key] !== current[key])
    .map((key) => ({
      metric: key,
      baseline: baseline[key] ?? null,
      current: current[key] ?? null,
    }));
}

function collectSources(root) {
  const srcDir = join(root, "backend", "src");
  const sources = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const rel = relative(root, full);
        if (isCountedSourcePath(rel)) {
          sources.push({ path: rel, text: readFileSync(full, "utf8") });
        }
      }
    }
  };
  walk(srcDir);
  return sources;
}

function main(argv) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const root = resolve(scriptDir, "..");
  const baselinePath = join(scriptDir, "ensure-baseline.json");
  const current = countEnsureMetrics(collectSources(root));

  if (argv.includes("--json")) {
    console.log(JSON.stringify(current, null, 2));
    return 0;
  }
  if (argv.includes("--update")) {
    const baseline = {
      scope:
        "backend/src/**/*.ts excluding *-test.ts; see docs/schema-migrations.md",
      metrics: current,
    };
    writeFileSync(baselinePath, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`ensure baseline updated: ${JSON.stringify(current)}`);
    console.log(
      "Reminder: baseline changes need a reviewed reason in AGENTS.md " +
        "(decrease from removing ensure code, or an approved exception)."
    );
    return 0;
  }

  const baseline = JSON.parse(readFileSync(baselinePath, "utf8")).metrics;
  const diffs = diffMetrics(baseline, current);
  if (diffs.length === 0) {
    console.log(
      `ensure baseline OK: ${JSON.stringify(current)} ` +
        "(frozen; new tables/columns go through formal migrations, " +
        "see docs/schema-migrations.md)"
    );
    return 0;
  }
  console.error("ensure baseline mismatch (schema ensure surface changed):");
  for (const { metric, baseline: was, current: now } of diffs) {
    console.error(`  ${metric}: baseline=${was} current=${now}`);
  }
  console.error(
    "New tables/columns/indexes must use a formal versioned migration " +
      "(docs/schema-migrations.md), not a new ensure* call. If this change " +
      "is a reviewed removal or approved exception, run " +
      "`node scripts/check-ensure-baseline.mjs --update` in the same " +
      "commit and record the reason in AGENTS.md."
  );
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
