"""Password hashing, HMAC-SHA256 bearer tokens, and FastAPI admin authentication dependencies."""

import base64
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, Optional

from fastapi import Header, HTTPException, status

from config import settings

PBKDF2_ITERATIONS = 120_000


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def hash_password(password: str) -> str:
    """Hashes a plaintext password using salted PBKDF2-HMAC-SHA256."""
    clean = password.strip()
    if not clean:
        return ""
    if clean.startswith("pbkdf2_sha256$"):
        return clean
    salt = secrets.token_hex(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256",
        clean.encode("utf-8"),
        salt.encode("utf-8"),
        PBKDF2_ITERATIONS,
    ).hex()
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${digest}"


def verify_password(plain_password: str, stored_hash: str) -> bool:
    """Verifies a plaintext password against a stored PBKDF2-HMAC-SHA256 hash in constant time."""
    if not stored_hash:
        return False
    clean = plain_password.strip()
    parts = stored_hash.split("$")
    if len(parts) == 4 and parts[0] == "pbkdf2_sha256":
        try:
            iterations = int(parts[1])
            salt = parts[2]
            expected = parts[3]
            computed = hashlib.pbkdf2_hmac(
                "sha256",
                clean.encode("utf-8"),
                salt.encode("utf-8"),
                iterations,
            ).hex()
            return hmac.compare_digest(computed, expected)
        except (ValueError, TypeError):
            return False
    return hmac.compare_digest(clean, stored_hash)


def _sign_hs256(signing_input: bytes, secret: str) -> bytes:
    return hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()


def create_access_token(
    *,
    email: str,
    role: str,
    user_id: str,
    name: str,
    ttl_seconds: Optional[int] = None,
) -> str:
    """Issues a compact HS256 JWT signed with `settings.AUTH_SECRET`."""
    now = int(time.time())
    exp = now + (ttl_seconds if ttl_seconds is not None else settings.TOKEN_TTL_SECONDS)
    header = {"alg": "HS256", "typ": "JWT"}
    payload = {
        "sub": email.strip().lower(),
        "uid": user_id,
        "name": name,
        "role": role,
        "iat": now,
        "exp": exp,
    }
    header_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
    sig_b64 = _b64url_encode(_sign_hs256(signing_input, settings.AUTH_SECRET))
    return f"{header_b64}.{payload_b64}.{sig_b64}"


def _verify_hs256_jwt(token: str, secret: str) -> Optional[Dict[str, Any]]:
    """Verifies an HS256 JWT signature and expiration against `secret`."""
    if not secret:
        return None
    parts = token.split(".")
    if len(parts) != 3:
        return None
    header_b64, payload_b64, sig_b64 = parts
    try:
        header = json.loads(_b64url_decode(header_b64))
        if header.get("alg") != "HS256":
            return None
        signing_input = f"{header_b64}.{payload_b64}".encode("ascii")
        expected_sig = _sign_hs256(signing_input, secret)
        provided_sig = _b64url_decode(sig_b64)
        if not hmac.compare_digest(expected_sig, provided_sig):
            return None
        payload = json.loads(_b64url_decode(payload_b64))
        exp = payload.get("exp")
        if exp is not None and int(exp) < int(time.time()):
            return None
        return payload
    except Exception:
        return None


def decode_bearer_token(authorization: Optional[str]) -> Optional[Dict[str, Any]]:
    """
    Parses and verifies an `Authorization: Bearer <token>` header against the platform
    signing secret (or optional `SUPABASE_JWT_SECRET`). Returns normalized claims or `None`.
    """
    if not authorization:
        return None
    scheme, _, token = authorization.strip().partition(" ")
    if scheme.lower() != "bearer" or not token.strip():
        return None
    raw_token = token.strip()

    # 1. Platform-issued HS256 token
    claims = _verify_hs256_jwt(raw_token, settings.AUTH_SECRET)
    if claims:
        return {
            "email": str(claims.get("sub", "")).lower(),
            "role": str(claims.get("role", "user")).lower(),
            "name": str(claims.get("name", "")),
            "uid": str(claims.get("uid", "")),
        }

    # 2. Optional Supabase HS256 JWT verification
    if settings.SUPABASE_JWT_SECRET:
        sb_claims = _verify_hs256_jwt(raw_token, settings.SUPABASE_JWT_SECRET)
        if sb_claims:
            email = str(sb_claims.get("email", "")).lower()
            user_meta = sb_claims.get("user_metadata") or {}
            app_meta = sb_claims.get("app_metadata") or {}
            raw_role = str(user_meta.get("role") or app_meta.get("role") or "user").lower()
            is_admin = (
                raw_role in {"admin", "administrator", "superuser", "operator"}
                or bool(user_meta.get("is_admin"))
                or (bool(settings.ADMIN_EMAIL) and email == settings.ADMIN_EMAIL)
            )
            return {
                "email": email,
                "role": "admin" if is_admin else "user",
                "name": str(user_meta.get("full_name") or user_meta.get("name") or email.split("@")[0]),
                "uid": str(sb_claims.get("sub", "")),
            }

    return None


def get_optional_principal(authorization: Optional[str] = Header(default=None)) -> Optional[Dict[str, Any]]:
    """FastAPI dependency returning verified token claims if present, else `None`."""
    return decode_bearer_token(authorization)


def require_admin(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    """FastAPI dependency enforcing a valid administrator Bearer token."""
    principal = decode_bearer_token(authorization)
    if principal is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Administrator authentication required.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    if principal.get("role") != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Administrator privileges required for this operation.",
        )
    return principal
