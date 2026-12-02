"""Ownership regression tests for asynchronous job endpoints."""

from types import SimpleNamespace
from unittest.mock import patch

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.v1 import jobs
from app.middleware.error_handler import setup_exception_handlers
from app.utils.helpers import now_utc


class _Result:
    def __init__(self, job):
        self.job = job

    def scalar_one_or_none(self):
        return self.job


class _Session:
    def __init__(self, job):
        self.job = job

    async def execute(self, _statement):
        return _Result(self.job)


class _SessionContext:
    def __init__(self, session):
        self.session = session

    async def __aenter__(self):
        return self.session

    async def __aexit__(self, *_args):
        return False


def _job() -> SimpleNamespace:
    return SimpleNamespace(
        id="job-victim",
        celery_task_id=None,
        job_type="ocr",
        status="pending",
        progress=0,
        document_id="document-victim",
        owner_id="victim",
        result={"private": True},
        error_code=None,
        error_message=None,
        created_at=now_utc(),
        started_at=None,
        completed_at=None,
    )


def _client() -> TestClient:
    app = FastAPI()
    app.include_router(jobs.router, prefix="/jobs")
    setup_exception_handlers(app)
    return TestClient(app, raise_server_exceptions=False)


@pytest.mark.parametrize("method", ["GET", "DELETE"])
def test_job_endpoints_require_authentication(method: str) -> None:
    with patch(
        "app.core.database.get_db_session",
        return_value=_SessionContext(_Session(_job())),
    ):
        response = _client().request(method, "/jobs/job-victim")

    assert response.status_code == 401


@pytest.mark.parametrize("method", ["GET", "DELETE"])
def test_job_endpoints_hide_jobs_owned_by_another_user(method: str) -> None:
    from app.middleware.auth import get_current_user, get_optional_user

    client = _client()
    attacker = SimpleNamespace(user_id="attacker")
    client.app.dependency_overrides[get_current_user] = lambda: attacker
    client.app.dependency_overrides[get_optional_user] = lambda: attacker

    with patch(
        "app.core.database.get_db_session",
        return_value=_SessionContext(_Session(_job())),
    ):
        response = client.request(method, "/jobs/job-victim")

    assert response.status_code == 404
