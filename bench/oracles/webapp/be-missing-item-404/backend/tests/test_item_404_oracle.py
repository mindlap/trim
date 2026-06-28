from fastapi.testclient import TestClient

from app.main import app
from app.store import reset_store


def setup_function():
    reset_store()


def test_unknown_item_returns_404():
    client = TestClient(app)
    resp = client.get("/items/999999")
    assert resp.status_code == 404
    body = resp.json()
    assert "detail" in body
    assert isinstance(body["detail"], str)


def test_known_item_still_ok():
    client = TestClient(app)
    resp = client.get("/items/1")
    assert resp.status_code == 200
    assert resp.json()["id"] == 1
