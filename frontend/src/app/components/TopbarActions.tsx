/**
 * 顶栏右侧三件套（2026-12-12 顶栏+铃铛改造，大哥批准方案）：
 * 1) 主题：单图标按钮（当前态图标可辨）+ 下拉三项（白天/黑天/跟随系统，选中打勾）；
 * 2) 铃铛：紧挨头像，未读红底白字徽标（0 不显示，>99 显示 99+），下拉最近通知，
 *    点一条标已读并跳通知页对应条；全部已读 / 查看全部 / 空状态 / 失败人话提示；
 *    未读数 60 秒低频轮询 + 页面重新可见时刷新，不做实时推送；
 *    本页内标已读/全部已读/发站内信后经缓存失效通知即时同步（与侧栏角标同口径），
 *    不等下一轮轮询（2026-12-14 复查残留）；
 * 3) 头像菜单：约 256px，姓名+角色 / 个人主页 / 退出。
 * 三个下拉统一：外部点击关闭、Esc 关闭并把焦点还给按钮、键盘可达（原生 button）。
 * 尺寸口径（Primer/shadcn）：图标按钮 36px、图标 18-20px、间距 4-8px、
 * 徽标高 16px 字号 10-11px、下拉 320-360px 圆角 12px 扁平（细边框、无立体阴影）。
 * 发站内信不在顶栏：仅超级管理员在系统管理→维护中心发（见 SystemDeep send 段）。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../api";
import { navigate } from "../router";
import { invalidateQueries, subscribeCacheInvalidated } from "../store";
import { COLOR_MODES } from "../modules/themes";
import type { ColorMode } from "../modules/themes";
import { ICONS } from "./icons";
import { handleMenuKeyDown } from "./ui";
import {
  ROLE_LABELS, fmtNotificationTime, isUnread, maskPhoneNumbers, senderLabel,
  type InternalMessage,
} from "../notifications";

/** 下拉开关：外部点击 / Esc 关闭（Esc 还焦点）。 */
function useDropdown() {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") {
        // 只关面板：阻止继续冒泡到侧栏 Esc 收起。
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        btnRef.current?.focus();
      }
    }
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open ]);
  // Radix 菜单口径：触发按钮上按 ↓/↑ 打开并把焦点送进菜单（↓ 第一项、↑ 最后一项），
  // 不用先点开再 Tab 一项项找；菜单内 ↑↓/Home/End 由 handleMenuKeyDown 接。
  const onTriggerKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    setOpen(true);
    const last = e.key === "ArrowUp";
    window.requestAnimationFrame(() => {
      const items = wrapRef.current?.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemradio']");
      if (items && items.length > 0) items[last ? items.length - 1 : 0].focus();
    });
  }, []);
  return { open, setOpen, wrapRef, btnRef, onTriggerKeyDown };
}

/* ================= 主题 ================= */

const THEME_ICON: Record<ColorMode, string> = { light: "sun", dark: "moon", system: "monitor" };

function ThemeMenu({ colorMode, onChange }: { colorMode: ColorMode; onChange: (m: ColorMode) => void }) {
  const { open, setOpen, wrapRef, btnRef, onTriggerKeyDown } = useDropdown();
  const current = COLOR_MODES.find((m) => m.id === colorMode) ?? COLOR_MODES[2];
  const Icon = ICONS[THEME_ICON[colorMode]] ?? ICONS.monitor;
  return (
    <div className="topbar-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={btnRef}
        className="topbar-icon-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`外观：${current.label}（${current.hint}），点击切换`}
        title={`外观：${current.label}`}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
      >
        {Icon ? <Icon size={19} /> : null}
      </button>
      {open && (
        <div className="topbar-dropdown topbar-dropdown-sm" role="menu" onKeyDown={handleMenuKeyDown} aria-label="外观">
          {COLOR_MODES.map((mode) => {
            const ModeIcon = ICONS[THEME_ICON[mode.id]];
            const active = mode.id === colorMode;
            return (
              <button
                key={mode.id}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`topbar-menu-item${active ? " is-active" : ""}`}
                onClick={() => { onChange(mode.id); setOpen(false); btnRef.current?.focus(); }}
              >
                <span className="topbar-menu-item-icon">{ModeIcon ? <ModeIcon size={17} /> : null}</span>
                <span className="topbar-menu-item-main">
                  <span>{mode.label}</span>
                  <span className="topbar-menu-item-hint">{mode.hint}</span>
                </span>
                {active && <span className="topbar-menu-check">{ICONS.check ? <ICONS.check size={16} /> : null}</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ================= 铃铛 ================= */

const RECENT_LIMIT = 8;

function NotificationBell() {
  const { open, setOpen, wrapRef, btnRef, onTriggerKeyDown } = useDropdown();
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
      if (prefix && !/^(notifications|internal-messages)/.test(prefix)) return;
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
      setItems((r.messages ?? []).slice(0, RECENT_LIMIT));
      if (typeof r.unreadCount === "number") setUnread(Math.max(0, r.unreadCount));
    } catch {
      setError("通知没加载出来，检查一下网络，再点一次铃铛试试。");
    } finally {
      setLoading(false);
    }
  }, []);

  function toggle() {
    const next = !open;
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
    <div className="topbar-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={btnRef}
        className={`topbar-icon-btn topbar-bell-btn${unread > 0 && !open ? " has-unread" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={unread > 0 ? `站内通知，${unread} 条未读` : "站内通知，没有未读"}
        title="站内通知"
        onClick={toggle}
        onKeyDown={(e) => {
          // 键盘打开也要和点击一样拉最近通知，不能只开空面板。
          if ((e.key === "ArrowDown" || e.key === "ArrowUp") && !open) void loadRecent();
          onTriggerKeyDown(e);
        }}
      >
        {ICONS.bell ? <ICONS.bell size={19} /> : null}
        {unread > 0 && <span key={popKey} className="topbar-badge is-pop" aria-hidden="true">{badge}</span>}
      </button>
      {open && (
        <div className="topbar-dropdown topbar-dropdown-bell" role="menu" onKeyDown={handleMenuKeyDown} aria-label="站内通知">
          <div className="topbar-dropdown-head">
            <span className="topbar-dropdown-title">站内通知{unread > 0 ? `（${unread} 条未读）` : ""}</span>
            <span style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>
              <button type="button" className="topbar-dropdown-action" disabled={busy || unread === 0} title={unread === 0 ? "没有未读通知" : undefined} onClick={() => void readAll()}>
                全部已读
              </button>
              <button type="button" className="topbar-dropdown-action" aria-label="关闭通知面板" title="关闭" onClick={() => { setOpen(false); btnRef.current?.focus(); }}>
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
                <button
                  key={m.id}
                  type="button"
                  role="menuitem"
                  className={`topbar-notif-item${unreadItem ? " is-unread" : ""}`}
                  onClick={() => void openOne(m)}
                >
                  <span className={`topbar-notif-dot${unreadItem ? " is-on" : ""}`} aria-hidden="true" />
                  <span className="topbar-notif-main">
                    <span className="topbar-notif-subject">{maskPhoneNumbers(m.subject) || "（无主题）"}</span>
                    <span className="topbar-notif-meta">
                      {senderLabel(m)} · {fmtNotificationTime(m.createdAt)} · <span className={unreadItem ? "topbar-notif-state is-unread" : "topbar-notif-state"}>{unreadItem ? "未读" : "已读"}</span>
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="topbar-dropdown-foot"
            onClick={() => { setOpen(false); navigate("/notifications"); }}
          >
            查看全部通知
          </button>
        </div>
      )}
    </div>
  );
}

/* ================= 头像菜单 ================= */

function AvatarMenu({ name, role, onLogout }: { name: string; role: string; onLogout: () => void }) {
  const { open, setOpen, wrapRef, btnRef, onTriggerKeyDown } = useDropdown();
  const initials = (name || "?").trim().slice(0, 1).toUpperCase();
  const roleLabel = ROLE_LABELS[role] || role;
  return (
    <div className="topbar-menu-wrap" ref={wrapRef}>
      <button
        type="button"
        ref={btnRef}
        className="topbar-avatar-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`账号菜单：${name}，${roleLabel}`}
        title={`${name} · ${roleLabel}`}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={onTriggerKeyDown}
      >
        <span aria-hidden="true">{initials}</span>
      </button>
      {open && (
        <div className="topbar-dropdown topbar-dropdown-avatar" role="menu" onKeyDown={handleMenuKeyDown} aria-label="账号菜单">
          <div className="topbar-avatar-head">
            <span className="topbar-avatar-head-name">{name}</span>
            <span className="topbar-avatar-head-role">{roleLabel}</span>
          </div>
          <button
            type="button"
            role="menuitem"
            className="topbar-menu-item"
            onClick={() => { setOpen(false); navigate("/profile"); }}
          >
            <span className="topbar-menu-item-icon">{ICONS.user ? <ICONS.user size={17} /> : null}</span>
            <span className="topbar-menu-item-main"><span>个人主页</span></span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="topbar-menu-item"
            onClick={() => { setOpen(false); onLogout(); }}
          >
            <span className="topbar-menu-item-icon">{ICONS.logout ? <ICONS.logout size={17} /> : null}</span>
            <span className="topbar-menu-item-main"><span>退出登录</span></span>
          </button>
        </div>
      )}
    </div>
  );
}

export function TopbarActions({
  user, colorMode, onColorMode, onLogout,
}: {
  user: { name: string; role: string } | null;
  colorMode: ColorMode;
  onColorMode: (m: ColorMode) => void;
  onLogout: () => void;
}) {
  return (
    <div className="topbar-actions">
      <ThemeMenu colorMode={colorMode} onChange={onColorMode} />
      {user && <NotificationBell />}
      {user && <AvatarMenu name={user.name} role={user.role} onLogout={onLogout} />}
    </div>
  );
}
