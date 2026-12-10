"""Authentication and operator access-request endpoints."""

from datetime import datetime, timezone
from typing import Any, Dict, Optional

from fastapi import APIRouter, Depends, HTTPException, status

from config import settings
from models.schemas import AccessRequestPayload, AccessRequestUpdatePayload, UserLoginRequest
from services.security import (
    create_access_token,
    get_optional_principal,
    hash_password,
    require_admin,
    verify_password,
)

VALID_ROLES = {"admin", "user"}
VALID_STATUSES = {"pending", "approved", "rejected"}


def _sanitize_record(record: Dict[str, Any]) -> Dict[str, Any]:
    """Returns a public-safe view of an access request without any password material."""
    return {k: v for k, v in record.items() if k not in {"password", "password_hash"}}


def get_auth_router() -> APIRouter:
    """
    Builds the authentication and access-request router.

    Passwords are stored exclusively as salted PBKDF2-HMAC-SHA256 hashes and are
    stripped from every response. Administrative routes require a valid signed
    administrator Bearer token via `require_admin`.
    """
    router = APIRouter(tags=["Authentication"])

    # In-memory store keyed by lowercase email
    access_requests: Dict[str, Dict[str, Any]] = {}

    if settings.ADMIN_EMAIL and settings.ADMIN_PASSWORD:
        access_requests[settings.ADMIN_EMAIL] = {
            "id": "env-admin",
            "full_name": settings.ADMIN_EMAIL.split("@")[0],
            "email": settings.ADMIN_EMAIL,
            "institution": "FUT Minna (ML4PS)",
            "reason": "Platform Administrator",
            "password_hash": hash_password(settings.ADMIN_PASSWORD),
            "role": "admin",
            "status": "approved",
            "created_at": datetime.now(timezone.utc).isoformat(),
        }

    @router.post("/api/auth/request-access")
    def upsert_access_request(
        req: AccessRequestPayload,
        principal: Optional[Dict[str, Any]] = Depends(get_optional_principal),
    ):
        """
        Submits a new operator access request or updates an existing record.

        Self-registration always creates a `pending` researcher account unless the store
        is completely empty (initial platform bootstrap) or the caller presents a valid
        administrator Bearer token.
        """
        clean_email = req.email.strip().lower()
        if not clean_email or "@" not in clean_email:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Valid email is required.")

        existing = access_requests.get(clean_email)
        caller_is_admin = bool(principal and principal.get("role") == "admin")
        is_bootstrap_first = len(access_requests) == 0

        if caller_is_admin:
            resolved_role = req.role if req.role in VALID_ROLES else (existing["role"] if existing else "user")
            resolved_status = (
                req.status if req.status in VALID_STATUSES else (existing["status"] if existing else "pending")
            )
        elif is_bootstrap_first:
            resolved_role = "admin"
            resolved_status = "approved"
        else:
            # Never allow unauthenticated callers to escalate role or approve themselves
            resolved_role = existing["role"] if existing else "user"
            resolved_status = existing["status"] if existing else "pending"

        password_hash = (
            hash_password(req.password)
            if (req.password is not None and req.password.strip())
            else (existing.get("password_hash", "") if existing else "")
        )

        record = {
            "id": req.id or (existing["id"] if existing else f"req-{int(datetime.now(timezone.utc).timestamp() * 1000)}"),
            "full_name": req.full_name.strip() or clean_email.split("@")[0],
            "email": clean_email,
            "institution": req.institution.strip() or "Independent",
            "reason": req.reason.strip() or "Power System Simulation",
            "password_hash": password_hash,
            "role": resolved_role,
            "status": resolved_status,
            "created_at": req.created_at or (existing["created_at"] if existing else datetime.now(timezone.utc).isoformat()),
        }
        access_requests[clean_email] = record

        response: Dict[str, Any] = {"status": "ok", "record": _sanitize_record(record)}
        if is_bootstrap_first:
            response["access_token"] = create_access_token(
                email=record["email"],
                role=record["role"],
                user_id=record["id"],
                name=record["full_name"],
            )
            response["token_type"] = "bearer"
        return response

    @router.get("/api/admin/requests")
    def list_access_requests(_admin: Dict[str, Any] = Depends(require_admin)):
        """Returns sanitized operator access requests for authenticated administrators."""
        return [_sanitize_record(rec) for rec in access_requests.values()]

    @router.patch("/api/admin/requests/{email:path}")
    def update_access_request(
        email: str,
        update: AccessRequestUpdatePayload,
        _admin: Dict[str, Any] = Depends(require_admin),
    ):
        """Approves, rejects, or changes the role of an access request (admin only)."""
        clean_email = email.strip().lower()
        record = access_requests.get(clean_email)
        if not record:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Access request not found.")

        if update.role is not None:
            if update.role not in VALID_ROLES:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid role.")
            record["role"] = update.role

        if update.status is not None:
            if update.status not in VALID_STATUSES:
                raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Invalid status.")
            record["status"] = update.status

        return {"status": "ok", "record": _sanitize_record(record)}

    @router.post("/api/auth/login")
    def login(req: UserLoginRequest):
        """Authenticates an approved operator and issues a signed HS256 bearer token."""
        clean_email = req.email.strip().lower()
        record = access_requests.get(clean_email)

        if not record:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Account not found. Submit an access request first.",
            )

        if record["status"] == "pending":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your account request is pending administrator approval.",
            )

        if record["status"] != "approved":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Your account request was declined by an administrator.",
            )

        stored_hash = record.get("password_hash", "")
        if stored_hash and not verify_password(req.password, stored_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Incorrect password.",
            )

        token = create_access_token(
            email=record["email"],
            role=record["role"],
            user_id=record["id"],
            name=record["full_name"],
        )

        return {
            "status": "success",
            "access_token": token,
            "token_type": "bearer",
            "user": {
                "id": record["id"],
                "name": record["full_name"],
                "email": record["email"],
                "institution": record["institution"],
                "role": record["role"],
            },
        }

    return router
