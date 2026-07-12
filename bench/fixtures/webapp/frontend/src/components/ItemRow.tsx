import type { Item } from "../types";
import { UserBadge } from "./UserBadge";

export interface ItemRowProps {
  item: Item;
}

export function ItemRow({ item }: ItemRowProps) {
  return (
    <li className="item-row" data-testid="item-row">
      <span className="item-title">{item.title}</span>
      <span className="item-status">{item.status}</span>
      <UserBadge user={item.owner} />
    </li>
  );
}
