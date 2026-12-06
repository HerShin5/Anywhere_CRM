import { getKbTrainingRepository, normalizeKbVisibility } from "./kb-training-repository.js";
/**
 * 带 HTTP 状态码的知识库错误。全局错误处理只认 `error.status`（4xx 原样回前端），
 * 不带状态码的错误会变成 500「服务器处理请求失败」—— 用户根本不知道是权限问题。
 */
export class KbKnowledgeBaseError extends Error {
    status;
    constructor(message, status) {
        super(message);
        this.status = status;
        this.name = "KbKnowledgeBaseError";
    }
}
function shortDate(now) {
    const pad = (value) => String(value).padStart(2, "0");
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`;
}
/**
 * 默认库名：优先用第一份语料的标题（用户一眼能认出这是哪份资料训出来的），
 * 没有标题才退回时间戳。**不编造"知识库 1"这类名字** —— 那样列表里十条全一样，
 * 后面"选择默认知识库"就没法选了。
 */
export function defaultKnowledgeBaseName(spec, now = new Date()) {
    const titles = (spec.text?.items ?? [])
        .map((item) => String(item.title ?? "").trim())
        .filter(Boolean);
    if (titles.length === 1)
        return titles[0].slice(0, 200);
    if (titles.length > 1)
        return `${titles[0].slice(0, 180)} 等 ${titles.length} 份资料`;
    return `训练 ${shortDate(now)}`;
}
/**
 * 取本批要用的知识库：
 *  - 显式给了 `kbId` → 必须是**自己的**库（往别人库发会污染别人的出稿口径）；
 *  - 没给 → 新建，默认**私用**（含商务口径的资料不该默认公开）。
 */
export async function resolveKnowledgeBaseForRun(options) {
    const repository = getKbTrainingRepository();
    if (!repository)
        throw new Error("知识库训练模块未初始化（数据库未挂载）");
    const requested = String(options.kbId ?? "").trim();
    if (requested) {
        const existing = await repository.getKnowledgeBase(requested, options.actor.teamId);
        if (!existing)
            throw new KbKnowledgeBaseError("指定的知识库不存在或不属于当前团队", 404);
        if (existing.ownerId !== options.actor.id) {
            throw new KbKnowledgeBaseError("只能把语料发进自己创建的知识库", 403);
        }
        return existing;
    }
    return repository.createKnowledgeBase({
        teamId: options.actor.teamId,
        ownerId: options.actor.id,
        name: String(options.name ?? "").trim().slice(0, 200) || defaultKnowledgeBaseName(options.spec),
        visibility: "owner",
        runId: ""
    });
}
/** 批次建好后把 run_id 回填到库上：这样"这个库是哪批训出来的"在库里也查得到。 */
export async function linkKnowledgeBaseToRun(kbId, runId, teamId, ownerId) {
    const repository = getKbTrainingRepository();
    if (!repository || !kbId)
        return;
    await repository.attachKnowledgeBaseRun(kbId, runId, teamId, ownerId);
}
/** 可见性只允许这两个值；界面传别的（比如旧版本的 `public`）一律按私用处理，绝不意外公开。 */
export function parseKbVisibility(raw) {
    return normalizeKbVisibility(raw);
}
export async function listKnowledgeBases(actor) {
    const repository = getKbTrainingRepository();
    if (!repository)
        throw new Error("知识库训练模块未初始化（数据库未挂载）");
    const [items, enabledIds] = await Promise.all([
        repository.listKnowledgeBases(actor.teamId, actor.id),
        repository.listEnabledKnowledgeBaseIds(actor.id)
    ]);
    return { items, enabledIds };
}
export async function renameOrShareKnowledgeBase(actor, id, patch) {
    const repository = getKbTrainingRepository();
    if (!repository)
        throw new Error("知识库训练模块未初始化（数据库未挂载）");
    const existing = await repository.getKnowledgeBase(id, actor.teamId);
    if (!existing)
        throw new KbKnowledgeBaseError("知识库不存在或不属于当前团队", 404);
    if (existing.ownerId !== actor.id) {
        throw new KbKnowledgeBaseError("只有创建者可以修改知识库的公开状态或名称", 403);
    }
    const ok = await repository.updateKnowledgeBase(id, actor.teamId, actor.id, patch);
    if (!ok)
        throw new KbKnowledgeBaseError("知识库更新失败（没有可变更的字段）", 400);
    const fresh = await repository.getKnowledgeBase(id, actor.teamId);
    if (!fresh)
        throw new KbKnowledgeBaseError("知识库更新后读回失败", 500);
    return fresh;
}
/**
 * 删除知识库。
 *
 * 顺序是刻意的：**先让插件下线条目，再删 CRM 的库**。
 * 插件是运行端，按 `kb_id` 读语料；反过来做（先删库）一旦插件调用失败，
 * 库里那些语料就会永远留在插件里继续参与出稿 —— 界面上库没了，客户仍在收到
 * 这个库教出来的话术，排查时几乎无从下手。
 *
 * 插件侧 `drop` 是幂等的（已归档再归档不报错），所以"部分成功 → 重试"能收敛。
 */
export async function deleteKnowledgeBase(options) {
    const repository = getKbTrainingRepository();
    if (!repository)
        throw new Error("知识库训练模块未初始化（数据库未挂载）");
    const existing = await repository.getKnowledgeBase(options.id, options.actor.teamId);
    if (!existing)
        throw new KbKnowledgeBaseError("知识库不存在或不属于当前团队", 404);
    // 与改名/切公开同一条判据：删除比它们更重，更不能让非创建者做。
    if (existing.ownerId !== options.actor.id) {
        throw new KbKnowledgeBaseError("只有创建者可以删除知识库", 403);
    }
    const entryIds = await repository.listPublishedEntryIdsByKnowledgeBase(options.actor.teamId, existing.id);
    if (entryIds.length) {
        try {
            await options.archiveEntries(entryIds);
        }
        catch (error) {
            throw new KbKnowledgeBaseError(`插件里的 ${entryIds.length} 条语料没能下线，已中止删除：${error instanceof Error ? error.message : "插件不可达"}。可以直接重试（下线操作可重复执行）。`, 502);
        }
    }
    await repository.markCandidatesRevokedByKnowledgeBase(options.actor.teamId, existing.id, options.actor.id);
    const result = await repository.deleteKnowledgeBase(existing.id, options.actor.teamId, options.actor.id);
    if (!result.deleted)
        throw new KbKnowledgeBaseError("知识库删除失败：它已不存在，或你不是创建者", 409);
    return {
        id: existing.id,
        name: existing.name,
        archivedEntries: entryIds.length,
        detachedRuns: result.runsDetached
    };
}
/**
 * 保存「默认知识库」多选清单。
 *
 * `pushToPlugin` 由路由注入（传输层不进服务层，与 `publishKbCandidates` 同姿态）：
 * 插件必须拿到这份清单 —— 自动回复在插件里跑，没有 CRM 请求上下文，
 * 临场问不了 CRM，只能靠 CRM 主动推。
 */
export async function saveEnabledKnowledgeBases(options) {
    const repository = getKbTrainingRepository();
    if (!repository)
        throw new Error("知识库训练模块未初始化（数据库未挂载）");
    const visible = await repository.listKnowledgeBases(options.actor.teamId, options.actor.id);
    const visibleById = new Map(visible.map((item) => [item.id, item]));
    const rejected = [];
    const accepted = [];
    for (const raw of [...new Set(options.kbIds.map((id) => String(id ?? "").trim()).filter(Boolean))]) {
        const kb = visibleById.get(raw);
        if (!kb) {
            rejected.push({ id: raw, reason: "知识库不存在、不在当前团队，或没有公开给你" });
            continue;
        }
        accepted.push(raw);
    }
    const enabled = await repository.setEnabledKnowledgeBases(options.actor.id, options.actor.teamId, accepted);
    // 只要有被拒的就**不推插件**：半套清单推过去比不推更危险（用户看到"已保存"、实际清单是错的）。
    if (rejected.length) {
        return { enabled, rejected, pluginPushed: false, pluginError: "有知识库被拒绝，未同步到 WhatsApp 插件" };
    }
    let pluginPushed = false;
    let pluginError = "";
    try {
        const result = await options.pushToPlugin(enabled);
        pluginPushed = result.ok;
        pluginError = result.ok ? "" : String(result.error || "插件返回失败");
    }
    catch (error) {
        pluginError = error instanceof Error ? error.message : "插件不可达";
    }
    return { enabled, rejected, pluginPushed, pluginError };
}
