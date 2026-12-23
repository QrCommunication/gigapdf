"""
Organisation (tenant) shares — the single implementation of the access rule.

A document can be shared with an organisation (``TenantDocument``): every
**active member of an active organisation** then reaches it, with a level that
combines the share's ``access_level`` and the member's permissions.

The rule is the one already served by ``GET /tenant-documents/{id}/can-access/
{document_id}`` (the endpoint the product exposes to ask the question):

* reading requires an ACTIVE membership in an ACTIVE organisation **and** the
  ``VIEW_DOCUMENTS`` permission;
* editing requires ``EDIT_DOCUMENTS`` on top of a share whose ``access_level``
  is ``write`` **or** ``admin`` (the API only creates ``read``/``write``, but
  an existing ``admin`` row is honoured rather than silently downgraded);
* any other ``access_level`` grants nothing — no implicit read fallback.

This module exists so the access guard, ``/sharing/shared-with-me`` and
``PermissionService.check_access`` cannot drift apart: they all call it.

Deliberately NOT granted here: ownership and direct shares are evaluated
before this module by :mod:`app.services.sharing.access_guard`.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.database import StoredDocument, UserQuota
from app.models.tenant import (
    Tenant,
    TenantDocument,
    TenantMember,
    TenantPermission,
    TenantStatus,
)

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class OrganizationShare:
    """One document reached through an organisation, with its effective level.

    Attributes:
        document: The shared document row.
        tenant_id: Organisation that holds the share.
        permission: ``"view"`` or ``"edit"``.
        shared_at: When the document was shared with the organisation.
    """

    document: StoredDocument
    tenant_id: str
    permission: str
    shared_at: datetime | None


#: Share level → effective permission. ``admin`` is honoured as an editing
#: share (it is documented on the column and can exist on a row written by an
#: older version or by hand), but the API only ever creates ``read``/``write``.
#: An unknown level grants NOTHING: falling back to "view" would hand read
#: access to a row nobody meant to share.
_ACCESS_LEVELS: dict[str, str] = {"read": "view", "write": "edit", "admin": "edit"}


def _permission_for(membership: TenantMember, access_level: str) -> str | None:
    """Effective permission of *membership* on a share of level *access_level*.

    Returns ``"edit"``, ``"view"`` or ``None`` (no access). Reading needs
    ``VIEW_DOCUMENTS``; editing additionally needs ``EDIT_DOCUMENTS``.
    """
    permission = _ACCESS_LEVELS.get((access_level or "").strip().lower())
    if permission is None:
        return None
    if not membership.has_permission(TenantPermission.VIEW_DOCUMENTS):
        return None
    if permission == "edit" and not membership.has_permission(
        TenantPermission.EDIT_DOCUMENTS
    ):
        return "view"
    return permission


async def _active_memberships(
    db: AsyncSession, user_id: str
) -> list[TenantMember]:
    """Active memberships of *user_id* in ACTIVE organisations.

    Returns an empty list for a caller with no quota row (an account that
    never used the product has no organisation membership).
    """
    quota_id = (
        await db.execute(select(UserQuota.id).where(UserQuota.user_id == user_id))
    ).scalar_one_or_none()
    if quota_id is None:
        return []

    rows = (
        await db.execute(
            select(TenantMember)
            .join(Tenant, Tenant.id == TenantMember.tenant_id)
            .where(
                TenantMember.user_id == quota_id,
                TenantMember.is_active,
                Tenant.status == TenantStatus.ACTIVE,
            )
        )
    ).scalars().all()
    return list(rows)


async def organization_permission(
    db: AsyncSession, document_id: str, user_id: str
) -> str | None:
    """Permission *user_id* holds on *document_id* through an organisation.

    Returns ``"edit"``, ``"view"`` or ``None``. When the document is shared
    with several of the caller's organisations, the best level wins.

    Trashed documents never match: a share must not outlive the document's
    presence in the active space (the callers filter on ``is_deleted`` too —
    this is defence in depth).
    """
    memberships = await _active_memberships(db, user_id)
    if not memberships:
        return None

    by_tenant = {membership.tenant_id: membership for membership in memberships}
    shares = (
        await db.execute(
            select(TenantDocument)
            .join(StoredDocument, StoredDocument.id == TenantDocument.document_id)
            .where(
                TenantDocument.document_id == document_id,
                TenantDocument.tenant_id.in_(list(by_tenant)),
                ~StoredDocument.is_deleted,
            )
        )
    ).scalars().all()

    best: str | None = None
    for share in shares:
        permission = _permission_for(by_tenant[share.tenant_id], share.access_level)
        if permission == "edit":
            return "edit"
        if permission == "view":
            best = "view"
    return best


async def organization_shares(db: AsyncSession, user_id: str) -> list[OrganizationShare]:
    """Every non-trashed document *user_id* reaches through an organisation."""
    memberships = await _active_memberships(db, user_id)
    if not memberships:
        return []

    by_tenant = {membership.tenant_id: membership for membership in memberships}
    rows = (
        await db.execute(
            select(TenantDocument, StoredDocument)
            .join(StoredDocument, StoredDocument.id == TenantDocument.document_id)
            .where(
                TenantDocument.tenant_id.in_(list(by_tenant)),
                ~StoredDocument.is_deleted,
                StoredDocument.owner_id != user_id,
            )
        )
    ).all()

    shares: list[OrganizationShare] = []
    for share, document in rows:
        permission = _permission_for(by_tenant[share.tenant_id], share.access_level)
        if permission is None:
            continue
        shares.append(
            OrganizationShare(
                document=document,
                tenant_id=str(share.tenant_id),
                permission=permission,
                shared_at=share.added_at,
            )
        )
    return shares


async def organization_share_in_folder_subtree(
    db: AsyncSession, folder_ids, user_id: str
) -> bool:
    """True when an organisation share gives *user_id* a document in *folder_ids*."""
    memberships = await _active_memberships(db, user_id)
    if not memberships:
        return False

    by_tenant = {membership.tenant_id: membership for membership in memberships}
    rows = (
        await db.execute(
            select(TenantDocument.access_level, TenantDocument.tenant_id)
            .join(StoredDocument, StoredDocument.id == TenantDocument.document_id)
            .where(
                TenantDocument.tenant_id.in_(list(by_tenant)),
                StoredDocument.folder_id.in_(folder_ids),
                ~StoredDocument.is_deleted,
            )
        )
    ).all()

    return any(
        _permission_for(by_tenant[tenant_id], access_level) is not None
        for access_level, tenant_id in rows
    )
