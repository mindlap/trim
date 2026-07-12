"""Business logic for users."""
from __future__ import annotations

from typing import List, Optional

from ..errors import NotFoundError
from ..store import store


def find_user(user_id: int) -> Optional[dict]:
    return store.users.get(user_id)


def list_users() -> List[dict]:
    return list(store.users.values())


def create_user(data: dict) -> dict:
    user_id = store.next_user_id()
    record = {"id": user_id, **data}
    store.users[user_id] = record
    return record


def require_user(user_id: int) -> dict:
    user = find_user(user_id)
    if user is None:
        raise NotFoundError(f"user {user_id} not found")
    return user
