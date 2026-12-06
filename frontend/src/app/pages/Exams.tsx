/**
 * 在线考试：考试列表 + 新建（须勾选题库题目）+ 详情（题目与最新作答）+ 成绩 + 发布 / 关闭 / 删除。
 * 考试来自 GET /api/exams，题库来自 GET /api/exam-questions，
 * 详情 GET /api/exams/:id/detail，成绩 GET /api/exams/:id/results（routes/knowledge-exams.ts）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";

interface Exam {
  id: string;
  title: string;
  category: string;
  status: "published" | "draft" | "scheduled" | "closed";
  passRate: number;
  questionCount: number;
  durationMinutes?: number;
  passScore?: number;
  targetRole?: string;
  startAt?: string;
  endAt?: string;
  updatedAt?: string;
}

interface ExamQuestion {
  id: string;
  type?: string;
  stem?: string;
  question?: string;
  title?: string;
  category?: string;
}

interface ExamDetail {
  exam: Exam;
  questions: ExamQuestion[];
  latestAttempt?: { id: string; status?: string; score?: number } | null;
  canReview?: boolean;
}

interface ExamAssignment {
  id: string;
  userId?: string;
  userName?: string;
  attempts?: { id: string; status?: string; score?: number }[];
}

const STATUS_LABEL: Record<Exam["status"], string> = {
  published: "已发布",
  draft: "草稿",
  scheduled: "待开始",
  closed: "已关闭",
};
const STATUS_TONE: Record<Exam["status"], "green" | "muted" | "amber" | "rose"> = {
  published: "green",
  draft: "muted",
  scheduled: "amber",
  closed: "rose",
};

function questionText(q: ExamQuestion): string {
  return q.stem || q.question || q.title || q.id;
}

export function Exams() {
  const [keyword, setKeyword] = useState("");
  const [showForm, setShowForm] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newCategory, setNewCategory] = useState("销售技能");
  const [newDuration, setNewDuration] = useState("20");
  const [newPassScore, setNewPassScore] = useState("80");
  const [selectedQuestions, setSelectedQuestions] = useState<string[]>([]);
  const [detailId, setDetailId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const q = useQuery("exams", () =>
    apiClient<{ exams: Exam[]; canManage: boolean }>("/api/exams"),
  );
  const questionsQ = useQuery("exam-questions", () =>
    apiClient<{ questions: ExamQuestion[] }>("/api/exam-questions"),
  );
  const detailQ = useQuery(
    detailId ? `exam-detail-${detailId}` : "exam-detail-none",
    () =>
      detailId
        ? apiClient<ExamDetail>(`/api/exams/${encodeURIComponent(detailId)}/detail`)
        : Promise.resolve({ exam: null as unknown as Exam, questions: [] }),
  );
  const resultsQ = useQuery(
    detailId ? `exam-results-${detailId}` : "exam-results-none",
    () =>
      detailId
        ? apiClient<{ exam: Exam; assignments: ExamAssignment[] }>(
            `/api/exams/${encodeURIComponent(detailId)}/results`,
          )
        : Promise.resolve({ exam: null as unknown as Exam, assignments: [] }),
  );
  const rows = useMemo(() => {
    const list = q.data?.exams ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((e) =>
      [e.title, e.category].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);
  const questions = questionsQ.data?.questions ?? [];
  const canManage = q.data?.canManage ?? false;

  async function refresh() {
    invalidateQueries("exams");
    await q.refetch();
  }

  function toggleQuestion(id: string) {
    setSelectedQuestions((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function create() {
    if (!newTitle.trim() || !newCategory.trim()) {
      setFormError("请填写考试标题和分类");
      return;
    }
    if (selectedQuestions.length === 0) {
      setFormError("请至少选择 1 道题目");
      return;
    }
    setFormError("");
    setFormMsg("");
    try {
      await apiClient("/api/exams", {
        method: "POST",
        body: JSON.stringify({
          title: newTitle.trim(),
          category: newCategory.trim(),
          questionIds: selectedQuestions,
          durationMinutes: Number(newDuration) || 20,
          passScore: Number(newPassScore) || 80,
          targetRole: "sales",
        }),
      });
      setNewTitle("");
      setSelectedQuestions([]);
      setShowForm(false);
      setFormMsg("考试已创建（草稿）");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "新建失败");
    }
  }

  async function examAction(id: string, action: "publish" | "close" | "delete") {
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      if (action === "delete") {
        await apiClient(`/api/exams/${encodeURIComponent(id)}`, { method: "DELETE" });
        setFormMsg("考试已删除");
      } else {
        await apiClient(`/api/exams/${encodeURIComponent(id)}/${action}`, {
          method: "PATCH",
          body: JSON.stringify({}),
        });
        setFormMsg(action === "publish" ? "考试已发布" : "考试已关闭");
      }
      if (detailId === id) setDetailId("");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>在线考试</h1>
          <p>{q.data ? `${rows.length} 场考试` : "加载中"} · 题库出题、发布考试、查看成绩</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button onClick={() => setShowForm((v) => !v)} disabled={!canManage}>
            {showForm ? "收起" : "新建考试"}
          </Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      {showForm && (
        <Card title="新建考试">
          <div style={{ display: "grid", gap: 12 }}>
            <label>
              考试标题
              <Input placeholder="如：产品知识月考" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} style={{ width: "100%", marginTop: 4 }} />
            </label>
            <label>
              分类
              <Input value={newCategory} onChange={(e) => setNewCategory(e.target.value)} style={{ width: 240, marginTop: 4 }} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label>
                时长（分钟）
                <Input value={newDuration} onChange={(e) => setNewDuration(e.target.value)} style={{ width: 120, marginTop: 4 }} inputMode="numeric" />
              </label>
              <label>
                及格分
                <Input value={newPassScore} onChange={(e) => setNewPassScore(e.target.value)} style={{ width: 120, marginTop: 4 }} inputMode="numeric" />
              </label>
              <label>
                参加角色
                <Select style={{ width: 160, marginTop: 4 }} disabled>
                  <option>业务员</option>
                </Select>
              </label>
            </div>
            <div>
              <h4 style={{ margin: "0 0 8px" }}>选择题目（{selectedQuestions.length} 道已选）</h4>
              {questionsQ.loading ? (
                <Spinner />
              ) : questionsQ.error ? (
                <ErrorState error={questionsQ.error} onRetry={() => questionsQ.refetch()} />
              ) : questions.length === 0 ? (
                <EmptyState title="题库为空" hint="请先在题库中添加题目。" />
              ) : (
                <div style={{ display: "grid", gap: 6, maxHeight: 240, overflow: "auto" }}>
                  {questions.map((t) => (
                    <label key={t.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                      <input type="checkbox" checked={selectedQuestions.includes(t.id)} onChange={() => toggleQuestion(t.id)} />
                      <span>{questionText(t)}</span>
                      <span style={{ color: "var(--hatch-widget-muted)" }}>
                        {t.type || ""} {t.category || ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            <div>
              <Button onClick={create} disabled={!newTitle.trim() || selectedQuestions.length === 0}>
                创建考试
              </Button>
            </div>
          </div>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索考试标题、分类…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有考试" hint="点右上角“新建考试”，从题库组一套卷子。" />
        ) : (
          <Table<Exam>
            columns={[
              { key: "title", label: "考试", render: (e) => <span className="cell-primary">{e.title}</span> },
              { key: "category", label: "分类", render: (e) => e.category },
              {
                key: "status",
                label: "状态",
                render: (e) => <Badge tone={STATUS_TONE[e.status]}>{STATUS_LABEL[e.status] || e.status}</Badge>,
              },
              { key: "questionCount", label: "题目", render: (e) => `${e.questionCount} 道` },
              { key: "durationMinutes", label: "时长", render: (e) => (e.durationMinutes ? `${e.durationMinutes} 分钟` : "—") },
              { key: "passScore", label: "及格分", render: (e) => (e.passScore !== undefined ? String(e.passScore) : "—") },
              { key: "passRate", label: "通过率", render: (e) => `${Math.round((e.passRate || 0) * 100)}%` },
              {
                key: "action",
                label: "操作",
                render: (e) => (
                  <span style={{ display: "flex", gap: 8 }}>
                    <Button variant="subtle" onClick={() => setDetailId(detailId === e.id ? "" : e.id)}>
                      {detailId === e.id ? "收起" : "详情"}
                    </Button>
                    {canManage && e.status === "draft" && (
                      <Button disabled={busyId === e.id} onClick={() => examAction(e.id, "publish")}>
                        发布
                      </Button>
                    )}
                    {canManage && e.status === "published" && (
                      <Button variant="subtle" disabled={busyId === e.id} onClick={() => examAction(e.id, "close")}>
                        关闭
                      </Button>
                    )}
                    {canManage && (
                      <Button variant="danger" disabled={busyId === e.id} onClick={() => examAction(e.id, "delete")}>
                        删除
                      </Button>
                    )}
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {detailId && detailQ.data?.exam && (
        <Card title={`考试详情：${detailQ.data.exam.title}`}>
          {detailQ.loading ? (
            <Spinner />
          ) : detailQ.error ? (
            <ErrorState error={detailQ.error} onRetry={() => detailQ.refetch()} />
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: "var(--hatch-widget-muted)" }}>
                {detailQ.data.questions.length} 道题
                {detailQ.data.latestAttempt
                  ? ` · 我的最新作答：${detailQ.data.latestAttempt.status || ""}${detailQ.data.latestAttempt.score !== undefined ? `，${detailQ.data.latestAttempt.score} 分` : ""}`
                  : " · 暂无我的作答"}
              </p>
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                {detailQ.data.questions.map((t) => (
                  <li key={t.id} style={{ marginBottom: 4 }}>
                    {questionText(t)}
                  </li>
                ))}
              </ol>
              <div>
                <h4 style={{ margin: "8px 0" }}>成绩</h4>
                {resultsQ.loading ? (
                  <Spinner />
                ) : resultsQ.error ? (
                  <ErrorState error={resultsQ.error} onRetry={() => resultsQ.refetch()} />
                ) : (resultsQ.data?.assignments ?? []).length === 0 ? (
                  <p style={{ color: "var(--hatch-widget-muted)", fontSize: 13 }}>暂无考生作答记录</p>
                ) : (
                  <Table<ExamAssignment>
                    columns={[
                      { key: "userName", label: "考生", render: (a) => a.userName || a.userId || "—" },
                      { key: "attempts", label: "作答次数", render: (a) => String((a.attempts || []).length) },
                      {
                        key: "score",
                        label: "最新成绩",
                        render: (a) => {
                          const last = (a.attempts || [])[(a.attempts || []).length - 1];
                          return last?.score !== undefined ? `${last.score} 分` : last?.status || "—";
                        },
                      },
                    ]}
                    rows={(resultsQ.data?.assignments ?? []).map((a, i) => ({ ...a, id: a.id || `assign-${i}` }))}
                  />
                )}
              </div>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
