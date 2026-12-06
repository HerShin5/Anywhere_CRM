export const defaultDocumentAssetPlacement = {
    horizontal: "template",
    vertical: "template",
    offsetX: 0,
    offsetY: 0,
    scale: 100
};
export function normalizeDocumentAssetPlacement(value) {
    const parsed = typeof value === "string" ? (() => { try {
        return JSON.parse(value);
    }
    catch {
        return {};
    } })() : value;
    const source = parsed && typeof parsed === "object" ? parsed : {};
    const horizontal = ["template", "left", "center", "right"].includes(String(source.horizontal))
        ? source.horizontal
        : defaultDocumentAssetPlacement.horizontal;
    const vertical = ["template", "top", "middle", "bottom"].includes(String(source.vertical))
        ? source.vertical
        : defaultDocumentAssetPlacement.vertical;
    const offsetX = Math.max(-200, Math.min(200, Number.isFinite(Number(source.offsetX)) ? Math.round(Number(source.offsetX)) : 0));
    const offsetY = Math.max(-200, Math.min(200, Number.isFinite(Number(source.offsetY)) ? Math.round(Number(source.offsetY)) : 0));
    const scale = Math.max(50, Math.min(150, Number.isFinite(Number(source.scale)) ? Math.round(Number(source.scale)) : 100));
    return { horizontal, vertical, offsetX, offsetY, scale };
}
export const documentLogoPlacementKeyPattern = /^[a-z0-9-]{1,24}:[A-Z]{1,12}$/;
export function normalizeDocumentLogoPlacements(value) {
    const parsed = typeof value === "string" ? (() => { try {
        return JSON.parse(value);
    }
    catch {
        return {};
    } })() : value;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
        return {};
    const result = {};
    let count = 0;
    for (const [key, placement] of Object.entries(parsed)) {
        if (count >= 16)
            break;
        if (!documentLogoPlacementKeyPattern.test(key))
            continue;
        if (!placement || typeof placement !== "object")
            continue;
        result[key] = normalizeDocumentAssetPlacement(placement);
        count += 1;
    }
    return result;
}
export const PEER_RELATIONS = ["互补", "竞争", "互相推荐"];
