/**
 * 治理第3批：分页边界测试（只用测试数据，不碰真实记录）。
 * 覆盖：空列表、1页、多页、超页、pageSize 上限/下限、非法参数、
 * opt-in 兼容（不带参数全量）、权限过滤先于分页的口径模拟。
 */
import assert from "node:assert/strict";
import { paginate, parsePagination } from "./pagination.js";

const rows = Array.from({ length: 45 }, (_, i) => ({ id: `t_${i + 1}`, ownerId: i % 3 === 0 ? "other" : "me" }));

// 空列表
{
  const r = paginate([], parsePagination({ page: "1", pageSize: "20" }));
  assert.deepEqual(r, { items: [], total: 0, page: 1, pageSize: 20, totalPages: 0 });
  const legacy = paginate([], parsePagination({}));
  assert.equal(legacy.total, 0);
  assert.equal(legacy.items.length, 0);
}
// 1 页（总数 < pageSize）
{
  const r = paginate(rows.slice(0, 5), parsePagination({ page: "1", pageSize: "20" }));
  assert.equal(r.items.length, 5);
  assert.equal(r.total, 5);
  assert.equal(r.totalPages, 1);
}
// 多页：第 1/2/3 页 20/20/5，拼起来不重不漏
{
  const p1 = paginate(rows, parsePagination({ page: "1", pageSize: "20" }));
  const p2 = paginate(rows, parsePagination({ page: "2", pageSize: "20" }));
  const p3 = paginate(rows, parsePagination({ page: "3", pageSize: "20" }));
  assert.equal(p1.items.length, 20);
  assert.equal(p2.items.length, 20);
  assert.equal(p3.items.length, 5);
  assert.equal(p3.total, 45);
  assert.equal(p3.totalPages, 3);
  const ids = [...p1.items, ...p2.items, ...p3.items].map((r) => r.id);
  assert.equal(new Set(ids).size, 45);
  assert.deepEqual(ids, rows.map((r) => r.id));
}
// 超页：空 items、total 照常、page 保留请求值
{
  const r = paginate(rows, parsePagination({ page: "99", pageSize: "20" }));
  assert.equal(r.items.length, 0);
  assert.equal(r.total, 45);
  assert.equal(r.page, 99);
  assert.equal(r.totalPages, 3);
}
// pageSize 上限 100、下限 1；page 下限 1
{
  assert.equal(parsePagination({ pageSize: "10000" }).pageSize, 100);
  assert.equal(parsePagination({ pageSize: "0" }).pageSize, 1);
  assert.equal(parsePagination({ pageSize: "-5" }).pageSize, 1);
  assert.equal(parsePagination({ page: "0" }).page, 1);
  assert.equal(parsePagination({ page: "-3" }).page, 1);
  // 订单口径 min 5 / max 100
  assert.equal(parsePagination({ pageSize: "1" }, { optIn: false, minPageSize: 5 }).pageSize, 5);
}
// 非法参数回落默认（此前订单 page=abc 会 NaN 切出空列表）
{
  const p = parsePagination({ page: "abc", pageSize: "xyz" });
  assert.equal(p.page, 1);
  assert.equal(p.pageSize, 20);
  assert.equal(paginate(rows, p).items.length, 20);
  assert.equal(parsePagination({ page: "2.9", pageSize: "10.5" }).page, 2);
  assert.equal(parsePagination({ page: "2.9", pageSize: "10.5" }).pageSize, 10);
}
// opt-in 兼容：不带参数返回全量 + 元信息；只带 pageSize 也算请求分页
{
  const legacy = paginate(rows, parsePagination({}));
  assert.equal(legacy.items.length, 45);
  assert.equal(legacy.total, 45);
  assert.equal(legacy.page, 1);
  assert.equal(legacy.pageSize, 45);
  const onlySize = paginate(rows, parsePagination({ pageSize: "10" }));
  assert.equal(onlySize.items.length, 10);
  assert.equal(onlySize.totalPages, 5);
  // 非 opt-in（订单）：不带参数默认第 1 页 20 条
  const orders = paginate(rows, parsePagination({}, { optIn: false }));
  assert.equal(orders.items.length, 20);
  assert.equal(orders.total, 45);
}
// 权限过滤先于分页：先滤掉别人的（45→30），total 与每页都只算可见的
{
  const visible = rows.filter((r) => r.ownerId === "me");
  const r = paginate(visible, parsePagination({ page: "2", pageSize: "20" }));
  assert.equal(r.total, 30);
  assert.equal(r.items.length, 10);
  assert.ok(r.items.every((x) => x.ownerId === "me"));
}

console.log("pagination-test: all assertions passed");
