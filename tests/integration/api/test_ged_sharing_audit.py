"""Audit — GED sharing: who can see what, what a public link exposes, and
whether any privilege escalation is possible.

Everything runs through the real routes against a throwaway PostgreSQL, so the
assertions are about what the API actually enforces (SQL + guards), not about
what a helper is named.

Covered:
* the permission model (owner / view / edit / stranger / revoked / expired);
* the public link: what it exposes, when it dies, and that it cannot be
  guessed or created by a non-owner;
* the invitation flow: who may read, accept or decline an invitation;
* what happens when the document changes or is trashed after being shared;
* organisation (tenant) shares: listing, reading, editing and every way they
  must NOT grant access.
"""

from __future__ import annotations

import uuid

from tests.integration.api.ged_audit_env import (
    PDF_BYTES,
    PDF_BYTES_V2,
    PNG_BYTES,
    SHARING_PREFIX,
    STORAGE_PREFIX,
)

OWNER = "share-owner"
GRANTEE = "share-grantee"
STRANGER = "share-stranger"

OWNER_EMAIL = "owner@example.com"
GRANTEE_EMAIL = "grantee@example.com"
STRANGER_EMAIL = "stranger@example.com"


# ── Helpers ──────────────────────────────────────────────────────────────


def _register(ged, user_id: str, email: str) -> None:
    """Give *user_id* an account (a ``user_quotas`` row carrying its e-mail)."""
    ged.seed_user(user_id, email)


def _share(ged, document_id: str, email: str, permission: str = "edit") -> dict:
    response = ged.client.post(
        f"{SHARING_PREFIX}/share",
        json={"document_id": document_id, "invitee_email": email, "permission": permission},
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _public_link(ged, document_id: str, **body) -> dict:
    response = ged.client.post(
        f"{SHARING_PREFIX}/documents/{document_id}/public-link", json=body
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


def _read_paths(ged, document_id: str) -> dict[str, int]:
    """Status code of every read path a non-owner could try."""
    return {
        "get": ged.client.get(f"{STORAGE_PREFIX}/documents/{document_id}").status_code,
        "load": ged.client.post(f"{STORAGE_PREFIX}/documents/{document_id}/load").status_code,
        "versions": ged.client.get(
            f"{STORAGE_PREFIX}/documents/{document_id}/versions"
        ).status_code,
        "layers": ged.client.get(f"{STORAGE_PREFIX}/documents/{document_id}/layers").status_code,
        "shares": ged.client.get(
            f"{SHARING_PREFIX}/documents/{document_id}/shares"
        ).status_code,
    }


# ── Permission model ─────────────────────────────────────────────────────


def test_owner_reads_and_writes(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Contrat.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/load").status_code == 200
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/versions").status_code == 200


def test_stranger_is_refused_on_every_read_path(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Confidentiel.pdf", extracted_text="secret")
    doc_id = doc["stored_document_id"]

    ged.as_user(STRANGER, STRANGER_EMAIL)
    statuses = _read_paths(ged, doc_id)
    assert statuses == {
        "get": 403,
        "load": 403,
        "versions": 403,
        "layers": 403,
        "shares": 400,
    }, statuses


def test_view_grantee_reads_but_cannot_write(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Lecture.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/load").status_code == 200
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/versions").status_code == 200

    # …but no write path.
    version = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES, "application/pdf")},
    )
    assert version.status_code == 403, version.text
    layers = ged.client.put(
        f"{STORAGE_PREFIX}/documents/{doc_id}/layers",
        json={"layers": [], "membership": {}},
    )
    assert layers.status_code == 403, layers.text
    # Metadata edits stay owner-only.
    assert ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}", json={"name": "Pirate.pdf"}
    ).status_code == 404
    # …and the document is still the owner's.
    assert ged.scalar(
        "SELECT name FROM stored_documents WHERE id = :id", id=doc_id
    ) == "Lecture.pdf"


def test_edit_grantee_publishes_a_version_under_the_owner_prefix(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Editable.pdf", extracted_text="v1")
    doc_id = doc["stored_document_id"]
    _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    response = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
        data={"extracted_text": "version du collaborateur"},
    )
    assert response.status_code == 200, response.text

    # The object lives under the OWNER's prefix, and the author is recorded.
    assert f"documents/{OWNER}/{doc_id}/v2.pdf" in ged.storage.objects
    assert ged.scalar(
        "SELECT created_by FROM document_versions WHERE document_id = :id AND version_number = 2",
        id=doc_id,
    ) == GRANTEE
    # The grantee still cannot rename or re-tag the owner's document.
    assert ged.client.patch(
        f"{STORAGE_PREFIX}/documents/{doc_id}", json={"name": "Pirate.pdf"}
    ).status_code == 404


def test_revoking_a_share_removes_access_immediately(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Revocable.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200

    ged.as_user(OWNER, OWNER_EMAIL)
    revoke = ged.client.delete(f"{SHARING_PREFIX}/shares/{share['share_id']}")
    assert revoke.status_code == 200, revoke.text

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    statuses = _read_paths(ged, doc_id)
    assert statuses["get"] == 403
    assert statuses["load"] == 403
    assert statuses["versions"] == 403
    assert statuses["layers"] == 403
    # The document is gone from "shared with me" too.
    listed = ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"]
    assert doc_id not in {item["id"] for item in listed}


def test_expired_share_grants_nothing(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Expire.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    ged.sql(
        "UPDATE document_shares SET expires_at = now() - interval '1 hour' WHERE id = :id",
        id=share["share_id"],
    )

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 403
    assert _read_paths(ged, doc_id)["load"] == 403


def test_permission_change_is_enforced(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Droit.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    ged.as_user(OWNER, OWNER_EMAIL)
    upgraded = ged.client.patch(
        f"{SHARING_PREFIX}/shares/{share['share_id']}/permission", json={"permission": "edit"}
    )
    assert upgraded.status_code == 200, upgraded.text

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES, "application/pdf")},
    ).status_code == 200

    ged.as_user(OWNER, OWNER_EMAIL)
    ged.client.patch(
        f"{SHARING_PREFIX}/shares/{share['share_id']}/permission", json={"permission": "view"}
    )

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v3.pdf", PDF_BYTES, "application/pdf")},
    ).status_code == 403


def test_grantee_cannot_upgrade_their_own_permission(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Prive.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    response = ged.client.patch(
        f"{SHARING_PREFIX}/shares/{share['share_id']}/permission", json={"permission": "edit"}
    )
    assert response.status_code == 400, response.text
    assert ged.scalar(
        "SELECT permission FROM document_shares WHERE id = :id", id=share["share_id"]
    ) == "view"


def test_stranger_cannot_revoke_or_inspect_a_share(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Prive2.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")

    ged.as_user(STRANGER, STRANGER_EMAIL)
    assert ged.client.delete(f"{SHARING_PREFIX}/shares/{share['share_id']}").status_code == 400
    assert ged.client.get(
        f"{SHARING_PREFIX}/documents/{doc_id}/shares"
    ).status_code == 400
    assert ged.scalar(
        "SELECT status FROM document_shares WHERE id = :id", id=share["share_id"]
    ) == "active"


# ── Public link ──────────────────────────────────────────────────────────


def test_public_link_exposes_display_metadata_only(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Publique.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    # Anonymous: no Authorization header is sent by the public route.
    response = ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}")
    assert response.status_code == 200, response.text
    payload = response.json()["data"]

    assert set(payload) == {"document_name", "page_count", "file_size_bytes", "permission"}
    assert payload["permission"] == "view"
    body = response.text
    assert OWNER not in body and OWNER_EMAIL not in body and doc_id not in body


def test_public_link_streams_the_current_version(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Publique2.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    response = ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}/download")
    assert response.status_code == 200, response.text
    assert response.content == PDF_BYTES
    assert "noindex" in response.headers["X-Robots-Tag"]


def test_public_link_follows_the_document_after_an_edit(ged) -> None:
    """A link points at the document, not at a frozen copy: it serves the new version."""
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Suivi.pdf", extracted_text="v1")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    )

    response = ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}/download")
    assert response.status_code == 200, response.text
    assert response.content == PDF_BYTES_V2


def test_public_link_dies_after_revocation(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Revoque.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    revoke = ged.client.delete(f"{SHARING_PREFIX}/documents/{doc_id}/public-link")
    assert revoke.status_code == 200, revoke.text

    assert ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}").status_code == 404
    assert ged.client.get(
        f"{SHARING_PREFIX}/public/{link['token']}/download"
    ).status_code == 404


def test_public_link_dies_when_the_document_is_trashed(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Corbeille.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    assert ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}").status_code == 404
    assert ged.client.get(
        f"{SHARING_PREFIX}/public/{link['token']}/download"
    ).status_code == 404


def test_public_link_dies_when_the_document_is_permanently_deleted(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Definitif.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}", params={"permanent": "true"})

    assert ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}").status_code == 404
    assert ged.client.get(
        f"{SHARING_PREFIX}/public/{link['token']}/download"
    ).status_code == 404
    assert ged.scalar("SELECT count(*) FROM document_shares WHERE document_id = :id", id=doc_id) == 0


def test_public_link_cannot_be_created_by_a_non_owner(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Prive3.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    _share(ged, doc_id, GRANTEE_EMAIL, permission="edit")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    response = ged.client.post(
        f"{SHARING_PREFIX}/documents/{doc_id}/public-link", json={}
    )
    assert response.status_code == 400, response.text
    assert ged.scalar(
        "SELECT count(*) FROM document_shares WHERE document_id = :id AND share_token IS NOT NULL",
        id=doc_id,
    ) == 0

    ged.as_user(STRANGER, STRANGER_EMAIL)
    assert ged.client.post(
        f"{SHARING_PREFIX}/documents/{doc_id}/public-link", json={}
    ).status_code == 400


def test_public_link_revocation_does_not_leak_its_existence(ged) -> None:
    """A stranger must not learn whether a document has a public link.

    The revocation used to look the link up first: "No public link found"
    versus "You don't have permission" told any authenticated caller which
    documents are publicly shared.
    """
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    with_link = ged.upload("Avec-lien.pdf", extracted_text="contenu")
    without_link = ged.upload("Sans-lien.pdf", extracted_text="contenu")
    _public_link(ged, with_link["stored_document_id"])

    ged.as_user(STRANGER, STRANGER_EMAIL)
    answers = {
        ged.client.delete(
            f"{SHARING_PREFIX}/documents/{doc['stored_document_id']}/public-link"
        ).text
        for doc in (with_link, without_link)
    }
    assert len(answers) == 1, answers
    # The owner's link is untouched.
    assert ged.scalar(
        "SELECT status FROM document_shares WHERE document_id = :id AND share_token IS NOT NULL",
        id=with_link["stored_document_id"],
    ) == "active"


def test_public_link_cannot_be_created_on_a_trashed_document(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Corbeille2.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    response = ged.client.post(f"{SHARING_PREFIX}/documents/{doc_id}/public-link", json={})
    assert response.status_code == 400, response.text


def test_public_link_token_is_unguessable(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    tokens = set()
    for index in range(3):
        doc = ged.upload(f"Token-{index}.pdf", extracted_text="contenu")
        tokens.add(_public_link(ged, doc["stored_document_id"])["token"])

    assert len(tokens) == 3, "two documents share a public token"
    for token in tokens:
        # 32 random bytes, url-safe base64 → 43 characters.
        assert len(token) >= 43, token
        assert token != str(uuid.UUID(int=0))

    # An unknown token is a generic 404, indistinguishable from a revoked one.
    assert ged.client.get(f"{SHARING_PREFIX}/public/{'x' * 43}").status_code == 404


def test_public_link_serves_an_imported_non_pdf_document(ged) -> None:
    """A public link on an imported image must serve the stored image.

    ``storage_service.load_document_file`` rebuilds the object key with
    ``get_document_key`` (``…/v{n}.pdf``) instead of using the version's
    ``file_path``: for any document imported in another format the object is
    never found and the link 404s.
    """
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Scan.png", content=PNG_BYTES, filename="scan.png")
    doc_id = doc["stored_document_id"]
    link = _public_link(ged, doc_id)

    response = ged.client.get(f"{SHARING_PREFIX}/public/{link['token']}/download")
    assert response.status_code == 200, response.text
    assert response.content == PNG_BYTES
    assert response.headers["Content-Type"] == "image/png"


# ── Invitations ──────────────────────────────────────────────────────────


def test_invitation_for_a_registered_user_is_auto_activated(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Auto.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    invitation = _share(ged, doc_id, GRANTEE_EMAIL, permission="view")
    assert invitation["invitee_user_exists"] is True
    assert invitation["share_id"] is not None

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200


def test_pending_invitation_is_accepted_by_its_invitee(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Invitation.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    invitation = _share(ged, doc_id, "inconnu@example.com", permission="view")
    assert invitation["invitee_user_exists"] is False

    # The invitee signs up and becomes the invited e-mail.
    _register(ged, "new-user", "inconnu@example.com")
    ged.as_user("new-user", "inconnu@example.com")

    pending = ged.client.get(f"{SHARING_PREFIX}/invitations/pending").json()["data"]
    assert [item["invitation_id"] for item in pending["invitations"]] == [
        invitation["invitation_id"]
    ]

    accepted = ged.client.post(
        f"{SHARING_PREFIX}/invitations/{invitation['token']}/accept"
    )
    assert accepted.status_code == 200, accepted.text
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200


def test_invitation_cannot_be_accepted_by_another_account(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Invitation2.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    invitation = _share(ged, doc_id, "cible@example.com", permission="edit")

    ged.as_user(STRANGER, STRANGER_EMAIL)
    response = ged.client.post(f"{SHARING_PREFIX}/invitations/{invitation['token']}/accept")
    assert response.status_code == 400, response.text
    assert ged.scalar("SELECT count(*) FROM document_shares WHERE document_id = :id", id=doc_id) == 0


def test_invitation_details_are_not_readable_by_another_account(ged) -> None:
    """The token is a capability, but the invitation belongs to its invitee.

    ``GET /sharing/invitations/{token}`` is authenticated yet unscoped: any
    account holding the token learns the document name, its page count, the
    inviter's e-mail and the personal message.
    """
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Document confidentiel.pdf", extracted_text="contenu")
    _share(ged, doc["stored_document_id"], "cible@example.com", permission="view")

    ged.as_user(STRANGER, STRANGER_EMAIL)
    response = ged.client.get(f"{SHARING_PREFIX}/invitations/{_last_token(ged)}")
    assert response.status_code in (403, 404), response.text
    assert "Document confidentiel.pdf" not in response.text
    assert OWNER_EMAIL not in response.text


def test_invitation_cannot_be_declined_by_another_account(ged) -> None:
    """``POST /invitations/{token}/decline`` does not check the caller at all."""
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Invitation3.pdf", extracted_text="contenu")
    invitation = _share(ged, doc["stored_document_id"], "cible@example.com", permission="view")

    ged.as_user(STRANGER, STRANGER_EMAIL)
    response = ged.client.post(
        f"{SHARING_PREFIX}/invitations/{invitation['token']}/decline"
    )
    assert response.status_code in (400, 403, 404), response.text
    assert ged.scalar(
        "SELECT status FROM document_share_invitations WHERE id = :id",
        id=invitation["invitation_id"],
    ) == "pending"


def test_invitation_for_a_trashed_document_cannot_be_accepted(ged) -> None:
    """A pending invitation must not turn into an active share on a trashed document."""
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    doc = ged.upload("Invitation4.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    invitation = _share(ged, doc_id, "cible@example.com", permission="edit")

    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    _register(ged, "new-user-2", "cible@example.com")
    ged.as_user("new-user-2", "cible@example.com")
    response = ged.client.post(f"{SHARING_PREFIX}/invitations/{invitation['token']}/accept")
    assert response.status_code == 400, response.text
    assert ged.scalar("SELECT count(*) FROM document_shares WHERE document_id = :id", id=doc_id) == 0


def test_sharing_with_a_differently_cased_email_reaches_the_user(ged) -> None:
    """E-mail matching must be case-insensitive, like ``accept_invitation`` already is."""
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Casse.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]

    invitation = _share(ged, doc_id, "Grantee@Example.com", permission="view")
    assert invitation["invitee_user_exists"] is True, "the account was not recognised"
    assert invitation["share_id"] is not None, "the share was not auto-activated"

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    pending = ged.client.get(f"{SHARING_PREFIX}/invitations/pending").json()["data"]
    assert pending["invitations"] == [], "a stale pending invitation is left behind"
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200


def test_owner_cannot_share_a_trashed_document(ged) -> None:
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Corbeille3.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    response = ged.client.post(
        f"{SHARING_PREFIX}/share",
        json={"document_id": doc_id, "invitee_email": GRANTEE_EMAIL, "permission": "view"},
    )
    assert response.status_code == 400, response.text
    assert ged.scalar("SELECT count(*) FROM document_shares WHERE document_id = :id", id=doc_id) == 0


def _last_token(ged) -> str:
    return ged.scalar(
        "SELECT token FROM document_share_invitations ORDER BY created_at DESC LIMIT 1"
    )


# ── Organisation shares ──────────────────────────────────────────────────


def _seed_org(
    ged,
    document_id: str,
    member_user_id: str,
    owner_user_id: str,
    *,
    access_level: str = "read",
    role: str = "member",
    membership_active: bool = True,
    tenant_status: str = "active",
    owner_role: str | None = "admin",
) -> str:
    """Share *document_id* with an organisation *member_user_id* belongs to.

    The document owner is a member too (``owner_role``), which is the real
    setup: you share with an organisation you belong to, and it is what
    ``DELETE /tenant-documents/{id}/documents/{doc}`` requires to unshare.
    """
    from sqlalchemy.orm import Session

    from app.models.tenant import (
        Tenant,
        TenantDocument,
        TenantMember,
        TenantRole,
        TenantStatus,
    )

    quota_id = {
        user_id: ged.scalar("SELECT id FROM user_quotas WHERE user_id = :u", u=user_id)
        for user_id in (member_user_id, owner_user_id)
    }
    with Session(ged.sync_engine) as db:
        tenant = Tenant(
            name="Organisation",
            slug=f"org-{document_id[:8]}",
            email="org@example.com",
            status=TenantStatus(tenant_status),
        )
        db.add(tenant)
        db.flush()
        db.add(
            TenantMember(
                tenant_id=tenant.id,
                user_id=quota_id[member_user_id],
                role=TenantRole(role),
                is_active=membership_active,
            )
        )
        if owner_role is not None:
            db.add(
                TenantMember(
                    tenant_id=tenant.id,
                    user_id=quota_id[owner_user_id],
                    role=TenantRole(owner_role),
                    is_active=True,
                )
            )
        db.add(
            TenantDocument(
                tenant_id=tenant.id,
                document_id=document_id,
                added_by_id=quota_id[owner_user_id],
                access_level=access_level,
            )
        )
        db.commit()
        return str(tenant.id)


def _org_doc(ged, **seed) -> str:
    """Upload a document owned by OWNER and share it with GRANTEE's org."""
    ged.as_user(OWNER, OWNER_EMAIL)
    _register(ged, OWNER, OWNER_EMAIL)
    _register(ged, GRANTEE, GRANTEE_EMAIL)
    doc = ged.upload("Organisation.pdf", extracted_text="contenu")
    doc_id = doc["stored_document_id"]
    _seed_org(ged, doc_id, GRANTEE, OWNER, **seed)
    return doc_id


def test_organisation_share_is_listed_and_openable(ged) -> None:
    """A member reaches a document shared with their organisation."""
    doc_id = _org_doc(ged)

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    listed = ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"]
    entry = next((item for item in listed if item["id"] == doc_id), None)

    assert entry is not None, "the organisation share is not listed"
    assert entry["share_source"] == "organization"
    assert entry["permission"] == "view"
    assert entry["owner"]["user_id"] == OWNER

    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(f"{STORAGE_PREFIX}/documents/{doc_id}/load").status_code == 200
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/versions").status_code == 200
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}/layers").status_code == 200


def test_organisation_read_access_cannot_write(ged) -> None:
    """``access_level='read'`` grants reading only."""
    doc_id = _org_doc(ged, access_level="read")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200

    version = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    )
    assert version.status_code == 403, version.text
    assert ged.client.put(
        f"{STORAGE_PREFIX}/documents/{doc_id}/layers",
        json={"layers": [], "membership": {}},
    ).status_code == 403


def test_organisation_write_access_can_publish_a_version(ged) -> None:
    """``access_level='write'`` + the EDIT_DOCUMENTS permission grants editing."""
    doc_id = _org_doc(ged, access_level="write", role="member")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    response = ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    )
    assert response.status_code == 200, response.text
    # Written under the OWNER's prefix, authored by the member.
    assert f"documents/{OWNER}/{doc_id}/v2.pdf" in ged.storage.objects
    assert ged.scalar(
        "SELECT created_by FROM document_versions WHERE document_id = :id AND version_number = 2",
        id=doc_id,
    ) == GRANTEE


def test_organisation_viewer_role_cannot_edit(ged) -> None:
    """The role's permissions cap the access level: a viewer never edits."""
    doc_id = _org_doc(ged, access_level="write", role="viewer")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 403


def test_organisation_share_grants_nothing_to_a_stranger(ged) -> None:
    doc_id = _org_doc(ged, access_level="write")

    ged.as_user(STRANGER, STRANGER_EMAIL)
    statuses = _read_paths(ged, doc_id)
    assert statuses["get"] == 403
    assert statuses["load"] == 403
    assert statuses["versions"] == 403
    assert statuses["layers"] == 403


def test_inactive_membership_grants_nothing(ged) -> None:
    doc_id = _org_doc(ged, access_level="write", membership_active=False)

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 403
    assert ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"] == []


def test_suspended_organisation_grants_nothing(ged) -> None:
    doc_id = _org_doc(ged, access_level="write", tenant_status="suspended")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 403
    assert ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"] == []


def test_trashed_document_is_unreachable_through_the_organisation(ged) -> None:
    doc_id = _org_doc(ged, access_level="write")

    ged.as_user(OWNER, OWNER_EMAIL)
    ged.client.delete(f"{STORAGE_PREFIX}/documents/{doc_id}")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 404
    assert ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"] == []


def test_unsharing_from_the_organisation_removes_access(ged) -> None:
    doc_id = _org_doc(ged, access_level="write")
    tenant_id = ged.scalar(
        "SELECT tenant_id FROM tenant_documents WHERE document_id = :id", id=doc_id
    )

    ged.as_user(OWNER, OWNER_EMAIL)
    response = ged.client.delete(
        f"/api/v1/tenant-documents/{tenant_id}/documents/{doc_id}"
    )
    assert response.status_code == 200, response.text

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 403


def test_direct_share_wins_over_the_organisation_share(ged) -> None:
    """Precedence stays owner → direct share → organisation."""
    doc_id = _org_doc(ged, access_level="write")
    ged.as_user(OWNER, OWNER_EMAIL)
    share = _share(ged, doc_id, GRANTEE_EMAIL, permission="view")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    # The direct (view) share is what the guard applies.
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 403

    ged.as_user(OWNER, OWNER_EMAIL)
    ged.client.delete(f"{SHARING_PREFIX}/shares/{share['share_id']}")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    # …and the organisation share takes over once it is gone.
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 200


def test_organisation_admin_level_grants_edit(ged) -> None:
    """``access_level='admin'`` is honoured as an editing share.

    The API only ever writes ``read``/``write``, but the column documents a
    third level: an existing ``admin`` row must not silently degrade to
    read-only.
    """
    doc_id = _org_doc(ged, access_level="admin", role="member")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 200


def test_organisation_admin_level_does_not_bypass_the_role(ged) -> None:
    """An ``admin`` share still needs the member to hold EDIT_DOCUMENTS."""
    doc_id = _org_doc(ged, access_level="admin", role="viewer")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.client.get(f"{STORAGE_PREFIX}/documents/{doc_id}").status_code == 200
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 403


def test_organisation_unknown_access_level_grants_nothing(ged) -> None:
    """An access level nobody produces must not fall back to read."""
    doc_id = _org_doc(ged, access_level="owner", role="admin")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert _read_paths(ged, doc_id)["get"] == 403
    assert ged.client.get(f"{SHARING_PREFIX}/shared-with-me").json()["data"]["documents"] == []


def test_api_refuses_to_create_an_admin_share(ged) -> None:
    """Only ``read`` and ``write`` can be created — ``admin`` is refused."""
    doc_id = _org_doc(ged, access_level="read")
    tenant_id = ged.scalar(
        "SELECT tenant_id FROM tenant_documents WHERE document_id = :id", id=doc_id
    )

    ged.as_user(OWNER, OWNER_EMAIL)
    response = ged.client.post(
        f"/api/v1/tenant-documents/{tenant_id}/share",
        json={"document_id": doc_id, "access_level": "admin"},
    )
    assert response.status_code == 400, response.text
    assert ged.scalar(
        "SELECT access_level FROM tenant_documents WHERE document_id = :id", id=doc_id
    ) == "read"


def test_can_access_endpoint_agrees_with_the_guard(ged) -> None:
    """``/can-access`` must not disagree with what the guard applies."""
    doc_id = _org_doc(ged, access_level="admin", role="member")
    tenant_id = ged.scalar(
        "SELECT tenant_id FROM tenant_documents WHERE document_id = :id", id=doc_id
    )

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    payload = ged.client.get(
        f"/api/v1/tenant-documents/{tenant_id}/can-access/{doc_id}"
    ).json()["data"]

    assert payload["has_access"] is True
    assert payload["can_view"] is True
    assert payload["can_edit"] is True
    # …and the guard really grants it.
    assert ged.client.post(
        f"{STORAGE_PREFIX}/documents/{doc_id}/versions",
        files={"file": ("v2.pdf", PDF_BYTES_V2, "application/pdf")},
    ).status_code == 200


def test_organisation_share_does_not_leak_into_search_or_listing(ged) -> None:
    """An organisation share stays out of the personal library and search."""
    _org_doc(ged, access_level="write")

    ged.as_user(GRANTEE, GRANTEE_EMAIL)
    assert ged.list_documents()["items"] == []
    assert ged.search_ids("contenu") == []
    assert ged.semantic("contenu")["results"] == []
