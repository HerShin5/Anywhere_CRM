/**
 * 顶栏右侧三件套（2026-12-12 顶栏+铃铛改造，大哥批准方案）：
 * 1) 主题：单图标按钮（当前态图标可辨）+ 下拉四项（自动日出日落/白天/黑天/跟随系统，选中打勾）；
 * 2) 铃铛：紧挨头像，未读红底白字徽标（0 不显示，>99 显示 99+），下拉最近通知，
 *    点一条标已读并跳通知页对应条；全部已读 / 查看全部 / 空状态 / 失败人话提示；
 *    未读数 60 秒低频轮询 + 页面重新可见时刷新，不做实时推送；
 *    本页内标已读/全部已读/发站内信后经缓存失效通知即时同步（与侧栏角标同口径），
 *    不等下一轮轮询（2026-12-14 复查残留）；
 * 3) 头像菜单：约 256px，姓名+角色 / 个人主页 / 退出。
 * 三个下拉走 Radix DropdownMenu（2026-12-17 扩用）：外部点击/Esc 关闭、焦点归还、方向键/Home/End、贴边防溢出。
 * 尺寸口径（Primer/shadcn）：图标按钮 36px、图标 18-20px、间距 4-8px、
 * 徽标高 16px 字号 10-11px、下拉 320-360px 圆角 12px 扁平（细边框、无立体阴影）。
 * 发站内信不在顶栏：仅超级管理员在系统管理→维护中心发（见 SystemDeep send 段）。
 */
import { Suspense, lazy, useCallback, useEffect, useRef, useState } from "react";
const PaletteCarousel = lazy(() => import("./PaletteCarousel").then((m) => ({ default: m.PaletteCarousel })));
import { apiClient } from "../api";
import { navigate } from "../router";
import { invalidateQueries, subscribeCacheInvalidated } from "../store";
import { COLOR_MODES, FILM_PALETTES } from "../modules/themes";
import { currentWeatherLabel } from "../modules/weather-bg";
import type { ColorMode, PaletteId } from "../modules/themes";
import { ICONS } from "./icons";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { clearRadixOverlayResidue } from "./ui";
import {
  ROLE_LABELS, fmtNotificationTime, isUnread, maskPhoneNumbers, senderLabel,
  type InternalMessage,
} from "../notifications";

/* ================= 主题 ================= */

const THEME_ICON: Record<ColorMode, string> = { auto: "sunrise", light: "sun", dark: "moon", system: "monitor" };

function ThemeMenu({ colorMode, onChange, weatherBg, onWeatherBg, palette, onPalette }: { colorMode: ColorMode; onChange: (m: ColorMode) => void; weatherBg: boolean; onWeatherBg: (v: boolean) => void; palette: PaletteId; onPalette: (p: PaletteId) => void }) {
  const current = COLOR_MODES.find((m) => m.id === colorMode) ?? COLOR_MODES[0];
  const Icon = ICONS[THEME_ICON[colorMode]] ?? ICONS.monitor;
  return (
    <DropdownMenuPrimitive.Root onOpenChange={(open) => { if (!open) clearRadixOverlayResidue(); }}>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          className="topbar-icon-btn"
          aria-label={`外观：${current.label}（${current.hint}），点击切换`}
          title={`外观：${current.label}`}
        >
          {Icon ? <Icon size={19} /> : null}
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content className="topbar-dropdown topbar-dropdown-sm topbar-dropdown-theme" sideOffset={8} align="end" aria-label="外观">
          <DropdownMenuPrimitive.RadioGroup value={colorMode} onValueChange={(v) => onChange(v as ColorMode)}>
            {COLOR_MODES.map((mode) => {
              const ModeIcon = ICONS[THEME_ICON[mode.id]];
              const active = mode.id === colorMode;
              return (
                <DropdownMenuPrimitive.RadioItem
                  key={mode.id}
                  value={mode.id}
                  className={`topbar-menu-item${active ? " is-active" : ""}`}
                >
                  <span className="topbar-menu-item-icon">{ModeIcon ? <ModeIcon size={17} /> : null}</span>
                  <span className="topbar-menu-item-main">
                    <span>{mode.label}</span>
                    <span className="topbar-menu-item-hint">{mode.hint}</span>
                  </span>
                  {active && <span className="topbar-menu-check">{ICONS.check ? <ICONS.check size={16} /> : null}</span>}
                </DropdownMenuPrimitive.RadioItem>
              );
            })}
          </DropdownMenuPrimitive.RadioGroup>

          <DropdownMenuPrimitive.Separator className="topbar-menu-separator" />
          <div className="topbar-menu-group-label">电影配色</div>
          <div className="topbar-palette-carousel" onPointerDown={(e) => e.stopPropagation()}>
            <Suspense fallback={<p style={{ fontSize: 13, color: "var(--muted)", margin: "4px 10px" }}>配色加载中…</p>}>
              <PaletteCarousel compact label="电影配色轮播" initialIndex={Math.max(0, [{ id: "graphite-amber" }, ...FILM_PALETTES].findIndex((f) => f.id === palette))}>
                {[{ id: "graphite-amber" as PaletteId, label: "默认", hint: "切回原来的样子", swatches: ["#F5F5F4", "#0071E3", "#262626"] },
                  ...FILM_PALETTES].map((film) => (
                  <button key={film.id} type="button" aria-pressed={palette === film.id}
                    className={`film-card${palette === film.id ? " is-active" : ""}`}
                    onClick={() => onPalette(film.id as PaletteId)}>
                    <span className="film-card-swatches" aria-hidden="true">{film.swatches.map((c) => <i key={c} style={{ background: c }} />)}</span>
                    <span className="film-card-main"><span>{film.label}</span><span className="topbar-menu-item-hint">{film.hint}</span></span>
                    {palette === film.id && <span className="topbar-menu-check">{ICONS.check ? (() => { const I = ICONS.check; return <I size={16} />; })() : null}</span>}
                  </button>
                ))}
              </PaletteCarousel>
            </Suspense>
          </div>
          <DropdownMenuPrimitive.Separator className="topbar-menu-separator" />
          <DropdownMenuPrimitive.CheckboxItem
            checked={weatherBg}
            onCheckedChange={(v) => onWeatherBg(v === true)}
            onSelect={(e) => e.preventDefault()}
            className={`topbar-menu-item${weatherBg ? " is-active" : ""}`}
          >
            <span className="topbar-menu-item-icon">{ICONS.sunrise ? (() => { const I = ICONS.sunrise; return <I size={17} />; })() : null}</span>
            <span className="topbar-menu-item-main">
              <span>天气背景</span>
              <span className="topbar-menu-item-hint">{weatherBg ? (currentWeatherLabel() || "成都实时天气") : "已关"}</span>
            </span>
            {weatherBg && <span className="topbar-menu-check">{ICONS.check ? (() => { const I = ICONS.check; return <I size={16} />; })() : null}</span>}
          </DropdownMenuPrimitive.CheckboxItem>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}

/* ================= 铃铛 ================= */

const RECENT_LIMIT = 8;

function NotificationBell() {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<InternalMessage[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // 新未读到达时徽章过冲弹入一次（700ms），脉冲光环全页只给铃铛、点开即停。
  const [popKey, setPopKey] = useState(0);
  const prevUnread = useRef(0);
  useEffect(() => {
    if (unread > prevUnread.current) setPopKey((k) => k + 1);
    prevUnread.current = unread;
  }, [unread]);

  const refreshUnread = useCallback(async () => {
    try {
      const r = await apiClient<{ unreadCount?: number }>("/api/internal-messages/unread-count");
      setUnread(Math.max(0, Number(r.unreadCount) || 0));
    } catch {
      // 轮询失败不打扰：保留上次数字，下次轮询/打开下拉再对齐。
    }
  }, []);

  // 低频轮询 60s + 页面重新可见时刷新（切回标签页立刻对齐）。
  useEffect(() => {
    void refreshUnread();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refreshUnread();
    }, 60_000);
    function onVisible() {
      if (document.visibilityState === "visible") void refreshUnread();
    }
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshUnread]);

  // 即时同步：通知页/维护中心标已读、全部已读、发站内信后会
  // invalidateQueries("notifications")，铃铛立刻重取未读数（防抖合并连发），
  // 与侧栏角标（Layout）同一套失效通知，不再等 60 秒轮询。
  // 铃铛自己标已读也会发失效，多取一次未读数无害且能对齐服务端真值。
  useEffect(() => {
    let debounce: number | undefined;
    const unsubscribe = subscribeCacheInvalidated((prefix) => {
      const prefixes = prefix === undefined ? [] : Array.isArray(prefix) ? prefix : [prefix];
      if (prefixes.length && !prefixes.some((item) => /^(notifications|internal-messages)/.test(item))) return;
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => { void refreshUnread(); }, 150);
    });
    return () => { window.clearTimeout(debounce); unsubscribe(); };
  }, [refreshUnread]);

  const loadRecent = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const r = await apiClient<{ messages?: InternalMessage[]; unreadCount?: number }>("/api/internal-messages");
      setItems([...new Map((r.messages ?? []).map((m) => [`${m.subject}|${m.content ?? ""}`, m])).values()].slice(0, RECENT_LIMIT));
      if (typeof r.unreadCount === "number") setUnread(Math.max(0, r.unreadCount));
    } catch {
      setError("通知没加载出来，检查一下网络，再点一次铃铛试试。");
    } finally {
      setLoading(false);
    }
  }, []);

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) void loadRecent();
  }

  async function openOne(m: InternalMessage) {
    setOpen(false);
    if (isUnread(m)) {
      // 先跳页再后台标已读：标已读失败也不挡看通知，通知页里还能再标。
      setUnread((n) => Math.max(0, n - 1));
      setItems((prev) => prev?.map((x) => (x.id === m.id ? { ...x, readAt: new Date().toISOString() } : x)) ?? prev);
      void apiClient(`/api/internal-messages/${encodeURIComponent(m.id)}/read`, { method: "POST", body: "{}" })
        .then(() => invalidateQueries("notifications"))
        .catch(() => void refreshUnread());
    }
    navigate(`/notifications?id=${encodeURIComponent(m.id)}`);
  }

  async function readAll() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await apiClient("/api/internal-messages/read-all", { method: "POST", body: "{}" });
      setUnread(0);
      invalidateQueries("notifications");
      setItems((prev) => prev?.map((x) => ({ ...x, readAt: x.readAt || new Date().toISOString() })) ?? prev);
    } catch {
      setError("全部已读没成功，检查一下网络再试。");
    } finally {
      setBusy(false);
    }
  }

  const badge = unread > 99 ? "99+" : String(unread);
  return (
    <DropdownMenuPrimitive.Root open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) clearRadixOverlayResidue(); }} modal={false}>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          ref={btnRef}
          className={`topbar-icon-btn topbar-bell-btn${unread > 0 && !open ? " has-unread" : ""}`}
          aria-label={unread > 0 ? `站内通知，${unread} 条未读` : "站内通知，没有未读"}
          title="站内通知"
        >
          {ICONS.bell ? <ICONS.bell size={19} /> : null}
          {unread > 0 && <span key={popKey} className="topbar-badge is-pop" aria-hidden="true">{badge}</span>}
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content
          className="topbar-dropdown topbar-dropdown-bell"
          sideOffset={8}
          align="end"
          aria-label="站内通知"
          onCloseAutoFocus={(e) => { e.preventDefault(); btnRef.current?.focus(); }}
        >
          <div className="topbar-dropdown-head">
            <span className="topbar-dropdown-title">站内通知{unread > 0 ? `（${unread} 条未读）` : ""}</span>
            <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
              <button type="button" className="topbar-dropdown-action" disabled={busy || unread === 0} title={unread === 0 ? "没有未读通知" : undefined} onClick={() => void readAll()}>
                全部已读
              </button>
              <button type="button" className="topbar-dropdown-action" aria-label="关闭通知面板" title="关闭" onClick={() => setOpen(false)}>
                关闭 ✕
              </button>
            </span>
          </div>
          <div className="topbar-notif-list">
            {loading ? (
              <p className="topbar-notif-empty">正在加载通知…</p>
            ) : error ? (
              <p className="topbar-notif-empty" role="alert">{error}</p>
            ) : !items || items.length === 0 ? (
              <p className="topbar-notif-empty">没有通知，公告和提醒会出现在这里。</p>
            ) : items.map((m) => {
              const unreadItem = isUnread(m);
              return (
                <DropdownMenuPrimitive.Item
                  key={m.id}
                  className={`topbar-notif-item${unreadItem ? " is-unread" : ""}`}
                  onSelect={() => void openOne(m)}
                >
                  <span className={`topbar-notif-dot${unreadItem ? " is-on" : ""}`} aria-hidden="true" />
                  <span className="topbar-notif-main">
                    <span className="topbar-notif-subject">{maskPhoneNumbers(m.subject) || "（无主题）"}</span>
                    <span className="topbar-notif-meta">
                      {senderLabel(m)} · {fmtNotificationTime(m.createdAt)} · <span className={unreadItem ? "topbar-notif-state is-unread" : "topbar-notif-state"}>{unreadItem ? "未读" : "已读"}</span>
                    </span>
                  </span>
                </DropdownMenuPrimitive.Item>
              );
            })}
          </div>
          <DropdownMenuPrimitive.Item
            className="topbar-dropdown-foot"
            onSelect={() => { setOpen(false); navigate("/notifications"); }}
          >
            查看全部通知
          </DropdownMenuPrimitive.Item>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}

/* ================= 头像菜单 ================= */

function AvatarMenu({ name, role, onLogout }: { name: string; role: string; onLogout: () => void }) {
  const initials = (name || "?").trim().slice(0, 1).toUpperCase();
  const roleLabel = ROLE_LABELS[role] || role;
  return (
    <DropdownMenuPrimitive.Root onOpenChange={(open) => { if (!open) clearRadixOverlayResidue(); }}>
      <DropdownMenuPrimitive.Trigger asChild>
        <button
          type="button"
          className="topbar-avatar-btn"
          aria-label={`账号菜单：${name}，${roleLabel}`}
          title={`${name} · ${roleLabel}`}
        >
          <span aria-hidden="true">{initials}</span>
        </button>
      </DropdownMenuPrimitive.Trigger>
      <DropdownMenuPrimitive.Portal>
        <DropdownMenuPrimitive.Content className="topbar-dropdown topbar-dropdown-avatar" sideOffset={8} align="end" aria-label="账号菜单">
          <div className="topbar-avatar-head">
            <span className="topbar-avatar-head-name">{name}</span>
            <span className="topbar-avatar-head-role">{roleLabel}</span>
          </div>
          <DropdownMenuPrimitive.Item className="topbar-menu-item" onSelect={() => navigate("/profile")}>
            <span className="topbar-menu-item-icon">{ICONS.user ? <ICONS.user size={17} /> : null}</span>
            <span className="topbar-menu-item-main"><span>个人主页</span></span>
          </DropdownMenuPrimitive.Item>
          <DropdownMenuPrimitive.Item className="topbar-menu-item" onSelect={() => onLogout()}>
            <span className="topbar-menu-item-icon">{ICONS.logout ? <ICONS.logout size={17} /> : null}</span>
            <span className="topbar-menu-item-main"><span>退出登录</span></span>
          </DropdownMenuPrimitive.Item>
        </DropdownMenuPrimitive.Content>
      </DropdownMenuPrimitive.Portal>
    </DropdownMenuPrimitive.Root>
  );
}

export function TopbarActions({
  user, colorMode, onColorMode, weatherBg, onWeatherBg, palette, onPalette, onLogout,
}: {
  user: { name: string; role: string } | null;
  colorMode: ColorMode;
  onColorMode: (m: ColorMode) => void;
  weatherBg: boolean;
  onWeatherBg: (v: boolean) => void;
  palette: PaletteId;
  onPalette: (p: PaletteId) => void;
  onLogout: () => void;
}) {
  return (
    <div className="topbar-actions">
      <ThemeMenu colorMode={colorMode} onChange={onColorMode} weatherBg={weatherBg} onWeatherBg={onWeatherBg} palette={palette} onPalette={onPalette} />
      {user && <NotificationBell />}
      {user && <AvatarMenu name={user.name} role={user.role} onLogout={onLogout} />}
    </div>
  );
}
