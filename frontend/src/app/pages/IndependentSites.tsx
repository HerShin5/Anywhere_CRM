/** 独立站询盘：建站点→发布→把询盘表单嵌到自己网站，访客提交自动建线索+站内通知。 */
import { useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner } from "../components/ui";

interface Site { id: string; name: string; slug: string; status: string; contactEmail: string; publicKey: string; inquiryCount?: number; pageCount?: number; }
interface Inquiry { id: string; name: string; company: string; email: string; country: string; message: string; status: string; convertedLeadId: string; createdAt: string; }

export function IndependentSites() {
  const [name, setName] = useState(""); const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(""); const [notice, setNotice] = useState(""); const [error, setError] = useState("");
  const [openId, setOpenId] = useState("");
  const q = useQuery("independent-sites", () => apiClient<{ sites: Site[] }>("/api/independent-sites"));
  const inqQ = useQuery(`site-inquiries-${openId}`, () => openId
    ? apiClient<{ inquiries: Inquiry[] }>(`/api/independent-sites/${openId}/inquiries`)
    : Promise.resolve({ inquiries: [] as Inquiry[] }));
  const sites = q.data?.sites ?? [];

  async function act(label: string, fn: () => Promise<void>) {
    setBusy(label); setError(""); setNotice("");
    try { await fn(); await q.refetch(); } catch (e) { setError(e instanceof Error ? e.message : "操作失败"); } finally { setBusy(""); }
  }
  const create = () => act("create", async () => {
    if (!name.trim() || !email.trim()) throw new Error("站点名和联系邮箱都要填");
    const r = await apiClient<{ site: Site }>("/api/independent-sites", { method: "POST", body: JSON.stringify({ name: name.trim(), contactEmail: email.trim() }) });
    await apiClient(`/api/independent-sites/${r.site.id}/publish`, { method: "POST", body: "{}" });
    setName(""); setNotice(`「${r.site.name}」已建好并发布，把下面表单代码贴到你网站，询盘会自动进线索。`);
  });
  const snippet = (s: Site) => `<form method="post" action="${location.origin}/api/public/sites/${s.slug}/inquiry">\n<input type="hidden" name="siteKey" value="${s.publicKey}">\n<input name="name" placeholder="Your name" required>\n<input name="company" placeholder="Company">\n<input name="email" type="email" placeholder="Email" required>\n<input name="country" placeholder="Country">\n<textarea name="message" placeholder="What do you need?" required></textarea>\n<input name="website" style="display:none" tabindex="-1" autocomplete="off" aria-hidden="true">\n<button type="submit">Send inquiry</button>\n</form>`;

  return (
    <div className="page-grid">
      <div className="page-head"><div><h1>独立站询盘</h1><p>没独立站也能先建入口：表单贴到任何网站，访客提交自动建线索并通知你</p></div></div>
      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {error && <ErrorState error={new Error(error)} />}
      <Card title="新建询盘入口" sub="建好自动发布，复制表单代码贴到网站即可">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="站点名，如 My Company" />
          <Input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="联系邮箱" />
          <Button disabled={busy === "create"} onClick={create}>建入口并发布</Button>
        </div>
      </Card>
      <Card title="我的询盘入口" sub={q.data ? `${sites.length} 个` : "加载中"}>
        {q.loading ? <Spinner /> : q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : sites.length === 0 ? <EmptyState title="还没有询盘入口" hint="上面填站点名和邮箱，建好后把表单贴到网站，询盘自动进 CRM 线索。" />
        : sites.map((s) => (
          <div key={s.id} style={{ padding: "12px 0", borderBottom: "1px solid var(--border)" }}>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <strong>{s.name}</strong>
              <Badge tone={s.status === "published" ? "green" : "muted"} dot>{s.status === "published" ? "已发布" : "未发布"}</Badge>
              <span style={{ color: "var(--muted)", fontSize: 13 }}>询盘 {s.inquiryCount ?? 0} 条</span>
              {s.status !== "published" && <Button variant="subtle" disabled={busy === s.id} onClick={() => act(s.id, async () => { await apiClient(`/api/independent-sites/${s.id}/publish`, { method: "POST", body: "{}" }); setNotice("已发布，表单可以收询盘了。"); })}>发布</Button>}
              <Button variant="subtle" onClick={() => { void navigator.clipboard.writeText(snippet(s)); setNotice("表单代码已复制，贴到网站页面即可。"); }}>复制表单代码</Button>
              <Button variant="ghost" onClick={() => setOpenId(openId === s.id ? "" : s.id)}>{openId === s.id ? "收起询盘" : "看询盘"}</Button>
            </div>
            <pre style={{ fontSize: 12, color: "var(--muted)", whiteSpace: "pre-wrap", margin: "8px 0 0" }}>{snippet(s)}</pre>
            {openId === s.id && (inqQ.loading ? <Spinner /> : (inqQ.data?.inquiries ?? []).length === 0
              ? <p style={{ color: "var(--muted)" }}>还没有询盘，表单贴上网站后提交会出现在这里并自动建线索。</p>
              : (inqQ.data?.inquiries ?? []).map((i) => (
                <div key={i.id} style={{ padding: "8px 0" }}>
                  <strong>{i.company || i.name}</strong> <span style={{ color: "var(--muted)", fontSize: 13 }}>{i.email} · {i.country} · {new Date(i.createdAt).toLocaleString("zh-CN", { hour12: false })}</span>
                  <Badge tone={i.convertedLeadId ? "green" : "muted"}>{i.convertedLeadId ? "已进线索" : "待转化"}</Badge>
                  <div style={{ fontSize: 13 }}>{i.message}</div>
                </div>)))}
          </div>))}
      </Card>
    </div>
  );
}
