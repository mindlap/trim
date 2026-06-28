"""The items service lookup must be named ``get_item_or_none`` and behave
identically to the old ``find_item`` (return the dict or None).
"""
import app.services.items as items_service
from app.store import reset_store


def setup_function():
    reset_store()


def test_new_name_exists_and_old_gone():
    assert hasattr(items_service, "get_item_or_none")
    assert not hasattr(items_service, "find_item")


def test_get_item_or_none_behavior():
    assert items_service.get_item_or_none(999999) is None
    found = items_service.get_item_or_none(1)
    assert found is not None
    assert found["id"] == 1
