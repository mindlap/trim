def test_list_items_seeded(client):
    resp = client.get("/items")
    assert resp.status_code == 200
    items = resp.json()
    assert len(items) == 2
    assert {i["name"] for i in items} == {"Widget", "Gadget"}


def test_get_existing_item(client):
    resp = client.get("/items/1")
    assert resp.status_code == 200
    body = resp.json()
    assert body["id"] == 1
    assert body["name"] == "Widget"


def test_create_item(client):
    resp = client.post("/items", json={"name": "Sprocket", "price": 4.25})
    assert resp.status_code == 201
    body = resp.json()
    assert body["id"] == 3
    assert body["name"] == "Sprocket"

    listing = client.get("/items").json()
    assert len(listing) == 3


def test_create_item_validation(client):
    resp = client.post("/items", json={"name": "", "price": -1})
    assert resp.status_code == 422
