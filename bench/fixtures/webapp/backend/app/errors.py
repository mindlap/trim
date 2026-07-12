"""Custom exceptions and FastAPI exception handlers."""
from __future__ import annotations

from fastapi import Request
from fastapi.responses import JSONResponse


class NotFoundError(Exception):
    """Raised by services when a requested entity does not exist."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


async def not_found_handler(request: Request, exc: NotFoundError) -> JSONResponse:
    return JSONResponse(status_code=404, content={"detail": exc.message})


def register_error_handlers(app) -> None:
    app.add_exception_handler(NotFoundError, not_found_handler)
