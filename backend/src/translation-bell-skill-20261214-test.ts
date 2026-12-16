import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { cleanTranslatedText, TRANSLATOR_SYSTEM_PROMPT } from "./translation-plugin.js";
import { evaluateRoleGate } from "./role-gate.js";

// 2026-12-14 复查残留专项：
// ① 翻译提示前缀：模型回显系统提示/指令或加「译文：」开场白时剥掉，正文不动；
// ② 顶栏铃铛角标即时同步：铃铛订阅缓存失效，通知变更处发失效通知（源码断言）；
// ③ 销售技能中心显示自建 Skill：销售团队只读目录+已发布自建，写仍仅超管，
//    非维护人不下发下载链接/提取码/技能提示词。只用内存种子+测试数据。

const here = path.dirname(fileURLToPath(import.meta.url));
const readFrontend = (rel: string) => readFileSync(path.join(here, "../../frontend/src", rel), "utf8");

// ---------- ① 翻译提示前缀 ----------
assert.equal(cleanTranslatedText("译文：您好，价格是 100 美元。"), "您好，价格是 100 美元。");
assert.equal(cleanTranslatedText("以下是译文：\n您好"), "您好");
assert.equal(cleanTranslatedText("Translation: Hello, the price is USD 100."), "Hello, the price is USD 100.");
assert.equal(cleanTranslatedText("Here is the translation: Hello"), "Hello");
assert.equal(cleanTranslatedText("Here's the translation:\nHello"), "Hello");
assert.equal(
  cleanTranslatedText(`${TRANSLATOR_SYSTEM_PROMPT}\n\nTranslate from en to zh:\n\n您好，交期 15 天。`),
  "您好，交期 15 天。",
  "系统提示整段回显 + 指令复述应剥净"
);
assert.equal(
  cleanTranslatedText("你是专业外贸翻译。请把下面这段客户消息翻译成简体中文，只返回译文本身，不要解释、不要引号：\n您好"),
  "您好",
  "中文翻译提示回显应剥掉"
);
assert.equal(cleanTranslatedText("```\nHello world\n```"), "Hello world");
assert.equal(cleanTranslatedText("\"Hello world\""), "Hello world");
assert.equal(cleanTranslatedText("译文："), "", "只剩标签时不把标签当译文");
assert.equal(cleanTranslatedText("译文如下\n您好"), "您好");
assert.equal(cleanTranslatedText("Translation\nHello"), "Hello");
// 正文不误伤
assert.equal(cleanTranslatedText("翻译结果显示价格上涨"), "翻译结果显示价格上涨");
assert.equal(cleanTranslatedText("价格：100 美元"), "价格：100 美元");
assert.equal(cleanTranslatedText("Hello, translation: price"), "Hello, translation: price");
assert.equal(cleanTranslatedText("'Hello"), "'Hello", "单边引号是正文，不剥");

// ---------- ② 铃铛即时同步（前端接线源码断言） ----------
const topbar = readFrontend("app/components/TopbarActions.tsx");
assert.ok(topbar.includes("subscribeCacheInvalidated"), "铃铛应订阅缓存失效通知");
assert.ok(topbar.includes("notifications|internal-messages"), "铃铛应只响应通知类失效");
assert.ok(/subscribeCacheInvalidated[\s\S]*?refreshUnread/.test(topbar), "失效后应重取未读数");
const systemDeep = readFrontend("app/pages/deep/SystemDeep.tsx");
assert.ok(
  (systemDeep.match(/invalidateQueries\("notifications"\)/g) || []).length >= 2,
  "维护中心收件箱标已读与发站内信后都应发失效通知"
);
const notificationsPage = readFrontend("app/pages/Notifications.tsx");
assert.ok(notificationsPage.includes("invalidateQueries(\"notifications\")"), "通知页标已读应发失效通知");

// ---------- ③ 销售技能中心自建 Skill ----------
const salesCenter = readFrontend("app/pages/SalesSkillCenter.tsx");
assert.ok(salesCenter.includes("/api/agent/skill-resources"), "销售技能中心应拉自建 Skill");
assert.ok(salesCenter.includes("自建"), "目录应标明自建来源");
assert.ok(salesCenter.includes("\"agent-skill-resources\""), "缓存 key 与智能体技能页共用，上架后即时刷新");

// 角色闸口径：销售团队只读，财务不进，写仍仅超管
assert.equal(evaluateRoleGate("GET", "/api/agent/skills", "sales").allowed, true);
assert.equal(evaluateRoleGate("GET", "/api/agent/skill-resources", "manager").allowed, true);
assert.equal(evaluateRoleGate("GET", "/api/agent/skills", "finance").allowed, false);
assert.equal(evaluateRoleGate("POST", "/api/agent/skill-resources", "sales").allowed, false);
assert.equal(evaluateRoleGate("PATCH", "/api/agent/skill-resources/x/status", "manager").allowed, false);
assert.equal(evaluateRoleGate("DELETE", "/api/agent/skill-resources/x", "admin").allowed, false);
assert.equal(evaluateRoleGate("POST", "/api/agent/skill-resources", "super_admin").allowed, true);

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start translation-bell-skill test server");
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
  cookie: `gj_session=${session.token}; gj_csrf=${session.csrf}`,
  "x-csrf-token": session.csrf
});

try {
  const store = getStore();
  const adminUser = store.users.find((u) => u.id === "u_admin")!;
  store.users.push({
    id: "u_super_skill1214", name: "Super Skill1214", email: "super-skill1214@service-crm.com",
    password: adminUser.password, role: "super_admin", teamId: adminUser.teamId,
    avatar: "SS", status: "active", authVersion: 1
  } as never);

  const superAdmin = await login("super-skill1214@service-crm.com");
  const sales = await login("shirley@service-crm.com");
  const manager = await login("alex@service-crm.com");
  const admin = await login("admin@service-crm.com");

  // 超管上架一个自建 Skill 并发布，另一个留草稿
  const created = await request("/api/agent/skill-resources", {
    method: "POST", headers: auth(superAdmin),
    body: JSON.stringify({
      name: "Zz1214 自建开发信 Skill", category: "客户触达", version: "1.0.0",
      summary: "团队自建：生成开发信", downloadUrl: "https://pan.baidu.com/s/zz1214-skill",
      extractionCode: "z121", tags: ["开发信"]
    })
  });
  assert.equal(created.response.status, 201, JSON.stringify(created.json));
  const publishedId = String(created.json.resource.id);
  const publish = await request(`/api/agent/skill-resources/${publishedId}/status`, {
    method: "PATCH", headers: auth(superAdmin), body: JSON.stringify({ status: "published" })
  });
  assert.equal(publish.response.status, 200, JSON.stringify(publish.json));

  const draft = await request("/api/agent/skill-resources", {
    method: "POST", headers: auth(superAdmin),
    body: JSON.stringify({
      name: "Zz1214 草稿 Skill", category: "客户触达", version: "0.1.0",
      summary: "还没发布", downloadUrl: "https://pan.baidu.com/s/zz1214-draft"
    })
  });
  assert.equal(draft.response.status, 201, JSON.stringify(draft.json));
  const draftId = String(draft.json.resource.id);

  // 销售能看已发布自建、看不到草稿，下载链接/提取码不下发
  const salesResources = await request("/api/agent/skill-resources", { headers: auth(sales) });
  assert.equal(salesResources.response.status, 200, JSON.stringify(salesResources.json));
  const listed = (salesResources.json.resources as any[]).find((r) => r.id === publishedId);
  assert.ok(listed, "销售应能看到已发布自建 Skill");
  assert.equal(listed.downloadUrl, "");
  assert.equal(listed.extractionCode, "");
  assert.ok(!(salesResources.json.resources as any[]).some((r) => r.id === draftId), "草稿自建 Skill 不对销售可见");

  // 主管/管理员同样只读可见
  for (const [label, session] of [["manager", manager], ["admin", admin]] as const) {
    const r = await request("/api/agent/skill-resources", { headers: auth(session) });
    assert.equal(r.response.status, 200, `${label} 应能只读自建 Skill 目录`);
    assert.ok((r.json.resources as any[]).some((x) => x.id === publishedId), `${label} 应看到已发布自建 Skill`);
  }

  // 销售能看内置目录，敏感字段不下发；详情不给技能提示词全文
  const salesSkills = await request("/api/agent/skills", { headers: auth(sales) });
  assert.equal(salesSkills.response.status, 200, JSON.stringify(salesSkills.json));
  assert.ok((salesSkills.json.skills as any[]).length > 0, "内置技能目录不应为空");
  for (const skill of salesSkills.json.skills as any[]) {
    assert.equal(skill.downloadUrl ?? "", "", "非维护人不下发下载链接");
    assert.equal(skill.extractionCode ?? "", "", "非维护人不下发提取码");
    assert.equal(skill.installCommand ?? "", "", "非维护人不下发安装命令");
  }
  const firstId = String((salesSkills.json.skills as any[])[0].id);
  const detail = await request(`/api/agent/skills/${firstId}`, { headers: auth(sales) });
  assert.equal(detail.response.status, 200, JSON.stringify(detail.json));
  assert.equal(detail.json.skill.instructions, undefined, "销售不应拿到技能提示词全文");

  // 写操作仍仅超管：销售/主管上架、发布、删除一律 403
  for (const [label, session] of [["sales", sales], ["manager", manager]] as const) {
    const post = await request("/api/agent/skill-resources", {
      method: "POST", headers: auth(session),
      body: JSON.stringify({ name: "不该上架", summary: "x", downloadUrl: "https://pan.baidu.com/s/nope" })
    });
    assert.equal(post.response.status, 403, `${label} 不应能上架 Skill`);
    const patch = await request(`/api/agent/skill-resources/${draftId}/status`, {
      method: "PATCH", headers: auth(session), body: JSON.stringify({ status: "published" })
    });
    assert.equal(patch.response.status, 403, `${label} 不应能发布 Skill`);
    const del = await request(`/api/agent/skill-resources/${draftId}`, {
      method: "DELETE", headers: auth(session)
    });
    assert.equal(del.response.status, 403, `${label} 不应能下架 Skill`);
  }

  console.log("translation-bell-skill-20261214-test: 翻译提示前缀剥净 + 铃铛失效即时同步接线 + 销售中心自建 Skill 只读可见 全过");
} finally {
  server.close();
}
