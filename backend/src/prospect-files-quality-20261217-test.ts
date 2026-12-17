import assert from "node:assert/strict";
import { getProvider } from "./lead-providers.js";
import { MysqlFileRepository } from "./file-storage.js";

// 2026-12-17 深挖：搜客清单「文章标题当公司 / 国家未知 / 无联系方式」与
// 文件中心同名重复分不清。网页搜索源落库前先分清标题类型，国家域名后缀
// 直接给国家；文件列表每行带同名计数（只数自己可见的同状态文件）。

const query = {
  goal: "寻找汽车配件经销商",
  productKeywords: ["auto accessories"],
  countries: ["Germany"],
  industries: ["auto parts"],
  customerTypes: ["distributor"],
  excludeKeywords: [] as string[],
  limit: 10
};

async function anysearchRecords(results: Array<Record<string, unknown>>) {
  const provider = getProvider("anysearch");
  assert.ok(provider?.search, "AnySearch provider must be registered");
  const page = await provider.search(
    { query, cursor: "" },
    { apiKey: "test-key" },
    {
      http: {
        async fetch() {
          return new Response(JSON.stringify({
            code: 0,
            data: { results, metadata: { total_results: results.length } }
          }), { status: 200, headers: { "content-type": "application/json" } });
        }
      }
    }
  );
  return page.records;
}

// ① 文章页：标题是榜单句式 + /blog/ 路径，公司名退回域名推导，不拿标题冒充；
//    .de 域名直接给德国，不再「未知」；置信度降档、matchedFields 不谎报 company。
{
  const [record] = await anysearchRecords([{
    title: "Top 10 Off-Road Accessories Every 4x4 Owner Needs in 2026",
    url: "https://www.offroad-magazin.de/blog/top-10-accessories",
    snippet: "Our editors ranked the best off-road accessories for German drivers.",
    score: 0.7
  }]);
  assert.ok(record);
  assert.notEqual(record.company, "Top 10 Off-Road Accessories Every 4x4 Owner Needs in 2026");
  assert.equal(record.company, "Offroad Magazin", "文章页公司名应退回域名推导");
  assert.equal(record.country, "德国", ".de 域名应直接给国家");
  assert.ok((record.confidence ?? 100) < 62, "域名推导公司名应降置信度");
  assert.ok(!(record.matchedFields || []).includes("company"), "域名推导不得谎报匹配到公司名");
}

// ② 官网标题「口号 | 公司名 GmbH」：认带公司后缀的段，不认口号。
{
  const [record] = await anysearchRecords([{
    title: "Off-Road Parts & Accessories | Müller-Technik GmbH",
    url: "https://www.mueller-technik.de/",
    snippet: "Wholesale off-road accessories from Bavaria.",
    score: 0.8
  }]);
  assert.ok(record);
  assert.equal(record.company, "Müller-Technik GmbH");
  assert.equal(record.country, "德国");
  assert.ok((record.matchedFields || []).includes("company"));
}

// ③ 普通官网短标题照常当公司名；.co.uk 给英国；.com 仍未知不冒充目标国家。
{
  const records = await anysearchRecords([
    { title: "Highland 4x4 Parts", url: "https://www.highland4x4.co.uk/", snippet: "UK distributor.", score: 0.8 },
    { title: "Desert Storm Accessories", url: "https://desertstorm.example.com/", snippet: "Accessories.", score: 0.8 }
  ]);
  assert.equal(records[0]?.company, "Highland 4x4 Parts");
  assert.equal(records[0]?.country, "英国");
  assert.equal(records[1]?.company, "Desert Storm Accessories");
  assert.equal(records[1]?.country, "未知", ".com 无国家证据时仍未知，不拿查询目标冒充");
}

// ④ 文件同名计数：SQL 带 same_name_count 子查询，权限口径与主查询一致，
//    参数顺序与占位符顺序对齐（子查询在 SELECT 里，参数必须排在 WHERE 前）。
{
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const pool = {
    async query(sql: string, params: unknown[]) {
      calls.push({ sql, params });
      if (sql.includes("COUNT(*) AS total")) return [[{ total: 2 }]];
      return [[
        { id: "f1", original_name: "合同.pdf", status: "active", ref_count: 0, same_name_count: 3 },
        { id: "f2", original_name: "报价.pdf", status: "active", ref_count: 1, same_name_count: 1 }
      ]];
    }
  };
  const repository = new MysqlFileRepository(pool as never);
  const page = await repository.queryFiles({
    scope: { userId: "u1", teamId: "t1", isAdmin: false },
    status: "active",
    limit: 20,
    offset: 0
  });
  assert.equal(page.items[0]?.sameNameCount, 3, "同名 3 份应原样带出");
  assert.equal(page.items[1]?.sameNameCount, 1);
  const listCall = calls[0]!;
  assert.match(listCall.sql, /same_name_count/u);
  assert.match(listCall.sql, /LOWER\(d\.original_name\) = LOWER\(f\.original_name\)/u);
  assert.match(listCall.sql, /d\.status = f\.status/u, "同名只数同状态，不把回收站的算进来");
  assert.match(listCall.sql, /d\.visibility != 'private'/u, "同名计数不能数到同事私有文件");
  // 非管理员 scope 参数：子查询 3 个 + 主查询 3 个 + status + limit/offset
  assert.deepEqual(listCall.params, ["u1", "u1", "t1", "u1", "u1", "t1", "active", 20, 0]);
}

console.log("prospect-files-quality-20261217-test: 文章标题不冒充公司/国家域名/文件同名计数 全部通过");
process.exit(0);
