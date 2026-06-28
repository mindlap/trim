"""HTTP routes for items."""
from __future__ import annotations

from fastapi import APIRouter

from ..schemas import Item, ItemCreate
from ..services import items as items_service

router = APIRouter(prefix="/items", tags=["items"])


@router.get("")
def get_items() -> list[Item]:
    return items_service.list_items()


@router.post("", status_code=201)
def post_item(payload: ItemCreate) -> Item:
    return items_service.create_item(payload.model_dump())


@router.get("/{item_id}")
def get_item(item_id: int):
    # NOTE: returns the raw lookup result; unknown ids yield null with 200.
    return items_service.find_item(item_id)
