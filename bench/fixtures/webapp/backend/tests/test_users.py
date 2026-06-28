def test_list_users_seeded(client):
    resp = client.get("/users")
    assert resp.status_code == 200
    assert len(resp.json()) == 2


def test_get_existing_user(client):
    resp = client.get("/users/1")
    assert resp.status_code == 200
    assert resp.json()["name"] == "Ada Lovelace"


def test_get_unknown_user_404(client):
    resp = client.get("/users/999")
    assert resp.status_code == 404
    assert "detail" in resp.json()


def test_create_user(client):
    resp = client.post("/users", json={"name": "Grace", "email": "grace@example.com"})
    assert resp.status_code == 201
    assert resp.json()["id"] == 3
