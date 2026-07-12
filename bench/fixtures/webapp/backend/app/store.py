"""In-memory data stores plus seed data.

These dicts are the single source of truth for the running process. Tests
reset them via ``reset_store`` so each test starts from the same seed.
"""
from __future__ import annotations

from typing import Dict


class Store:
    def __init__(self) -> None:
        self.items: Dict[int, dict] = {}
        self.users: Dict[int, dict] = {}
        self._item_seq = 0
        self._user_seq = 0

    def next_item_id(self) -> int:
        self._item_seq += 1
        return self._item_seq

    def next_user_id(self) -> int:
        self._user_seq += 1
        return self._user_seq


store = Store()


def reset_store() -> None:
    """Clear all data and reload deterministic seed rows."""
    store.items.clear()
    store.users.clear()
    store._item_seq = 0
    store._user_seq = 0

    seed_users = [
        {"name": "Ada Lovelace", "email": "ada@example.com"},
        {"name": "Alan Turing", "email": "alan@example.com"},
    ]
    for u in seed_users:
        uid = store.next_user_id()
        store.users[uid] = {"id": uid, **u}

    seed_items = [
        {"name": "Widget", "price": 9.99, "owner_id": 1},
        {"name": "Gadget", "price": 19.5, "owner_id": 2},
    ]
    for it in seed_items:
        iid = store.next_item_id()
        store.items[iid] = {"id": iid, **it}


reset_store()
