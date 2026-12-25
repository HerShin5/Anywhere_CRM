/**
 * 401 / 换账号时内存缓存必须清掉的针对性测试（只用测试数据）。
 * 运行：npx tsx src/app/query-cache-test.ts
 *
 * 场景：上一账号的客户已进 useQuery 内存缓存 → 会话过期请求 401 →
 * 同标签页换账号登录。两步都必须把缓存清空；同用户正常请求/报错不清。
 */
import { strict as assert } from "node:assert";

// api.ts 在模块加载/调用时用到 window、document、localStorage、fetch，
// 先装最小桩，再动态导入，保证和被测代码拿到同一份 query-cache 实例。
const storageStub = () => {
  const store: Record<string, unknown> = {
    gj_user: JSON.stringify({ id: "test-user-a" }),
    removeItem(key: string) {
      delete store[key];
    },
  };
  return store;
};
const localStorageStub = storageStub();
(globalThis as Record<string, unknown>).window = {
  setTimeout,
  clearTimeout,
  location: { hash: "" },
};
(globalThis as Record<string, unknown>).document = { cookie: "" };
(globalThis as Record<string, unknown>).localStorage = localStorageStub;
(globalThis as Record<string, unknown>).sessionStorage = storageStub();

let nextResponse = { status: 200, body: {} as unknown };
(globalThis as Record<string, unknown>).fetch = async () => ({
  ok: nextResponse.status >= 200 && nextResponse.status < 300,
  status: nextResponse.status,
  json: async () => nextResponse.body,
});

const { apiClient } = await import("./api");
const { getCacheEntry, peekQueryCache, invalidateQueries, setCacheIdentity } = await import("./query-cache");

function seedPreviousAccountCache() {
  getCacheEntry("customers").data = [{ company: "上一账号的测试客户" }];
  getCacheEntry("leads").data = [{ company: "上一账号的测试线索" }];
  assert.ok(peekQueryCache("customers"), "种子缓存应存在");
}

// 1) 会话过期 401：内存缓存 + localStorage 都清，并跳登录页
seedPreviousAccountCache();
nextResponse = { status: 401, body: { message: "会话过期" } };
await assert.rejects(() => apiClient("/api/customers"), /会话过期/);
assert.equal(peekQueryCache("customers"), null, "401 后客户缓存必须为空");
assert.equal(peekQueryCache("leads"), null, "401 后线索缓存必须为空");
assert.equal(localStorageStub.gj_user, undefined, "401 后 gj_user 必须清掉");
assert.equal(
  ((globalThis as Record<string, unknown>).window as { location: { hash: string } }).location.hash,
  "#/login",
);

// 2) 没走 401 直接换账号登录成功：登录成功也要清缓存
seedPreviousAccountCache();
nextResponse = { status: 200, body: { user: { id: "test-user-b" } } };
await apiClient("/api/auth/login", { method: "POST", body: "{}" });
assert.equal(peekQueryCache("customers"), null, "登录成功后上一账号客户缓存必须为空");
assert.equal(peekQueryCache("leads"), null, "登录成功后上一账号线索缓存必须为空");

// 3) 同用户正常请求成功：缓存不许被误清
seedPreviousAccountCache();
nextResponse = { status: 200, body: { customers: [] } };
await apiClient("/api/customers");
assert.ok(peekQueryCache("customers"), "同用户正常请求后缓存应保留");

// 4) 同用户请求 500：不是会话问题，缓存保留
nextResponse = { status: 500, body: { message: "服务器错误" } };
await assert.rejects(() => apiClient("/api/customers"), /服务器错误/);
assert.ok(peekQueryCache("customers"), "500 后缓存应保留");

// 5) 登录密码错误（登录接口 401）：不触发被踢清理，语义与原有豁免一致
nextResponse = { status: 401, body: { message: "用户名或密码不正确" } };
await assert.rejects(
  () => apiClient("/api/auth/login", { method: "POST", body: "{}" }),
  /用户名或密码不正确/,
);
assert.ok(peekQueryCache("customers"), "登录失败不应清缓存");

// 6) 主动失效只标过期保留旧数：报表刷新时客户总数不能先变「—」
seedPreviousAccountCache();
getCacheEntry("customers").updatedAt = Date.now();
invalidateQueries("customers");
assert.ok(peekQueryCache("customers"), "失效后旧数据应保留占位");
assert.equal(getCacheEntry("customers").updatedAt, 0, "失效后应标过期触发重取");

// 7) 缓存按会话身份隔离：切账号/改角色后同 key 不命中旧条目
setCacheIdentity("user-a:manager");
getCacheEntry("reports-executive-2026-12").data = { customers: 7 };
assert.ok(peekQueryCache("reports-executive-2026-12"), "本身份缓存应命中");
setCacheIdentity("user-b:finance");
assert.equal(peekQueryCache("reports-executive-2026-12"), null, "切财务后报表缓存不得串旧账号数字");
getCacheEntry("reports-executive-2026-12").data = { customers: 0 };
invalidateQueries("reports");
assert.equal(getCacheEntry("reports-executive-2026-12").updatedAt, 0, "身份隔离后前缀失效仍按原始key匹配");
setCacheIdentity(null);

console.log("query-cache-test: 401/登录成功清缓存、同用户不清、失效保留旧数，全部通过");
