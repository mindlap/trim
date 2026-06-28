"""Business logic for items, sitting between routes and the store."""
from __future__ import annotations

from typing import List, Optional

from ..errors import NotFoundError
from ..store import store


def find_item(item_id: int) -> Optional[dict]:
    """Return the item dict for ``item_id`` or ``None`` if it does not exist."""
    return store.items.get(item_id)


def list_items() -> List[dict]:
    return list(store.items.values())


def create_item(data: dict) -> dict:
    item_id = store.next_item_id()
    record = {"id": item_id, **data}
    store.items[item_id] = record
    return record


def require_item(item_id: int) -> dict:
    """Return the item or raise :class:`NotFoundError`."""
    item = find_item(item_id)
    if item is None:
        raise NotFoundError(f"item {item_id} not found")
    return item
