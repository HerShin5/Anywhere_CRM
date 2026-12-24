/**
 * 待办手动排序（@dnd-kit/core 6.3.1 + sortable 10.0.0 + utilities 3.2.2 锁版本）。
 * 只被 Todo 页手动排序模式以 React.lazy 引入，不进主包/待办页包。
 * 拖拽把手单独一列（整行可点编辑/勾选不受影响），键盘也可排序（空格抓起、方向键移动）。
 * 松手回调新顺序 id 数组，落库走后端 POST /api/todos/reorder（sortOrder）。
 */
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import type { DragEndEvent } from "@dnd-kit/core";
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { ReactNode } from "react";

export interface SortableRowProps {
  /** 拖拽把手要挂的属性（listeners+attributes），渲染在把手按钮上。 */
  handleProps: Record<string, unknown>;
  dragging: boolean;
}

function SortableRow<T extends { id: string }>({ item, renderItem }: { item: T; renderItem: (item: T, p: SortableRowProps) => ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.id });
  return (
    <div
      ref={setNodeRef}
      className={`todo-sort-row${isDragging ? " is-dragging" : ""}`}
      style={{ transform: CSS.Transform.toString(transform), transition }}
    >
      {renderItem(item, { handleProps: { ...attributes, ...listeners }, dragging: isDragging })}
    </div>
  );
}

export function TodoSortableList<T extends { id: string }>({
  items,
  onReorder,
  renderItem,
}: {
  items: T[];
  onReorder: (ids: string[]) => void;
  renderItem: (item: T, p: SortableRowProps) => ReactNode;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = items.map((i) => i.id);
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from < 0 || to < 0) return;
    onReorder(arrayMove(ids, from, to));
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={items.map((i) => i.id)} strategy={verticalListSortingStrategy}>
        <div className="todo-sort-list">
          {items.map((item) => (
            <SortableRow key={item.id} item={item} renderItem={renderItem} />
          ))}
        </div>
      </SortableContext>
    </DndContext>
  );
}
