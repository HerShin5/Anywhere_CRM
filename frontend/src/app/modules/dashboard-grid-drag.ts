/**
 * 仪表盘网格拖拽 / 改大小纯逻辑（F2，2026-12-08）
 * ---------------------------------------------------------------
 * 12 列画布上的拖拽落点与改大小运算，不含 React、不碰 localStorage、不碰 DOM，
 * 方便用 tsx 直接实测（见 /tmp 的实测脚本，不提交）。
 * 布局类型与默认值见 dashboard-layout.ts；格子基础运算见 dashboard-grid.ts
 * （overlaps / isFree / findFirstFree / clampRect）。
 *
 * 约定（与任务书一致）：
 * - 所有函数只认已开启（enabled）的模块做碰撞判断；已下架的模块不占格子，
 *   但删 / 加时 rect 原样保留在 items 里（删只翻 enabled=false）。
 * - KPI 固定整行：rect 恒为 { x: 0, w: 12, h: 1 }，拖动只换 y（上下换行），
 *   不参与改大小与尺寸预设。
 * - 最近空位按与目标点的格子距离（曼哈顿距离 |dx| + |dy|）由近到远找，
 *   同距离时先按 y 再按 x（确定性顺序）；超出 maxDistance 找不到返回 null，
 *   调用方回原位 / 原尺寸 / 提示“空间不够”。
 */
import { GRID_SIZE_PRESETS, getModuleMinW, isModuleVisibleToRole } from "./dashboard-layout";
import type { DashboardModuleEntry, DashboardModuleId, GridRect } from "./dashboard-layout";
import { findFirstFree, isFree, overlaps } from "./dashboard-grid";

/** 画布列数（与 F1 的 12 列网格一致）。 */
export const GRID_COLUMNS = 12;
/** 改大小时高度上限（格子数）。 */
export const MAX_RESIZE_HEIGHT = 6;
/** 最近空位默认搜索半径（格子距离）；画布纵向无上限，正常总能找到。 */
export const DEFAULT_SEARCH_DISTANCE = 48;
/** 尺寸预设找空位的搜索半径：只在附近找，太远就算“空间不够”。 */
export const PRESET_SEARCH_DISTANCE = 8;

/** 当前角色看得见的模块 id 集合；不传 = 全部已开启都算（旧调用方/纯逻辑测试）。 */
export type VisibleModuleIds = ReadonlySet<DashboardModuleId> | readonly DashboardModuleId[];

function visibleSet(visibleIds?: VisibleModuleIds): ReadonlySet<DashboardModuleId> | null {
  if (!visibleIds) return null;
  return visibleIds instanceof Set ? visibleIds : new Set(visibleIds);
}

function enabledItems(
  items: readonly DashboardModuleEntry[],
  visibleIds?: VisibleModuleIds,
): DashboardModuleEntry[] {
  const visible = visibleSet(visibleIds);
  // 当前角色看不见的已开启模块不渲染、不占格：不能当拖拽/压实障碍，
  // 否则它 rect 与可见卡重叠时会堵住空洞（今日待办拖走 WhatsApp 不上浮）。
  // 它的 rect/enabled 原样保留，角色变了能回来；届时若与可见卡重叠，
  // 下一次拖拽会把它纳入推移/压实解开。
  return items.filter((m) => m.enabled && (!visible || visible.has(m.id)));
}

function clampInt(value: number, min: number, max: number): number {
  const n = Math.floor(value) || 0;
  return Math.min(max, Math.max(min, n));
}

/* ============ 指针 → 格子 ============ */

/** 量取网格几何用的快照（hook 在拖拽开始 / 滚动时重取，见 useDashboardGridDrag.ts）。 */
export interface GridGeometry {
  /** 网格左沿（视口坐标 px）。 */
  left: number;
  /** 网格顶沿（视口坐标 px）。 */
  top: number;
  /** 网格宽（px，12 列 + 11 条缝）。 */
  width: number;
  /** 列缝 / 行缝（px，grid gap）。 */
  gap: number;
  /** 单行高（px，不含缝；grid-auto-rows 的实际行高）。 */
  rowHeight: number;
  /** 列数，默认 12。 */
  cols?: number;
}

/**
 * 指针位置换算目标格：x = 指针所在列，y = 指针所在行。
 * 列宽 = (width + gap) / cols（一列 + 一条缝）；行距 = rowHeight + gap。
 * x 夹到 0..cols-1，y 不小于 0；几何非法时回 (0, 0)。
 */
export function pointerToGrid(clientX: number, clientY: number, geom: GridGeometry): { x: number; y: number } {
  const cols = geom.cols ?? GRID_COLUMNS;
  if (!(geom.width > 0) || !(geom.rowHeight > 0) || cols <= 0) return { x: 0, y: 0 };
  const colPitch = (geom.width + geom.gap) / cols;
  const rowPitch = geom.rowHeight + geom.gap;
  const x = clampInt(Math.floor((clientX - geom.left) / colPitch), 0, cols - 1);
  const y = Math.max(0, Math.floor((clientY - geom.top) / rowPitch));
  return { x, y };
}

/* ============ 最近空位 ============ */

/**
 * 在 desired 附近找第一个能放下 w × h 的空位（ignoreId 的那项不参与碰撞，
 * 挪格子时用）。按曼哈顿距离由近到远，同距离先 y 后 x；超出 maxDistance
 * 返回 null（调用方回原位）。w / h 先夹到 1..12。
 */
export function nearestFreeRect(
  items: readonly DashboardModuleEntry[],
  desired: GridRect,
  ignoreId?: DashboardModuleId,
  maxDistance: number = DEFAULT_SEARCH_DISTANCE,
  visibleIds?: VisibleModuleIds,
): GridRect | null {
  const w = clampInt(desired.w, 1, GRID_COLUMNS);
  const h = clampInt(desired.h, 1, GRID_COLUMNS);
  const tx = clampInt(desired.x, 0, GRID_COLUMNS - w);
  const ty = Math.max(0, Math.floor(desired.y) || 0);
  const placed = enabledItems(items, visibleIds);
  for (let d = 0; d <= maxDistance; d++) {
    const candidates: GridRect[] = [];
    for (let y = Math.max(0, ty - d); y <= ty + d; y++) {
      const dy = Math.abs(y - ty);
      if (dy > d) continue;
      const rem = d - dy;
      const xs = rem === 0 ? [tx] : [tx - rem, tx + rem];
      for (const x of xs) {
        if (x < 0 || x + w > GRID_COLUMNS) continue;
        candidates.push({ x, y, w, h });
      }
    }
    candidates.sort((a, b) => a.y - b.y || a.x - b.x);
    for (const c of candidates) {
      if (isFree(placed, c, ignoreId)) return c;
    }
  }
  return null;
}

/**
 * KPI 专用：找离 targetY 最近的能放整行（{ x: 0, y, w: 12, h: 1 }）的行。
 * 扫描顺序 targetY、+1、-1、+2、-2……（同距离优先往下）；超出 maxDistance 返回 null。
 */
export function nearestFreeKpiY(
  items: readonly DashboardModuleEntry[],
  targetY: number,
  maxDistance: number = DEFAULT_SEARCH_DISTANCE,
): number | null {
  const placed = enabledItems(items);
  const ty = Math.max(0, Math.floor(targetY) || 0);
  for (let d = 0; d <= maxDistance; d++) {
    const ys = d === 0 ? [ty] : [ty + d, ty - d];
    for (const y of ys) {
      if (y < 0) continue;
      if (isFree(placed, { x: 0, y, w: 12, h: 1 }, "kpi")) return y;
    }
  }
  return null;
}

/* ============ 拖拽落位：碰撞推移（2026-12-14 重做） ============ */

/**
 * 拖拽模型（学 react-grid-layout 的 moveElement + placeholder，2026-12-14）：
 * 旧版 moveModuleTo 只用 nearestFreeRect 找空位、其他卡永不移动，于是占位
 * 跳到远处空洞、向上拖占位弹回原位、WhatsApp 卡拖走拖不回——大哥亲拖证伪。
 * 新模型：被拖卡就落在指针指向的目标格（占位 = 目标格，不跳空洞），
 * 被撞的卡确定性让位：
 * - 相邻换位（目标格与原位重叠或贴边）且被撞卡整块平移回原位方向后
 *   不与目标格 / 其余卡重叠时整块交换——单卡同尺寸是其特例，trend 宽卡
 *   与下方两张窄卡也一样（KPI 高 1、下一行高 2，平移必撞目标格，
 *   几何上只能推移，拖回时靠压实恢复）；上下拖一格就是换位观感，
 *   拖回时整块换回，不在原位留洞。远距离拖到别的卡上不交换（被撞卡
 *   不许瞬移到遥远的原位），走下面的推移 + 压实；
 * - 其余情况被撞卡向下推移：按 (y, x, 原序) 确定性顺序逐张放置，
 *   撞到已放的卡就下移到撞它那张的底边，级联到底，纵向无上限所以
 *   总能放下，不重叠、不振荡；
 * - 垂直压实回填（2026-12-14 复查补、按大哥真实布局再修）：推移 / 拖走
 *   会在原位挤出空洞，下面的卡不填回、拖回也恢复不整齐。上一版限高
 *   上浮（最多上浮被拖卡高、一步步挪撞卡就停）在大哥真实尺寸下没生效：
 *   本月新线索 / 今日待办各宽 6、下排三张各宽 4，WhatsApp 上拖今日待办
 *   再拖回，今日新增线索被推移到下方后与原位 / 目标格只贴边不相交，
 *   不在压实范围、留在原地留洞；今日待办下拖，WhatsApp 被推移到下方，
 *   逐步上浮第一步就撞今日待办停住，跳不过去填原位洞。
 *   现改为受影响列从顶扫描压实：被推移的卡、以及原本在原位下方且与
 *   原位 / 目标格 / 被推移卡 / 整块交换卡（原位置与新位置）横向相交的
 *   卡，按原 (y, x) 顺序逐张放到其列内从顶往下第一个放得下的位置
 *   （x 不变），被拖卡、整块交换卡与范围外卡固定作障碍。扫描能跳过
 *   中间挡路的卡落进上方空洞，往返拖回精确恢复。权衡故意空位：加载、
 *   改大小、删 / 加模块都不压实，存量布局原样；目标 = 原位不压实；
 *   受影响列外的故意空位不动，受影响列内的空位会被同列卡上浮填掉
 *   ——这正是大哥要的“下方上浮”，列内故意留白拖一次就没了。
 * - 每次预览都从拖拽开始的原始布局重算（调用方传原始 items），指针来回
 *   扫过同一格结果恒定，不累积漂移。
 * 已下架（enabled=false）的卡不占格、rect 原样保留；布局存储格式不变。
 */
export interface DragPreview {
  /** 预览布局（被拖卡在目标格、被撞卡已让位），松手提交的就是这一份。 */
  items: DashboardModuleEntry[];
  /** 被拖卡的目标格（占位框就画这里，x/y 已夹到画布内）。 */
  target: GridRect;
  /** rect 与原始布局不同的 id（含被拖卡本身，若它真挪了窝）。 */
  movedIds: DashboardModuleId[];
}

/** 推移迭代上限：纵向无上限正常几步就完，超限说明输入退化，返回 null 让调用方提示。 */
const MAX_PUSH_STEPS = 4096;

export function previewMoveModule(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  target: GridRect,
  visibleIds?: VisibleModuleIds,
): DragPreview | null {
  const entry = items.find((m) => m.id === id);
  if (!entry || !entry.enabled) return null;
  const origin = entry.rect;
  const dest: GridRect =
    id === "kpi"
      ? { x: 0, y: Math.max(0, Math.floor(target.y) || 0), w: 12, h: 1 }
      : {
          x: clampInt(target.x, 0, GRID_COLUMNS - origin.w),
          y: Math.max(0, Math.floor(target.y) || 0),
          w: origin.w,
          h: origin.h,
        };

  // 纵向整步换位（2026-12-14 复查再修）：目标格与原位纵向部分重叠时
  // （下拖 1 格、卡高 2 格），目标格同时压着原位和下排卡，下排卡被向下
  // 推移、压实上浮又被目标格挡住，原位留洞、WhatsApp 反而被挤下——
  // 大哥真实布局今日待办下拖就是这个。纵向拖动只要目标格还与原位
  // 横向相交，就整步到原位下方 / 上方一整卡高：下排卡整块交换或压实
  // 上浮填原位，占位 = 落点不变。横向挪开到与原位不相交后仍可自由
  // 落在错行位置，不堵故意错行排版。
  if (dest.x < origin.x + origin.w && origin.x < dest.x + dest.w) {
    if (dest.y > origin.y && dest.y < origin.y + origin.h) {
      dest.y = origin.y + origin.h;
    } else if (dest.y < origin.y && dest.y + dest.h > origin.y) {
      dest.y = Math.max(0, origin.y - origin.h);
    }
  }

  // 目标格 = 原位：拖回出发点，一张卡都不动（也不压实存量空位）。
  if (dest.x === origin.x && dest.y === origin.y) {
    return { items: [...items], target: dest, movedIds: [] };
  }

  const visible = visibleSet(visibleIds);
  const others = items
    .map((m, index) => ({ m, index }))
    .filter(({ m }) => m.enabled && m.id !== id && (!visible || visible.has(m.id)))
    .sort((a, b) => a.m.rect.y - b.m.rect.y || a.m.rect.x - b.m.rect.x || a.index - b.index)
    .map(({ m }) => m);
  const originalIndex = new Map(items.map((m, index) => [m.id, index]));

  const placed: GridRect[] = [dest];
  const nextRect = new Map<DashboardModuleId, GridRect>();
  nextRect.set(id, dest);

  // 相邻整块交换：目标格与原位重叠或贴边时，被撞卡整块按
  // (原位 - 目标格) 平移；平移后都在画布内、不撞目标格、不撞未被撞的卡
  // 才交换（单卡同尺寸平移后正好落原位）。远距离不交换，防被撞卡瞬移。
  const collided = others.filter((m) => overlaps(m.rect, dest));
  const adjacent =
    dest.x <= origin.x + origin.w &&
    origin.x <= dest.x + dest.w &&
    dest.y <= origin.y + origin.h &&
    origin.y <= dest.y + dest.h;
  const swappedIds = new Set<DashboardModuleId>();
  if (adjacent && collided.length > 0) {
    const dx = origin.x - dest.x;
    const dy = origin.y - dest.y;
    const shifted = collided.map((m) => ({ id: m.id, rect: { ...m.rect, x: m.rect.x + dx, y: m.rect.y + dy } }));
    const collidedIds = new Set(collided.map((m) => m.id));
    const clean = shifted.every(
      ({ rect }) =>
        rect.x >= 0 &&
        rect.x + rect.w <= GRID_COLUMNS &&
        rect.y >= 0 &&
        !overlaps(rect, dest) &&
        others.every((m) => collidedIds.has(m.id) || !overlaps(m.rect, rect)),
    );
    if (clean) {
      for (const { id: swappedId, rect } of shifted) {
        swappedIds.add(swappedId);
        nextRect.set(swappedId, rect);
        placed.push(rect);
      }
    }
  }

  // 其余卡按确定性顺序放置：撞到已放的就向下推移到撞它那张的底边，级联。
  const pushedIds = new Set<DashboardModuleId>();
  for (const m of others) {
    if (swappedIds.has(m.id)) continue;
    const rect: GridRect = { ...m.rect };
    let steps = 0;
    for (;;) {
      const hit = placed.filter((p) => overlaps(p, rect));
      if (hit.length === 0) break;
      rect.y = Math.max(...hit.map((p) => p.y + p.h));
      steps += 1;
      if (steps > MAX_PUSH_STEPS) return null;
    }
    if (rect.y !== m.rect.y) pushedIds.add(m.id);
    nextRect.set(m.id, rect);
    placed.push(rect);
  }

  // 垂直压实回填（受影响列从顶扫描，见文件头）：被推移卡、以及原位下方
  // 与原位 / 目标格 / 被推移卡 / 交换卡横向相交的卡，按原 (y, x) 顺序
  // 放到列内从顶第一个放得下的位置；被拖卡、交换卡、范围外卡固定。
  // 交换卡的原 / 新位置都算受影响范围：WhatsApp 拖回与今日待办交换后，
  // 今日新增线索只与今日待办原位置相交、与原位 / 目标格只贴边，
  // 靠这一条才进压实范围上浮填洞。
  const affected: GridRect[] = [
    origin,
    dest,
    ...others.filter((m) => pushedIds.has(m.id)).map((m) => m.rect),
    ...others.filter((m) => swappedIds.has(m.id)).map((m) => m.rect),
    ...[...swappedIds].map((swappedId) => nextRect.get(swappedId)).filter((r): r is GridRect => !!r),
  ];
  const xIntersects = (a: GridRect, b: GridRect) => a.x < b.x + b.w && b.x < a.x + a.w;
  const compactable = others
    .filter(
      (m) =>
        !swappedIds.has(m.id) &&
        (pushedIds.has(m.id) ||
          (m.rect.y > origin.y && affected.some((r) => xIntersects(m.rect, r)))),
    )
    .sort(
      (a, b) =>
        a.rect.y - b.rect.y ||
        a.rect.x - b.rect.x ||
        (originalIndex.get(a.id) ?? 0) - (originalIndex.get(b.id) ?? 0),
    );
  if (compactable.length > 0) {
    const compactableIds = new Set(compactable.map((m) => m.id));
    const fixed: GridRect[] = [dest];
    for (const m of others) {
      if (compactableIds.has(m.id)) continue;
      const rect = nextRect.get(m.id);
      if (rect) fixed.push(rect);
    }
    for (const m of compactable) {
      // 从顶往下找第一个放得下的 y（x 不变）；纵向无上限，总能找到。
      let y = 0;
      for (;;) {
        const candidate: GridRect = { x: m.rect.x, y, w: m.rect.w, h: m.rect.h };
        const hit = fixed.filter((p) => overlaps(p, candidate));
        if (hit.length === 0) {
          nextRect.set(m.id, candidate);
          fixed.push(candidate);
          break;
        }
        y = Math.min(...hit.map((p) => p.y + p.h));
      }
    }
  }

  const movedIds: DashboardModuleId[] = [];
  const nextItems = items.map((m) => {
    const rect = nextRect.get(m.id);
    if (!rect) return m;
    if (rect.x !== m.rect.x || rect.y !== m.rect.y || rect.w !== m.rect.w || rect.h !== m.rect.h) {
      movedIds.push(m.id);
      return { ...m, rect };
    }
    return m;
  });
  return { items: nextItems, target: dest, movedIds };
}

/**
 * 把 id 挪到 target 格（返回新 items，不改传入的数组）：走 previewMoveModule
 * 的碰撞推移，被撞卡让位 / 交换；id 不存在、未开启或推移失败时原样返回。
 * 拖拽松手时 hook 直接提交拖动中的同一份 preview，这里供非拖拽调用方与测试用。
 */
export function moveModuleTo(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  target: GridRect,
  visibleIds?: VisibleModuleIds,
): DashboardModuleEntry[] {
  const preview = previewMoveModule(items, id, target, visibleIds);
  return preview ? preview.items : [...items];
}

/* ============ 改大小 ============ */

/** 改大小夹取（G1，2026-12-08）：w 夹 minW..12（该模块的最小宽度，不再是 1），h 夹 1..6。KPI 不参与改大小，别传它。 */
export function clampResizeSize(id: DashboardModuleId, w: number, h: number): { w: number; h: number } {
  return { w: clampInt(w, getModuleMinW(id), GRID_COLUMNS), h: clampInt(h, 1, MAX_RESIZE_HEIGHT) };
}

/** clampResizeSize 的同名别名（供 G2 / 外部调用方按 id 夹取时用，与上面同一实现）。 */
export const clampResizeSizeFor = clampResizeSize;

/**
 * 在原位置求能放下的最大尺寸（返回 rect，不改 items）：
 * 先缩 w 再缩 h（h 从大到小，每档 h 下 w 从大到小），第一个 isFree 的即最大；
 * w 绝不缩到该模块 minW 以下（G1，2026-12-08：此前下限是 1，卡片会被压成
 * 1 格宽的竖窄条）；x 超出时往左挪到 x + w ≤ 12；在 minW 下原位放不下
 * （输入布局本身已重叠的退化情况）回原尺寸，调用方 toast“空间不够”。
 */
export function fitResize(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  desiredW: number,
  desiredH: number,
  visibleIds?: VisibleModuleIds,
): GridRect {
  const entry = items.find((m) => m.id === id);
  if (!entry) return { x: 0, y: 0, w: 4, h: 2 };
  const minW = getModuleMinW(id);
  const { w: w0, h: h0 } = clampResizeSize(id, desiredW, desiredH);
  const placed = enabledItems(items, visibleIds);
  for (let h = h0; h >= 1; h--) {
    for (let w = w0; w >= minW; w--) {
      const x = Math.min(entry.rect.x, GRID_COLUMNS - w);
      const rect: GridRect = { x, y: entry.rect.y, w, h };
      if (isFree(placed, rect, id)) return rect;
    }
  }
  return { ...entry.rect };
}

/**
 * 改大小并写回 items（返回新数组）：KPI 不参与（原样返回）；其余走 fitResize，
 * 尺寸没变时原样返回（不制造无意义的新数组）。
 */
export function resizeModule(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  desiredW: number,
  desiredH: number,
  visibleIds?: VisibleModuleIds,
): DashboardModuleEntry[] {
  if (id === "kpi") return [...items];
  const entry = items.find((m) => m.id === id);
  if (!entry || !entry.enabled) return [...items];
  const fitted = fitResize(items, id, desiredW, desiredH, visibleIds);
  if (
    fitted.x === entry.rect.x &&
    fitted.y === entry.rect.y &&
    fitted.w === entry.rect.w &&
    fitted.h === entry.rect.h
  ) {
    return [...items];
  }
  return items.map((m) => (m.id === id ? { ...m, rect: fitted } : m));
}

/* ============ 尺寸预设 ============ */

/**
 * 尺寸预设：点一下把 id 改成预设尺寸（GRID_SIZE_PRESETS 的小 / 中 / 大）。
 * 预设必须精确尺寸：预设 w 小于该模块 minW 时直接返回 null（G1，2026-12-08，
 * 不许悄悄缩到 minW 去放），调用方 toast“空间不够，先挪开旁边的卡”，布局不动。
 * 先试原位置放精确尺寸，放不下时在附近（PRESET_SEARCH_DISTANCE 内）找最近空位；
 * 附近也放不下返回 null（调用方 toast，布局不动）。
 * KPI 不参与，返回 null。
 */
export function applySizePreset(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  preset: { w: number; h: number },
  maxDistance: number = PRESET_SEARCH_DISTANCE,
  visibleIds?: VisibleModuleIds,
): { items: DashboardModuleEntry[]; rect: GridRect } | null {
  if (id === "kpi") return null;
  const entry = items.find((m) => m.id === id);
  if (!entry || !entry.enabled) return null;
  const minW = getModuleMinW(id);
  if (preset.w < minW) return null;
  const w = clampInt(preset.w, minW, GRID_COLUMNS);
  const h = clampInt(preset.h, 1, MAX_RESIZE_HEIGHT);
  const desired: GridRect = { x: entry.rect.x, y: entry.rect.y, w, h };
  const placed = enabledItems(items, visibleIds);
  if (isFree(placed, desired, id)) {
    return { items: items.map((m) => (m.id === id ? { ...m, rect: desired } : m)), rect: desired };
  }
  const spot = nearestFreeRect(items, desired, id, maxDistance, visibleIds);
  if (!spot) return null;
  return { items: items.map((m) => (m.id === id ? { ...m, rect: spot } : m)), rect: spot };
}

/* ============ 存量窄卡修复（G2，2026-12-08） ============ */

/**
 * 修复已存布局里的窄卡（G2，2026-12-08）：G1 只堵住以后不再压扁，
 * 但 localStorage 里已有的 w < minW 的 rect（如被压成 1 格的本月新线索卡）
 * 读时仍按原尺寸渲染——加载时（loadDashboardLayout）调这里修好。
 *
 * 逐项按布局顺序处理，只修已开启的模块；修好一项再处理下一项，
 * 加宽后的 rect 立即参与后续的重叠判断：
 * - 原地加宽：w 改成 minW，h 不动；x + minW > 12 时 x 左挪到 12 - minW；
 *   加宽后与工作集里所有已开启卡（忽略自身）都不重叠就原地修好——
 *   这里按全部已开启卡判断，不只看已处理过的：否则加宽后撞上后面
 *   还没处理的那张卡，会修出新的重叠；
 * - 原地放不下：nearestFreeRect 找最近能放下 minW 的空位（半径给足，
 *   DEFAULT_SEARCH_DISTANCE），找到就搬过去；
 * - 实在没空位（半径内找不到）：保持原样窄条，不修出新问题。
 * 返回新数组（不改传入的项）与被修好的 id；没改动时 repairedIds 为空。
 * KPI：minW 12，存里 w < 12 的 KPI 同样按上面规则修回整行。
 */
export function repairNarrowRects(
  items: readonly DashboardModuleEntry[],
): { items: DashboardModuleEntry[]; repairedIds: DashboardModuleId[] } {
  const working: DashboardModuleEntry[] = items.map((m) => ({ ...m, rect: { ...m.rect } }));
  const repairedIds: DashboardModuleId[] = [];
  for (const entry of working) {
    if (!entry.enabled) continue;
    const minW = getModuleMinW(entry.id);
    if (entry.rect.w >= minW) continue;
    const widened: GridRect = {
      x: Math.min(entry.rect.x, GRID_COLUMNS - minW),
      y: entry.rect.y,
      w: minW,
      h: entry.rect.h,
    };
    if (isFree(enabledItems(working), widened, entry.id)) {
      entry.rect = widened;
      repairedIds.push(entry.id);
      continue;
    }
    const spot = nearestFreeRect(working, widened, entry.id, DEFAULT_SEARCH_DISTANCE);
    if (spot) {
      entry.rect = spot;
      repairedIds.push(entry.id);
      continue;
    }
    // 实在没空位：保持原样（窄条），不修出新问题。
  }
  return { items: working, repairedIds };
}

/* ============ 模块库：删 / 加 ============ */

/**
 * 从画布拿掉：只翻 enabled=false，rect 原样保留（随时能加回来），
 * 不动任何数据、不调任何删除接口。已下架时原样返回。
 */
export function removeModuleFromLayout(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
): DashboardModuleEntry[] {
  const entry = items.find((m) => m.id === id);
  if (!entry || !entry.enabled) return [...items];
  return items.map((m) => (m.id === id ? { ...m, enabled: false } : m));
}

/**
 * 加回画布：enabled=true。先看删之前留下的 rect 现在还空不空，空就原样放回去
 * （位置与大小都保留）；被占了才放进第一个空位（findFirstFree，只看已开启的模块）。
 * G2（2026-12-08）：加回时先按 minW 夹宽——删之前那张卡本身可能就是
 * 被压扁的窄条（w < minW），原样放回去会恢复成窄条。夹宽：w = max(原 w, minW)，
 * x 超出时左挪到 12 - w；夹宽后原位放得下就原位放回（写回夹宽后的 rect），
 * 放不下再找第一个能放下加宽后尺寸的空位。KPI 不参与（固定 12×1 已是现状）。
 * 已在画布上时原样返回（rect 不动）。
 * H1（2026-12-08）防守：传了 role 时，当前角色看不见的 id 拒绝加回，
 * 直接返回原样（不改 enabled、不动 rect）；不传 role 时保持旧行为
 * （纯逻辑调用方、旧测试不受影响）。模块库只列可见模块，所以正常流程
 * 走不到这道防线，这里只防别的入口绕过模块库把不可见模块加回画布。
 * 返回加回后的 items 与落位 rect。
 */
export function addModuleToLayout(
  items: readonly DashboardModuleEntry[],
  id: DashboardModuleId,
  role?: string | null,
): { items: DashboardModuleEntry[]; rect: GridRect } {
  const entry = items.find((m) => m.id === id);
  if (!entry) return { items: [...items], rect: { x: 0, y: 0, w: 4, h: 2 } };
  if (role !== undefined && role !== null && !isModuleVisibleToRole(id, role)) {
    return { items: [...items], rect: { ...entry.rect } };
  }
  if (entry.enabled) return { items: [...items], rect: { ...entry.rect } };
  // 找空位只看当前角色看得见的卡：看不见的已开启卡不渲染、不占格，
  // 不能把加回的卡挤到远处（与拖拽/压实同一口径）。
  const placed =
    role !== undefined && role !== null
      ? enabledItems(
          items,
          items.filter((m) => isModuleVisibleToRole(m.id, role)).map((m) => m.id),
        )
      : enabledItems(items);
  // KPI：固定 12×1，已是现状，原样走老路径。
  if (id === "kpi") {
    if (isFree(placed, entry.rect)) {
      return {
        items: items.map((m) => (m.id === id ? { ...m, enabled: true } : m)),
        rect: { ...entry.rect },
      };
    }
    const rect = findFirstFree(placed, 12, 1);
    return {
      items: items.map((m) => (m.id === id ? { ...m, enabled: true, rect } : m)),
      rect,
    };
  }
  const minW = getModuleMinW(id);
  const w = Math.max(entry.rect.w, minW);
  const widened: GridRect = {
    x: Math.min(entry.rect.x, GRID_COLUMNS - w),
    y: entry.rect.y,
    w,
    h: entry.rect.h,
  };
  // 删之前的位置（夹宽后）还空着：按夹宽后的尺寸放回去。
  if (isFree(placed, widened)) {
    return {
      items: items.map((m) => (m.id === id ? { ...m, enabled: true, rect: widened } : m)),
      rect: { ...widened },
    };
  }
  const rect = findFirstFree(placed, w, entry.rect.h);
  return {
    items: items.map((m) => (m.id === id ? { ...m, enabled: true, rect } : m)),
    rect,
  };
}
