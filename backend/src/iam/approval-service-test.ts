import assert from "node:assert/strict";
import { createMemoryApprovalService } from "./approval-service.js";
import type { SessionUser } from "../types.js";

const actor = (id: string, teamId: string): SessionUser => ({
  id, teamId, name: id, email: `${id}@example.test`, avatar: id[0] || "A",
  role: "manager", authVersion: 1,
  iamDataScope: { permissionCode: "approval.read", tenantWide: true, ownerIds: [] }
});

const service = createMemoryApprovalService();
const manager = actor("manager_a", "tenant_a");
const outsider = actor("manager_b", "tenant_b");

const created = await service.createWorkflow(manager, {
  code: "quote_approval",
  name: "报价审批",
  businessType: "quote",
  nodes: [{ name: "经理审批", approverStrategy: "requester_manager", approverConfig: {}, approvalMode: "single" }]
});
const workflow = created.workflow as Record<string, unknown>;
assert.equal(workflow.status, "draft");
assert.equal((await service.listWorkflows(outsider)).workflows instanceof Array, true);
assert.equal(((await service.listWorkflows(outsider)).workflows as unknown[]).length, 0);

const published = await service.publishWorkflow(manager, String(workflow.id));
assert.equal((published.workflow as Record<string, unknown>).status, "active");
const submitted = await service.createInstance(manager, {
  workflowId: workflow.id,
  title: "测试报价审批",
  summary: "验证版本化审批闭环",
  businessId: "deal_test",
  idempotencyKey: "approval-test-submit-001"
});
const instance = submitted.instance as Record<string, unknown>;
const task = (submitted.tasks as Array<Record<string, unknown>>)[0];
assert.equal(instance.status, "running");
assert.equal(task.status, "pending");

const decided = await service.decideTask(manager, String(task.id), "approve", {
  version: 1,
  comment: "同意",
  idempotencyKey: "approval-test-approve-001"
});
assert.equal((decided.instance as Record<string, unknown>).status, "approved");
assert.equal(((await service.listInstances(outsider)).instances as unknown[]).length, 0);

const startId = "start_quote";
const conditionId = "condition_amount";
const managerNodeId = "approval_manager";
const financeNodeId = "approval_finance";
const endId = "end_quote";
const conditional = await service.createWorkflow(manager, {
  code: "quote_amount_routing",
  name: "报价金额分级审批",
  businessType: "quote",
  priority: 10,
  isDefault: false,
  triggerConfig: { enabled: true, conditions: [{ field: "amount", operator: "greater_than", value: 50000 }] },
  nodes: [
    { id: startId, type: "start", name: "发起申请", position: { x: 0, y: 100 } },
    { id: conditionId, type: "condition", name: "判断报价金额", position: { x: 200, y: 100 } },
    { id: managerNodeId, type: "approval", name: "经理审批", position: { x: 430, y: 20 }, approverStrategy: "requester_manager", approverConfig: {}, approvalMode: "single" },
    { id: financeNodeId, type: "approval", name: "财务审批", position: { x: 430, y: 190 }, approverStrategy: "permission_holder", approverConfig: { permissionCode: "approval.task.act" }, approvalMode: "single" },
    { id: endId, type: "end", name: "流程结束", position: { x: 700, y: 100 } }
  ],
  edges: [
    { source: startId, target: conditionId, priority: 10 },
    { source: conditionId, target: financeNodeId, label: "大额报价", priority: 10, condition: { field: "amount", operator: "greater_than", value: 50000 } },
    { source: conditionId, target: managerNodeId, label: "普通报价", priority: 20 },
    { source: managerNodeId, target: endId, priority: 10 },
    { source: financeNodeId, target: endId, priority: 10 }
  ]
});
const conditionalId = String((conditional.workflow as Record<string, unknown>).id);
const graphValidation = await service.validateWorkflow(manager, conditionalId) as { valid: boolean; issues: string[] };
assert.equal(graphValidation.valid, true, graphValidation.issues.join("; "));
await service.publishWorkflow(manager, conditionalId);

const resolved = await service.resolveWorkflow(manager, { businessType: "quote", context: { amount: 88000 } }) as { matched: boolean; workflow: Record<string, unknown> };
assert.equal(resolved.matched, true);
assert.equal(resolved.workflow.id, conditionalId);

const highValue = await service.createInstance(manager, {
  workflowId: "", businessType: "quote", businessId: "quote_high", title: "大额报价", formData: { amount: 88000 }, idempotencyKey: "approval-test-high-value"
});
const highTask = (highValue.tasks as Array<Record<string, unknown>>)[0];
assert.equal(highTask.nodeId, financeNodeId);

await service.updateWorkflow(manager, conditionalId, {
  ...(conditional.workflow as Record<string, unknown>),
  name: "报价金额分级审批（新版）",
  nodes: (conditional.workflow as Record<string, unknown>).nodes,
  edges: (conditional.workflow as Record<string, unknown>).edges
});
const oldInstanceCompleted = await service.decideTask(manager, String(highTask.id), "approve", { comment: "同意", idempotencyKey: "approval-test-high-approve" });
assert.equal((oldInstanceCompleted.instance as Record<string, unknown>).status, "approved");

const lowValue = await service.createInstance(manager, {
  workflowId: conditionalId, businessId: "quote_low", title: "普通报价", formData: { amount: 12000 }, idempotencyKey: "approval-test-low-value"
});
const lowTask = (lowValue.tasks as Array<Record<string, unknown>>)[0];
assert.equal(lowTask.nodeId, managerNodeId);
assert.equal(((await service.listWorkflows(outsider)).workflows as unknown[]).length, 0);

// 空审批拦截：只有开始→抄送→结束、没有审批节点的流程，校验必须不通过、发布必须被拦，
// 不能发布成 active 后发起时才报没有可执行节点。开始→结束、空节点同理。
const ccOnly = await service.createWorkflow(manager, {
  code: "cc_only_no_approval",
  name: "只有抄送无审批",
  businessType: "quote",
  nodes: [
    { id: "cc_start", type: "start", name: "开始" },
    { id: "cc_node", type: "cc", name: "抄送通知" },
    { id: "cc_end", type: "end", name: "结束" }
  ],
  edges: [
    { source: "cc_start", target: "cc_node" },
    { source: "cc_node", target: "cc_end" }
  ]
});
const ccOnlyId = String((ccOnly.workflow as Record<string, unknown>).id);
const ccValidation = await service.validateWorkflow(manager, ccOnlyId) as { valid: boolean; issues: string[] };
assert.equal(ccValidation.valid, false, "无审批节点的流程校验不得通过");
assert.ok(ccValidation.issues.some((issue) => issue.includes("至少需要一个审批节点")), ccValidation.issues.join("; "));
await assert.rejects(
  service.publishWorkflow(manager, ccOnlyId),
  /流程校验未通过：流程至少需要一个审批节点/u,
  "无审批节点的流程发布必须被拦截"
);
assert.equal(
  ((await service.getWorkflow(manager, ccOnlyId)).workflow as Record<string, unknown>).status,
  "draft",
  "发布被拦截后流程仍是草稿，不能变成已发布"
);

const startEndOnly = await service.createWorkflow(manager, {
  code: "start_end_no_approval",
  name: "只有开始结束",
  businessType: "quote",
  nodes: [
    { id: "se_start", type: "start", name: "开始" },
    { id: "se_end", type: "end", name: "结束" }
  ],
  edges: [{ source: "se_start", target: "se_end" }]
});
const startEndId = String((startEndOnly.workflow as Record<string, unknown>).id);
assert.equal((await service.validateWorkflow(manager, startEndId) as { valid: boolean }).valid, false, "开始→结束校验不得通过");
await assert.rejects(service.publishWorkflow(manager, startEndId), /流程校验未通过/u, "开始→结束发布必须被拦截");

await assert.rejects(
  service.createWorkflow(manager, { code: "empty_nodes", name: "空流程", businessType: "quote", nodes: [], edges: [] }),
  /至少需要一个处理节点/u,
  "空节点流程创建必须被拦截"
);

console.log(JSON.stringify({ ok: true, workflowPublished: true, instanceApproved: true, conditionalRouting: true, automaticMatching: true, immutableRunningVersion: true, tenantIsolation: true, emptyApprovalBlocked: true }, null, 2));
