/**
 * 仪表盘拖拽碰撞推移专项测试（2026-12-14 重做，只用测试数据）。
 * 运行：npx tsx src/app/modules/dashboard-grid-drag-test.ts
 *
 * 背景：旧版 moveModuleTo 只找最近空位、其他卡不让位，大哥亲拖证伪
 * （占位跳空洞、向上拖弹回、WhatsApp 卡拖不回）。新模型学
 * react-grid-layout：被拖卡落目标格，被撞卡交换 / 向下级联推移，
 * 每次预览从原始布局重算。这里锁住：向上交换、左右让位、落空地、
 * 级联推移无重叠、KPI 整行推移、WhatsApp 往返原位、确定性。
 */
import { strict as assert } from "node:assert";
import { DEFAULT_DASHBOARD_LAYOUT } from "./dashboard-layout.js";
import type { DashboardModuleEntry, DashboardModuleId, GridRect } from "./dashboard-layout.js";
import { moveModuleTo, previewMoveModule } from "./dashboard-grid-drag.js";
import { overlaps } from "./dashboard-grid.js";

let checked = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  checked += 1;
}

const base = (): DashboardModuleEntry[] =>
  DEFAULT_DASHBOARD_LAYOUT.items.map((m) => ({ ...m, rect: { ...m.rect } }));
const rectOf = (items: readonly DashboardModuleEntry[], id: DashboardModuleId): GridRect => {
  const entry = items.find((m) => m.id === id);
  assert.ok(entry, `缺模块 ${id}`);
  return entry.rect;
};
const rectEq = (r: GridRect, x: number, y: number, w: number, h: number) =>
  r.x === x && r.y === y && r.w === w && r.h === h;
function assertNoOverlap(items: readonly DashboardModuleEntry[], label: string) {
  const enabled = items.filter((m) => m.enabled);
  for (let i = 0; i < enabled.length; i++) {
    for (let j = i + 1; j < enabled.length; j++) {
      check(
        !overlaps(enabled[i].rect, enabled[j].rect),
        `${label}：${enabled[i].id} 与 ${enabled[j].id} 重叠`,
      );
    }
  }
}

// 默认布局锚点（whatsapp-pending 原位 {x:8,y:1,w:4,h:2}，my-deals 在它正下方）。
check(rectEq(rectOf(base(), "whatsapp-pending"), 8, 1, 4, 2), "默认 WhatsApp 原位 8,1");
check(rectEq(rectOf(base(), "my-deals"), 8, 3, 4, 2), "默认 my-deals 在 WhatsApp 下方");
assertNoOverlap(base(), "默认布局");

// 1) 向下拖一格同尺寸交换：WhatsApp → my-deals 位，my-deals 回 WhatsApp 原位。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 8, y: 3, w: 4, h: 2 });
  assert.ok(p, "向下交换应有预览");
  check(rectEq(p.target, 8, 3, 4, 2), "占位 = 目标格，不跳空洞");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 8, 3, 4, 2), "WhatsApp 落到目标格");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 交换回原位");
  check(p.movedIds.length === 2, "只动两张卡");
  assertNoOverlap(p.items, "向下交换");
}

// 2) 向上拖交换（旧版弹回的场景）：my-deals 向上拖到 WhatsApp 位。
{
  const p = previewMoveModule(base(), "my-deals", { x: 8, y: 1, w: 4, h: 2 });
  assert.ok(p, "向上交换应有预览");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 向上落位不弹回");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 8, 3, 4, 2), "WhatsApp 让位到 my-deals 原位");
  assertNoOverlap(p.items, "向上交换");
}

// 3) 左右让位：WhatsApp 向左拖到 todos 位（同尺寸交换），再向右拖回来往返原位。
{
  const left = previewMoveModule(base(), "whatsapp-pending", { x: 4, y: 1, w: 4, h: 2 });
  assert.ok(left, "向左应有预览");
  check(rectEq(rectOf(left.items, "whatsapp-pending"), 4, 1, 4, 2), "WhatsApp 向左落位");
  check(rectEq(rectOf(left.items, "todos"), 8, 1, 4, 2), "todos 交换到右边");
  assertNoOverlap(left.items, "向左交换");
  const back = previewMoveModule(left.items, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  assert.ok(back, "拖回应有预览");
  check(rectEq(rectOf(back.items, "whatsapp-pending"), 8, 1, 4, 2), "WhatsApp 拖回原位 8,1");
  check(rectEq(rectOf(back.items, "todos"), 4, 1, 4, 2), "todos 回到原位 4,1");
  assertNoOverlap(back.items, "左右往返");
}

// 4) WhatsApp 下拖再拖回原位（大哥反馈拖不回的往返）。
{
  const down = moveModuleTo(base(), "whatsapp-pending", { x: 8, y: 3, w: 4, h: 2 });
  const back = moveModuleTo(down, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  check(rectEq(rectOf(back, "whatsapp-pending"), 8, 1, 4, 2), "WhatsApp 往返回到 8,1");
  check(rectEq(rectOf(back, "my-deals"), 8, 3, 4, 2), "my-deals 往返回到 8,3");
  assertNoOverlap(back, "上下往返");
}

// 5) 落空地：拖到下方空行，其他卡一张不动。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 0, y: 12, w: 4, h: 2 });
  assert.ok(p, "落空地应有预览");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 0, 12, 4, 2), "落到空地目标格");
  check(p.movedIds.length === 1 && p.movedIds[0] === "whatsapp-pending", "落空地只动被拖卡");
  assertNoOverlap(p.items, "落空地");
}

// 6) 级联推移：trend（8×2）上拖到 y=3 撞 approval-tasks + pending-shipments 两张，
//    两张一起向下推移到 trend 底边之下，无重叠。
{
  const p = previewMoveModule(base(), "trend", { x: 0, y: 3, w: 8, h: 2 });
  assert.ok(p, "级联应有预览");
  check(rectEq(rectOf(p.items, "trend"), 0, 3, 8, 2), "trend 落目标格");
  check(rectOf(p.items, "approval-tasks").y >= 5, "approval-tasks 被向下推移");
  check(rectOf(p.items, "pending-shipments").y >= 5, "pending-shipments 被向下推移");
  assertNoOverlap(p.items, "级联推移");
}

// 7) 部分重叠也推移不弹回：WhatsApp 拖到 (8,2) 半压 my-deals，my-deals 向下让位。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 8, y: 2, w: 4, h: 2 });
  assert.ok(p, "部分重叠应有预览");
  check(rectEq(p.target, 8, 2, 4, 2), "部分重叠占位仍是目标格");
  check(rectOf(p.items, "my-deals").y >= 4, "my-deals 向下让位");
  assertNoOverlap(p.items, "部分重叠推移");
}

// 8) KPI 整行推移：KPI 拖到 y=1，整行占位 x=0 w=12 h=1，原 y=1 三张卡被推移下去。
{
  const p = previewMoveModule(base(), "kpi", { x: 5, y: 1, w: 4, h: 2 });
  assert.ok(p, "KPI 应有预览");
  check(rectEq(p.target, 0, 1, 12, 1), "KPI 目标恒整行");
  check(rectOf(p.items, "today-followups").y >= 2, "today-followups 被 KPI 推移");
  check(rectOf(p.items, "whatsapp-pending").y >= 2, "WhatsApp 被 KPI 推移");
  assertNoOverlap(p.items, "KPI 推移");
  // KPI 再拖回 y=0 能回去（从推移后的布局拖）。
  const back = previewMoveModule(p.items, "kpi", { x: 0, y: 0, w: 12, h: 1 });
  assert.ok(back, "KPI 拖回应有预览");
  check(rectEq(rectOf(back.items, "kpi"), 0, 0, 12, 1), "KPI 回到顶行");
  assertNoOverlap(back.items, "KPI 拖回");
}

// 9) 确定性 + 从原始布局重算不振荡：同一输入两次预览结果逐项一致；
//    指针扫过去再扫回来（始终传原始 items）回到原始布局。
{
  const a = previewMoveModule(base(), "trend", { x: 0, y: 3, w: 8, h: 2 });
  const b = previewMoveModule(base(), "trend", { x: 0, y: 3, w: 8, h: 2 });
  assert.deepEqual(a?.items, b?.items, "同一目标预览确定性一致");
  checked += 1;
  const home = previewMoveModule(base(), "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  assert.ok(home, "拖回原位格应有预览");
  check(home.movedIds.length === 0, "目标 = 原位时一张卡不动");
  assert.deepEqual(home.items, base(), "目标 = 原位时布局原样");
  checked += 1;
}

// 10) 边界夹取：x 超出画布夹回、y 负数夹 0；未开启 / 不存在返回 null。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 99, y: -3, w: 4, h: 2 });
  assert.ok(p, "边界目标应有预览");
  check(p.target.x === 8 && p.target.y === 0, "目标夹到画布内");
  assertNoOverlap(p.items, "边界夹取");
  check(previewMoveModule(base(), "funnel", { x: 0, y: 0, w: 8, h: 2 }) === null, "未开启模块不拖");
}

// 11) 已下架卡不占格：拖到 funnel（disabled，0,7,8×2）的位置不推移它、rect 不变。
{
  const p = previewMoveModule(base(), "trend", { x: 0, y: 7, w: 8, h: 2 });
  assert.ok(p, "拖到下架卡位置应有预览");
  check(rectEq(rectOf(p.items, "funnel"), 0, 7, 8, 2), "下架卡 rect 原样保留");
  assertNoOverlap(p.items, "下架卡不占格");
}

// 12) 大哥截图场景（2026-12-14 补充）：WhatsApp 卡拖到今日待办（todos）
//     右下角的占位处松手，旧版实际落到页面最下方远处。占位在 todos 右下
//     意味着目标格与 todos 部分重叠（如 x=6,y=2，压住 todos/pending/my-deals
//     三张）：新版松手提交必须与占位同一 preview——WhatsApp 精确落在占位格，
//     被压的三张向下让位，绝不跳到远处空洞。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 6, y: 2, w: 4, h: 2 });
  assert.ok(p, "截图场景应有预览");
  check(rectEq(p.target, 6, 2, 4, 2), "占位 = todos 右下目标格 6,2");
  check(
    rectEq(rectOf(p.items, "whatsapp-pending"), p.target.x, p.target.y, p.target.w, p.target.h),
    "preview 里 WhatsApp 就在占位格",
  );
  const committed = moveModuleTo(base(), "whatsapp-pending", { x: 6, y: 2, w: 4, h: 2 });
  assert.deepEqual(committed, p.items, "松手提交与占位同一 preview，逐项一致");
  checked += 1;
  check(rectOf(committed, "whatsapp-pending").y === 2, "落点不在页面最下方远处");
  assertNoOverlap(committed, "截图场景落位");
  // 再从落位处拖回原位 8,1 也能回去。
  const back = moveModuleTo(committed, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  check(rectEq(rectOf(back, "whatsapp-pending"), 8, 1, 4, 2), "截图场景落位后仍能拖回原位");
  assertNoOverlap(back, "截图场景拖回");
}

console.log(`dashboard-grid-drag-test: 碰撞推移 ${checked} 项全部通过`);
