/**
 * 模块化配置页（C 批）。
 * 点一下就全站换上，刷新、重新登录后还保持（localStorage + 开机应用，见 themes.ts）。
 *
 * 5 个分类区块：卡片样式、网页配色、风格、曲线图、柱状图。
 * 每个选项都是活的真组件预览（不是截图）：预览容器上的 data-* 属性只影响
 * 容器内部（A 批 `:root[data-x], [data-x]` 并列选择器），点选是唯一改全站的入口。
 * 权限：router/main 没有集中拦截 adminOnly 的逻辑，Layout 只负责隐藏菜单，
 * 所以这里用 useAuth 再加一道守卫，非 admin / super_admin 只看无权限提示。
 */
import "./ModuleConfig.css";
import { useAuth } from "../store";
import { useToast } from "../components/Toast";
import { Button, EmptyState } from "../components/ui";
import { ConfigOptionCard, ConfigSection } from "../components/ConfigOption";
import { SAMPLE_TREND, TrendChart } from "../components/TrendChart";
import { useModuleConfig } from "../modules/useModuleConfig";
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
    </div>
  );
}
