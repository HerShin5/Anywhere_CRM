/**
 * 系统状态（仪表盘模块，H4 批，仅 super_admin 可见）。
 * 数据与维护中心页共用同一份缓存：useQuery("maint-health")，调
 * GET /api/health（MaintenanceCenter.tsx 同写法），不另发请求。
 * 接口实测形状（backend/src/routes/system.ts 第 62 行起）：
 *   { ok: true, store: <getStore().mode 的原值字符串，如 "mysql">,
 *     prospectQueue: { mode, running, degraded } }
 * 注意：store 返回的是字符串本身，不是 { mode } 对象——任务书写的
 * store.mode 是笔误，这里按真实接口写 store 原值，不编造字段。
 * 三行如实展示：
 *   ① 后端服务：ok 为真即正常；
 *   ② 数据存储模式：store 原值；值是 mysql 时写“存储：MySQL（mode=mysql）”，
 *      口径来源就是 /api/health 返回的 store 字段；
 *   ③ 获客队列：running 运行中 / 未运行，degraded 是否降级。
 * 该接口没有单独的 MySQL 连通性 ping 字段，所以不写“MySQL 正常”这一行。
 * 点“查看全部”跳维护中心页（#/maintenance-center，仅 super_admin）；
 * 接口报错时显示 ErrorState，不显示假的正常。
 */
import type { ReactNode } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Spinner } from "./ui";
import { navigate } from "../router";

interface Health {
  ok: boolean;
  store: string;
  prospectQueue?: { mode: string; running: boolean; degraded: boolean };
}

export function SystemStatus({ dragHandle, editExtra }: { dragHandle?: ReactNode; /** F2：编辑模式标题栏控件（尺寸预设 + 删除），Dashboard 传；不传时标题栏与原来一模一样 */ editExtra?: ReactNode }) {
  const q = useQuery("maint-health", () => apiClient<Health>("/api/health"));

  const queue = q.data?.prospectQueue;
  // 存储模式只写接口原值：mysql 时注明 mode=mysql，别的原值照实写，不猜。
  const storeText = q.data ? (q.data.store === "mysql" ? "MySQL（mode=mysql）" : q.data.store || "—") : "—";

  return (
    <Card
      dragHandle={dragHandle}
      title="系统状态"
      sub={q.data ? (q.data.ok ? "后端服务正常" : "后端服务异常") : "后端服务、存储模式与获客队列"}
      extra={
        <>
          {editExtra}
          <Button variant="ghost" onClick={() => navigate("/maintenance-center")}>
            查看全部
          </Button>
        </>
      }
    >
      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : !q.data ? (
        <EmptyState title="暂无系统状态" hint="接口没有返回数据，稍后刷新再看。" />
      ) : (
        <div>
          <div className="feed-item" style={{ alignItems: "center" }}>
            <span style={{ flex: 1, minWidth: 0 }}>后端服务</span>
            <Badge tone={q.data.ok ? "green" : "amber"} dot>{q.data.ok ? "正常" : "异常"}</Badge>
          </div>
          <div className="feed-item" style={{ alignItems: "center" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              数据存储模式
              <span style={{ color: "var(--muted)", fontSize: 12 }}> · 口径：/api/health 的 store 字段</span>
            </span>
            <span className="num" style={{ fontWeight: 600 }}>{storeText}</span>
          </div>
          <div className="feed-item" style={{ alignItems: "center" }}>
            <span style={{ flex: 1, minWidth: 0 }}>
              获客队列
              {queue && (
                <span style={{ color: "var(--muted)", fontSize: 12 }}> · 模式 {queue.mode}</span>
              )}
            </span>
            {queue ? (
              <>
                <span className="num" style={{ fontWeight: 600 }}>{queue.running ? "运行中" : "未运行"}</span>
                <Badge tone={queue.degraded ? "amber" : "green"} dot>{queue.degraded ? "已降级" : "未降级"}</Badge>
              </>
            ) : (
              <span style={{ color: "var(--muted)", fontSize: 12 }}>无队列数据</span>
            )}
          </div>
          <p style={{ margin: "10px 0 0", fontSize: 12, color: "var(--muted)" }}>
            没有单独的 MySQL 连通性字段，不展示“MySQL 正常”；要看备份与队列详情去维护中心。
          </p>
        </div>
      )}
    </Card>
  );
}
