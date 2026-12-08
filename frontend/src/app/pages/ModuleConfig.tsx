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
 * 第 6 分类“仪表盘模块”：开关 / 顺序 / 宽度改了立刻 apply + save 全站生效
 * （dashboard-layout.ts 的 applyDashboardLayout + saveDashboardLayout），
 * 刷新、重新登录后还保持（useDashboardLayout 订阅事件 + storage 同步）。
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
  resetDashboardLayout,
  saveDashboardLayout,
} from "../modules/dashboard-layout";
import type {
  DashboardLayout,
  DashboardModuleId,
  DashboardWidth,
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

/** 仪表盘模块四档宽度的中文名（dashboard-layout.ts 的 DashboardWidth）。 */
const WIDTH_META: { id: DashboardWidth; label: string }[] = [
  { id: "full", label: "整行" },
  { id: "two-thirds", label: "三分之二" },
  { id: "half", label: "半行" },
  { id: "third", label: "三分之一" },
];

function widthLabel(width: DashboardWidth): string {
  return WIDTH_META.find((w) => w.id === width)?.label ?? width;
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
    applyLayoutChange({ modules }, direction < 0 ? `已把${label}上移` : `已把${label}下移`);
  }

  function setModuleWidth(id: DashboardModuleId, width: DashboardWidth) {
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const next: DashboardLayout = {
      modules: layout.modules.map((m) => (m.id === id ? { ...m, width } : m)),
    };
    applyLayoutChange(next, `${label}宽度已改为${widthLabel(width)}`);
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
        hint="仪表盘上显示哪些模块、按什么顺序排、每个占多宽，改了立刻全站生效，刷新、重新登录后还保持"
      >
        {/* 当前布局预览：按当前顺序列出已开启的模块，隐藏的列在后面置灰 */}
        <div className="mc-layout-preview" aria-live="polite">
          <div className="mc-layout-preview-title">当前布局预览</div>
          <ol className="mc-layout-list">
            {layout.modules
              .filter((m) => m.enabled)
              .map((m, i) => {
                const meta = MODULES.find((x) => x.id === m.id);
                return (
                  <li key={m.id} className="mc-layout-item">
                    <span className="mc-layout-order">{i + 1}</span>
                    <span className="mc-layout-name">{meta?.label ?? m.id}</span>
                    <span className="mc-layout-width">{widthLabel(m.width)}</span>
                  </li>
                );
              })}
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
                  <span className="mc-dash-label">宽度</span>
                  <span className="mc-dash-btns" role="group" aria-label={`${meta.label}宽度`}>
                    {WIDTH_META.map((w) => (
                      <button
                        key={w.id}
                        type="button"
                        className={`mc-mini-btn${entry.width === w.id ? " is-active" : ""}`}
                        aria-pressed={entry.width === w.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          setModuleWidth(entry.id, w.id);
                        }}
                      >
                        {w.label}
                      </button>
                    ))}
                  </span>
                </div>
              </div>
            </ConfigOptionCard>
          );
        })}

        {/* 恢复默认布局：只恢复仪表盘模块的开关 / 顺序 / 宽度，别和页顶“恢复默认”（5 类样式）混淆 */}
        <div className="mc-dash-actions">
          <Button variant="subtle" onClick={handleResetLayout}>
            恢复默认布局
          </Button>
          <span className="mc-dash-actions-hint">回到 V2 默认排法：KPI 整行、趋势三分之二 + 时间三分之一、漏斗 / 动态半行、待办 / 新线索关闭</span>
        </div>
      </ConfigSection>
    </div>
  );
}
