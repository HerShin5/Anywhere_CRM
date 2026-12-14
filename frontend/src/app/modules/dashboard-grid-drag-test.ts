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

// 5) 落空地 + 垂直压实：拖到下方空行，原位洞由下方同列卡上浮填回
//    （my-deals 3→1 填原位，clock 5→3 跟上，限高 = 被拖卡高 2），
//    列外卡（trend 0,5）不动。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 0, y: 12, w: 4, h: 2 });
  assert.ok(p, "落空地应有预览");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 0, 12, 4, 2), "落到空地目标格");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 上浮填回 WhatsApp 原位");
  check(rectEq(rectOf(p.items, "clock"), 8, 3, 4, 3), "clock 跟着上浮限高 2 格");
  check(rectEq(rectOf(p.items, "trend"), 0, 5, 8, 2), "列外 trend 不动");
  assertNoOverlap(p.items, "落空地压实");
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

// 7) 纵向部分重叠整步换位（2026-12-14 复查再修）：WhatsApp 下拖 1 格到
//    (8,2) 时目标格同时压原位和 my-deals，旧版 my-deals 被挤下、原位留洞；
//    现整步到 (8,3)，my-deals 交换上浮填原位 (8,1)。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 8, y: 2, w: 4, h: 2 });
  assert.ok(p, "部分重叠应有预览");
  check(rectEq(p.target, 8, 3, 4, 2), "纵向部分重叠整步到原位下方一整卡高");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 8, 3, 4, 2), "WhatsApp 落整步目标格");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 上浮填原位不被挤下");
  assertNoOverlap(p.items, "部分重叠整步换位");
}

// 8) KPI 整行推移 + 拖回压实：KPI 拖到 y=1，整行占位 x=0 w=12 h=1；
//    下一行卡高 2、整块换到顶行必撞 KPI 目标格，几何上只能向下推移
//    （顶部空行是把 KPI 放到 y=1 的放置结果）。KPI 再拖回 y=0 时
//    压实上浮 1 格，精确恢复默认布局、不留洞。
{
  const p = previewMoveModule(base(), "kpi", { x: 5, y: 1, w: 4, h: 2 });
  assert.ok(p, "KPI 应有预览");
  check(rectEq(p.target, 0, 1, 12, 1), "KPI 目标恒整行");
  check(rectOf(p.items, "today-followups").y >= 2, "today-followups 被 KPI 推移");
  check(rectOf(p.items, "whatsapp-pending").y >= 2, "WhatsApp 被 KPI 推移");
  assertNoOverlap(p.items, "KPI 推移");
  const back = previewMoveModule(p.items, "kpi", { x: 0, y: 0, w: 12, h: 1 });
  assert.ok(back, "KPI 拖回应有预览");
  check(rectEq(rectOf(back.items, "kpi"), 0, 0, 12, 1), "KPI 回到顶行");
  assert.deepEqual(back.items, base(), "KPI 拖回精确恢复默认布局，不留洞");
  checked += 1;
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
  check(rectEq(p.target, 6, 3, 4, 2), "纵向部分重叠整步，占位 = todos 右下整步格 6,3");
  check(
    rectEq(rectOf(p.items, "whatsapp-pending"), p.target.x, p.target.y, p.target.w, p.target.h),
    "preview 里 WhatsApp 就在占位格",
  );
  const committed = moveModuleTo(base(), "whatsapp-pending", { x: 6, y: 2, w: 4, h: 2 });
  assert.deepEqual(committed, p.items, "松手提交与占位同一 preview，逐项一致");
  checked += 1;
  check(rectOf(committed, "whatsapp-pending").y === 3, "落点不在页面最下方远处");
  assertNoOverlap(committed, "截图场景落位");
  // 再从落位处拖回原位 8,1 也能回去。
  const back = moveModuleTo(committed, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  check(rectEq(rectOf(back, "whatsapp-pending"), 8, 1, 4, 2), "截图场景落位后仍能拖回原位");
  assertNoOverlap(back, "截图场景拖回");
}

// 13) 上下换位挤洞修复（2026-12-14 复查）：trend 宽卡上拖一格与下方
//     两张窄卡整块交换，再拖回整块换回，精确恢复默认布局、原位不留洞。
//     旧版拖回时两张窄卡被推移到 y=7，y=3 行左中留洞。
{
  const up = moveModuleTo(base(), "trend", { x: 0, y: 3, w: 8, h: 2 });
  check(rectEq(rectOf(up, "trend"), 0, 3, 8, 2), "trend 上拖落位");
  check(rectEq(rectOf(up, "approval-tasks"), 0, 5, 4, 2), "approval-tasks 整块换到 trend 原位");
  check(rectEq(rectOf(up, "pending-shipments"), 4, 5, 4, 2), "pending-shipments 整块换到 trend 原位");
  assertNoOverlap(up, "trend 上拖交换");
  const back = moveModuleTo(up, "trend", { x: 0, y: 5, w: 8, h: 2 });
  assert.deepEqual(back, base(), "trend 拖回精确恢复默认布局，不留洞");
  checked += 1;
  assertNoOverlap(back, "trend 拖回");
}

// 14) 拖走压实后拖回恢复整齐：WhatsApp 拖到同列下方空地，my-deals/clock
//     上浮填洞；再拖回原位（远距离不交换、推移 + 压实）精确恢复默认布局。
{
  const away = moveModuleTo(base(), "whatsapp-pending", { x: 8, y: 12, w: 4, h: 2 });
  check(rectEq(rectOf(away, "my-deals"), 8, 1, 4, 2), "拖走后 my-deals 填原位");
  check(rectEq(rectOf(away, "clock"), 8, 3, 4, 3), "拖走后 clock 上浮跟上");
  assertNoOverlap(away, "拖走压实");
  const back = moveModuleTo(away, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  assert.deepEqual(back, base(), "拖回精确恢复默认布局，不留洞");
  checked += 1;
  assertNoOverlap(back, "拖回恢复");
}

// 15) 远距离拖到别的卡上不瞬移交换：WhatsApp 拖到 clock 位（隔一行），
//     clock 向下推移、my-deals 上浮填原位；拖回后精确恢复。
{
  const p = previewMoveModule(base(), "whatsapp-pending", { x: 8, y: 5, w: 4, h: 2 });
  assert.ok(p, "远距离拖应有预览");
  check(rectEq(rectOf(p.items, "whatsapp-pending"), 8, 5, 4, 2), "WhatsApp 落 clock 位");
  check(rectEq(rectOf(p.items, "clock"), 8, 7, 4, 3), "clock 向下推移不瞬移回原位");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 上浮填原位");
  assertNoOverlap(p.items, "远距离推移压实");
  const back = moveModuleTo(p.items, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  assert.deepEqual(back, base(), "远距离拖回精确恢复默认布局");
  checked += 1;
  assertNoOverlap(back, "远距离拖回");
}

// 16) 故意空位权衡（2026-12-14 全画布压实改口径）：学 react-grid-layout
//     verticalCompactor，全部卡上浮填洞，列内列外故意空位拖一次都被填掉
//     （大哥要的下方上浮、不留洞）；目标 = 原位时仍不压实。
{
  const gapped = base().map((m) =>
    m.id === "clock" ? { ...m, rect: { x: 8, y: 9, w: 4, h: 3 } } : m,
  );
  const p = previewMoveModule(gapped, "whatsapp-pending", { x: 0, y: 12, w: 4, h: 2 });
  assert.ok(p, "故意空位场景应有预览");
  check(rectEq(rectOf(p.items, "my-deals"), 8, 1, 4, 2), "my-deals 填原位");
  check(rectEq(rectOf(p.items, "clock"), 8, 3, 4, 3), "clock 上浮填掉列内故意空位");
  assertNoOverlap(p.items, "列内空位压实");
  // 列外故意空位：trend 故意下移，全量压实下拖 WhatsApp 也会把 trend 上浮填洞。
  const gappedOutside = base().map((m) =>
    m.id === "trend" ? { ...m, rect: { x: 0, y: 9, w: 8, h: 2 } } : m,
  );
  const q = previewMoveModule(gappedOutside, "whatsapp-pending", { x: 8, y: 12, w: 4, h: 2 });
  assert.ok(q, "列外空位场景应有预览");
  check(rectOf(q.items, "trend").y < 9, "列外故意空位全量压实上浮填掉");
  assertNoOverlap(q.items, "列外空位全量压实");
  // 目标 = 原位时不压实：存量空位原样保留，一张卡不动。
  const home = previewMoveModule(gapped, "whatsapp-pending", { x: 8, y: 1, w: 4, h: 2 });
  assert.ok(home, "拖回原位格应有预览");
  check(home.movedIds.length === 0, "目标 = 原位不压实存量空位");
  assert.deepEqual(home.items, gapped, "存量故意空位原样");
  checked += 1;
}

// 17) 大哥真实布局（2026-12-14 线上压实没生效）：本月新线索 / 今日待办
//     各宽 6 高 4，下排今日待跟进 / 今日新增线索 / WhatsApp 各宽 4 高 4。
//     此前专项误按高 2 测（行距 2），与大哥真实卡高 4 不符；现按 h=4、
//     行距 4 复现：今日待办下拖（整行 / 部分拖动整步）WhatsApp 必须上浮
//     填原位右半，拖回精确恢复、不留洞。
{
  const real = (): DashboardModuleEntry[] => [
    { id: "kpi", enabled: true, rect: { x: 0, y: 0, w: 12, h: 1 } },
    { id: "trend", enabled: true, rect: { x: 0, y: 1, w: 4, h: 4 } },
    { id: "clock", enabled: true, rect: { x: 4, y: 1, w: 4, h: 4 } },
    { id: "funnel", enabled: true, rect: { x: 8, y: 1, w: 4, h: 4 } },
    { id: "memos", enabled: true, rect: { x: 0, y: 5, w: 4, h: 4 } },
    { id: "feed", enabled: true, rect: { x: 4, y: 5, w: 4, h: 4 } },
    { id: "followups", enabled: true, rect: { x: 8, y: 5, w: 4, h: 4 } },
    { id: "leads", enabled: true, rect: { x: 0, y: 9, w: 6, h: 4 } },
    { id: "todos", enabled: true, rect: { x: 6, y: 9, w: 6, h: 4 } },
    { id: "today-followups", enabled: true, rect: { x: 0, y: 13, w: 4, h: 4 } },
    { id: "today-leads", enabled: true, rect: { x: 4, y: 13, w: 4, h: 4 } },
    { id: "whatsapp-pending", enabled: true, rect: { x: 8, y: 13, w: 4, h: 4 } },
  ];
  assertNoOverlap(real(), "真实布局 h=4");

  // A：WhatsApp 上拖到今日待办位再拖回，精确恢复、不留洞。
  const a1 = moveModuleTo(real(), "whatsapp-pending", { x: 8, y: 9, w: 4, h: 4 });
  check(rectEq(rectOf(a1, "whatsapp-pending"), 8, 9, 4, 4), "A WhatsApp 落今日待办位");
  check(rectEq(rectOf(a1, "todos"), 6, 13, 6, 4), "A 今日待办让位到下排");
  assertNoOverlap(a1, "A 上拖");
  const a2 = moveModuleTo(a1, "whatsapp-pending", { x: 8, y: 13, w: 4, h: 4 });
  assert.deepEqual(a2, real(), "A 拖回精确恢复真实布局，不留两洞");
  checked += 1;
  assertNoOverlap(a2, "A 拖回");

  // B：今日待办整行下拖，WhatsApp 上浮填原位右半；再拖回精确恢复。
  const b1 = moveModuleTo(real(), "todos", { x: 6, y: 13, w: 6, h: 4 });
  check(rectEq(rectOf(b1, "todos"), 6, 13, 6, 4), "B 今日待办落下排");
  check(rectEq(rectOf(b1, "whatsapp-pending"), 8, 9, 4, 4), "B WhatsApp 上浮填原位");
  assertNoOverlap(b1, "B 下拖");
  const b2 = moveModuleTo(b1, "todos", { x: 6, y: 9, w: 6, h: 4 });
  assert.deepEqual(b2, real(), "B 拖回精确恢复真实布局");
  checked += 1;
  assertNoOverlap(b2, "B 拖回");

  // B2（h=4 部分下拖）：今日待办只下拖 1~3 格（目标与原位纵向部分重叠）
  // 时整步到下排，WhatsApp 上浮填原位、不被挤下；拖回精确恢复。
  for (const targetY of [10, 11, 12]) {
    const c1 = moveModuleTo(real(), "todos", { x: 6, y: targetY, w: 6, h: 4 });
    check(rectEq(rectOf(c1, "todos"), 6, 13, 6, 4), `B2 今日待办下拖到 ${targetY} 整步落下排`);
    check(rectEq(rectOf(c1, "whatsapp-pending"), 8, 9, 4, 4), `B2 下拖到 ${targetY} WhatsApp 上浮填原位`);
    assertNoOverlap(c1, `B2 下拖到 ${targetY}`);
    const c2 = moveModuleTo(c1, "todos", { x: 6, y: 9, w: 6, h: 4 });
    assert.deepEqual(c2, real(), `B2 下拖到 ${targetY} 拖回精确恢复真实布局`);
    checked += 1;
  }

  // B3：WhatsApp 只上拖 1 格（目标 8,12）同样整步到 8,9，今日待办让到
  // 下排；再部分下拖整步拖回，精确恢复。
  const d1 = moveModuleTo(real(), "whatsapp-pending", { x: 8, y: 12, w: 4, h: 4 });
  check(rectEq(rectOf(d1, "whatsapp-pending"), 8, 9, 4, 4), "B3 WhatsApp 整步上拖落位");
  check(rectEq(rectOf(d1, "todos"), 6, 13, 6, 4), "B3 今日待办让位到下排");
  assertNoOverlap(d1, "B3 上拖一格");
  const d2 = moveModuleTo(d1, "whatsapp-pending", { x: 8, y: 10, w: 4, h: 4 });
  assert.deepEqual(d2, real(), "B3 拖回精确恢复真实布局");
  checked += 1;
  assertNoOverlap(d2, "B3 拖回");
}

// 18) 当前角色看不见的已开启卡堵洞（2026-12-14 线上拖走不上浮）：
//     渲染只画可见卡，但旧拖拽把全部 enabled 当障碍；一张看不见的卡
//     rect 与今日待办原位重叠时，今日待办下拖后 WhatsApp 被它堵住
//     不上浮、反而被挤下（纯逻辑按可见布局测全过、线上不过）。
//     传 visibleIds 后看不见的卡不作障碍、rect 原样保留。
{
  const visibleLayout = (): DashboardModuleEntry[] => [
    { id: "kpi", enabled: true, rect: { x: 0, y: 0, w: 12, h: 1 } },
    { id: "trend", enabled: true, rect: { x: 0, y: 1, w: 4, h: 2 } },
    { id: "clock", enabled: true, rect: { x: 4, y: 1, w: 4, h: 2 } },
    { id: "funnel", enabled: true, rect: { x: 8, y: 1, w: 4, h: 2 } },
    { id: "memos", enabled: true, rect: { x: 0, y: 3, w: 4, h: 2 } },
    { id: "feed", enabled: true, rect: { x: 4, y: 3, w: 4, h: 2 } },
    { id: "followups", enabled: true, rect: { x: 8, y: 3, w: 4, h: 2 } },
    { id: "leads", enabled: true, rect: { x: 0, y: 5, w: 6, h: 2 } },
    { id: "todos", enabled: true, rect: { x: 6, y: 5, w: 6, h: 2 } },
    { id: "today-followups", enabled: true, rect: { x: 0, y: 7, w: 4, h: 2 } },
    { id: "today-leads", enabled: true, rect: { x: 4, y: 7, w: 4, h: 2 } },
    { id: "whatsapp-pending", enabled: true, rect: { x: 8, y: 7, w: 4, h: 2 } },
    // 当前角色看不见（不渲染），但 enabled 且 rect 压住今日待办原位右半。
    { id: "finder-leads", enabled: true, rect: { x: 8, y: 5, w: 4, h: 2 } },
  ];
  const visibleIds = visibleLayout().filter((m) => m.id !== "finder-leads").map((m) => m.id);
  // 旧口径复现线上：不传 visibleIds，WhatsApp 不上浮、被挤到 y=9。
  const blocked = moveModuleTo(visibleLayout(), "todos", { x: 6, y: 7, w: 6, h: 2 });
  check(rectEq(rectOf(blocked, "whatsapp-pending"), 8, 9, 4, 2), "旧口径看不见的卡堵洞不上浮（复现线上）");
  // 新口径：WhatsApp 上浮填原位右半，看不见的卡 rect 原样不动。
  const floated = moveModuleTo(visibleLayout(), "todos", { x: 6, y: 7, w: 6, h: 2 }, visibleIds);
  check(rectEq(rectOf(floated, "todos"), 6, 7, 6, 2), "今日待办落下排");
  check(rectEq(rectOf(floated, "whatsapp-pending"), 8, 5, 4, 2), "WhatsApp 上浮填原位");
  check(rectEq(rectOf(floated, "finder-leads"), 8, 5, 4, 2), "看不见的卡 rect 原样保留");
  const back = moveModuleTo(floated, "todos", { x: 6, y: 5, w: 6, h: 2 }, visibleIds);
  assert.deepEqual(back, visibleLayout(), "拖回精确恢复原布局");
  checked += 1;
}

// 19) 全画布压实（2026-12-14 子集压实线上仍留洞后改）：存量重叠卡
//     压住今日待办原位（渲染时被盖住看不见、但 enabled 且角色可见）时，
//     今日待办下拖后原位洞必须被填上（重叠卡上浮显形或 WhatsApp 上浮），
//     可见卡之间不重叠，不留空洞。
{
  const layout = (): DashboardModuleEntry[] => [
    { id: "kpi", enabled: true, rect: { x: 0, y: 0, w: 12, h: 1 } },
    { id: "trend", enabled: true, rect: { x: 0, y: 1, w: 4, h: 2 } },
    { id: "clock", enabled: true, rect: { x: 4, y: 1, w: 4, h: 2 } },
    { id: "funnel", enabled: true, rect: { x: 8, y: 1, w: 4, h: 2 } },
    { id: "memos", enabled: true, rect: { x: 0, y: 3, w: 4, h: 2 } },
    { id: "feed", enabled: true, rect: { x: 4, y: 3, w: 4, h: 2 } },
    { id: "followups", enabled: true, rect: { x: 8, y: 3, w: 4, h: 2 } },
    { id: "leads", enabled: true, rect: { x: 0, y: 5, w: 6, h: 2 } },
    { id: "todos", enabled: true, rect: { x: 6, y: 5, w: 6, h: 2 } },
    { id: "my-deals", enabled: true, rect: { x: 6, y: 6, w: 4, h: 2 } },
    { id: "today-followups", enabled: true, rect: { x: 0, y: 7, w: 4, h: 2 } },
    { id: "today-leads", enabled: true, rect: { x: 4, y: 7, w: 4, h: 2 } },
    { id: "whatsapp-pending", enabled: true, rect: { x: 8, y: 7, w: 4, h: 2 } },
  ];
  const moved = moveModuleTo(layout(), "todos", { x: 6, y: 7, w: 6, h: 2 });
  check(rectEq(rectOf(moved, "todos"), 6, 7, 6, 2), "全量压实今日待办落下排");
  const holeFilled = moved.some(
    (m) => m.enabled && m.id !== "todos" && m.rect.x < 12 && 8 < m.rect.x + m.rect.w && m.rect.y < 7 && 5 < m.rect.y + m.rect.h,
  );
  check(holeFilled, "全量压实原位洞被填上不留空");
  assertNoOverlap(moved, "全量压实后");
}

console.log(`dashboard-grid-drag-test: 碰撞推移 ${checked} 项全部通过`);
