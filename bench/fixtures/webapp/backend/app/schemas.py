"""Pydantic models for the items/users service."""
from __future__ import annotations

from pydantic import BaseModel, Field


class ItemCreate(BaseModel):
    name: str = Field(..., min_length=1)
    price: float = Field(..., ge=0)
    owner_id: int | None = None


class Item(BaseModel):
    id: int
    name: str
    price: float
    owner_id: int | None = None


class UserCreate(BaseModel):
    name: str = Field(..., min_length=1)
    email: str = Field(..., min_length=3)


class User(BaseModel):
    id: int
    name: str
    email: str


class ErrorResponse(BaseModel):
    detail: str
