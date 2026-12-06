import { getAppSetting, setAppSetting } from "./app-settings.js";
export const AI_ENGINE_CLI_MODELS = [
    { id: "fast-model", label: "fast-model · 最快", note: "CLI 最轻的一档，响应最快、思考最少" },
    { id: "balanced-model", label: "balanced-model · 均衡", note: "速度与质量折中，日常任务够用" },
    { id: "deep-model", label: "deep-model · 深度", note: "思考最充分，适合背调、写开发信这类需要判断力的任务" },
    { id: "deepseek-v4-pro", label: "deepseek-v4-pro", note: "强推理，长文分析与结论归纳稳" },
    { id: "deepseek-v4.1-flash", label: "deepseek-v4.1-flash · 系统默认", note: "快而稳的通用档；系统的出厂默认模型，未配置时即用它" },
    { id: "hy4-preview", label: "hy4-preview（混元）", note: "混元最新预览版，中文理解好" },
    { id: "hy4-preview-f", label: "hy4-preview-f（混元快版）", note: "混元预览的快版本" },
    { id: "hy3", label: "hy3（混元 3）", note: "上一代混元，稳定" },
    { id: "hy3-x", label: "hy3-x（混元 3 加强）", note: "hy3 的加强档" },
    { id: "space-bunny", label: "space-bunny", note: "长上下文场景" },
    { id: "glm-5.3", label: "glm-5.3（智谱）", note: "智谱新一代，指令跟随好" },
    { id: "glm-5.3-flash", label: "glm-5.3-flash", note: "glm-5.3 的快版本" },
    { id: "glm-5.2", label: "glm-5.2", note: "智谱上一代" },
    { id: "glm-5.1", label: "glm-5.1", note: "智谱较早版本" },
    { id: "glm-5v-turbo", label: "glm-5v-turbo（视觉）", note: "带视觉能力，适合图片/扫描件识别" },
    { id: "minimax-m3", label: "minimax-m3", note: "长文本与结构化输出" },
    { id: "kimi-k3-1", label: "kimi-k3-1", note: "超长上下文，适合大文件" },
    { id: "kimi-k2.8-preview", label: "kimi-k2.8-preview", note: "Kimi 预览版" },
    { id: "kimi-k2.7", label: "kimi-k2.7", note: "Kimi 稳定版" },
    { id: "kimi-k2.6", label: "kimi-k2.6", note: "Kimi 较早版本" }
];
export const AI_ENGINE_CLI_MODEL_IDS = new Set(AI_ENGINE_CLI_MODELS.map((item) => item.id));
/**
 * 出厂默认模型（2026-10-10 用户指定）。
 * 未配置过 AI 执行设置的团队会直接用它，而不是落到 CLI 那档「随登录账号变化」的默认。
 * 必须落在 AI_ENGINE_CLI_MODEL_IDS 内，否则 sanitize 会把它当非法值回落成空串。
 */
export const AI_ENGINE_CLI_MODEL_DEFAULT = "deepseek-v4.1-flash";
// ---------------------------------------------------------------------------
// Codex CLI 的模型（2026-11-05 用户指定默认 gpt-5.6-sol）
//
// WorkBuddy 与 Codex 的模型命名完全不同，必须分开存：选了 Codex 时用 codexModel，
// 选了 WorkBuddy 时用 cliModel。Codex 模型名随版本变化，所以除了下面的候选，
// 也接受符合安全字符规则的自定义名（Runner 侧按同样的规则再挡一道）。
// ---------------------------------------------------------------------------
export const AI_ENGINE_CODEX_MODELS = [
    { id: "gpt-5.6-sol", label: "gpt-5.6-sol · 系统默认", note: "团队指定的 Codex 默认模型；未配置时即用它" }
];
export const AI_ENGINE_CODEX_MODEL_DEFAULT = "gpt-5.6-sol";
export const AI_ENGINE_CODEX_MODEL_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/u;
/** Codex 支持的思考档位；CRM 里更高的 xhigh / max 在 Runner 侧按 high 执行 */
export const AI_ENGINE_CODEX_EFFORTS = ["minimal", "low", "medium", "high"];
/** 思考档位（与 Runner 的 EFFORT_LEVELS 一致）；留空 = 跟随 CLI 默认 */
export const AI_ENGINE_CLI_EFFORTS = ["minimal", "low", "medium", "high", "xhigh", "max"];
export const aiEngineCliEffortLabels = {
    minimal: "minimal · 几乎不思考（最快）",
    low: "low · 轻量",
    medium: "medium · 标准",
    high: "high · 深入",
    xhigh: "xhigh · 很深入",
    max: "max · 最深（最慢）"
};
export const RESEARCH_ENGINE_SOURCES = ["crm", "ai", "cli"];
export const EMAIL_ENGINE_SOURCES = ["template", "ai", "cli"];
export const AI_ENGINE_ADAPTERS = ["workbuddy", "codex"];
/** CLI 任务的默认与边界（秒）：默认 15 分钟，最长 24 小时，与 Runner 任务上限一致 */
export const AI_ENGINE_CLI_TIMEOUT_DEFAULT = 900;
export const AI_ENGINE_CLI_TIMEOUT_MAX = 86_400;
export const AI_ENGINE_CLI_TIMEOUT_MIN = 60;
export const aiEngineSourceLabels = {
    crm: "CRM 本地证据",
    ai: "AI API",
    cli: "本机 CLI",
    template: "规则模板"
};
export function aiEngineSourceLabel(source) {
    return aiEngineSourceLabels[source] || source;
}
export function aiEngineAdapterLabel(adapter) {
    return adapter === "codex" ? "Codex CLI" : "WorkBuddy CLI";
}
export function clampAiEngineTimeout(value) {
    if (!Number.isFinite(value))
        return AI_ENGINE_CLI_TIMEOUT_DEFAULT;
    return Math.max(AI_ENGINE_CLI_TIMEOUT_MIN, Math.min(AI_ENGINE_CLI_TIMEOUT_MAX, Math.floor(value)));
}
export function defaultTeamAiEngineSettings(teamId) {
    return {
        teamId,
        // 默认保持既有行为：背调走 AI（配好就用），开发信走规则模板 + AI（有 AI 就用 AI）
        researchSource: "ai",
        emailSource: "ai",
        cliAdapter: "workbuddy",
        // 出厂默认模型：显式指定，避免落到 CLI 那档随登录账号变化的默认（见文件头说明）
        cliModel: AI_ENGINE_CLI_MODEL_DEFAULT,
        cliEffort: "",
        codexModel: AI_ENGINE_CODEX_MODEL_DEFAULT,
        codexEffort: "",
        cliWorkspace: "",
        cliTimeoutSeconds: AI_ENGINE_CLI_TIMEOUT_DEFAULT,
        runnerId: "",
        updatedBy: "",
        updatedAt: ""
    };
}
export function aiEngineSettingsKey(teamId) {
    return `ai_engine_settings:${teamId || "default"}`;
}
export function sanitizeTeamAiEngineSettings(teamId, input, base) {
    const fallback = base && base.teamId === teamId ? base : defaultTeamAiEngineSettings(teamId);
    const raw = (input || {});
    const researchSource = RESEARCH_ENGINE_SOURCES.includes(raw.researchSource)
        ? raw.researchSource
        : fallback.researchSource;
    const emailSource = EMAIL_ENGINE_SOURCES.includes(raw.emailSource)
        ? raw.emailSource
        : fallback.emailSource;
    const cliAdapter = AI_ENGINE_ADAPTERS.includes(raw.cliAdapter)
        ? raw.cliAdapter
        : fallback.cliAdapter;
    // 模型 / 档位：空串是合法值（= 跟随 CLI 默认）；非空必须在白名单内，否则回落到上一次的值。
    // 挡在这里的原因：Runner 对非法取值是「静默忽略」，存下去会变成一个永远不生效的假设置。
    const cliModelRaw = typeof raw.cliModel === "string" ? raw.cliModel.trim() : fallback.cliModel;
    const cliModel = !cliModelRaw || AI_ENGINE_CLI_MODEL_IDS.has(cliModelRaw) ? cliModelRaw : fallback.cliModel;
    const cliEffortRaw = typeof raw.cliEffort === "string" ? raw.cliEffort.trim().toLowerCase() : fallback.cliEffort;
    const cliEffort = !cliEffortRaw || AI_ENGINE_CLI_EFFORTS.includes(cliEffortRaw)
        ? cliEffortRaw
        : fallback.cliEffort;
    // Codex 模型：空串 = 跟随 Codex 本机配置；非空必须符合安全字符规则（会作为 -m 参数传给 CLI）。
    // 老数据没有这个字段时落到出厂默认 gpt-5.6-sol。
    const codexModelRaw = typeof raw.codexModel === "string" ? raw.codexModel.trim() : (fallback.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT);
    const codexModel = !codexModelRaw || AI_ENGINE_CODEX_MODEL_PATTERN.test(codexModelRaw)
        ? codexModelRaw
        : (fallback.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT);
    const codexEffortRaw = typeof raw.codexEffort === "string" ? raw.codexEffort.trim().toLowerCase() : (fallback.codexEffort ?? "");
    const codexEffort = !codexEffortRaw || AI_ENGINE_CODEX_EFFORTS.includes(codexEffortRaw)
        ? codexEffortRaw
        : (fallback.codexEffort ?? "");
    const cliWorkspace = typeof raw.cliWorkspace === "string"
        ? raw.cliWorkspace.trim().slice(0, 1000)
        : fallback.cliWorkspace;
    const runnerId = typeof raw.runnerId === "string" ? raw.runnerId.trim().slice(0, 80) : fallback.runnerId;
    const cliTimeoutSeconds = typeof raw.cliTimeoutSeconds === "number"
        ? clampAiEngineTimeout(raw.cliTimeoutSeconds)
        : fallback.cliTimeoutSeconds;
    return {
        teamId,
        researchSource,
        emailSource,
        cliAdapter,
        cliModel,
        cliEffort,
        codexModel,
        codexEffort,
        cliWorkspace,
        cliTimeoutSeconds,
        runnerId,
        updatedBy: typeof raw.updatedBy === "string" ? raw.updatedBy.slice(0, 64) : fallback.updatedBy,
        updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : fallback.updatedAt
    };
}
/**
 * 本次实际选用的 CLI 对应的模型 / 思考档位。
 * WorkBuddy 与 Codex 的模型命名互不相通，所以必须按「实际派给哪个 CLI」取值，
 * 不能把 WorkBuddy 的 deepseek-v4.1-flash 之类传给 Codex。
 */
export function engineCliProfile(settings, adapter) {
    return adapter === "codex"
        ? { model: settings.codexModel ?? AI_ENGINE_CODEX_MODEL_DEFAULT, effort: settings.codexEffort ?? "" }
        : { model: settings.cliModel, effort: settings.cliEffort };
}
/** 另一个 CLI（首选的 CLI 在执行机上不可用时自动改用它） */
export function otherAiEngineAdapter(adapter) {
    return adapter === "codex" ? "workbuddy" : "codex";
}
export async function readTeamAiEngineSettings(teamId) {
    const defaults = defaultTeamAiEngineSettings(teamId);
    const stored = await getAppSetting(aiEngineSettingsKey(teamId));
    if (!stored)
        return defaults;
    try {
        const parsed = JSON.parse(stored);
        return sanitizeTeamAiEngineSettings(teamId, parsed, defaults);
    }
    catch {
        // 存量数据损坏：按默认值处理，不阻断功能
        return defaults;
    }
}
export async function writeTeamAiEngineSettings(settings) {
    const sanitized = sanitizeTeamAiEngineSettings(settings.teamId, settings, defaultTeamAiEngineSettings(settings.teamId));
    await setAppSetting(aiEngineSettingsKey(sanitized.teamId), JSON.stringify(sanitized));
    return sanitized;
}
/**
 * 本次操作实际使用的来源：
 * 请求显式指定则用请求的；否则用团队默认。返回值始终落在允许集合内。
 */
export function resolveEngineSource(requested, fallback, allowed) {
    return typeof requested === "string" && allowed.includes(requested) ? requested : fallback;
}
