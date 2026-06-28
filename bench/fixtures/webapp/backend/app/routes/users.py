"""HTTP routes for users."""
from __future__ import annotations

from fastapi import APIRouter

from ..schemas import User, UserCreate
from ..services import users as users_service

router = APIRouter(prefix="/users", tags=["users"])


@router.get("")
def get_users() -> list[User]:
    return users_service.list_users()


@router.post("", status_code=201)
def post_user(payload: UserCreate) -> User:
    return users_service.create_user(payload.model_dump())


@router.get("/{user_id}")
def get_user(user_id: int) -> User:
    return users_service.require_user(user_id)
