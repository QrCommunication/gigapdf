"""Shared environment for the GED audit integration tests (search / sharing / trash).

These tests exercise the REAL route code against a REAL PostgreSQL (the
``pg_schema_db`` fixture of ``tests/integration/conftest.py``): the behaviours
under audit — full-text ``tsvector`` matching, owner-or-shared guards, FK
cascades on permanent delete — cannot be reproduced by a scripted fake session.

What is faked, and why:

* **Object storage** — an in-memory bucket that records every put/copy/delete,
  so a test can assert that a permanent delete really removed the objects
  (and that a trash/restore cycle left them untouched).
* **Embeddings** — a deterministic token-hashing embedding, so semantic
  search is exercised (pgvector cosine distance, real SQL) without downloading
  a 470 MB model. Cosine similarity then reflects token overlap.
* **Activity log / webhooks** — patched out; they are outside the audited
  behaviour and would only add noise.

Everything else (auth guard, quota moves, SQL, cascades) is the production
code path.

The tests are synchronous and talk to the app through ``TestClient``: the
async engine is only ever used from the TestClient's event loop, while
seeding/assertions go through a separate *sync* engine (psycopg2), so no
asyncpg connection is ever shared between two loops.
"""

from __future__ import annotations

import hashlib
import io
import math
import re
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi.testclient import TestClient

# ── Fixtures payloads ────────────────────────────────────────────────────

#: A minimal but structurally valid PDF (pikepdf opens it: 1 page).
PDF_BYTES = b"""%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 44 >>
stream
BT
/F1 12 Tf
100 700 Td
(Hello World) Tj
ET
endstream
endobj
xref
0 5
0000000000 65535 f
0000000009 00000 n
0000000058 00000 n
0000000115 00000 n
0000000206 00000 n
trailer
<< /Size 5 /Root 1 0 R >>
startxref
300
%%EOF"""

#: Bytes that are NOT a PDF (an imported image, for instance).
PNG_BYTES = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


def _build_pdf(page_size: tuple[int, int]) -> bytes:
    """A structurally valid PDF whose bytes differ from :data:`PDF_BYTES`.

    ``POST /documents/{id}/versions`` parses the upload with pikepdf to count
    its pages, so a version payload must be a real PDF — and a test that
    asserts "the link serves the NEW version" needs bytes it can tell apart.
    """
    import pikepdf

    pdf = pikepdf.Pdf.new()
    pdf.add_blank_page(page_size=page_size)
    buffer = io.BytesIO()
    pdf.save(buffer)
    return buffer.getvalue()


#: A second, different, valid PDF (used as a "new version" payload).
PDF_BYTES_V2 = _build_pdf((300, 300))


STORAGE_PREFIX = "/api/v1/storage"
SHARING_PREFIX = "/api/v1/sharing"
SEARCH_PREFIX = "/api/v1/search"


# ── Fakes ────────────────────────────────────────────────────────────────


class FakeObjectStorage:
    """In-memory stand-in for ``s3_service`` that records every operation."""

    def __init__(self) -> None:
        self.objects: dict[str, bytes] = {}
        self.deleted: list[str] = []

    # -- writes ---------------------------------------------------------
    def upload_file(self, file_data: bytes, key: str, content_type: str = "application/pdf",
                    metadata: dict | None = None, server_side_encryption: bool = True) -> dict:
        self.objects[key] = file_data
        return {"key": key, "etag": "etag", "bucket": "test", "size": len(file_data)}

    def copy_file(self, source_key: str, dest_key: str, content_type: str | None = None,
                  metadata: dict | None = None) -> dict:
        if source_key not in self.objects:
            raise FileNotFoundError(source_key)
        self.objects[dest_key] = self.objects[source_key]
        return {"source_key": source_key, "dest_key": dest_key, "bucket": "test"}

    def delete_file(self, key: str) -> bool:
        self.deleted.append(key)
        self.objects.pop(key, None)
        return True

    # -- reads ----------------------------------------------------------
    def download_file(self, key: str) -> bytes | None:
        return self.objects.get(key)

    def get_presigned_url(self, key: str, expires_in: int = 3600, method: str = "get_object") -> str:
        return f"https://storage.test/{key}?expires={expires_in}"

    def get_document_key(self, user_id: str, document_id: str, version: int) -> str:
        return f"documents/{user_id}/{document_id}/v{version}.pdf"


def fake_embedding(text: str) -> list[float]:
    """Deterministic 384-d bag-of-words embedding (L2-normalised).

    Cosine similarity between two texts then reflects their token overlap,
    which is enough to exercise the pgvector ranking path deterministically.
    """
    vector = [0.0] * 384
    for token in re.findall(r"\w+", (text or "").lower()):
        digest = int(hashlib.sha256(token.encode()).hexdigest(), 16)
        vector[digest % 384] += 1.0
    norm = math.sqrt(sum(component * component for component in vector))
    if norm == 0.0:
        return vector
    return [component / norm for component in vector]


# ── Environment ──────────────────────────────────────────────────────────


@dataclass
class GedEnv:
    """A running app on a throwaway database, plus the helpers to drive it."""

    client: TestClient
    sync_engine: Any
    storage: FakeObjectStorage
    current_user: SimpleNamespace
    uploads: list[dict] = field(default_factory=list)

    # -- identity -------------------------------------------------------
    def as_user(self, user_id: str, email: str | None = None) -> None:
        """Switch the identity used by the next requests."""
        from app.middleware.auth import CurrentUser

        self.current_user.user = CurrentUser(user_id=user_id, email=email or f"{user_id}@example.com")

    # -- raw SQL (seeding + assertions) ---------------------------------
    def sql(self, statement: str, **params: Any) -> list[tuple]:
        from sqlalchemy import text

        with self.sync_engine.connect() as connection:
            result = connection.execute(text(statement), params)
            rows = result.fetchall() if result.returns_rows else []
            connection.commit()
        return [tuple(row) for row in rows]

    def scalar(self, statement: str, **params: Any) -> Any:
        rows = self.sql(statement, **params)
        return rows[0][0] if rows else None

    def seed_user(self, user_id: str, email: str) -> None:
        """Give *user_id* an account: a ``user_quotas`` row carrying its e-mail.

        Sharing resolves an invitee by e-mail through this table, so a test
        that shares with a registered user must create it first.
        """
        from sqlalchemy.orm import Session

        from app.models.database import UserQuota

        with Session(self.sync_engine) as db:
            existing = db.query(UserQuota).filter(UserQuota.user_id == user_id).first()
            if existing is None:
                db.add(UserQuota(user_id=user_id, email=email))
            else:
                existing.email = email
            db.commit()

    # -- GED helpers ----------------------------------------------------
    def upload(
        self,
        name: str,
        *,
        extracted_text: str | None = None,
        tags: list[str] | None = None,
        folder_id: str | None = None,
        content: bytes = PDF_BYTES,
        filename: str = "document.pdf",
    ) -> dict:
        """``POST /storage/documents`` and return the response payload."""
        data: dict[str, str] = {"name": name}
        if extracted_text is not None:
            data["extracted_text"] = extracted_text
        if tags is not None:
            import json

            data["tags"] = json.dumps(tags)
        if folder_id is not None:
            data["folder_id"] = folder_id
        response = self.client.post(
            f"{STORAGE_PREFIX}/documents",
            files={"file": (filename, io.BytesIO(content), "application/octet-stream")},
            data=data,
        )
        assert response.status_code == 201, response.text
        payload = response.json()["data"]
        self.uploads.append(payload)
        return payload

    def list_documents(self, **params: Any) -> dict:
        response = self.client.get(f"{STORAGE_PREFIX}/documents", params=params)
        assert response.status_code == 200, response.text
        return response.json()["data"]

    def search_ids(self, query: str, **params: Any) -> list[str]:
        """Document ids returned by the full-text search for *query*."""
        data = self.list_documents(search=query, **params)
        return [item["stored_document_id"] for item in data["items"]]

    def semantic(self, query: str, limit: int = 20) -> dict:
        response = self.client.post(
            f"{SEARCH_PREFIX}/semantic", json={"query": query, "limit": limit}
        )
        assert response.status_code == 200, response.text
        return response.json()["data"]


@pytest.fixture
def ged(pg_schema_db, app, monkeypatch, tmp_path) -> GedEnv:
    """The application wired to a throwaway PostgreSQL, with faked boundaries."""
    from sqlalchemy import create_engine
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

    from app.config import get_settings
    from app.core import database
    from app.middleware.auth import CurrentUser, get_current_user

    # The lifespan creates ``settings.storage_path``; the production default
    # (``/var/lib/gigapdf/documents``) is not writable from a test run.
    monkeypatch.setattr(get_settings(), "storage_path", tmp_path / "documents")

    # ── Database: the app talks to the throwaway database ───────────────
    async_engine = create_async_engine(pg_schema_db.async_url)
    monkeypatch.setattr(database, "_engine", async_engine)
    monkeypatch.setattr(
        database,
        "_session_factory",
        async_sessionmaker(
            bind=async_engine, class_=AsyncSession, expire_on_commit=False, autoflush=False
        ),
    )
    sync_engine = create_engine(pg_schema_db.sync_url)

    # ── Boundaries ─────────────────────────────────────────────────────
    storage = FakeObjectStorage()
    from app.services import s3_service as s3_module

    for name in ("upload_file", "copy_file", "delete_file", "download_file", "get_presigned_url"):
        monkeypatch.setattr(s3_module.s3_service, name, getattr(storage, name))

    from app.services import embeddings as embeddings_module

    monkeypatch.setattr(
        embeddings_module.embedding_service,
        "embed_passages",
        MagicMock(side_effect=lambda texts: [fake_embedding(text) for text in texts]),
    )
    monkeypatch.setattr(
        embeddings_module.embedding_service,
        "embed_query",
        MagicMock(side_effect=fake_embedding),
    )
    # ``is_available`` loads the real 470 MB model (and hits the network);
    # the faked embeddings above are always available.
    monkeypatch.setattr(
        type(embeddings_module.embedding_service),
        "is_available",
        property(lambda self: True),
    )

    from app.api.v1 import storage as storage_router

    monkeypatch.setattr(storage_router.activity_service, "log_activity", AsyncMock())
    monkeypatch.setattr(storage_router, "emit_document_event", AsyncMock())
    monkeypatch.setattr(
        storage_router.document_service,
        "upload_document",
        AsyncMock(
            return_value=(
                "session-document-id",
                SimpleNamespace(metadata=SimpleNamespace(page_count=1)),
            )
        ),
    )

    from app.services import activity_service as activity_module

    monkeypatch.setattr(activity_module.ActivityService, "log_activity", AsyncMock())

    limiter = SimpleNamespace(
        is_allowed=AsyncMock(return_value=(True, 999, 60)),
        is_allowed_or_none=AsyncMock(return_value=(True, 999, 60)),
    )
    monkeypatch.setattr(
        "app.middleware.rate_limiter.get_rate_limiter", AsyncMock(return_value=limiter)
    )

    # ── Identity: switched per request through ``GedEnv.as_user`` ───────
    holder = SimpleNamespace(user=CurrentUser(user_id="owner-1", email="owner-1@example.com"))
    app.dependency_overrides[get_current_user] = lambda: holder.user

    with TestClient(app) as client:
        try:
            yield GedEnv(
                client=client,
                sync_engine=sync_engine,
                storage=storage,
                current_user=holder,
            )
        finally:
            app.dependency_overrides.pop(get_current_user, None)
            sync_engine.dispose()
