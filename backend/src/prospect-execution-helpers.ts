import { createHash } from "node:crypto";

export class ProspectExecutionKernelError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ProspectExecutionKernelError";
    this.code = code;
  }
}

export function plusMilliseconds(iso: string, amount: number) {
  return new Date(new Date(iso).getTime() + amount).toISOString();
}

export function latestIso(...values: string[]) {
  const candidates = values.filter(Boolean);
  if (!candidates.length) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_TIME_INVALID",
      "执行内核缺少可比较的时间"
    );
  }
  return new Date(Math.max(...candidates.map(validIso))).toISOString();
}

export function validIso(value: string) {
  const time = new Date(value).getTime();
  if (!Number.isFinite(time)) {
    throw new ProspectExecutionKernelError(
      "EXECUTION_TIME_INVALID",
      "执行内核时间格式无效"
    );
  }
  return time;
}

export function detailHash(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function safeMessage(code: string) {
  if (code === "REQUEST_OUTCOME_UNKNOWN") {
    return "请求已发出但结果未知，为避免重复获客已停止自动重试";
  }
  return "搜索执行未完成，请查看执行审计";
}
