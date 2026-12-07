/**
 * 小工具：在线翻译（含历史）+ 今日参考汇率 + 世界时间。
 * 翻译走 POST /api/translation/translate，历史 GET /api/translation/history，
 * 语种列表 GET /api/translation/meta（routes/translation.ts）；
 * 汇率走 GET /api/exchange-rates/today（routes/system.ts，Frankfurter / ECB 参考价）。
 * 世界时间是前端-only：Intl.DateTimeFormat + timeZone，不走后端。
 * 说明：运单 OCR 批次没有列表接口，本页不虚构 OCR 记录。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface TranslationRecord {
  id: string;
  originalText: string;
  translatedText: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  channel?: string;
  createdAt?: string;
}

interface LanguageOption {
  code: string;
  name: string;
}

interface ExchangeRate {
  pair: string;
  value: number;
  decimals: number;
}

interface TodayRates {
  date: string;
  base: string;
  rates: ExchangeRate[];
  source: string;
  fetchedAt?: string;
}

function fmtTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** 世界时间：6 个主要时区，每秒刷新。时差按“当地时间 − 上海时间”算。 */
const WORLD_CITIES = [
  { name: "上海", tz: "Asia/Shanghai" },
  { name: "香港", tz: "Asia/Hong_Kong" },
  { name: "东京", tz: "Asia/Tokyo" },
  { name: "迪拜", tz: "Asia/Dubai" },
  { name: "伦敦", tz: "Europe/London" },
  { name: "纽约", tz: "America/New_York" },
] as const;

function cityOffsetHours(tz: string, now: Date): number {
  // 用 Intl 的 timeZoneName 拿不到数值时差，用“同一时刻在两地是几点”来算：
  // 把 now 按目标时区格式化成“年-月-日 时:分”，再当成本地时间解析，相减即时差。
  const parts = (timeZone: string): { y: number; m: number; d: number; h: number; min: number } => {
    const fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    });
    const p: Record<string, string> = {};
    for (const part of fmt.formatToParts(now)) p[part.type] = part.value;
    return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour) % 24, min: Number(p.minute) };
  };
  const a = parts(tz);
  const b = parts("Asia/Shanghai");
  const msA = Date.UTC(a.y, a.m - 1, a.d, a.h, a.min);
  const msB = Date.UTC(b.y, b.m - 1, b.d, b.h, b.min);
  return Math.round((msA - msB) / 3600000);
}

function WorldClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12 }}>
      {WORLD_CITIES.map((city) => {
        const time = new Intl.DateTimeFormat("zh-CN", {
          timeZone: city.tz,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: false,
        }).format(now);
        const date = new Intl.DateTimeFormat("zh-CN", {
          timeZone: city.tz,
          month: "2-digit",
          day: "2-digit",
          weekday: "short",
        }).format(now);
        const diff = cityOffsetHours(city.tz, now);
        return (
          <div key={city.tz} style={{ border: "1px solid var(--line)", borderRadius: "var(--r-card)", padding: 12 }}>
            <div style={{ fontSize: "var(--fs-body)", fontWeight: 600, color: "var(--ink)" }}>{city.name}</div>
            <div className="num" style={{ fontSize: 22, fontWeight: 600, color: "var(--ink)", letterSpacing: "-0.01em", marginTop: 4 }}>
              {time}
            </div>
            <div style={{ fontSize: "var(--fs-meta)", color: "var(--muted)", marginTop: 2 }}>
              {date}
              {diff === 0 ? " · 与上海同时" : ` · 比上海${diff > 0 ? `快 ${diff} 小时` : `慢 ${-diff} 小时`}`}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function Tools() {
  const [text, setText] = useState("");
  const [targetLang, setTargetLang] = useState("en");
  const [result, setResult] = useState<TranslationRecord | null>(null);
  const [translating, setTranslating] = useState(false);
  const [formError, setFormError] = useState("");
  const metaQ = useQuery("tools-translation-meta", () =>
    apiClient<{ languages: LanguageOption[]; channels: string[] }>("/api/translation/meta"),
  );
  const historyQ = useQuery("tools-translation-history", () =>
    apiClient<{ records: TranslationRecord[] }>("/api/translation/history?limit=20"),
  );
  const ratesQ = useQuery("tools-exchange-rates", () =>
    apiClient<TodayRates>("/api/exchange-rates/today"),
  );
  const languages = metaQ.data?.languages ?? [];
  const history = historyQ.data?.records ?? [];

  async function translate(sourceOverride?: string, targetOverride?: string) {
    const source = (sourceOverride ?? text).trim();
    if (!source) {
      setFormError("请先输入要翻译的文本");
      return;
    }
    const target = targetOverride ?? targetLang;
    setTranslating(true);
    setFormError("");
    setResult(null);
    try {
      const data = await apiClient<{ translation: TranslationRecord; translated: boolean; reason?: string }>(
        "/api/translation/translate",
        {
          method: "POST",
          body: JSON.stringify({ text: source, targetLanguage: target, channel: "manual" }),
        },
      );
      setResult(data.translation);
      if (!data.translated && data.reason) setFormError(data.reason);
      invalidateQueries("tools-translation-history");
      await historyQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "翻译失败");
    } finally {
      setTranslating(false);
    }
  }

  /** 历史记录“再译一次”：把原文重新发去翻译，结果显示在上方。 */
  async function retranslate(r: TranslationRecord) {
    if (!r.originalText?.trim()) return;
    setText(r.originalText);
    if (r.targetLanguage) setTargetLang(r.targetLanguage);
    await translate(r.originalText, r.targetLanguage || undefined);
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>小工具</h1>
          <p>在线翻译与今日参考汇率 · 轻量工具合集</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            historyQ.refetch();
            ratesQ.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <Card title="在线翻译">
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            原文
            <textarea
              className="input"
              rows={4}
              placeholder="输入要翻译的文本…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              style={{ width: "100%", marginTop: 4 }}
            />
          </label>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label>
              目标语言
              <Select value={targetLang} onChange={(e) => setTargetLang(e.target.value)} style={{ width: 160, marginTop: 4 }}>
                {languages.length === 0 ? (
                  <>
                    <option value="en">英语</option>
                    <option value="zh">中文</option>
                    <option value="es">西班牙语</option>
                    <option value="ru">俄语</option>
                    <option value="ar">阿拉伯语</option>
                  </>
                ) : (
                  languages.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name}
                    </option>
                  ))
                )}
              </Select>
            </label>
            <Button onClick={() => void translate()} disabled={translating || !text.trim()} style={{ marginTop: 20 }}>
              翻译
            </Button>
          </div>
          {formError && <ErrorState error={new Error(formError)} />}
          {result && (
            <div>
              <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 4px" }}>
                {result.sourceLanguage || "自动检测"} → {result.targetLanguage || targetLang}
              </p>
              <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{result.translatedText}</p>
            </div>
          )}
        </div>
      </Card>

      <Card title="翻译历史">
        {historyQ.loading ? (
          <Spinner />
        ) : historyQ.error ? (
          <ErrorState error={historyQ.error} onRetry={() => historyQ.refetch()} />
        ) : history.length === 0 ? (
          <EmptyState title="没有翻译记录" hint="翻译一次后，记录会出现在这里。" />
        ) : (
          <Table<TranslationRecord>
            columns={[
              {
                key: "originalText",
                label: "原文",
                render: (r) => {
                  const t = (r.originalText || "").trim();
                  return t.length > 40 ? `${t.slice(0, 40)}…` : t || "—";
                },
              },
              {
                key: "translatedText",
                label: "译文",
                render: (r) => {
                  const t = (r.translatedText || "").trim();
                  return t.length > 40 ? `${t.slice(0, 40)}…` : t || "—";
                },
              },
              {
                key: "lang",
                label: "语种",
                render: (r) => <Badge tone="muted">{`${r.sourceLanguage || "?"} → ${r.targetLanguage || "?"}`}</Badge>,
              },
              { key: "createdAt", label: "时间", render: (r) => fmtTime(r.createdAt) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <button className="btn btn-ghost" disabled={translating} onClick={() => void retranslate(r)}>
                    再译一次
                  </button>
                ),
              },
            ]}
            rows={history}
          />
        )}
      </Card>
      <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
        翻译记录暂不支持删除（后端未提供删除翻译记录的接口）。
      </p>

      <Card title="世界时间" extra={<Badge tone="muted">每秒刷新</Badge>}>
        <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
          海外客户在不同时区，约电话、发邮件前先对一下当地时间。
        </p>
        <WorldClock />
      </Card>

      <Card title="今日参考汇率" extra={ratesQ.data ? <Badge tone="muted">{ratesQ.data.source}</Badge> : undefined}>
        {ratesQ.loading ? (
          <Spinner />
        ) : ratesQ.error ? (
          <ErrorState error={ratesQ.error} onRetry={() => ratesQ.refetch()} />
        ) : !ratesQ.data ? (
          <EmptyState title="汇率暂不可用" hint="汇率源不可达时显示此提示，请稍后重试。" />
        ) : (
          <div>
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
              基准 {ratesQ.data.base} · 日期 {ratesQ.data.date}
              {ratesQ.data.fetchedAt ? ` · 获取于 ${fmtTime(ratesQ.data.fetchedAt)}` : ""}
            </p>
            <table className="table">
              <thead>
                <tr>
                  <th>货币对</th>
                  <th>汇率</th>
                </tr>
              </thead>
              <tbody>
                {ratesQ.data.rates.map((r) => (
                  <tr key={r.pair}>
                    <td>{r.pair}</td>
                    <td>{r.value.toFixed(r.decimals)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
