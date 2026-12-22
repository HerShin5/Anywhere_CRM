import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// 2026-12-17 深挖：插件次级动作不许假空/无反馈——
// 联系人页加载失败此前被吞成「没有符合条件的联系人」，每行建档/发消息
// 进行中没有行内状态，自动化保存成功无提示。
const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");

describe("插件次级动作反馈", () => {
  it("联系人页加载失败明示并可重试，不装空列表", () => {
    const contacts = read("../src/web/pages/ContactsPage.tsx");
    expect(contacts).toContain("联系人数据没加载出来");
    expect(contacts).toContain("别当成没有联系人");
    expect(contacts).toContain("contactsQuery.isError");
  });

  it("每行建档/发消息有行内进行中状态", () => {
    const contacts = read("../src/web/pages/ContactsPage.tsx");
    expect(contacts).toContain("建档中…");
    expect(contacts).toContain("打开中…");
    expect(contacts).toContain("createCrm.variables === contact.id");
  });

  it("禁用按钮说清原因，导入反馈不说 Sandbox 黑话", () => {
    const contacts = read("../src/web/pages/ContactsPage.tsx");
    expect(contacts).toContain("CRM 里还没有可导入的客户联系人");
    expect(contacts).toContain("还没有 WhatsApp 账号，先添加账号再导入聊天记录");
    expect(contacts).not.toContain("CRM Sandbox 联系人已导入");
  });

  it("设置类七页统一排版：同宽容器、无空列", () => {
    const css = read("../src/web/styles.css");
    expect(css).toContain("--settings-max: 1200px");
    for (const page of ["page-routing", "page-access-settings", "page-ai", "page-training", "page-diagnostics", "page-automation", "page-readiness"]) {
      expect(css).toContain(`.${page} > *`);
    }
    // 自动化 4 张卡排 2 列（原 3 列第二行空 2/3），诊断 3 指标排 3 列（原 4 列空 1/4）
    expect(css).toContain(".page-automation .automation-grid { grid-template-columns: repeat(2, minmax(0, 1fr))");
    expect(css).toContain(".page-diagnostics .metric-strip { grid-template-columns: repeat(3, 1fr)");
    // 三档收尾：训练页高特异性旧规则 1420 必须被同口径覆盖，
    // 商业上线取消自身限宽（否则扣 padding 内容只剩约 1116）
    expect(css).toContain(".page-training > .training-steps,");
    expect(css).toContain(".page-training > .notice { max-width: var(--settings-max); }");
    expect(css).toContain(".page-readiness { max-width: none; margin: 0; }");
    // 重新设计：右栏加宽 7fr/5fr、路由测试进左栏、账号/联系人同宽、遮罩不限宽
    expect(css).toContain("grid-template-columns: minmax(0, 7fr) minmax(420px, 5fr)");
    expect(css).toContain(".page-routing .routing-layout { display: contents; }");
    expect(css).toContain(".page-accounts > *:not(.modal-backdrop)");
    expect(css).toContain(".modal-backdrop { max-width: none; margin: 0; }");
    // 去 AI 味：英文眉题隐藏、图标无彩色方块、徽标非胶囊、hero 无渐变色块
    expect(css).toContain(") .eyebrow { display: none; }");
    expect(css).toContain("background: transparent; color: var(--muted);");
    expect(css).toContain(".linked-pill, .pending-pill, .provider-label, .status-badge { border-radius: 4px; }");
    // 通道对照表在约 691px 左栏内：禁止 720px 最小宽造成横向滚动截断
    expect(css).toContain(".comparison-table-wrap { overflow-x: visible; }");
    expect(css).toContain(".capability-comparison { width: 100%; min-width: 0; table-layout: fixed; }");
    expect(css).not.toContain(".capability-comparison { min-width: 720px");
    // 控件细节：页面级文本控件规则不得套到复选框（曾撑成 18×40 高框），
    // 带图标输入框必须给图标留位（API Key 钥匙图标曾压住占位文字）
    expect(css).toContain(':is(input:not([type="checkbox"]):not([type="radio"]), select, textarea)');
    expect(css).toContain('.check-row input[type="checkbox"] {');
    expect(css).toContain('width: 18px; height: 18px; min-height: 18px;');
    expect(css).toContain('.page-ai .input-with-icon > input[type="password"] { padding-left: 34px; }');
  });

  it("自动化保存成功/失败都有反馈", () => {
    const automation = read("../src/web/pages/AutomationPage.tsx");
    expect(automation).toContain("运行节奏已保存并生效");
    expect(automation).toContain("保存没成功");
  });

  it("十页巡检：会话按日分组排序、训练锚点、小字下限", () => {
    const css = read("../src/web/styles.css");
    const workspace = read("../src/web/pages/WorkspacePage.tsx");
    const training = read("../src/web/pages/TrainingPage.tsx");
    expect(workspace).toContain("formatDayLabel(message.occurredAt)");
    expect(workspace).toContain("sort((a, b) => new Date(a.occurredAt)");
    expect(workspace).not.toContain("<span>今天</span>");
    expect(training).toContain("training-anchor-nav");
    expect(css).toContain("--settings-max: 1320px");
    expect(css).toContain(".library-kind-options { grid-template-columns: repeat(2, minmax(0, 1fr)); }");
    expect(css).toContain(".primary-nav { scrollbar-width: none; }");
    expect(css).toContain(".nav-active-pill");
    expect(css).toContain("box-shadow: inset 0 0 0 2px var(--brand)");
  });

  it("页面内排版：容器放宽、辅助字下限、空状态收高", () => {
    const css = read("../src/web/styles.css");
    expect(css).toContain("--settings-max: 1440px");
    expect(css).toContain(".page label > small, .page small { font-size: 13px");
    expect(css).toContain(".empty-state { min-height: 112px");
    expect(css).toContain(".message-bubble > p { font-size: 14px");
    // 研究落地：辅助字下限覆盖徽标/时间戳，空状态紧凑，卡片自然高度
    expect(css).toContain("--wa-aux: 13px");
    expect(css).toContain(".empty-state { min-height: 88px");
    // C 折中版：辅助字下限 13、统一下拉触发器/弹层
    expect(css).toContain(".select-trigger");
    expect(css).toContain(".select-item[data-highlighted]");
    expect(css).toContain(".automation-grid, .training-steps { align-items: start; }");
  });

  it("排版残留收敛：空状态横条、清单贴紧、辅助字下限补齐", () => {
    const css = read("../src/web/styles.css");
    // 空状态横条只作用于设置类五页，会话页撑满型空状态不许被改
    expect(css).toContain(":is(.page-accounts, .page-contacts, .page-routing, .page-access-settings, .page-training) .empty-state {");
    expect(css).toContain("flex-direction: row; flex-wrap: wrap; justify-content: flex-start; align-items: center;");
    expect(css).toContain("text-align: left; min-height: 0; padding: 14px 18px; gap: 10px;");
    expect(css).not.toContain(".workspace .empty-state { flex-direction: row");
    // empty-inline 带页作用域压过 96px 旧规则，统一横排 52px
    expect(css).toContain(":is(.page-routing, .page-diagnostics, .page-ai, .page-training, .page-access-settings) .empty-inline {");
    expect(css).toContain("min-height: 52px; padding: 10px 14px;");
    expect(css).toContain(".center-loading, .settings-section .center-loading { min-height: 56px;");
    // 商业清单贴紧：文字列限 760、左对齐排布，不再中间大空白
    expect(css).toContain("grid-template-columns: 25px minmax(0, 760px) auto auto;");
    expect(css).toContain("justify-content: start; column-gap: 12px;");
    expect(css).toContain(".readiness-list article > div { max-width: none; }");
    expect(css).toContain(".readiness-gates > div { align-items: center; padding: 12px 16px; }");
    // 训练小收 + 资料库工具卡不等高
    expect(css).toContain(".library-tools { align-items: start; }");
    expect(css).toContain(".training-fields { gap: 10px; }");
    // 辅助字下限 12.5：分组小标题、训练组（同特异性）、会话页、固定数字盒放大
    expect(css).toContain(".readiness-group h3 span { font-size: var(--wa-meta); }");
    expect(css).toContain(".auto-chat-group-head span, .library-tool small, .library-match small) { font-size: var(--wa-aux); }");
    expect(css).toContain(".pane-header span, .sending-identity small, .sending-identity strong,");
    expect(css).toContain(".unread-count, .section-count { min-width: 22px; height: 22px; font-size: var(--wa-meta);");
    expect(css).toContain("--faint: #4f5b6e;");
  });

  it("接入训练自动化三页工作台排版", () => {
    const css = read("../src/web/styles.css");
    expect(css).toContain(".page-access-settings .access-layout {");
    expect(css).toContain("grid-template-columns: minmax(0, 8fr) minmax(380px, 4fr)");
    expect(css).toContain(".page-training .training-steps { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr)");
    expect(css).toContain(".page-automation .automation-grid { grid-template-columns: repeat(4, minmax(0, 1fr))");
    expect(css).toContain("backdrop-filter: blur(12px) saturate(1.4)");
  });
  it("加载转速放慢、训练/自动化卡高空洞收口", () => {
    const css = read("../src/web/styles.css");
    expect(css).toContain("animation: dot-bounce 1.4s cubic-bezier(.28,.84,.42,1) infinite");
    expect(css).toContain(".spinner i:nth-child(3) { animation-delay: .32s; }");
    expect(css).toContain("backdrop-filter: blur(8px) saturate(1.5)");
    expect(css).toContain("@keyframes plugin-modal-in");
    expect(css).not.toContain("@keyframes spin");
    expect(css).not.toContain("animation: spin .8s");
    expect(css).toContain("animation-iteration-count: 1 !important");
    expect(css).toContain("animation: skeleton-shimmer 2.6s ease-in-out infinite");
    expect(css).toContain(".page-training .training-steps { grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); align-items: stretch; }");
    expect(css).toContain(".page-training .training-actions { margin-top: auto; }");
    expect(css).toContain(".page-automation .automation-grid { align-items: stretch; }");
    expect(css).toContain(".page-automation .automation-stat-row { margin-top: auto; }");
  });

  it("深色全覆盖：聊天区/气泡/输入框/列表跟宿主 scheme", () => {
    const css = read("../src/web/styles.css");
    const theme = read("../src/web/theme.ts");
    // 首次装载 scheme 走 URL，漏读会先浅后深
    expect(theme).toContain('params.get("scheme")');
    // 聊天区不再写死浅底，自己气泡不用半透明 tint 叠浅底
    expect(css).toContain(':root[data-color-scheme="dark"] .chat-pane { background: color-mix(in srgb, var(--canvas) 72%, var(--surface)); }');
    expect(css).toContain(':root[data-color-scheme="dark"] .message-row.outbound .message-bubble {');
    expect(css).toContain("background: color-mix(in srgb, var(--brand) 34%, var(--surface));");
    expect(css).toContain(':root[data-color-scheme="dark"] .composer textarea {');
    expect(css).toContain(':root[data-color-scheme="dark"] .conversation-row.is-selected {');
    expect(css).toContain(':root[data-color-scheme="dark"] .account-rail { background: var(--surface-subtle); }');
  });

  it("弹窗复选框不被满宽规则撑大、标签不竖排（2026-12-22 模拟）", () => {
    const css = read("../src/web/styles.css");
    expect(css).toContain('.modal label input[type="checkbox"], .modal label input[type="radio"] { width: 18px !important; }');
    expect(css).toContain('.check-row > input[type="checkbox"]');
    expect(css).toContain("flex: 0 0 auto; width: 18px; height: 18px;");
    expect(css).toContain(".check-row > span { min-width: 0;");
  });

  it("首屏瘦身与骨架先出（2026-12-22 模拟加载约30秒）", () => {
    const app = read("../src/web/App.tsx");
    const index = read("../index.html");
    // 非会话页按需加载，不再全挤进首屏单包；切页有骨架兜底
    expect(app).toContain('lazy(() => import("./pages/TrainingPage")');
    expect(app).toContain('lazy(() => import("./pages/ContactsPage")');
    expect(app).toContain("<Suspense fallback=");
    expect(index).toContain("boot-skeleton");
    expect(index).toContain("正在加载 WhatsApp…");
  });
});
