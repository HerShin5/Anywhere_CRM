import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "./server.js";
import { getStore } from "./store.js";

// 2026-12-14 复查残留专项：Skill 草稿不进销售技能中心 + 启用后自动刷新。
// ① view=sales 正式目录口径所有角色一致（含维护人/超管）：草稿/已归档/停用
//    不下发、不进计数（total 与列表同源），维护人预览草稿走默认口径；
// ② 启用/发布后销售口径立刻出现，下架/停用/删除后立刻消失（接口层真值）；
// ③ 前端自动刷新接线：两页缓存 key 同前缀不同后缀（不串口径）、维护页写后
//    发共享前缀失效、销售中心订阅失效 + 60 秒轮询 + 切回可见重取
//    （与待办角标/铃铛同口径），计数取过滤后数组与列表一致。
// 只用内存种子 + 虚拟测试数据。

const here = path.dirname(fileURLToPath(import.meta.url));
const readFrontend = (rel: string) => readFileSync(path.join(here, "../../frontend/src", rel), "utf8");

// ---------- ③ 前端接线（源码断言） ----------
const salesCenter = readFrontend("app/pages/SalesSkillCenter.tsx");
assert.ok(salesCenter.includes("/api/agent/skill-resources?view=sales"), "销售中心自建目录应走 view=sales 正式口径");
assert.ok(salesCenter.includes("/api/agent/skills?view=sales"), "销售中心内置目录应走 view=sales 正式口径");
assert.ok(salesCenter.includes('"agent-skill-resources-sales"'), "销售中心缓存 key 应为销售口径后缀");
assert.ok(salesCenter.includes('"agent-skills-sales"'), "销售中心内置缓存 key 应为销售口径后缀");
assert.ok(!salesCenter.includes('useQuery("agent-skill-resources",'), "销售中心不应再与维护页共用同一缓存 key（会串口径）");
assert.ok(salesCenter.includes('r.status === "published"'), "销售中心应再挡一层：只收已发布自建");
assert.ok(salesCenter.includes("const customCount = publishedResources.length"), "自建计数应与过滤后列表同源");
assert.ok(salesCenter.includes("const builtinCount = activeSkills.length"), "内置计数应与过滤后列表同源");
assert.ok(salesCenter.includes("subscribeCacheInvalidated"), "销售中心应订阅缓存失效通知（同铃铛口径）");
assert.ok(salesCenter.includes('"agent-skill-resources"'), "销售中心应响应 agent-skill-resources 失效前缀");
assert.ok(/subscribeCacheInvalidated[\s\S]*?refetchCatalogRef/.test(salesCenter), "失效后应重取目录");
assert.ok(salesCenter.includes("60_000"), "销售中心应 60 秒轮询对齐跨账号/跨标签发布");
assert.ok(salesCenter.includes("visibilitychange"), "销售中心切回标签页应立刻重取");

const agentSkills = readFrontend("app/pages/AgentSkills.tsx");
assert.ok(agentSkills.includes('"agent-skill-resources-manage"'), "维护页缓存 key 应为维护口径后缀");
assert.ok(agentSkills.includes('"agent-skills-manage"'), "维护页内置缓存 key 应为维护口径后缀");
assert.ok(
  (agentSkills.match(/invalidateQueries\("agent-skill-resources"\)/g) || []).length >= 3,
  "维护页上架保存/启用停用/下架后都应发共享前缀失效，销售中心即时刷新"
);

// ---------- ①② 接口口径与生命周期（真打 HTTP） ----------
const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start skill-draft-refresh test server");
const baseUrl = `http://127.0.0.1:${address.port}`;

async function request(pathName: string, options: RequestInit = {}) {
  const response = await fetch(`${baseUrl}${pathName}`, {
    ...options,
    headers: { "content-type": "application/json", ...(options.headers || {}) }
  });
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
  return { token, csrf: pick("gj_csrf") };
}

const auth = (session: { token: string; csrf: string }) => ({
  cookie: `gj_session=${encodeURIComponent(session.token)}; gj_csrf=${encodeURIComponent(session.csrf)}`,
  "x-csrf-token": session.csrf
});

try {
  const store = getStore();
  const adminUser = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({
    id: "u_super_skilldraft1214", name: "Super SkillDraft1214", email: "super-skilldraft1214@service-crm.com",
    password: adminUser.password, role: "super_admin", teamId: adminUser.teamId,
    avatar: "SD", status: "active", authVersion: 1
  } as never);

  const superAdmin = await login("super-skilldraft1214@service-crm.com");
  const sales = await login("shirley@service-crm.com");
  const manager = await login("alex@service-crm.com");
  const admin = await login("admin@service-crm.com");
  const sessions = [["sales", sales], ["manager", manager], ["admin", admin], ["super_admin", superAdmin]] as const;

  async function createSkill(name: string) {
    const created = await request("/api/agent/skill-resources", {
      method: "POST", headers: auth(superAdmin),
      body: JSON.stringify({
        name, category: "客户触达", version: "0.1.0",
        summary: "虚拟测试 Skill", downloadUrl: "https://pan.baidu.com/s/zz1214-draft-refresh",
        extractionCode: "z121"
      })
    });
    assert.equal(created.response.status, 201, JSON.stringify(created.json));
    assert.equal(created.json.resource.status, "draft", "上架新建应先是草稿");
    return String(created.json.resource.id);
  }

  async function setStatus(id: string, status: string) {
    const r = await request(`/api/agent/skill-resources/${id}/status`, {
      method: "PATCH", headers: auth(superAdmin), body: JSON.stringify({ status })
    });
    assert.equal(r.response.status, 200, JSON.stringify(r.json));
  }

  async function salesCatalog(session: { token: string; csrf: string }) {
    const r = await request("/api/agent/skill-resources?view=sales", { headers: auth(session) });
    assert.equal(r.response.status, 200, JSON.stringify(r.json));
    assert.equal(r.json.view, "sales");
    assert.equal(r.json.total, (r.json.resources as any[]).length, "销售口径计数应与列表行数一致");
    for (const item of r.json.resources as any[]) {
      assert.equal(item.status, "published", "销售口径只下发已发布，草稿/归档不进目录");
      assert.equal(item.downloadUrl, "", "销售口径不下发下载链接（所有角色）");
      assert.equal(item.extractionCode, "", "销售口径不下发提取码（所有角色）");
    }
    return r.json.resources as any[];
  }

  // 草稿：所有角色销售口径都看不到、不进计数；维护人默认口径能预览
  const draftId = await createSkill("Zz1214 草稿不进销售中心");
  const baseline = (await salesCatalog(sales)).length;
  for (const [label, session] of sessions) {
    const list = await salesCatalog(session);
    assert.ok(!list.some((r) => r.id === draftId), `${label} 销售口径不应看到草稿`);
    assert.equal(list.length, baseline, `${label} 销售口径计数应一致（草稿不进计数）`);
  }
  const manageList = await request("/api/agent/skill-resources", { headers: auth(superAdmin) });
  assert.ok(
    (manageList.json.resources as any[]).some((r) => r.id === draftId && r.status === "draft"),
    "维护人默认口径应能预览草稿（智能体技能页）"
  );
  const salesDefault = await request("/api/agent/skill-resources", { headers: auth(sales) });
  assert.ok(!(salesDefault.json.resources as any[]).some((r) => r.id === draftId), "销售默认口径也不应看到草稿");

  // 启用/发布后：销售口径立刻出现，计数 +1
  await setStatus(draftId, "published");
  for (const [label, session] of sessions) {
    const list = await salesCatalog(session);
    assert.ok(list.some((r) => r.id === draftId), `${label} 启用后销售口径应立刻出现`);
    assert.equal(list.length, baseline + 1, `${label} 启用后计数应 +1 且与列表一致`);
  }

  // 停用（归档）后：销售口径立刻消失，计数回落；维护人仍可见
  await setStatus(draftId, "archived");
  for (const [label, session] of sessions) {
    const list = await salesCatalog(session);
    assert.ok(!list.some((r) => r.id === draftId), `${label} 停用后销售口径应立刻消失`);
    assert.equal(list.length, baseline, `${label} 停用后计数应回落`);
  }
  const manageArchived = await request("/api/agent/skill-resources", { headers: auth(superAdmin) });
  assert.ok(
    (manageArchived.json.resources as any[]).some((r) => r.id === draftId && r.status === "archived"),
    "维护人默认口径应能看到已停用 Skill 以便再启用"
  );

  // 再启用出现、下架（删除）消失
  await setStatus(draftId, "published");
  assert.ok((await salesCatalog(sales)).some((r) => r.id === draftId), "再启用后应重新出现");
  const removed = await request(`/api/agent/skill-resources/${draftId}`, {
    method: "DELETE", headers: auth(superAdmin)
  });
  assert.equal(removed.response.status, 200, JSON.stringify(removed.json));
  const afterDelete = await salesCatalog(sales);
  assert.ok(!afterDelete.some((r) => r.id === draftId), "下架后销售口径应立刻消失");
  assert.equal(afterDelete.length, baseline, "下架后计数应回落且与列表一致");

  // 内置目录销售口径：只启用中、计数同源、敏感字段所有角色不下发
  for (const [label, session] of sessions) {
    const r = await request("/api/agent/skills?view=sales", { headers: auth(session) });
    assert.equal(r.response.status, 200, `${label} ${JSON.stringify(r.json)}`);
    assert.equal(r.json.view, "sales");
    assert.equal(r.json.total, (r.json.skills as any[]).length, `${label} 内置计数应与列表一致`);
    for (const skill of r.json.skills as any[]) {
      assert.equal(skill.status, "active", "内置草稿/已归档不进销售目录");
      assert.equal(skill.downloadUrl ?? "", "", "销售口径不下发内置下载链接");
      assert.equal(skill.extractionCode ?? "", "", "销售口径不下发内置提取码");
      assert.equal(skill.installCommand ?? "", "", "销售口径不下发安装命令");
    }
  }

  console.log("skill-draft-refresh-20261214-test: 草稿不进销售中心（全角色一致+计数同源）+ 启用出现/停用下架消失 + 前端失效订阅/轮询/可见重取接线 全过");
} finally {
  server.close();
}
