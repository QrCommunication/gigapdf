"""Audit — GED trash: reversibility, what a restore puts back, what stays
visible while a document is trashed, and whether a permanent delete really
removes the stored objects.

Runs against a throwaway PostgreSQL through the real routes, with an
in-memory object storage that records every delete, so "the objects are gone"
is an assertion and not a comment.
"""

from __future__ import annotations

from tests.integration.api.ged_audit_env import (
    PDF_BYTES,
    PDF_BYTES_V2,
    SHARING_PREFIX,
    STORAGE_PREFIX,
)

OWNER = "trash-owner"
GRANTEE = "trash-grantee"
STRANGER = "trash-stranger"

OWNER_EMAIL = "trash-owner@example.com"
GRANTEE_EMAIL = "trash-grantee@example.com"

THUMBNAIL = b"\x89PNG\r\n\x1a\n" + b"thumbnail-bytes"


# ── Helpers ──────────────────────────────────────────────────────────────


def _quota(ged, user_id: str = OWNER) -> tuple[int, int]:
    row = ged.sql(
        "SELECT storage_used_bytes, document_count FROM user_quotas WHERE user_id = :u",
        u=user_id,
    )
    return row[0] if row else (0, 0)


def _trash(ged, doc_id: str):
    response = ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _restore(ged, doc_id: str):
    return ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/restore")


def _share(ged, document_id: str, email: str, permission: str = "view") -> dict:
    response = ged.client.post(
        f"{SHARING_PREFIX}/share",
        json={"document_id": document_id, "invitee_email": email, "permission": permission},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _public_link(ged, document_id: str) -> str:
    response = ged.client.post(
        f"{SHARING_PREFIX}/documents/{document_id}/public-link", json={}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]["token"]


# ── Reversibility ────────────────────────────────────────────────────────


def test_soft_delete_is_reversible(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    folder = ged.client.post(f"{STORAGE_PREFIX}/folders", json={"name": "Dossiers"}).json()["data"]
    doc = ged.upload(
        "Rapport.pdf", extracted_text="contenu du rapport", tags=["legal"], folder_id=folder["folder_id"]
    )
    doc_id = doc["stored_document_id"]
    thumbnail = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/thumbnail",
        files={"file": ("thumb.png", THUMBNAIL, "image/png")},
    )
    assert thumbnail.status_code == 200, thumbnail.text

    _trash(ged, doc_id)
    assert _restore(ged, doc_id).status_code == 200

    item = ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").json()["data"]
    assert item["name"] == "Rapport.pdf"
    assert item["tags"] == ["legal"]
    assert item["folder_id"] == folder["folder_id"], "the document lost its folder"
    assert item["deleted_at"] is None
    assert item["thumbnail_url"]

    # Content and search index are intact.
    assert ged.search_ids("rapport") == [doc_id]
    assert ged.scalar(
        "SELECT extracted_text FROM stored_documents WHERE id = :id", id=doc_id
    ) == "contenu du rapport"
    # The stored object was never touched by the trash round-trip.
    assert f"documents/{OWNER}/{doc_id}/v1.pdf" in ged.storage.objects
    assert ged.storage.deleted == []


def test_restore_puts_back_versions_and_shares(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.seed_user(GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Partage.pdf", extracted_text="v1")
    doc_id = doc["stored_document_id"]

    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
        data={"extracted_text": "v2"},
    )
    _share(ged, doc_id, GRANTEE_EMAIL, permission="view")
    token = _public_link(ged, doc_id)

    _trash(ged, doc_id)
    assert _restore(ged, doc_id).status_code == 200

    versions = ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/versions").json()["data"]
    assert versions["current_version"] == 2
    assert [v["version"] for v in versions["versions"]] == [2, 1]
    assert f"documents/{OWNER}/{doc_id}/v2.pdf" in ged.storage.objects

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200

    # The public link works again: the owner only undid the trash.
    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}").status_code == 200


def test_trash_frees_quota_and_restore_takes_it_back(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Quota.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    used, count = _quota(ged)
    assert count == 1 and used == len(PDF_BYTES)

    _trash(ged, doc_id)
    assert _quota(ged) == (0, 0)

    _restore(ged, doc_id)
    assert _quota(ged) == (used, 1)


def test_restore_only_works_on_trashed_documents(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Actif.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    assert _restore(ged, doc_id).status_code == 404
    assert ged.scalar(
        "SELECT is_deleted FROM stored_documents WHERE id = :id", id=doc_id
    ) is False


def test_trash_operations_are_owner_only(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Prive.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    ged.as_user(STRANGER, "stranger@example.com")
    assert ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 404
    assert ged.client.delete(
        f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"}
    ).status_code == 404
    assert _restore(ged, doc_id).status_code == 404

    ged.as_user(OWNER, OWNER_EMAIL)
    _trash(ged, doc_id)
    ged.as_user(STRANGER, "stranger@example.com")
    assert _restore(ged, doc_id).status_code == 404
    assert ged.list_documents(trashed="true")["items"] == []


# ── Nothing leaks while trashed ──────────────────────────────────────────


def test_trashed_document_is_invisible_everywhere(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.seed_user(GRANTEE, GRANTEE_EMAIL)
    folder = ged.client.post(f"{STORAGE_PREFIX}/folders", json={"name": "Archives"}).json()["data"]
    doc = ged.upload(
        "Secret.pdf", extracted_text="mot secret", tags=["sensible"], folder_id=folder["folder_id"]
    )
    doc_id = doc["stored_document_id"]
    _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")
    token = _public_link(ged, doc_id)

    _trash(ged, doc_id)

    # Owner: not in the listing, not in search, not in the tag list.
    assert ged.list_documents()["items"] == []
    assert ged.search_ids("secret") == []
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/tags").json()["data"]["tags"] == []
    stats = ged.client.get(
        f"{STORAGE_PREFIX}/folders/{folder['folder_id']}/stats"
    ).json()["data"]
    assert stats["document_count"] == 0

    # Owner: no read/write path either (except the trash listing itself).
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 404
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/load").status_code == 404
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/layers").status_code == 404

    # Grantee: nothing at all.
    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 404
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/load").status_code == 404
    shared = ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"]
    assert doc_id not in {item["id"] for item in shared}

    # Anonymous: the public link is dead.
    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}").status_code == 404
    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 404


def test_grantee_cannot_list_the_versions_of_a_trashed_document(ged) -> None:
    """``GET /documents/{id}/versions`` does not exclude trashed documents.

    The route loads the document by id without the ``~is_deleted`` filter every
    other read path applies, and the access guard does not check it either: a
    user who was granted access before the trash still reads the version
    history (version numbers, comments, sizes, authors) of a trashed document.
    """
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.seed_user(GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Historique.pdf", extracted_text="v1")
    doc_id = doc["stored_document_id"]
    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
        data={"comment": "confidentiel"},
    )
    _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    _trash(ged, doc_id)

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    response = ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/versions")
    assert response.status_code == 404, response.text
    assert "confidentiel" not in response.text


def test_trashed_document_cannot_be_mutated(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Fige.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    _trash(ged, doc_id)

    assert ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}", json={"name": "Autre.pdf"}
    ).status_code == 404
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES, "application/pdf")},
    ).status_code == 404
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/duplicate").status_code == 404
    assert ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}/move", json={"folder_id": None}
    ).status_code == 404
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/ocr-blocks",
        json={"blocks": [{"page": 0, "text": "injecte"}]},
    ).status_code == 404
    assert ged.client.put(
        f"{STORAGE_PREFIX}/documents/{doc_id}/layers",
        json={"layers": [], "membership": {}},
    ).status_code == 404
    assert ged.client.post(
        f"{SHARING_PREFIX}/documents/{doc_id}/public-link", json={}
    ).status_code == 400


# ── Permanent delete ─────────────────────────────────────────────────────


def test_permanent_delete_removes_the_storage_objects(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Definitif.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    )
    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/thumbnail",
        files={"file": ("thumb.png", THUMBNAIL, "image/png")},
    )

    keys = set(ged.storage.objects)
    assert len(keys) == 3, keys

    response = ged.client.delete(
        f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"}
    )
    assert response.status_code == 200, response.text

    assert ged.storage.objects == {}, "objects survived the permanent delete"
    assert set(ged.storage.deleted) == keys


def test_permanent_delete_removes_every_database_row(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    ged.seed_user(GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Definitif2.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")
    ged.client.post(
        f"{SHARING_PREFIX}/share",
        json={"document_id": doc_id, "invitee_email": "inconnu@example.com", "permission": "view"},
    )
    _public_link(ged, doc_id)
    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/ocr-blocks",
        json={"blocks": [{"page": 0, "text": "bloc"}]},
    )
    ged.client.put(
        f"{STORAGE_PREFIX}/documents/{doc_id}/layers",
        json={"layers": [], "membership": {}},
    )
    ged.sql(
        "INSERT INTO activity_logs (id, user_id, action, resource_type, document_id, created_at) "
        "VALUES (gen_random_uuid(), :u, 'view', 'document', :d, now())",
        u=OWNER,
        d=doc_id,
    )

    response = ged.client.delete(
        f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"}
    )
    assert response.status_code == 200, response.text

    for table, column in (
        ("stored_documents", "id"),
        ("document_versions", "document_id"),
        ("document_shares", "document_id"),
        ("document_share_invitations", "document_id"),
        ("ocr_blocks", "document_id"),
        ("document_layers", "stored_document_id"),
        ("share_notifications", "document_id"),
        ("activity_logs", "document_id"),
    ):
        remaining = ged.scalar(
            f"SELECT count(*) FROM {table} WHERE {column} = :id", id=doc_id
        )
        assert remaining == 0, f"{table} still holds {remaining} row(s)"


def test_permanent_delete_of_a_trashed_document_frees_quota_once(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Double.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    _trash(ged, doc_id)
    assert _quota(ged) == (0, 0)

    response = ged.client.delete(
        f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"}
    )
    assert response.status_code == 200, response.text
    assert _quota(ged) == (0, 0), "quota was freed twice"


def test_permanent_delete_kills_the_public_link(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    doc = ged.upload("Lien.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    token = _public_link(ged, doc_id)

    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"})

    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}").status_code == 404
    assert ged.client.get(f"{SHARING_PREFIX}/public/{token}/download").status_code == 404


# ── Purge (30 days) ──────────────────────────────────────────────────────


def test_purge_deletes_expired_trash_and_its_objects(ged, monkeypatch) -> None:
    from sqlalchemy.orm import sessionmaker

    from app.core import database
    from app.tasks.storage_tasks import purge_trashed_documents

    monkeypatch.setattr(
        database, "_sync_session_factory", sessionmaker(bind=ged.sync_engine)
    )

    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    old = ged.upload("Ancien.pdf", extracted_text="contenu")
    recent = ged.upload("Recent.pdf", extracted_text="contenu")
    _trash(ged, old["stored_document_id"])
    _trash(ged, recent["stored_document_id"])
    ged.sql(
        "UPDATE stored_documents SET deleted_at = now() - interval '40 days' WHERE id = :id",
        id=old["stored_document_id"],
    )

    result = purge_trashed_documents()

    assert result["purged_count"] == 1
    assert ged.scalar(
        "SELECT count(*) FROM stored_documents WHERE id = :id", id=old["stored_document_id"]
    ) == 0
    assert f"documents/{OWNER}/{old['stored_document_id']}/v1.pdf" not in ged.storage.objects
    # The recent one is untouched.
    assert ged.scalar(
        "SELECT count(*) FROM stored_documents WHERE id = :id", id=recent["stored_document_id"]
    ) == 1
    assert f"documents/{OWNER}/{recent['stored_document_id']}/v1.pdf" in ged.storage.objects


# ── Folder cascade ───────────────────────────────────────────────────────


def test_folder_cascade_trashes_documents_and_restore_lands_at_root(ged) -> None:
    """Folders have no trash: their trashed documents come back at the root."""
    ged.as_user(OWNER, OWNER_EMAIL)
    ged.seed_user(OWNER, OWNER_EMAIL)
    folder = ged.client.post(f"{STORAGE_PREFIX}/folders", json={"name": "A jeter"}).json()["data"]
    doc = ged.upload("Dans-dossier.pdf", extracted_text="contenu", folder_id=folder["folder_id"])
    doc_id = doc["stored_document_id"]

    response = ged.client.delete(
        f"{STORAGE_PREFIX}/folders/{folder['folder_id']}", params={"cascade": "true"}
    )
    assert response.status_code == 200, response.text
    assert response.json()["data"]["trashed_documents"] == 1

    assert ged.scalar("SELECT is_deleted FROM stored_documents WHERE id = :id", id=doc_id) is True
    assert ged.scalar("SELECT folder_id FROM stored_documents WHERE id = :id", id=doc_id) is None

    assert _restore(ged, doc_id).status_code == 200
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").json()["data"]["folder_id"] is None
