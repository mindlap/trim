"""FastAPI application entrypoint."""
from __future__ import annotations

from fastapi import FastAPI

from .errors import register_error_handlers
from .routes import items, users


def create_app() -> FastAPI:
    app = FastAPI(title="Items & Users Service")
    register_error_handlers(app)
    app.include_router(items.router)
    app.include_router(users.router)

    @app.get("/health")
    def health() -> dict:
        return {"status": "ok"}

    return app


app = create_app()
