/**
 * 模块化配置页（C 批）。
 * 点一下就全站换上，刷新、重新登录后还保持（localStorage + 开机应用，见 themes.ts）。
 *
 * 6 个分类区块：卡片样式、网页配色、风格、曲线图、柱状图、仪表盘模块。
 * 每个选项都是活的真组件预览（不是截图）：预览容器上的 data-* 属性只影响
 * 容器内部（A 批 `:root[data-x], [data-x]` 并列选择器），点选是唯一改全站的入口。
 * 权限（H1，2026-12-08）：按分类守卫——登录用户总能进页看到第 6 分类
 * “仪表盘模块”（自己的布局自己管）；5 类样式（卡片 / 配色 / 风格 /
 * 曲线图 / 柱状图）与页顶“恢复默认”仍仅 admin / super_admin 可见，
 * 非管理员打开时样式区隐藏并给一句说明。未登录仍看无权限提示。
 * 菜单入口在 router.tsx（module-config 的 allowedRoles 已写全部五个角色，
 * Layout 的通用过滤逻辑不动）。
 *
 * 第 6 分类“仪表盘模块”：开关 / 顺序改了立刻 apply + save 全站生效
 * （dashboard-layout.ts 的 applyDashboardLayout + saveDashboardLayout），
 * 刷新、重新登录后还保持（useDashboardLayout 订阅事件 + storage 同步）。
 * 只列当前角色可见的模块（isModuleVisibleToRole），开关 / 顺序 / 恢复默认
 * 只对可见模块生效；不可见模块的 enabled 与 rect 原样留在存储里不动。
 * 位置与大小不在这里改：每张卡只显示当前网格位置与尺寸，
 * 去仪表盘点“编辑布局”拖动、改大小。顶部是 12 列画布的缩小预览，
 * 按各模块 rect 画出矩形位置与尺寸，已隐藏的单独一组置灰。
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
  applyDashboardLayout,
  isModuleVisibleToRole,
  resetVisibleDashboardLayout,
  saveDashboardLayout,
} from "../modules/dashboard-layout";
import type {
  DashboardLayout,
  DashboardModuleId,
} from "../modules/dashboard-layout";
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

export function ModuleConfig() {
  const toast = useToast();
  const { user } = useAuth();
  const config = useModuleConfig();
  const currentPreset = matchPreset(config);
  // 仪表盘布局：初始值即 loadDashboardLayout()，改动经事件实时跟随（useDashboardLayout）。
  const layout = useDashboardLayout();

  // H1 按分类守卫（2026-12-08）：未登录仍看无权限提示；登录用户总能进页，
  // 5 类样式区与页顶“恢复默认”再由 canManageStyles 单独控制。
  if (!user) {
    return (
      <div className="page-grid">
        <EmptyState title="无权限访问" hint="请先登录后再访问模块化配置。" />
      </div>
    );
  }

  // 5 类样式（卡片 / 配色 / 风格 / 曲线图 / 柱状图）仍仅 admin / super_admin 可见；
  // 非管理员只管自己的仪表盘模块。
  const canManageStyles = user.role === "admin" || user.role === "super_admin";

  // H1：第 6 分类只列当前角色可见的模块（顺序即 layout.items 里的顺序，
  // 不可见模块不在这个列表里，开关 / 顺序 / 恢复默认都碰不到它们）。
  const visibleItems = layout.items.filter((m) => isModuleVisibleToRole(m.id, user?.role));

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
    const entry = layout.items.find((m) => m.id === id);
    if (!entry) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const next: DashboardLayout = {
      version: 2,
      items: layout.items.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
    };
    applyLayoutChange(next, entry.enabled ? `已隐藏${label}` : `已显示${label}`);
  }

  function moveModule(id: DashboardModuleId, direction: -1 | 1) {
    // H1：只在可见模块的子序列里换顺序，再把新顺序写回整份布局——
    // 不可见模块在原数组里的位置原地不动（顺序与 rect 都保留）。
    const visible = layout.items.filter((m) => isModuleVisibleToRole(m.id, user?.role));
    const index = visible.findIndex((m) => m.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= visible.length) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const swapped = [...visible];
    [swapped[index], swapped[target]] = [swapped[target], swapped[index]];
    let cursor = 0;
    const items = layout.items.map((m) =>
      isModuleVisibleToRole(m.id, user?.role) ? swapped[cursor++] : m,
    );
    applyLayoutChange({ version: 2, items }, direction < 0 ? `已把${label}上移` : `已把${label}下移`);
  }

  function handleResetLayout() {
    // H1：恢复默认只对当前角色可见的模块生效，不可见模块的开关 / rect 原样保留。
    const next = resetVisibleDashboardLayout(layout, user?.role);
    applyLayoutChange(next, "已恢复默认布局");
  }

  return (
    <div className="page-grid mc-page">
      <div className="page-head">
        <div>
          <h1>模块化配置</h1>
          <p>点一下就全站换上，刷新、重新登录后还保持</p>
          {/* H1：非管理员只管自己的仪表盘模块，样式区隐藏时给一句说明 */}
          {!canManageStyles && (
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--muted)" }}>
              样式由管理员统一设置，这里只管理你自己的仪表盘模块。
            </p>
          )}
        </div>
        {/* 页顶“恢复默认”是 5 类样式那个，随样式区一起仅 admin / super 可见；
            仪表盘布局的恢复默认在第 6 分类底部，所有角色都有。 */}
        {canManageStyles && (
          <div style={{ display: "flex", gap: 8 }}>
            <Button variant="subtle" onClick={handleReset}>
              恢复默认
            </Button>
          </div>
        )}
      </div>

      {/* ---- 1–5. 样式区：仅 admin / super_admin 可见 ---- */}
      {canManageStyles && (
        <>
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
        </>
      )}
      {/* ---- 6. 仪表盘模块 ---- */}
      <ConfigSection
        title="仪表盘模块"
        hint="仪表盘上显示哪些模块、按什么顺序排（顺序即手机单列堆叠顺序），改了立刻全站生效，刷新、重新登录后还保持；位置与大小去仪表盘点“编辑布局”调"
      >
        {/* 当前布局预览：12 列画布缩小画出各已开启模块的矩形位置与尺寸，
            已隐藏的单独一组置灰标“已隐藏”；改开关 / 顺序 / 编辑模式拖动后
            实时跟随（同一 layout 事件 + 同一存储键）。 */}
        <div className="mc-layout-preview" aria-live="polite">
          <div className="mc-layout-preview-title">当前布局预览 · 12 列画布</div>
          {visibleItems.filter((m) => m.enabled).length === 0 ? (
            <div className="mc-grid-empty">暂无已开启模块</div>
          ) : (
            <div className="mc-grid-preview">
              {visibleItems
                .filter((m) => m.enabled)
                .map((m) => {
                  const meta = MODULES.find((x) => x.id === m.id);
                  const { x, y, w, h } = m.rect;
                  return (
                    <div
                      key={m.id}
                      className="mc-grid-cell"
                      style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }}
                      title={`${meta?.label ?? m.id} · 第 ${y + 1} 行第 ${x + 1} 列 · ${w}×${h}`}
                    >
                      <span className="mc-grid-cell-label">{meta?.label ?? m.id}</span>
                      <span className="mc-grid-cell-size">
                        {w}×{h}
                      </span>
                    </div>
                  );
                })}
            </div>
          )}
          {visibleItems.filter((m) => !m.enabled).length > 0 && (
            <div className="mc-grid-hidden">
              <span className="mc-grid-hidden-title">已隐藏</span>
              {visibleItems
                .filter((m) => !m.enabled)
                .map((m) => {
                  const meta = MODULES.find((x) => x.id === m.id);
                  return (
                    <span key={m.id} className="mc-grid-hidden-pill">
                      {meta?.label ?? m.id} · 已隐藏
                    </span>
                  );
                })}
            </div>
          )}
        </div>

        {visibleItems.map((entry, index) => {
          const meta = MODULES.find((x) => x.id === entry.id);
          if (!meta) return null;
          const isFirst = index === 0;
          const isLast = index === visibleItems.length - 1;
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
                  <span className="mc-dash-label">网格位置</span>
                  <span className="mc-dash-pos">
                    位置 第 {entry.rect.y + 1} 行第 {entry.rect.x + 1} 列 · {entry.rect.w}×{entry.rect.h}
                  </span>
                </div>
                <p className="mc-dash-guide">去仪表盘点“编辑布局”拖动、改大小</p>
              </div>
            </ConfigOptionCard>
          );
        })}

        {/* 恢复默认布局：只恢复仪表盘模块的开关 / 顺序 / 网格位置，别和页顶“恢复默认”（5 类样式）混淆 */}
        <div className="mc-dash-actions">
          <Button variant="subtle" onClick={handleResetLayout}>
            恢复默认布局
          </Button>
          <span className="mc-dash-actions-hint">回到默认网格：KPI 第 1 行占整行，趋势 / 漏斗在左、时间 / 动态在右，待办 / 新线索 / 跟进提醒 / 备忘录关闭</span>
        </div>
      </ConfigSection>
    </div>
  );
}
