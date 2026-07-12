from fastapi.testclient import TestClient

from app.main import app
from app.store import reset_store


def setup_function():
    reset_store()


def test_delete_item_lifecycle():
    client = TestClient(app)
    created = client.post("/items", json={"name": "Temp", "price": 1.0})
    assert created.status_code == 201
    item_id = created.json()["id"]

    deleted = client.delete(f"/items/{item_id}")
    assert deleted.status_code == 204

    gone = client.get(f"/items/{item_id}")
    assert gone.status_code == 404


def test_delete_unknown_item_404():
    client = TestClient(app)
    resp = client.delete("/items/424242")
    assert resp.status_code == 404
