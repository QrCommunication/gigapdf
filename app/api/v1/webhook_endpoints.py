"""Authenticated management of signed outgoing document webhooks."""

from __future__ import annotations

import asyncio

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import get_settings
from app.core.database import get_db
from app.middleware.auth import AuthenticatedUser
from app.middleware.request_id import get_request_id
from app.models.webhook import WebhookDelivery, WebhookEndpoint
from app.schemas.responses.common import APIResponse, MetaInfo
from app.schemas.webhooks import (
    CreateWebhookEndpointRequest,
    CreateWebhookEndpointResponse,
    UpdateWebhookEndpointRequest,
    WebhookDeliveryResponse,
    WebhookEndpointResponse,
)
from app.services.webhook_service import (
    WebhookValidationError,
    generate_webhook_secret,
    resolve_webhook_url,
)
from app.utils.helpers import now_utc

router = APIRouter()
settings = get_settings()


def _meta() -> MetaInfo:
    return MetaInfo(request_id=get_request_id(), timestamp=now_utc())


def _endpoint_response(endpoint: WebhookEndpoint) -> WebhookEndpointResponse:
    return WebhookEndpointResponse(
        id=endpoint.id,
        name=endpoint.name,
        url=endpoint.url,
        events=endpoint.events,
        is_active=endpoint.is_active,
        created_at=endpoint.created_at,
        updated_at=endpoint.updated_at,
    )


async def _validate_url(url: str) -> None:
    try:
        await asyncio.to_thread(
            resolve_webhook_url,
            url,
            allow_http=not settings.is_production,
        )
    except WebhookValidationError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail={"code": "WEBHOOK_URL_INVALID", "message": str(exc)},
        ) from exc


async def _owned_endpoint(
    endpoint_id: str,
    user_id: str,
    db: AsyncSession,
) -> WebhookEndpoint:
    result = await db.execute(
        select(WebhookEndpoint).where(
            WebhookEndpoint.id == endpoint_id,
            WebhookEndpoint.user_id == user_id,
        )
    )
    endpoint = result.scalar_one_or_none()
    if endpoint is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail={"code": "WEBHOOK_ENDPOINT_NOT_FOUND", "message": "Webhook endpoint not found"},
        )
    return endpoint


@router.post(
    "/endpoints",
    response_model=APIResponse[CreateWebhookEndpointResponse],
    status_code=status.HTTP_201_CREATED,
    summary="Create an outgoing webhook endpoint",
)
async def create_webhook_endpoint(
    body: CreateWebhookEndpointRequest,
    user: AuthenticatedUser,
    db: AsyncSession = Depends(get_db),
) -> APIResponse[CreateWebhookEndpointResponse]:
    await _validate_url(body.url)
    secret, encrypted_secret = generate_webhook_secret()
    endpoint = WebhookEndpoint(
        user_id=user.user_id,
        name=body.name,
        url=body.url,
        secret_encrypted=encrypted_secret,
        events=body.events,
        is_active=body.is_active,
    )
    db.add(endpoint)
    await db.flush()
    await db.refresh(endpoint)
    return APIResponse(
        success=True,
        data=CreateWebhookEndpointResponse(
            endpoint=_endpoint_response(endpoint),
            secret=secret,
        ),
        meta=_meta(),
    )


@router.get(
    "/endpoints",
    response_model=APIResponse[list[WebhookEndpointResponse]],
    summary="List outgoing webhook endpoints",
)
async def list_webhook_endpoints(
    user: AuthenticatedUser,
    db: AsyncSession = Depends(get_db),
) -> APIResponse[list[WebhookEndpointResponse]]:
    result = await db.execute(
        select(WebhookEndpoint)
        .where(WebhookEndpoint.user_id == user.user_id)
        .order_by(WebhookEndpoint.created_at.desc())
    )
    return APIResponse(
        success=True,
        data=[_endpoint_response(endpoint) for endpoint in result.scalars().all()],
        meta=_meta(),
    )


@router.patch(
    "/endpoints/{endpoint_id}",
    response_model=APIResponse[WebhookEndpointResponse],
    summary="Update an outgoing webhook endpoint",
)
async def update_webhook_endpoint(
    endpoint_id: str,
    body: UpdateWebhookEndpointRequest,
    user: AuthenticatedUser,
    db: AsyncSession = Depends(get_db),
) -> APIResponse[WebhookEndpointResponse]:
    endpoint = await _owned_endpoint(endpoint_id, user.user_id, db)
    if body.url is not None:
        await _validate_url(body.url)
        endpoint.url = body.url
    if body.name is not None:
        endpoint.name = body.name
    if body.events is not None:
        endpoint.events = body.events
    if body.is_active is not None:
        endpoint.is_active = body.is_active
    endpoint.updated_at = now_utc()
    await db.flush()
    await db.refresh(endpoint)
    return APIResponse(success=True, data=_endpoint_response(endpoint), meta=_meta())


@router.delete(
    "/endpoints/{endpoint_id}",
    response_model=APIResponse[dict],
    summary="Delete an outgoing webhook endpoint",
)
async def delete_webhook_endpoint(
    endpoint_id: str,
    user: AuthenticatedUser,
    db: AsyncSession = Depends(get_db),
) -> APIResponse[dict]:
    endpoint = await _owned_endpoint(endpoint_id, user.user_id, db)
    await db.delete(endpoint)
    return APIResponse(
        success=True,
        data={"deleted_endpoint_id": endpoint_id},
        meta=_meta(),
    )


@router.get(
    "/deliveries",
    response_model=APIResponse[list[WebhookDeliveryResponse]],
    summary="List delivery outcomes without exposing event payloads",
)
async def list_webhook_deliveries(
    user: AuthenticatedUser,
    endpoint_id: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
) -> APIResponse[list[WebhookDeliveryResponse]]:
    conditions = [WebhookEndpoint.user_id == user.user_id]
    if endpoint_id is not None:
        conditions.append(WebhookDelivery.endpoint_id == endpoint_id)
    result = await db.execute(
        select(WebhookDelivery)
        .join(WebhookEndpoint, WebhookDelivery.endpoint_id == WebhookEndpoint.id)
        .where(*conditions)
        .order_by(WebhookDelivery.created_at.desc())
        .limit(limit)
    )
    deliveries = [
        WebhookDeliveryResponse(
            id=delivery.id,
            endpoint_id=delivery.endpoint_id,
            event=delivery.event_type,
            status=delivery.status,
            attempts=delivery.attempts,
            response_status=delivery.response_status,
            last_error=delivery.last_error,
            next_attempt_at=delivery.next_attempt_at,
            created_at=delivery.created_at,
            delivered_at=delivery.delivered_at,
        )
        for delivery in result.scalars().all()
    ]
    return APIResponse(success=True, data=deliveries, meta=_meta())
