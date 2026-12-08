/**
 * PermissionModule：角色权限的模块折叠（2026-12-08 桌面反馈第 5 项，从 Roles.tsx 抽出）。
 * 独立展示组件，不含角色页业务逻辑：只管一个模块的折叠、全选、计数和权限勾选；
 * 角色名、保存、搜索过滤、编辑时自动展开这些都在 Roles.tsx。
 * 收起时权限列表条件渲染（不挂在 DOM 里），彻底藏干净——之前 grid 0fr 折叠曾漏出一截复选框；
 * 展开时用关键帧从 0fr 到 1fr 平滑展开；收起直接收掉（展开动画保留）。
 */
export interface PermissionModuleItem {
  code: string;
  name: string;
}

interface PermissionModuleProps {
  moduleName: string;
  /** 当前可见的权限（搜索过滤后）；无搜索词时等于 allPerms */
  perms: PermissionModuleItem[];
  /** 该模块全部权限（算“已选 x/y”和全选框用） */
  allPerms: PermissionModuleItem[];
  selected: string[];
  open: boolean;
  onToggle: () => void;
  onToggleAll: () => void;
  onTogglePermission: (code: string) => void;
}

export function PermissionModule({
  moduleName,
  perms,
  allPerms,
  selected,
  open,
  onToggle,
  onToggleAll,
  onTogglePermission,
}: PermissionModuleProps) {
  const selectedCount = allPerms.filter((p) => selected.includes(p.code)).length;
  const allSelected = allPerms.length > 0 && selectedCount === allPerms.length;
  const someSelected = selectedCount > 0 && !allSelected;
  return (
    <div className={`perm-module${open ? " open" : ""}`}>
      <div className="perm-module-head">
        <input
          type="checkbox"
          checked={allSelected}
          // React 没有 indeterminate prop，用 ref 回调设置半选态
          ref={(el) => {
            if (el) el.indeterminate = someSelected;
          }}
          onChange={onToggleAll}
          aria-label={`全选${moduleName}权限`}
        />
        <button type="button" className="perm-module-toggle" aria-expanded={open} onClick={onToggle}>
          <span className="perm-module-name">{moduleName}</span>
          <span className="perm-module-count">
            已选 {selectedCount}/{allPerms.length}
          </span>
          <span className="perm-chevron" aria-hidden="true">
            ▾
          </span>
        </button>
      </div>
      {open && (
        <div className="perm-module-body">
          <div className="perm-module-items">
            {perms.map((p) => (
              <label key={p.code} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                <input
                  type="checkbox"
                  checked={selected.includes(p.code)}
                  onChange={() => onTogglePermission(p.code)}
                />
                {p.name || p.code}
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
