"""Event publication tests for document lifecycle webhooks."""

from __future__ import annotations

from types import SimpleNamespace
from unittest.mock import AsyncMock, patch
from uuid import uuid4

from app.services.activity_service import ActivityAction, ActivityService
from app.services.webhook_service import publish_document_event


class _Result:
    def __init__(self, values):
        self.values = values

    def scalars(self):
        return self

    def all(self):
        return self.values


class _AsyncSession:
    def __init__(self, endpoints=()):
        self.endpoints = list(endpoints)
        self.added = []

    async def execute(self, _statement):
        return _Result(self.endpoints)

    def add(self, value):
        self.added.append(value)

    async def flush(self):
        for value in self.added:
            if value.id is None:
                value.id = str(uuid4())

    async def commit(self):
        pass


class _AsyncSessionContext:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, *_args):
        return False


async def test_publish_only_queues_matching_active_owner_subscriptions() -> None:
    matching = SimpleNamespace(id="endpoint-1", events=["document.created"], is_active=True)
    other_event = SimpleNamespace(id="endpoint-2", events=["document.deleted"], is_active=True)
    session = _AsyncSession([matching, other_event])

    with (
        patch("app.core.database.get_db_session", return_value=_AsyncSessionContext(session)),
        patch("app.tasks.webhook_tasks.deliver_webhook.delay") as enqueue,
    ):
        delivery_ids = await publish_document_event(
            event_type="document.created",
            user_id="user-1",
            document_id="document-1",
            data={"name": "Contract"},
        )

    assert len(session.added) == 1
    delivery = session.added[0]
    assert delivery.endpoint_id == "endpoint-1"
    assert delivery.status == "pending"
    assert delivery.payload["event"] == "document.created"
    assert delivery.payload["data"] == {
        "name": "Contract",
        "document_id": "document-1",
        "user_id": "user-1",
    }
    assert delivery_ids == [delivery.id]
    enqueue.assert_called_once_with(delivery.id)


async def test_broker_failure_does_not_discard_persistent_delivery() -> None:
    matching = SimpleNamespace(id="endpoint-1", events=["ocr.completed"], is_active=True)
    session = _AsyncSession([matching])
    with (
        patch("app.core.database.get_db_session", return_value=_AsyncSessionContext(session)),
        patch("app.tasks.webhook_tasks.deliver_webhook.delay", side_effect=ConnectionError("broker down")),
    ):
        delivery_ids = await publish_document_event(
            event_type="ocr.completed",
            user_id="user-1",
            document_id="document-1",
        )

    assert len(delivery_ids) == 1
    assert session.added[0].status == "pending"


async def test_activity_log_emits_matching_document_event_after_audit_write() -> None:
    session = _AsyncSession()
    with (
        patch("app.services.activity_service.get_db_session", return_value=_AsyncSessionContext(session)),
        patch("app.services.activity_service.emit_document_event", new=AsyncMock()) as emit,
    ):
        activity_id = await ActivityService.log_activity(
            user_id="user-1",
            action=ActivityAction.COPY,
            document_id="document-1",
            extra_data={"source_document_id": "source-1"},
        )

    assert activity_id is not None
    emit.assert_awaited_once_with(
        event_type="document.created",
        user_id="user-1",
        document_id="document-1",
        data={"source_document_id": "source-1"},
    )


async def test_folder_activity_does_not_emit_document_event() -> None:
    session = _AsyncSession()
    with (
        patch("app.services.activity_service.get_db_session", return_value=_AsyncSessionContext(session)),
        patch("app.services.activity_service.emit_document_event", new=AsyncMock()) as emit,
    ):
        await ActivityService.log_activity(
            user_id="user-1",
            action=ActivityAction.RENAME,
            resource_type="folder",
            extra_data={"folder_id": "folder-1"},
        )

    emit.assert_not_awaited()
