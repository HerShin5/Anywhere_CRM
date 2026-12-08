/**
 * 模块化配置页（C 批）。
 * 点一下就全站换上，刷新、重新登录后还保持（localStorage + 开机应用，见 themes.ts）。
 *
 * 6 个分类区块：卡片样式、网页配色、风格、曲线图、柱状图、仪表盘模块。
 * 每个选项都是活的真组件预览（不是截图）：预览容器上的 data-* 属性只影响
 * 容器内部（A 批 `:root[data-x], [data-x]` 并列选择器），点选是唯一改全站的入口。
 * 权限：router/main 没有集中拦截 adminOnly 的逻辑，Layout 只负责隐藏菜单，
 * 所以这里用 useAuth 再加一道守卫，非 admin / super_admin 只看无权限提示。
 *
 * 第 6 分类“仪表盘模块”：开关 / 顺序 / 列归属改了立刻 apply + save 全站生效
 * （dashboard-layout.ts 的 applyDashboardLayout + saveDashboardLayout），
 * 刷新、重新登录后还保持（useDashboardLayout 订阅事件 + storage 同步）。
 * D2 批：左右列比例（1:1 / 3:2 / 2:1 / 3:1）存在 layout.ratio 里，与仪表盘上的
 * 边沿拖动、中间缝拖动是同一份状态，改动互相实时同步；预览按当前比例画。
 */
import "./ModuleConfig.css";
import { useAuth } from "../store";
import { useToast } from "../components/Toast";
import { Button, EmptyState } from "../components/ui";
import { ConfigOptionCard, ConfigSection } from "../components/ConfigOption";
import { SAMPLE_TREND, TrendChart } from "../components/TrendChart";
import { useModuleConfig } from "../modules/useModuleConfig";
import { useDashboardLayout } from "../modules/useDashboardLayout";
import {
  MODULES,
  COLUMN_RATIOS,
  applyDashboardLayout,
  resetDashboardLayout,
  saveDashboardLayout,
} from "../modules/dashboard-layout";
import type {
  ColumnRatio,
  DashboardLayout,
  DashboardModuleId,
  DashboardColumn,
} from "../modules/dashboard-layout";
import { ratioToFr } from "../modules/dashboard-resize";
import {
  applyModuleConfig,
  applyPreset,
  matchPreset,
  resetModuleConfig,
  saveModuleConfig,
  BAR_STYLES,
  CARD_STYLES,
  LINE_STYLES,
  PALETTES,
  PRESETS,
} from "../modules/themes";
import type { BarStyleId, CardStyleId, LineStyleId, ModuleConfig, PaletteId, PresetId } from "../modules/themes";

/** 三套整套预设的中文名 / 说明（PRESETS 只给 id 和值，名字由本页定）。 */
const PRESET_META: { id: PresetId; label: string; hint: string }[] = [
  { id: "command", label: "指挥台", hint: "石墨琥珀 + 发丝线白卡 + 圆角竖条（V2 默认）" },
  { id: "paper-desk", label: "纸面工作台", hint: "纸面暖调 + 扁平无边框 + 直角扁平" },
  { id: "route-map", label: "航线图", hint: "航线蓝 + 发丝线白卡 + 渐变填充" },
];

/** 仪表盘模块三档列归属的中文名（dashboard-layout.ts 的 DashboardColumn）。 */
const COL_META: { id: DashboardColumn; label: string }[] = [
  { id: "full", label: "占整行" },
  { id: "left", label: "放左列" },
  { id: "right", label: "放右列" },
];

function colLabel(col: DashboardColumn): string {
  return COL_META.find((c) => c.id === col)?.label ?? col;
}

/** 列归属改动时的 toast 文案（“已把 XX 放到左列”这类）。 */
function colToast(col: DashboardColumn): string {
  if (col === "left") return "放到左列";
  if (col === "right") return "放到右列";
  return "放到整行";
}

export function ModuleConfig() {
  const toast = useToast();
  const { user } = useAuth();
  const config = useModuleConfig();
  const currentPreset = matchPreset(config);
  // 仪表盘布局：初始值即 loadDashboardLayout()，改动经事件实时跟随（useDashboardLayout）。
  const layout = useDashboardLayout();

  // 非管理员直接看守卫提示（菜单里本就看不到本页，这里防直接敲地址进来）。
  if (!user || (user.role !== "admin" && user.role !== "super_admin")) {
    return (
      <div className="page-grid">
        <EmptyState title="无权限访问" hint="模块化配置仅管理员可用，如需调整请联系管理员。" />
      </div>
    );
  }

  /** 点选单个类目：拼出新 config（preset 按五项重算，匹配不上就是 custom），apply + save 全站实时跟随。 */
  function applyChange(next: ModuleConfig, message: string) {
    const withPreset: ModuleConfig = { ...next, preset: matchPreset(next) };
    applyModuleConfig(withPreset);
    saveModuleConfig(withPreset);
    toast.success(message);
  }

  function handleReset() {
    resetModuleConfig();
    toast.success("已恢复默认配置");
  }

  /* ---- 仪表盘模块布局（第 6 分类）：每次改动 apply + save，立刻全站生效并持久化 ---- */
  function applyLayoutChange(next: DashboardLayout, message: string) {
    applyDashboardLayout(next);
    saveDashboardLayout(next);
    toast.success(message);
  }

  function toggleModule(id: DashboardModuleId) {
    const entry = layout.modules.find((m) => m.id === id);
    if (!entry) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const next: DashboardLayout = {
      ...layout,
      modules: layout.modules.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
    };
    applyLayoutChange(next, entry.enabled ? `已隐藏${label}` : `已显示${label}`);
  }

  function moveModule(id: DashboardModuleId, direction: -1 | 1) {
    const index = layout.modules.findIndex((m) => m.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= layout.modules.length) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const modules = [...layout.modules];
    [modules[index], modules[target]] = [modules[target], modules[index]];
    applyLayoutChange({ ...layout, modules }, direction < 0 ? `已把${label}上移` : `已把${label}下移`);
  }

  function setModuleCol(id: DashboardModuleId, col: DashboardColumn) {
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const next: DashboardLayout = {
      ...layout,
      modules: layout.modules.map((m) => (m.id === id ? { ...m, col } : m)),
    };
    applyLayoutChange(next, `已把${label}${colToast(col)}`);
  }

  /* D2 批：左右列比例（与仪表盘中间缝拖动同一份 layout.ratio，改动实时同步）。 */
  function setColumnRatio(ratio: ColumnRatio) {
    if (ratio === layout.ratio) return;
    applyLayoutChange({ ...layout, ratio }, `左右列比例已改为 ${ratio}`);
  }

  function handleResetLayout() {
    resetDashboardLayout();
    toast.success("已恢复默认布局");
  }

  return (
    <div className="page-grid mc-page">
      <div className="page-head">
        <div>
          <h1>模块化配置</h1>
          <p>点一下就全站换上，刷新、重新登录后还保持</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={handleReset}>
            恢复默认
          </Button>
        </div>
      </div>

      {/* ---- 1. 卡片样式 ---- */}
      <ConfigSection title="卡片样式" hint="卡片底色、描边、圆角和阴影，点一下全站卡片一起换">
        {CARD_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.cardStyle === opt.id}
            onSelect={() =>
              applyChange({ ...config, cardStyle: opt.id as CardStyleId }, `已切换为${opt.label}`)
            }
          >
            <div className="mc-preview" data-card-style={opt.id}>
              <div className="card mc-mini-kpi">
                <div className="card-body">
                  <div className="mc-mini-label">本月新增客户</div>
                  <div className="mc-mini-num num">128</div>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 2. 网页配色 ---- */}
      <ConfigSection title="网页配色" hint="品牌色、侧边栏和页面底色，点一下全站一起换">
        {(Object.entries(PALETTES) as [PaletteId, (typeof PALETTES)[PaletteId]][]).map(([id, meta]) => (
          <ConfigOptionCard
            key={id}
            title={meta.label}
            hint={meta.hint}
            selected={config.palette === id}
            onSelect={() => applyChange({ ...config, palette: id }, `已切换为${meta.label}`)}
          >
            <div className="mc-preview" data-palette={id}>
              <div className="mc-swatches">
                {meta.swatches.map((color) => (
                  <span key={color} style={{ background: color }} />
                ))}
              </div>
              <div className="mc-palette-mini">
                <div className="mc-mini-side">
                  <span className="mc-mini-side-dot" />
                  <span className="mc-mini-side-line" />
                  <span className="mc-mini-side-line" />
                  <span className="mc-mini-side-line" />
                </div>
                <div className="mc-mini-main">
                  <span className="btn btn-primary btn-sm">新建客户</span>
                  <div className="card mc-mini-card">
                    <div className="card-body">
                      <div className="mc-mini-label">本月新增客户</div>
                      <div className="mc-mini-num num">128</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 3. 风格（整套预设） ---- */}
      <ConfigSection
        title="风格"
        hint={
          currentPreset === "custom"
            ? "三套整套预设，点一下配色、卡片、图表整站一起换 · 当前为自定义组合"
            : "三套整套预设，点一下配色、卡片、图表整站一起换"
        }
      >
        {PRESET_META.map((meta) => {
          const preset = PRESETS[meta.id];
          return (
            <ConfigOptionCard
              key={meta.id}
              title={meta.label}
              hint={meta.hint}
              selected={currentPreset === meta.id}
              onSelect={() => {
                applyPreset(meta.id);
                toast.success(`已切换为${meta.label}`);
              }}
            >
              <div
                className="mc-preview"
                data-palette={preset.palette}
                data-card-style={preset.cardStyle}
                data-bar-style={preset.barStyle}
              >
                <div className="mc-preset-mini">
                  <div className="mc-mini-side">
                    <span className="mc-mini-side-dot" />
                    <span className="mc-mini-side-line" />
                    <span className="mc-mini-side-line" />
                  </div>
                  <div className="mc-preset-main">
                    <div className="card mc-mini-card">
                      <div className="card-body">
                        <div className="mc-mini-label">本月新增客户</div>
                        <div className="mc-mini-num num">128</div>
                      </div>
                    </div>
                    <div className="mc-mini-bars">
                      {[45, 70, 55, 90].map((h, i) => (
                        <span key={i} style={{ height: `${h}%` }} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </ConfigOptionCard>
          );
        })}
      </ConfigSection>

      {/* ---- 4. 曲线图 ---- */}
      <ConfigSection title="曲线图" hint="仪表盘趋势图用曲线显示时的线型，点选后趋势图切到曲线">
        {LINE_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.trendKind === "line" && config.lineStyle === opt.id}
            onSelect={() =>
              applyChange(
                { ...config, lineStyle: opt.id as LineStyleId, trendKind: "line" },
                `已切换为${opt.label}`,
              )
            }
          >
            <div className="mc-preview">
              <TrendChart data={SAMPLE_TREND} kind="line" lineStyle={opt.id} barStyle={config.barStyle} />
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 5. 柱状图 ---- */}
      <ConfigSection
        title="柱状图"
        hint="仪表盘趋势图用柱状显示时的条形，漏斗条跟随一起变，点选后趋势图切到柱状"
      >
        {BAR_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.trendKind === "bar" && config.barStyle === opt.id}
            onSelect={() =>
              applyChange(
                { ...config, barStyle: opt.id as BarStyleId, trendKind: "bar" },
                `已切换为${opt.label}`,
              )
            }
          >
            <div className="mc-preview">
              <TrendChart data={SAMPLE_TREND} kind="bar" barStyle={opt.id} lineStyle={config.lineStyle} />
              {/* 漏斗条迷你预览：复用仪表盘 .funnel-* 结构；容器带 data-bar-style，
                  样式见 ModuleConfig.css 的 .mc-funnel 镜像规则（app.css 的漏斗规则只认
                  html[data-bar-style]，容器属性本身带不动它）。 */}
              <div className="mc-funnel" data-bar-style={opt.id}>
                <div className="funnel-step">
                  <span className="funnel-dot" />
                  <span className="funnel-name">线索</span>
                  <div className="funnel-track">
                    <div className="funnel-fill" style={{ width: "80%" }} />
                  </div>
                  <span className="funnel-num num">32</span>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 6. 仪表盘模块 ---- */}
      <ConfigSection
        title="仪表盘模块"
        hint="仪表盘上显示哪些模块、按什么顺序排、每个放在哪一列，改了立刻全站生效，刷新、重新登录后还保持"
      >
        {/* 当前布局预览：按列归属分组列出已开启的模块（占整行的在上、左列 / 右列并排在下，
            每组内按配置顺序排），隐藏的模块单独一组置灰标“已隐藏”，改开关 / 顺序 /
            列归属时实时跟随 */}
        <div className="mc-layout-preview" aria-live="polite">
          <div className="mc-layout-preview-title">当前布局预览</div>
          {/* D2 批：当前左右列比例（左 : 右），与仪表盘中间缝拖动实时同步。 */}
          <div className="mc-layout-ratio">左右列比例 {layout.ratio}（左 : 右）</div>
          <div className="mc-layout-group">
            <div className="mc-layout-col-title">占整行</div>
            <ol className="mc-layout-list">
              {layout.modules
                .filter((m) => m.enabled && m.col === "full")
                .map((m, i) => {
                  const meta = MODULES.find((x) => x.id === m.id);
                  return (
                    <li key={m.id} className="mc-layout-item">
                      <span className="mc-layout-order">{i + 1}</span>
                      <span className="mc-layout-name">{meta?.label ?? m.id}</span>
                    </li>
                  );
                })}
              {layout.modules.filter((m) => m.enabled && m.col === "full").length === 0 && (
                <li className="mc-layout-empty">暂无模块</li>
              )}
            </ol>
          </div>
          {/* D2 批：左 / 右两组按当前比例画（与仪表盘 .dash-pair 同一个 ratioToFr）。 */}
          <div className="mc-layout-cols" style={{ gridTemplateColumns: ratioToFr(layout.ratio) }}>
            <div className="mc-layout-group">
              <div className="mc-layout-col-title">左列</div>
              <ol className="mc-layout-list">
                {layout.modules
                  .filter((m) => m.enabled && m.col === "left")
                  .map((m, i) => {
                    const meta = MODULES.find((x) => x.id === m.id);
                    return (
                      <li key={m.id} className="mc-layout-item">
                        <span className="mc-layout-order">{i + 1}</span>
                        <span className="mc-layout-name">{meta?.label ?? m.id}</span>
                      </li>
                    );
                  })}
                {layout.modules.filter((m) => m.enabled && m.col === "left").length === 0 && (
                  <li className="mc-layout-empty">暂无模块</li>
                )}
              </ol>
            </div>
            <div className="mc-layout-group">
              <div className="mc-layout-col-title">右列</div>
              <ol className="mc-layout-list">
                {layout.modules
                  .filter((m) => m.enabled && m.col === "right")
                  .map((m, i) => {
                    const meta = MODULES.find((x) => x.id === m.id);
                    return (
                      <li key={m.id} className="mc-layout-item">
                        <span className="mc-layout-order">{i + 1}</span>
                        <span className="mc-layout-name">{meta?.label ?? m.id}</span>
                      </li>
                    );
                  })}
                {layout.modules.filter((m) => m.enabled && m.col === "right").length === 0 && (
                  <li className="mc-layout-empty">暂无模块</li>
                )}
              </ol>
            </div>
          </div>
          {layout.modules.filter((m) => !m.enabled).length > 0 && (
            <div className="mc-layout-group">
              <div className="mc-layout-col-title">已隐藏</div>
              <ol className="mc-layout-list">
                {layout.modules
                  .filter((m) => !m.enabled)
                  .map((m) => {
                    const meta = MODULES.find((x) => x.id === m.id);
                    return (
                      <li key={m.id} className="mc-layout-item is-hidden">
                        <span className="mc-layout-order">–</span>
                        <span className="mc-layout-name">{meta?.label ?? m.id}</span>
                        <span className="mc-layout-hidden">已隐藏</span>
                      </li>
                    );
                  })}
              </ol>
            </div>
          )}
          {/* D2 批：左右列比例四档按钮（与仪表盘中间缝拖动同一份 layout.ratio）。 */}
          <div className="mc-layout-ratio-row">
            <span className="mc-dash-label">左右列比例</span>
            <span className="mc-dash-btns" role="group" aria-label="左右列比例">
              {COLUMN_RATIOS.map((r) => (
                <button
                  key={r}
                  type="button"
                  className={`mc-mini-btn${layout.ratio === r ? " is-active" : ""}`}
                  aria-pressed={layout.ratio === r}
                  onClick={() => setColumnRatio(r)}
                >
                  {r}
                </button>
              ))}
            </span>
          </div>
        </div>

        {layout.modules.map((entry, index) => {
          const meta = MODULES.find((x) => x.id === entry.id);
          if (!meta) return null;
          const isFirst = index === 0;
          const isLast = index === layout.modules.length - 1;
          return (
            <ConfigOptionCard
              key={entry.id}
              title={meta.label}
              hint={meta.hint}
              selected={entry.enabled}
              onSelect={() => toggleModule(entry.id)}
            >
              {/* 卡内三组控制：点击 / 键盘都要 stopPropagation，别触发整卡 onSelect 误切换 */}
              <div
                className="mc-dash-controls"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <div className="mc-dash-row">
                  <span className="mc-dash-label">显示状态</span>
                  <button
                    type="button"
                    className={`mc-switch${entry.enabled ? " is-on" : ""}`}
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={`${meta.label}显示开关`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleModule(entry.id);
                    }}
                  >
                    <span className="mc-switch-knob" />
                    <span className="mc-switch-text">{entry.enabled ? "显示中" : "已隐藏"}</span>
                  </button>
                </div>
                <div className="mc-dash-row">
                  <span className="mc-dash-label">顺序</span>
                  <span className="mc-dash-btns">
                    <button
                      type="button"
                      className="mc-mini-btn"
                      disabled={isFirst}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveModule(entry.id, -1);
                      }}
                    >
                      ↑ 上移
                    </button>
                    <button
                      type="button"
                      className="mc-mini-btn"
                      disabled={isLast}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveModule(entry.id, 1);
                      }}
                    >
                      ↓ 下移
                    </button>
                  </span>
                </div>
                <div className="mc-dash-row">
                  <span className="mc-dash-label">列归属</span>
                  <span className="mc-dash-btns" role="group" aria-label={`${meta.label}列归属`}>
                    {COL_META.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`mc-mini-btn${entry.col === c.id ? " is-active" : ""}`}
                        aria-pressed={entry.col === c.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setModuleCol(entry.id, c.id);
                        }}
                      >
                        {c.label}
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            </ConfigOptionCard>
          );
        })}

        {/* 恢复默认布局：只恢复仪表盘模块的开关 / 顺序 / 列归属，别和页顶“恢复默认”（5 类样式）混淆 */}
        <div className="mc-dash-actions">
          <Button variant="subtle" onClick={handleResetLayout}>
            恢复默认布局
          </Button>
          <span className="mc-dash-actions-hint">回到 V2 默认排法：KPI 占整行、左列趋势 / 漏斗 / 待办、右列时间 / 动态 / 新线索，待办 / 新线索关闭，左右比例 2:1</span>
        </div>
      </ConfigSection>
    </div>
  );
}
