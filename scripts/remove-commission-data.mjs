#!/usr/bin/env node
/**
 * 提成功能彻底删除——生产数据清理脚本（2026-12-11 大哥拍板）。
 *
 * 做什么（只碰提成相关对象，绝不碰订单/客户/单据/商机）：
 * 1. DROP 提成 7 张表：commission_products / commission_rules /
 *    monthly_sales_records / sales_record_audits /
 *    commission_calculations / commission_items / commission_exports
 * 2. 删除权限绑定与临时授权里的 commission.read / commission.manage
 * 3. 审批流 business_type='commission' 改为 'custom'（单据三方审批保留，
 *    只去掉提成审批类型；历史审批实例不删，只改类型标签）
 *
 * 安全口径：
 * - 默认 dry-run：只打印各表行数与将执行的动作，不写库。
 * - 真执行必须显式传 --execute --confirm=REMOVE-COMMISSION。
 * - 执行前协调方必须先做数据库备份并记录行数（本脚本会打印行数留档）。
 * - 幂等：表不存在/绑定已删时重复执行无副作用；代码侧已移除建表与
 *   种子，重启不会复活。
 * - 连接串只从环境变量 DATABASE_URL / MYSQL_URL 读，不写死、不打印。
 *
 * 用法：
 *   DATABASE_URL=mysql://... node scripts/remove-commission-data.mjs
 *   DATABASE_URL=mysql://... node scripts/remove-commission-data.mjs --execute --confirm=REMOVE-COMMISSION
 */
import mysql from "mysql2/promise";

const COMMISSION_TABLES = [
  "commission_items",
  "commission_calculations",
  "commission_exports",
  "sales_record_audits",
  "monthly_sales_records",
  "commission_rules",
  "commission_products"
];

const args = new Set(process.argv.slice(2));
const execute = args.has("--execute");
const confirmed = args.has("--confirm=REMOVE-COMMISSION");
if (execute && !confirmed) {
  console.error("拒绝执行：真删除必须同时传 --execute --confirm=REMOVE-COMMISSION（先 dry-run 看行数，并确认已备份）。");
  process.exit(2);
}

const url = process.env.DATABASE_URL || process.env.MYSQL_URL;
if (!url) {
  console.error("缺少 DATABASE_URL / MYSQL_URL 环境变量，无法连接数据库。");
  process.exit(2);
}

const pool = mysql.createPool({ uri: url, connectionLimit: 2 });

async function tableExists(name) {
  const [rows] = await pool.query(
    "SELECT COUNT(*) AS n FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ?",
    [name]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function columnExists(table, column) {
  const [rows] = await pool.query(
    "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?",
    [table, column]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function countRows(sql, params = []) {
  const [rows] = await pool.query(sql, params);
  return Number(rows[0]?.n || 0);
}

try {
  console.log(execute ? "== 执行模式（将删除提成数据）==" : "== dry-run（只报行数，不写库）==");

  // 1) 提成表行数（删前留档）
  const existingTables = [];
  for (const table of COMMISSION_TABLES) {
    if (await tableExists(table)) {
      existingTables.push(table);
      console.log(`表 ${table}: ${await countRows(`SELECT COUNT(*) AS n FROM \`${table}\``)} 行`);
    } else {
      console.log(`表 ${table}: 不存在（已清理或从未创建）`);
    }
  }

  // 2) 权限绑定/临时授权
  const bindingTargets = [
    ["role_permission_bindings", "permission_code"],
    ["member_permission_grants", "permission_code"]
  ];
  for (const [table, column] of bindingTargets) {
    if (await tableExists(table) && await columnExists(table, column)) {
      const n = await countRows(
        `SELECT COUNT(*) AS n FROM \`${table}\` WHERE \`${column}\` IN ('commission.read', 'commission.manage')`
      );
      console.log(`${table} 提成权限绑定: ${n} 行`);
    } else {
      console.log(`${table}: 不存在或无 ${column} 列，跳过`);
    }
  }

  // 3) 审批类型
  const approvalTargets = ["approval_workflow_definitions", "approval_instances", "approval_delegations"];
  for (const table of approvalTargets) {
    if (await tableExists(table) && await columnExists(table, "business_type")) {
      const n = await countRows(`SELECT COUNT(*) AS n FROM \`${table}\` WHERE business_type = 'commission'`);
      console.log(`${table} business_type='commission': ${n} 行（将改 'custom'）`);
    } else {
      console.log(`${table}: 不存在或无 business_type 列，跳过`);
    }
  }

  if (!execute) {
    console.log("dry-run 结束，未写库。确认已备份后加 --execute --confirm=REMOVE-COMMISSION 执行。");
  } else {
    for (const [table, column] of bindingTargets) {
      if (await tableExists(table) && await columnExists(table, column)) {
        const [result] = await pool.query(
          `DELETE FROM \`${table}\` WHERE \`${column}\` IN ('commission.read', 'commission.manage')`
        );
        console.log(`已删 ${table} 提成权限绑定 ${result.affectedRows} 行`);
      }
    }
    for (const table of approvalTargets) {
      if (await tableExists(table) && await columnExists(table, "business_type")) {
        const [result] = await pool.query(
          `UPDATE \`${table}\` SET business_type = 'custom' WHERE business_type = 'commission'`
        );
        console.log(`已改 ${table} 审批类型 ${result.affectedRows} 行`);
      }
    }
    for (const table of existingTables) {
      await pool.query(`DROP TABLE IF EXISTS \`${table}\``);
      console.log(`已 DROP 表 ${table}`);
    }
    // 删后复核
    for (const table of COMMISSION_TABLES) {
      console.log(`复核表 ${table}: ${await tableExists(table) ? "仍存在！" : "已不存在"}`);
    }
    console.log("提成数据清理完成。订单/客户/单据/商机表未触碰。");
  }
} finally {
  await pool.end();
}
