// Unit tests for the pure counting/comparison logic in
// check-ensure-baseline.mjs. Run: node --test scripts/check-ensure-baseline.test.mjs
import assert from "node:assert/strict";
import test from "node:test";

import {
  countEnsureMetrics,
  diffMetrics,
  isCountedSourcePath,
} from "./check-ensure-baseline.mjs";

test("counts schema ensure definitions and call sites separately", () => {
  const metrics = countEnsureMetrics([
    {
      path: "backend/src/a.ts",
      text: [
        "export async function ensureFooSchema(pool) {}",
        "async function ensureBarTables(pool) {}",
        "await ensureFooSchema(pool);",
        "await ensureIamBusinessTenantProjection(pool);",
      ].join("\n"),
    },
  ]);
  assert.equal(metrics.schemaEnsureDefinitions, 2);
  // Two calls; the two definitions are not counted as call sites, and the
  // *Projection migration entry point counts as a schema call site.
  assert.equal(metrics.schemaEnsureCallSites, 2);
});

test("counts DDL helper call sites, not their definitions", () => {
  const metrics = countEnsureMetrics([
    {
      path: "backend/src/a.ts",
      text: [
        "async function ensureColumn(pool, t, c, d) {}",
        'await ensureColumn(pool, "t", "c", "INT");',
        'await ensureKbIndex(pool, "t", "idx", "c");',
        'await ensureUniqueIndex(pool, "t", "uk", ["c"]);',
      ].join("\n"),
    },
  ]);
  assert.equal(metrics.ddlHelperCallSites, 3);
});

test("counts CREATE TABLE IF NOT EXISTS and ALTER TABLE statements", () => {
  const metrics = countEnsureMetrics([
    {
      path: "backend/src/a.ts",
      text: [
        "await pool.query(`CREATE TABLE IF NOT EXISTS a (id INT)`);",
        "await pool.query(`create table if not exists b (id INT)`);",
        "await pool.query(`ALTER TABLE a ADD COLUMN c INT`);",
        // Plain CREATE TABLE (snapshot SQL style) is not the ensure surface.
        "const snapshot = 'CREATE TABLE c (id INT)';",
      ].join("\n"),
    },
  ]);
  assert.equal(metrics.createTableIfNotExists, 2);
  assert.equal(metrics.alterTableStatements, 1);
});

test("pure-logic ensure* helpers are not schema surface", () => {
  const metrics = countEnsureMetrics([
    {
      path: "backend/src/a.ts",
      text: "ensureProspectVerificationReport(x); ensureSiteCollections(store);",
    },
  ]);
  assert.deepEqual(metrics, {
    schemaEnsureDefinitions: 0,
    schemaEnsureCallSites: 0,
    ddlHelperCallSites: 0,
    createTableIfNotExists: 0,
    alterTableStatements: 0,
  });
});

test("only non-test backend/src TypeScript files are counted", () => {
  assert.equal(isCountedSourcePath("backend/src/mysql-store.ts"), true);
  assert.equal(isCountedSourcePath("backend/src/iam/iam-foundation.ts"), true);
  assert.equal(isCountedSourcePath("backend/src/foo-test.ts"), false);
  assert.equal(isCountedSourcePath("frontend/src/app.ts"), false);
  assert.equal(isCountedSourcePath("backend/schema.mysql.sql"), false);
});

test("diffMetrics reports only changed metrics", () => {
  assert.deepEqual(diffMetrics({ a: 1, b: 2 }, { a: 1, b: 3 }), [
    { metric: "b", baseline: 2, current: 3 },
  ]);
  assert.deepEqual(diffMetrics({ a: 1 }, { a: 1 }), []);
});
