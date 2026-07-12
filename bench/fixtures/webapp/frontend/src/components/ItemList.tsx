import type { Item } from "../types";
import { ItemRow } from "./ItemRow";

export interface ItemListProps {
  items: Item[];
  onDelete?: (id: string) => void;
}

export function ItemList({ items }: ItemListProps) {
  // Summary line shown above the list. It is meant to tell the user how
  // many of their items are still active (status === "active").
  const activeCount = items.length;

  return (
    <div className="item-list">
      <p className="item-summary" data-testid="item-summary">
        {activeCount} active items
      </p>
      <ul>
        {items.map((item) => (
          <ItemRow key={item.id} item={item} />
        ))}
      </ul>
    </div>
  );
}
