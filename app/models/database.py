"""
SQLAlchemy database models for persistent storage.

Provides database models for documents, versions, users, and quotas.
"""

from datetime import datetime
from decimal import Decimal
from typing import Optional
from uuid import uuid4

# pgvector SQLAlchemy column type (provided by the `vector` extension,
# migration 019). Imported lazily-tolerant: the model is only used by the
# semantic-search path; environments that never import pgvector still load
# the rest of the models. See app/services/embeddings.py.
from pgvector.sqlalchemy import Vector
from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    literal_column,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, backref, mapped_column, relationship

# Embedding dimensionality — must match EmbeddingService.DIMENSION
# (intfloat/multilingual-e5-small = 384) and the vector(384) column in
# migration 019_add_semantic_search.
EMBEDDING_DIMENSION = 384


# ── Full-text search folding ─────────────────────────────────────────────
#
# Search must not depend on how the user typed an accent, a ligature or a
# diacritic: « resiliation » finds « résiliation », « oeuvre » finds « œuvre »,
# « αθηνα » finds « Αθήνα ». The SAME folding is applied to the indexed
# material (the expression of the GIN index below) and to the query
# (app/api/v1/storage.py): if the two ever diverge, a search silently stops
# matching.
#
# Only PostgreSQL built-ins are used — ``lower``, ``replace`` and
# ``translate`` are all IMMUTABLE, so the expression is legal in an index and
# needs no extension (``unaccent`` would require a superuser to create).
#
# Coverage: Latin-1, Latin Extended-A, Latin Extended Additional (Vietnamese),
# the Greek tonos/dialytika letters AND their variant letterforms, the
# Cyrillic letters that are a base letter plus a diacritic or an archaic
# variant (ѐ ѝ ѳ), and the Latin letters that have a stable ASCII form without
# being accents (þ→th, ð→d, ə→e). Ligatures are expanded, not dropped.
#
# What stays out: transliteration ACROSS scripts — Latin « athina » does not
# find Greek « Αθήνα », and a Cyrillic « но » does not answer the query « no ».
# That is a deliberate refusal, not a gap: folding every script to Latin makes
# short common words collide across languages (see
# tests/integration/api/test_ged_search_audit.py::test_cross_script_transliteration_is_not_applied,
# which pins the collision that makes it unsafe). A full Unicode fold would
# also need the ``unaccent`` extension — see migration
# 032_ged_search_index_without_rewrite.
_FOLD_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("þ", "th"),
    ("œ", "oe"),
    ("æ", "ae"),
    ("ß", "ss"),
    ("ﬁ", "fi"),
    ("ﬂ", "fl"),
    ("ﬀ", "ff"),
    ("ﬃ", "ffi"),
    ("ﬄ", "ffl"),
    ("ĳ", "ij"),
)

_ACCENT_FOLD: dict[str, str] = {}
for _base, _accented in {
    # Latin-1 + Latin Extended-A
    "a": "àâäáãåāăą",
    "c": "çćĉċč",
    "d": "ďđð",
    "e": "èéêëēĕėęěə",
    "g": "ĝğġģ",
    "h": "ĥħ",
    "i": "ìíîïĩīĭįı",
    "j": "ĵ",
    "k": "ķ",
    "l": "ĺļľł",
    "n": "ñńņňŋ",
    "o": "òóôöõōŏőø",
    "r": "ŕŗř",
    "s": "śŝşš",
    "t": "ţťŧ",
    "u": "ùúûüũūŭůűų",
    "w": "ŵ",
    "y": "ýÿŷ",
    "z": "źżž",
    # Greek — tonos / dialytika, the final sigma, and the variant letterforms
    # (ϐ ϑ ϕ ϖ ϰ ϱ ϵ are the same letters in another shape, not accents)
    "α": "ά",
    "β": "ϐ",
    "ε": "έϵ",
    "η": "ή",
    "θ": "ϑ",
    "ι": "ίϊΐ",
    "κ": "ϰ",
    "ο": "ό",
    "π": "ϖ",
    "ρ": "ϱ",
    "υ": "ύϋΰ",
    "φ": "ϕ",
    "ω": "ώ",
    "σ": "ς",
    # Cyrillic — base letter + diacritic
    "а": "ӑ",
    "г": "ѓ",
    "е": "ёӗѐ",
    "и": "ѝ",
    "к": "ќ",
    "о": "ӧ",
    "с": "ѕ",
    "у": "ўӱ",
    "ф": "ѳ",
    "і": "ї",
}.items():
    for _character in _accented:
        _ACCENT_FOLD[_character] = _base

for _base, _accented in {
    # Latin Extended Additional (Vietnamese)
    "a": "ạảấầẩẫậắằẳẵặ",
    "e": "ẹẻẽếềểễệ",
    "i": "ỉị",
    "o": "ọỏốồổỗộớờởỡợ",
    "u": "ụủứừửữự",
    "y": "ỳỵỷỹỿ",
}.items():
    for _character in _accented:
        _ACCENT_FOLD[_character] = _base

#: Characters folded by the search index, in the order ``translate`` maps them.
ACCENTED_LETTERS = "".join(_ACCENT_FOLD)
#: Their unaccented counterpart — same length, aligned position by position.
UNACCENTED_LETTERS = "".join(_ACCENT_FOLD.values())
#: Ligatures expanded before the accent folding (``replace`` can widen, ``translate`` cannot).
FOLD_REPLACEMENTS = _FOLD_REPLACEMENTS

#: What is indexed: the document name and its extracted text.
SEARCH_MATERIAL_SQL = "coalesce(name, '') || ' ' || coalesce(extracted_text, '')"


def fold_sql(source_sql: str) -> str:
    """SQL that folds case, ligatures and accents of *source_sql*."""
    expression = f"lower({source_sql})"
    for accented, plain in _FOLD_REPLACEMENTS:
        expression = f"replace({expression}, '{accented}', '{plain}')"
    return f"translate({expression}, '{ACCENTED_LETTERS}', '{UNACCENTED_LETTERS}')"


#: Expression of the GIN index that serves full-text search. It is a FUNCTIONAL
#: index (no stored generated column): see migration
#: 032_ged_search_index_without_rewrite, which builds it CONCURRENTLY instead
#: of rewriting the table.
SEARCH_VECTOR_EXPRESSION = f"to_tsvector('simple', {fold_sql(SEARCH_MATERIAL_SQL)})"


def _db_cascaded_backref(name: str):
    """Backref for a child whose FK to stored_documents is ON DELETE CASCADE.

    ``passive_deletes="all"`` leaves the children entirely to PostgreSQL, even
    when they are loaded in the session (``True`` still nulls loaded ones).
    With the default cascade, ``session.delete(document)`` first set their FK
    to NULL: a 500 on NOT NULL columns (document_layers,
    document_share_invitations) whenever a document was permanently deleted
    or purged from the trash, and orphan rows on nullable ones
    (share_notifications, activity_logs).
    """
    return backref(name, passive_deletes="all")

class Base(DeclarativeBase):
    """Base class for all database models."""

    pass


class StoredDocument(Base):
    """
    Persistent document storage.

    Stores documents that users save for later access,
    with versioning support.
    """

    __tablename__ = "stored_documents"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    owner_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    folder_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), ForeignKey("folders.id", ondelete="SET NULL"), nullable=True
    )
    page_count: Mapped[int] = mapped_column(Integer, default=0)
    current_version: Mapped[int] = mapped_column(Integer, default=1)
    file_size_bytes: Mapped[int] = mapped_column(Integer, default=0)
    mime_type: Mapped[str] = mapped_column(String(100), default="application/pdf")
    # Original uploaded format/extension (lowercase, e.g. "pdf", "docx", "png").
    # NULL/"pdf" means a regular PDF document (back-compatible default). The
    # stored S3 bytes are kept in this format; export converts on demand.
    original_format: Mapped[str | None] = mapped_column(
        String(32),
        nullable=True,
        comment="Original uploaded file format/extension (lowercase); NULL/'pdf' = PDF",
    )
    tags: Mapped[dict | None] = mapped_column(JSON, default=list)
    metadata_cache: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    thumbnail_path: Mapped[str | None] = mapped_column(
        String(500), nullable=True, comment="S3 key of the document thumbnail (thumbnails/ prefix)"
    )
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    # Which storage counter holds this document: the organization charged when
    # it entered the active set (upload, duplicate, restore), NULL = the
    # owner's personal quota. Frees and size changes move THIS counter, even if
    # the owner has left or joined an organization since. RESTRICT: deleting
    # an organization must first hand its documents over (quota_service).
    quota_tenant_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("tenants.id", ondelete="RESTRICT"),
        nullable=True,
        index=True,
        comment="Organization whose storage counter holds the document; NULL = personal quota",
    )
    # Full-text search material — deferred: never loaded by list queries
    # (extracted_text can be up to 500k characters).
    extracted_text: Mapped[str | None] = mapped_column(
        Text,
        nullable=True,
        deferred=True,
        comment="Plain text extracted from the PDF (search material, max 500k chars)",
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    # Relationships
    versions: Mapped[list["DocumentVersion"]] = relationship(
        "DocumentVersion", back_populates="document", cascade="all, delete-orphan"
    )
    folder: Mapped[Optional["Folder"]] = relationship("Folder", back_populates="documents")
    tenant_shares: Mapped[list["TenantDocument"]] = relationship(
        "TenantDocument", back_populates="document", cascade="all, delete-orphan"
    )

    __table_args__ = (
        Index("idx_stored_documents_owner", "owner_id"),
        Index("idx_stored_documents_folder", "folder_id"),
        Index("idx_stored_documents_deleted", "is_deleted"),
        Index("idx_stored_documents_deleted_at", "deleted_at"),
        Index(
            "idx_stored_documents_search_folded",
            literal_column(SEARCH_VECTOR_EXPRESSION),
            postgresql_using="gin",
        ),
    )


class RateLimitWindow(Base):
    """Shared fixed-window counter for the anonymous public rate limits.

    Used only when Redis is unreachable (see ``app.middleware.rate_limiter``):
    the process-local fallback would give every worker its own budget, so N
    workers would allow N × limit. PostgreSQL is healthy during a Redis
    outage, and one atomic ``INSERT … ON CONFLICT DO UPDATE`` per call makes
    the budget exact whatever the number of workers.

    Rows are tiny and short-lived; expired windows are purged opportunistically
    by :class:`app.core.rate_limit_db.DatabaseRateLimiter`.
    """

    __tablename__ = "rate_limit_windows"

    bucket_key: Mapped[str] = mapped_column(String(255), primary_key=True)
    window_start: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), nullable=False
    )
    hits: Mapped[int] = mapped_column(Integer, nullable=False, default=0)

    __table_args__ = (Index("idx_rate_limit_windows_start", "window_start"),)


class DocumentVersion(Base):
    """
    Document version for history tracking.

    Each save creates a new version, allowing rollback.
    """

    __tablename__ = "document_versions"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    version_number: Mapped[int] = mapped_column(Integer, nullable=False)
    file_path: Mapped[str] = mapped_column(String(500), nullable=False)
    file_size_bytes: Mapped[int] = mapped_column(Integer, default=0)
    file_hash: Mapped[str] = mapped_column(String(64), nullable=False)  # SHA-256
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_by: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # Encryption fields for AES-256-GCM at rest encryption
    encryption_key: Mapped[str | None] = mapped_column(
        Text, nullable=True, comment="Base64-encoded encrypted DEK for this version"
    )
    is_encrypted: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False, comment="Whether document is encrypted at rest"
    )

    # Relationships
    document: Mapped["StoredDocument"] = relationship(
        "StoredDocument", back_populates="versions"
    )

    __table_args__ = (
        Index("idx_document_versions_document", "document_id"),
        Index("idx_document_versions_number", "document_id", "version_number", unique=True),
    )


class Folder(Base):
    """
    Folder for organizing documents.

    Supports nested folder hierarchy.
    """

    __tablename__ = "folders"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    owner_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    parent_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), ForeignKey("folders.id", ondelete="CASCADE"), nullable=True
    )
    path: Mapped[str] = mapped_column(String(1000), default="/")  # Materialized path
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    # Relationships
    documents: Mapped[list["StoredDocument"]] = relationship(
        "StoredDocument", back_populates="folder"
    )
    children: Mapped[list["Folder"]] = relationship(
        "Folder", back_populates="parent", cascade="all, delete-orphan"
    )
    parent: Mapped[Optional["Folder"]] = relationship(
        "Folder", back_populates="children", remote_side=[id]
    )

    __table_args__ = (
        Index("idx_folders_owner", "owner_id"),
        Index("idx_folders_parent", "parent_id"),
    )


class UserQuota(Base):
    """
    Storage and API quota tracking per user.

    Free tier:
    - Storage: 5GB
    - API calls: 1000/month
    """

    __tablename__ = "user_quotas"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    user_id: Mapped[str] = mapped_column(String(255), unique=True, nullable=False, index=True)
    email: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Storage quotas
    storage_used_bytes: Mapped[int] = mapped_column(BigInteger, default=0)
    storage_limit_bytes: Mapped[int] = mapped_column(
        BigInteger, default=5 * 1024 * 1024 * 1024  # 5GB free tier
    )
    document_count: Mapped[int] = mapped_column(Integer, default=0)
    # 1000 documents = free plan limit (aligned with quota_service.PLANS["free"]
    # and apps/admin/scripts/seed-plans.ts — raised from 100 to 1000 in
    # migration 021_free_doc_1000)
    document_limit: Mapped[int] = mapped_column(Integer, default=1000)

    # API call quotas (monthly)
    api_calls_used: Mapped[int] = mapped_column(Integer, default=0)
    api_calls_limit: Mapped[int] = mapped_column(Integer, default=1000)  # 1000/month free
    api_calls_reset_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # Plan info
    plan_type: Mapped[str] = mapped_column(
        String(20), default="free"  # free, pro, enterprise
    )
    plan_expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Stripe subscription fields
    stripe_customer_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True, unique=True, index=True
    )
    stripe_subscription_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    subscription_status: Mapped[str] = mapped_column(
        String(50), default="none"  # none, active, canceled, past_due, trialing, incomplete
    )
    current_period_end: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    cancel_at_period_end: Mapped[bool] = mapped_column(Boolean, default=False)

    # Trial period fields
    trial_start_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    trial_ends_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    has_used_trial: Mapped[bool] = mapped_column(Boolean, default=False)

    # Account suspension (for payment failures)
    is_suspended: Mapped[bool] = mapped_column(Boolean, default=False)
    suspended_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    suspension_reason: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Payment failure tracking
    payment_failed_count: Mapped[int] = mapped_column(Integer, default=0)
    last_payment_failed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    # Relationships
    tenant_memberships: Mapped[list["TenantMember"]] = relationship(
        "TenantMember", back_populates="user", cascade="all, delete-orphan"
    )


class DocumentShareInvitation(Base):
    """
    Document share invitation for email-based sharing workflow.

    When a user shares a document by email, an invitation is created.
    The invitee can accept or decline the invitation.
    """

    __tablename__ = "document_share_invitations"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    inviter_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    invitee_email: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    invitee_user_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True, index=True  # Populated when user accepts/is found
    )
    token: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    permission: Mapped[str] = mapped_column(
        String(20), default="edit"  # view, edit (default is edit per user request)
    )
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str] = mapped_column(
        String(20), default="pending"  # pending, accepted, declined, revoked, expired
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)
    responded_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # Relationships
    document: Mapped["StoredDocument"] = relationship(
        "StoredDocument", backref=_db_cascaded_backref("share_invitations")
    )
    shares: Mapped[list["DocumentShare"]] = relationship(
        "DocumentShare", back_populates="invitation"
    )

    __table_args__ = (
        Index("idx_share_invitations_document", "document_id"),
        Index("idx_share_invitations_inviter", "inviter_id"),
        Index("idx_share_invitations_invitee_email", "invitee_email"),
        Index("idx_share_invitations_invitee_user", "invitee_user_id"),
        Index("idx_share_invitations_status", "status"),
        Index("idx_share_invitations_token", "token", unique=True),
    )


class ShareNotification(Base):
    """
    In-app notifications for sharing events.

    Notifies users about share invitations, acceptances, revocations, etc.
    """

    __tablename__ = "share_notifications"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    user_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    notification_type: Mapped[str] = mapped_column(
        String(50), nullable=False
        # Types: share_invitation, share_accepted, share_declined, share_revoked, permission_changed
    )
    document_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=True,
    )
    share_invitation_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("document_share_invitations.id", ondelete="SET NULL"),
        nullable=True,
    )
    title: Mapped[str] = mapped_column(String(255), nullable=False)
    message: Mapped[str | None] = mapped_column(Text, nullable=True)
    extra_data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    is_read: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # Relationships
    document: Mapped[Optional["StoredDocument"]] = relationship(
        "StoredDocument", backref=_db_cascaded_backref("share_notifications")
    )
    invitation: Mapped[Optional["DocumentShareInvitation"]] = relationship(
        "DocumentShareInvitation", backref="notifications"
    )

    __table_args__ = (
        Index("idx_share_notifications_user", "user_id"),
        Index("idx_share_notifications_read", "is_read"),
        Index("idx_share_notifications_created", "created_at"),
        Index("idx_share_notifications_user_unread", "user_id", "is_read"),
    )


class DocumentShare(Base):
    """
    Document sharing permissions.

    Allows sharing documents with other users.
    Supports both direct shares and shares created via invitation workflow.
    """

    __tablename__ = "document_shares"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    shared_with_user_id: Mapped[str | None] = mapped_column(
        String(255), nullable=True  # NULL for public link
    )
    share_token: Mapped[str | None] = mapped_column(
        String(64), nullable=True, unique=True  # For public links
    )
    permission: Mapped[str] = mapped_column(
        String(20), default="edit"  # view, edit (default changed to edit)
    )
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_by: Mapped[str] = mapped_column(String(255), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # New fields for enhanced sharing workflow
    status: Mapped[str] = mapped_column(
        String(20), default="active"  # active, revoked
    )
    invitation_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("document_share_invitations.id", ondelete="SET NULL"),
        nullable=True,
    )
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    revoked_by: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Relationships
    invitation: Mapped[Optional["DocumentShareInvitation"]] = relationship(
        "DocumentShareInvitation", back_populates="shares"
    )

    __table_args__ = (
        Index("idx_document_shares_document", "document_id"),
        Index("idx_document_shares_user", "shared_with_user_id"),
        Index("idx_document_shares_token", "share_token"),
        Index("idx_document_shares_status", "status"),
    )


class AsyncJob(Base):
    """
    Async job tracking for long-running operations.

    Tracks OCR, export, merge, split jobs.
    """

    __tablename__ = "async_jobs"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    celery_task_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    job_type: Mapped[str] = mapped_column(
        String(50), nullable=False  # ocr, export, merge, split, upload
    )
    status: Mapped[str] = mapped_column(
        String(20), default="pending"  # pending, processing, completed, failed, cancelled
    )
    progress: Mapped[float] = mapped_column(Float, default=0.0)
    document_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), nullable=True
    )
    owner_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    input_params: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    result: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    error_code: Mapped[str | None] = mapped_column(String(50), nullable=True)
    error_message: Mapped[str | None] = mapped_column(Text, nullable=True)
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    __table_args__ = (
        Index("idx_async_jobs_owner", "owner_id"),
        Index("idx_async_jobs_status", "status"),
        Index("idx_async_jobs_type", "job_type"),
    )


class CollaborationSession(Base):
    """
    Real-time collaboration session tracking.
    """

    __tablename__ = "collaboration_sessions"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), nullable=False, index=True
    )
    user_id: Mapped[str] = mapped_column(String(255), nullable=False)
    user_name: Mapped[str] = mapped_column(String(255), nullable=False)
    user_color: Mapped[str] = mapped_column(String(7), default="#3B82F6")  # Hex color
    socket_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    cursor_page: Mapped[int | None] = mapped_column(Integer, nullable=True)
    cursor_x: Mapped[float | None] = mapped_column(Float, nullable=True)
    cursor_y: Mapped[float | None] = mapped_column(Float, nullable=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    joined_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    last_seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    __table_args__ = (
        Index("idx_collab_sessions_document", "document_id"),
        Index("idx_collab_sessions_active", "document_id", "is_active"),
    )


class ElementLock(Base):
    """
    Element lock for collaborative editing.

    Prevents concurrent edits to the same element.
    """

    __tablename__ = "element_locks"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), nullable=False, index=True
    )
    element_id: Mapped[str] = mapped_column(UUID(as_uuid=False), nullable=False)
    locked_by_user_id: Mapped[str] = mapped_column(String(255), nullable=False)
    locked_by_session_id: Mapped[str] = mapped_column(UUID(as_uuid=False), nullable=False)
    locked_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), nullable=False)

    __table_args__ = (
        Index("idx_element_locks_document", "document_id"),
        Index("idx_element_locks_element", "document_id", "element_id", unique=True),
    )


class Plan(Base):
    """
    Subscription plan definition.

    Stores all plan configurations including pricing, limits, and features.
    Allows dynamic plan management via admin panel.
    """

    __tablename__ = "plans"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    slug: Mapped[str] = mapped_column(String(50), unique=True, nullable=False)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    # Pricing
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=0)
    currency: Mapped[str] = mapped_column(String(3), default="EUR")
    interval: Mapped[str] = mapped_column(String(10), default="month")  # month, year
    stripe_product_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    stripe_price_id: Mapped[str | None] = mapped_column(String(255), nullable=True)
    stripe_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    # Limits
    storage_limit_bytes: Mapped[int] = mapped_column(
        BigInteger, default=5 * 1024 * 1024 * 1024  # 5GB
    )
    api_calls_limit: Mapped[int] = mapped_column(Integer, default=1000)
    document_limit: Mapped[int] = mapped_column(Integer, default=100)

    # Tenant/Enterprise plan settings
    is_tenant_plan: Mapped[bool] = mapped_column(Boolean, default=False)
    max_members: Mapped[int] = mapped_column(Integer, default=1)  # For tenant plans
    linked_tenant_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), nullable=True, index=True
    )  # If set, plan is exclusive to this tenant (private plan)

    # Features (JSON for flexibility)
    features: Mapped[dict | None] = mapped_column(JSON, nullable=True)

    # Status and display
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    is_popular: Mapped[bool] = mapped_column(Boolean, default=False)
    display_order: Mapped[int] = mapped_column(Integer, default=0)
    cta_text: Mapped[str] = mapped_column(String(50), default="Get Started")

    # Trial settings
    trial_days: Mapped[int | None] = mapped_column(Integer, nullable=True)

    # Timestamps
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    # Relationships
    tenants: Mapped[list["Tenant"]] = relationship(
        "Tenant", back_populates="plan", foreign_keys="Tenant.plan_id"
    )

    __table_args__ = (
        Index("idx_plans_slug", "slug", unique=True),
        Index("idx_plans_active", "is_active"),
        Index("idx_plans_order", "display_order"),
        Index("idx_plans_tenant", "is_tenant_plan"),
        Index("idx_plans_linked_tenant", "linked_tenant_id"),
    )


class ActivityLog(Base):
    """
    Activity log for document audit trail.

    Tracks all actions performed on documents for audit purposes.
    Only users with access to the document can view its activity history.
    """

    __tablename__ = "activity_logs"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )

    # Document reference (nullable for tenant-level actions)
    document_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=True,
        index=True,
    )

    # Who performed the action
    user_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    user_email: Mapped[str | None] = mapped_column(String(255), nullable=True)
    user_name: Mapped[str | None] = mapped_column(String(255), nullable=True)

    # Action details
    action: Mapped[str] = mapped_column(
        String(50), nullable=False, index=True
    )  # create, view, download, edit, rename, delete, share, unshare, export, restore

    # Resource type
    resource_type: Mapped[str] = mapped_column(
        String(50), default="document"
    )  # document, folder, tenant, user

    # Additional data (JSON for flexibility)
    extra_data: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    # Examples:
    # - rename: {"old_name": "...", "new_name": "..."}
    # - share: {"shared_with": "email@...", "permission": "view"}
    # - export: {"format": "pdf", "pages": "1-5"}
    # - edit: {"changes": [...], "version": 2}

    # IP and user agent for security audits
    ip_address: Mapped[str | None] = mapped_column(String(45), nullable=True)
    user_agent: Mapped[str | None] = mapped_column(String(500), nullable=True)

    # Tenant context (for tenant-level audit)
    tenant_id: Mapped[str | None] = mapped_column(
        UUID(as_uuid=False), nullable=True, index=True
    )

    # Timestamp
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    # Relationships
    document: Mapped[Optional["StoredDocument"]] = relationship(
        "StoredDocument", backref=_db_cascaded_backref("activity_logs")
    )

    __table_args__ = (
        Index("idx_activity_logs_document", "document_id"),
        Index("idx_activity_logs_user", "user_id"),
        Index("idx_activity_logs_action", "action"),
        Index("idx_activity_logs_created", "created_at"),
        Index("idx_activity_logs_tenant", "tenant_id"),
        Index("idx_activity_logs_document_created", "document_id", "created_at"),
    )


class BackupRun(Base):
    """Execution journal for scheduled and manual backup operations."""

    __tablename__ = "backup_runs"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    run_type: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    status: Mapped[str] = mapped_column(String(20), nullable=False, index=True)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    filename: Mapped[str | None] = mapped_column(String(255), nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    destination: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    details: Mapped[str | None] = mapped_column(Text, nullable=True)


class S3BandwidthMonth(Base):
    """Download volume and storage inventory for one UTC calendar month."""

    __tablename__ = "s3_bandwidth_months"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    period: Mapped[str] = mapped_column(String(7), nullable=False, unique=True, index=True)
    storage_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    downloaded_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )


class S3BandwidthUserMonth(Base):
    """Download volume for one user and one UTC calendar month."""

    __tablename__ = "s3_bandwidth_user_months"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    period: Mapped[str] = mapped_column(String(7), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(255), nullable=False, index=True)
    downloaded_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )
    __table_args__ = (
        UniqueConstraint("period", "user_id", name="uq_s3_bandwidth_user_period"),
    )


class S3AccessLogFile(Base):
    """Access-log object processed exactly once by the bandwidth collector."""

    __tablename__ = "s3_access_log_files"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    object_key: Mapped[str] = mapped_column(String(1024), nullable=False, unique=True, index=True)
    downloaded_bytes: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    request_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    processed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )


class InfrastructureMetric(Base):
    """
    Infrastructure metrics for monitoring dashboard.

    Stores periodic snapshots of system performance (CPU, RAM, Disk, S3, Network).
    Collected every 15 minutes by Celery task, retained for 12 months.
    """

    __tablename__ = "infrastructure_metrics"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    recorded_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False, unique=True
    )

    # CPU metrics
    cpu_percent: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Memory metrics
    memory_used_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    memory_total_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    # Disk metrics
    disk_used_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    disk_total_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    # S3 metrics
    s3_objects_count: Mapped[int | None] = mapped_column(Integer, nullable=True)
    s3_total_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    # Network metrics
    network_rx_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    network_tx_bytes: Mapped[int | None] = mapped_column(BigInteger, nullable=True)

    __table_args__ = (
        Index("idx_infra_metrics_time", "recorded_at"),
    )


class OcrBlock(Base):
    """One OCR text block with its embedding for semantic search (#85).

    Each row is a contiguous chunk of OCR text (a word/line/paragraph block)
    extracted from a document page, with its bounding box in **PDF user-space
    coordinates** and a 384-d embedding (fastembed,
    ``intfloat/multilingual-e5-small``). Rows are scoped to a document via
    ``document_id`` (FK ON DELETE CASCADE) so deleting a document — or
    re-indexing it — drops the stale blocks.

    The text-to-vector embedding is computed server-side by
    ``EmbeddingService`` at ingest time; queries use pgvector cosine distance
    (``embedding <=> :qvec``) backed by the HNSW index from migration 019.
    """

    __tablename__ = "ocr_blocks"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=False,
    )
    page: Mapped[int] = mapped_column(Integer, nullable=False)
    # Bounding box in PDF user-space points (bottom-left origin), produced by
    # the TS OCR engine. Defaults to 0 when the source block carries no box.
    bbox_x: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    bbox_y: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    bbox_w: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    bbox_h: Mapped[float] = mapped_column(Float, default=0.0, nullable=False)
    text: Mapped[str] = mapped_column(Text, nullable=False)
    embedding: Mapped[list[float] | None] = mapped_column(
        Vector(EMBEDDING_DIMENSION), nullable=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )

    __table_args__ = (
        # B-tree drives the per-document re-index DELETE + page filtering.
        Index("idx_ocr_blocks_document_page", "document_id", "page"),
        # HNSW index for cosine ANN search. Declared here for ORM/metadata
        # parity; the actual index is created in migration 019 with the
        # vector_cosine_ops operator class (not expressible via Index args).
    )


class DocumentLayers(Base):
    """Per-document editor layer metadata (cross-session persistence).

    Stores an **opaque** blob describing the editor's user layers and the
    element→layer membership map for a single stored document, so the web
    editor can restore them on reload. The API treats ``data`` as opaque
    JSONB (shape ``{"layers": [...], "membership": {"<elementId>":
    "<layerId>"}}``) — it persists/returns it verbatim and does not enforce
    its internal schema.

    1:1 with :class:`StoredDocument` (``stored_document_id`` UNIQUE, FK
    ON DELETE CASCADE so the blob is dropped when the document is). Like
    ``stored_documents`` this table is **owner-scoped via the endpoints**
    (no RLS/tenant column); IDOR is closed by the storage router's
    ownership/access guard.
    """

    __tablename__ = "document_layers"

    id: Mapped[str] = mapped_column(
        UUID(as_uuid=False), primary_key=True, default=lambda: str(uuid4())
    )
    stored_document_id: Mapped[str] = mapped_column(
        UUID(as_uuid=False),
        ForeignKey("stored_documents.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    # Opaque editor-layers blob. JSONB so the column matches the migration and
    # supports future server-side querying without a schema change.
    data: Mapped[dict] = mapped_column(
        JSONB, nullable=False, default=dict, server_default="{}"
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=func.now(), onupdate=func.now(), nullable=False
    )

    # Relationship to the owning document (1:1).
    document: Mapped["StoredDocument"] = relationship(
        "StoredDocument", backref=_db_cascaded_backref("layers")
    )

    __table_args__ = (
        Index("idx_document_layers_stored_document", "stored_document_id"),
    )


# Import tenant models at the end to resolve forward references
# This ensures TenantDocument is registered when the mapper is configured
# Import api_key model to register it with the SQLAlchemy mapper
from app.models.api_key import ApiKey  # noqa: E402, F401
from app.models.tenant import Tenant, TenantDocument, TenantMember  # noqa: E402, F401
