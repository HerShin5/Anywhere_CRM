/**
 * 天气背景（2026-12-24，大哥批准预览落地）。
 * 成都实时天气走 Open-Meteo 免费接口（无密钥），与日出日落渐变叠加：
 * 晴有云和太阳光晕、阴压灰、雨有雨丝、雪有雪花、雾有雾带。
 * 粒子层 fixed + pointer-events:none，只在背景上，卡片文字不受影响。
 * 接口失败回退本地缓存；没缓存就不显示天气层，只剩日出日落，不报错不挡用。
 * 开关在顶栏外观菜单（ModuleConfig.weatherBg，默认开）。
 */
import { resolveSunTheme, SUN_LAT, SUN_LNG } from "./sun-theme";

export type WeatherKind = "sunny" | "cloudy" | "rain" | "snow" | "fog";

export interface WeatherState {
  kind: WeatherKind;
  label: string;
  temp: number | null;
  code: number;
  at: number;
}

const CACHE_KEY = "anywhere-weather-chengdu-v1";
const FRESH_MS = 30 * 60 * 1000;
const API_URL =
  `https://api.open-meteo.com/v1/forecast?latitude=${SUN_LAT}&longitude=${SUN_LNG}` +
  `&current=weather_code,temperature_2m,cloud_cover&timezone=Asia%2FShanghai`;

/** WMO 天气代码 → 五种背景。纯函数，可测。 */
export function classifyWeatherCode(code: number): { kind: WeatherKind; label: string } {
  if (code === 0) return { kind: "sunny", label: "晴" };
  if (code === 1 || code === 2) return { kind: "cloudy", label: "多云" };
  if (code === 3) return { kind: "cloudy", label: "阴" };
  if (code === 45 || code === 48) return { kind: "fog", label: "雾" };
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code)) return { kind: "rain", label: "雨" };
  if ([71, 73, 75, 77, 85, 86].includes(code)) return { kind: "snow", label: "雪" };
  if ([95, 96, 99].includes(code)) return { kind: "rain", label: "雷阵雨" };
  return { kind: "cloudy", label: "多云" };
}

/** wttr.in 的 WWO 天气代码 → 五种背景（Open-Meteo 兜底用）。纯函数，可测。 */
export function classifyWwoCode(code: number): { kind: WeatherKind; label: string } {
  if (code === 113) return { kind: "sunny", label: "晴" };
  if ([143, 149, 248, 260].includes(code)) return { kind: "fog", label: "雾" };
  if ([179, 182, 185, 227, 230, 323, 326, 329, 332, 335, 338, 350, 362, 365, 368, 371, 374, 377, 392, 395].includes(code)) return { kind: "snow", label: "雪" };
  if ([176, 263, 266, 281, 284, 293, 296, 299, 302, 305, 308, 311, 314, 317, 320, 353, 356, 359, 386, 389].includes(code)) return { kind: "rain", label: "雨" };
  return { kind: "cloudy", label: code === 122 ? "阴" : "多云" };
}

function readCache(): WeatherState | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<WeatherState>;
    if (typeof p.code !== "number" || typeof p.at !== "number") return null;
    const { kind, label } = p.code < 0 ? classifyWwoCode(-p.code) : classifyWeatherCode(p.code);
    return { kind, label, temp: typeof p.temp === "number" ? p.temp : null, code: p.code, at: p.at };
  } catch {
    return null;
  }
}

async function fetchWeather(): Promise<WeatherState | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch(API_URL, { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { current?: { weather_code?: number; temperature_2m?: number } };
    const code = data.current?.weather_code;
    if (typeof code !== "number") return null;
    const { kind, label } = classifyWeatherCode(code);
    const state: WeatherState = {
      kind, label, code,
      temp: typeof data.current?.temperature_2m === "number" ? Math.round(data.current.temperature_2m) : null,
      at: Date.now(),
    };
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch { /* 存不了不影响显示 */ }
    return state;
  } catch {
    return null;
  }
}

/** 兜底接口 wttr.in（同样免费无密钥）：Open-Meteo 限流/挂了时用。 */
async function fetchWeatherFallback(): Promise<WeatherState | null> {
  try {
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch("https://wttr.in/Chengdu?format=j1", { signal: ctrl.signal });
    window.clearTimeout(timer);
    if (!res.ok) return null;
    const data = (await res.json()) as { current_condition?: { weatherCode?: string; temp_C?: string }[] };
    const cur = data.current_condition?.[0];
    const code = Number(cur?.weatherCode);
    if (!cur || !Number.isFinite(code)) return null;
    const { kind, label } = classifyWwoCode(code);
    const temp = Number(cur.temp_C);
    const state: WeatherState = { kind, label, code: -code, temp: Number.isFinite(temp) ? Math.round(temp) : null, at: Date.now() };
    try { localStorage.setItem(CACHE_KEY, JSON.stringify(state)); } catch { /* 存不了不影响显示 */ }
    return state;
  } catch {
    return null;
  }
}

/* ---------- 背景层渲染 ---------- */

// 确定性伪随机：粒子位置固定，刷新/重渲染不跳。
function seeded(i: number, salt: number): number {
  const x = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

let layer: HTMLDivElement | null = null;
let renderedKind: WeatherKind | null = null;
let refreshTimerBound = false;
let currentEnabled = true;

function ensureLayer(): HTMLDivElement {
  if (layer && layer.isConnected) return layer;
  layer = document.createElement("div");
  layer.className = "weather-bg";
  layer.setAttribute("aria-hidden", "true");
  document.body.prepend(layer);
  return layer;
}

function buildParticles(el: HTMLDivElement, kind: WeatherKind): void {
  el.innerHTML = "";
  const glow = document.createElement("div");
  glow.className = "weather-glow";
  el.appendChild(glow);
  const cloudN = { sunny: 3, cloudy: 7, rain: 6, snow: 5, fog: 2 }[kind];
  for (let i = 0; i < cloudN; i += 1) {
    const c = document.createElement("div");
    c.className = "weather-cloud";
    const w = 200 + seeded(i, 1) * 280;
    c.style.width = `${w}px`;
    c.style.height = `${w * 0.3}px`;
    c.style.top = `${seeded(i, 2) * 34}%`;
    c.style.animationDuration = `${80 + seeded(i, 3) * 70}s`;
    c.style.animationDelay = `${-seeded(i, 4) * 90}s`;
    c.style.opacity = kind === "sunny" ? "0.45" : "0.8";
    el.appendChild(c);
  }
  if (kind === "rain") {
    for (let i = 0; i < 60; i += 1) {
      const d = document.createElement("div");
      d.className = "weather-drop";
      d.style.left = `${seeded(i, 5) * 104}%`;
      d.style.animationDuration = `${0.55 + seeded(i, 6) * 0.5}s`;
      d.style.animationDelay = `${-seeded(i, 7)}s`;
      d.style.opacity = `${0.3 + seeded(i, 8) * 0.45}`;
      el.appendChild(d);
    }
  }
  if (kind === "snow") {
    for (let i = 0; i < 50; i += 1) {
      const s = document.createElement("div");
      s.className = "weather-flake";
      const z = 3 + seeded(i, 9) * 6;
      s.style.width = `${z}px`;
      s.style.height = `${z}px`;
      s.style.left = `${seeded(i, 10) * 100}%`;
      s.style.animationDuration = `${6 + seeded(i, 11) * 6}s`;
      s.style.animationDelay = `${-seeded(i, 12) * 9}s`;
      s.style.opacity = `${0.45 + seeded(i, 13) * 0.5}`;
      el.appendChild(s);
    }
  }
  if (kind === "fog") {
    for (let i = 0; i < 4; i += 1) {
      const b = document.createElement("div");
      b.className = "weather-fogband";
      b.style.top = `${14 + i * 20}%`;
      b.style.animationDelay = `${-i * 3}s`;
      el.appendChild(b);
    }
  }
}

/** 太阳/月亮光晕位置：白天沿日出→日落弧线，夜里停右上当月光。 */
function placeGlow(el: HTMLDivElement, kind: WeatherKind): void {
  const glow = el.querySelector<HTMLElement>(".weather-glow");
  if (!glow) return;
  const sun = resolveSunTheme();
  const daySpan = Math.max(1, sun.sunsetMin - sun.sunriseMin);
  const t = Math.min(1, Math.max(0, (sun.nowMin - sun.sunriseMin) / daySpan));
  const isDay = sun.scheme === "light";
  const x = isDay ? 8 + 84 * t : 82;
  const y = isDay ? 72 - Math.sin(Math.PI * t) * 58 : 10;
  glow.style.left = `${x}%`;
  glow.style.top = `${y}%`;
  const base = kind === "sunny" ? 1 : kind === "cloudy" ? 0.35 : 0.15;
  glow.style.opacity = `${base * (isDay ? 0.9 : 0.55)}`;
  glow.dataset.night = isDay ? "" : "1";
}

function render(state: WeatherState | null): void {
  if (!currentEnabled || !state) {
    if (layer) layer.remove();
    layer = null;
    renderedKind = null;
    delete document.documentElement.dataset.weather;
    return;
  }
  const el = ensureLayer();
  document.documentElement.dataset.weather = state.kind;
  document.documentElement.dataset.weatherLabel =
    `成都${state.label}${state.temp !== null ? ` ${state.temp}°` : ""}`;
  if (renderedKind !== state.kind) {
    buildParticles(el, state.kind);
    renderedKind = state.kind;
  }
  placeGlow(el, state.kind);
}

async function refresh(force = false): Promise<void> {
  if (!currentEnabled) return;
  const cached = readCache();
  if (cached) render(cached);
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return;
  const fresh = (await fetchWeather()) ?? (await fetchWeatherFallback());
  if (fresh) render(fresh);
  else if (!cached) render(null);
}

/** themes.ts applyModuleConfig 调用：开关开就显示并按需刷新，关就撤层。 */
export function applyWeatherBackground(enabled: boolean): void {
  currentEnabled = enabled;
  if (!enabled) {
    render(null);
    return;
  }
  void refresh();
  if (!refreshTimerBound) {
    refreshTimerBound = true;
    window.setInterval(() => { if (!document.hidden) void refresh(); }, FRESH_MS);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void refresh();
    });
  }
}

/** 当前天气文案（顶栏外观菜单显示），没数据返回空。 */
export function currentWeatherLabel(): string {
  return document.documentElement.dataset.weatherLabel ?? "";
}
