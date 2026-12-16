import assert from "node:assert/strict";
import { app } from "./server.js";
import { setSupplierRepository } from "./supplier-repository.js";
import { setFileRepository } from "./file-storage.js";

// 2026-12-14 三处小修的后端面：
// ① GET /api/suppliers 筛选时 total 是命中数、allTotal 是筛选前库内总数
//    （前端计数标注「当前筛选 X 家 · 供应商库共 Y 家」靠它分清口径）；
// ② GET /api/files?exactName= 按落库名精确查同名（本地原名先经
//    sanitizeOriginalName 清洗再传给 queryFiles，特殊字符不漏查）。
// 供应商/文件仓库用假实现注入，不连真实数据库；成员密码框 type=password
// 是纯前端，断言在 frontend/src/self-test.ts。

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start supplier-count-samename test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(path: string, headers: Record<string, string>) {
  const response = await fetch(`${baseUrl}${path}`, { headers });
  const json = await response.json().catch(() => ({})) as Record<string, any>;
  return { response, json };
}

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "anywhere123" })
  });
  const cookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const found = cookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return found ? decodeURIComponent(found.split(";")[0].slice(name.length + 1)) : "";
  };
  const token = pick("gj_session");
  assert.ok(response.ok && token, `login failed: ${email}`);
  return { cookie: `gj_session=${token}`, "x-csrf-token": pick("gj_csrf") };
}

try {
  const auth = await login("alex@service-crm.com");

  // ① 供应商：3 家里按关键词筛中 1 家，total=1、allTotal=3；不筛时两者相等
  setSupplierRepository({
    list: async () => [
      { id: "sup_1", company: "Alpha Bumper Co", country: "中国", category: "保险杠" },
      { id: "sup_2", company: "Beta Rack Ltd", country: "中国", category: "行李架" },
      { id: "sup_3", company: "Gamma Light GmbH", country: "德国", category: "车灯" }
    ]
  } as never);
  const filtered = await request(`/api/suppliers?page=1&pageSize=20&q=${encodeURIComponent("保险杠")}`, auth);
  assert.equal(filtered.response.status, 200, JSON.stringify(filtered.json));
  assert.equal(filtered.json.total, 1, "筛选后 total 应是命中数");
  assert.equal(filtered.json.allTotal, 3, "allTotal 应是筛选前库内总数");
  assert.equal(filtered.json.suppliers.length, 1);
  const unfiltered = await request("/api/suppliers?page=1&pageSize=2", auth);
  assert.equal(unfiltered.json.total, 3);
  assert.equal(unfiltered.json.allTotal, 3, "未筛选时 allTotal 与 total 相等");
  assert.equal(unfiltered.json.suppliers.length, 2, "分页仍只回本页行数");
  setSupplierRepository(null);

  // ② 文件 exactName：原名带冒号，传给仓库的必须是清洗后的落库名
  let captured: Record<string, any> | null = null;
  setFileRepository({
    queryFiles: async (input: Record<string, any>) => {
      captured = input;
      return { items: [], total: 2, limit: input.limit ?? 50, offset: input.offset ?? 0 };
    }
  } as never);
  const sameName = await request(
    `/api/files?status=active&page=1&pageSize=1&exactName=${encodeURIComponent("合同:终版.pdf")}`,
    auth
  );
  assert.equal(sameName.response.status, 200, JSON.stringify(sameName.json));
  assert.equal(sameName.json.total, 2, "同名个数应原样回前端提示");
  assert.equal(captured?.exactName, "合同_终版.pdf", "exactName 应先按落库规则清洗再精确比对");
  assert.equal(captured?.status, "active");
  const plainList = await request("/api/files?status=active&page=1&pageSize=20", auth);
  assert.equal(plainList.response.status, 200, JSON.stringify(plainList.json));
  assert.equal(captured?.exactName, undefined, "普通列表不带 exactName 时不得误加精确过滤");
  setFileRepository(null);

  console.log("supplier-count-samename-20261214-test: 供应商筛选计数口径/文件同名精确查 全部通过");
} finally {
  setSupplierRepository(null);
  setFileRepository(null);
  server.close();
}
process.exit(0);
