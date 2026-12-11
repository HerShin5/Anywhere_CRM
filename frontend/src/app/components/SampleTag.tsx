/**
 * 示例/测试数据打标（巡检 D 批）：只打标、不删除、不隐藏。
 * 名称含 test/demo/sample/sadd/example（独立词）或 测试/示例/演示 的记录，
 * 在列表里显示「示例」小标，等大哥确认后再决定去留。
 * 电话类信息在列表里打码（保留头 3 尾 2），详情/编辑里仍看原文。
 */
const SAMPLE_LATIN = /(^|[^a-z])(test|testing|demo|sample|sadd|example)([^a-z]|$)/i;
const SAMPLE_CJK = /(测试|示例|演示)/;

export function isSampleName(...values: Array<string | undefined | null>): boolean {
  return values.some((v) => {
    const text = (v || "").trim();
    if (!text) return false;
    if (SAMPLE_CJK.test(text)) return true;
    if (/@(example|test)\./i.test(text)) return true;
    return SAMPLE_LATIN.test(text);
  });
}

export function SampleBadge({ name }: { name?: string | null }) {
  if (!isSampleName(name)) return null;
  return (
    <span className="sample-badge" title="名称带 test/示例等字样，疑似示例数据（未删除，等确认）">
      示例
    </span>
  );
}

/** 列表里打码长数字串（电话/WhatsApp）：+86 138****5678 式，短数字与邮箱不动。 */
export function maskContactInfo(value?: string | null): string {
  const text = (value || "").trim();
  if (!text) return "—";
  return text.replace(/\+?\d[\d\s\-()]{6,}\d/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 7) return m;
    const head = m.startsWith("+") ? `+${digits.slice(0, 2)} ${digits.slice(2, 5)}` : digits.slice(0, 3);
    return `${head}****${digits.slice(-2)}`;
  });
}
