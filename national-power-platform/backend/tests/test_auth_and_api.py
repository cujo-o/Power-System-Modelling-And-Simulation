"""API integration and security tests for authentication, authorization, and model endpoints."""

import asyncio

import httpx

from main import app
from services.security import hash_password, verify_password


def test_password_hashing_never_stores_plaintext():
    hashed = hash_password("SuperSecret123!")
    assert hashed.startswith("pbkdf2_sha256$")
    assert "SuperSecret123!" not in hashed
    assert verify_password("SuperSecret123!", hashed) is True
    assert verify_password("WrongPassword", hashed) is False


def test_admin_endpoints_reject_unauthenticated_and_non_admin_callers(matpower_330kv: str):
    async def _run():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            # Health check is open
            assert (await client.get("/health")).status_code == 200

            # Admin endpoints reject unauthenticated requests
            assert (await client.get("/api/admin/requests")).status_code == 401
            assert (
                await client.post(
                    "/api/models/upload",
                    files={"file": ("case.m", matpower_330kv.encode("utf-8"), "text/plain")},
                )
            ).status_code == 401
            assert (await client.delete("/api/models/case.m")).status_code == 401

            # Bootstrap first user -> becomes approved admin and receives bearer token
            boot = await client.post(
                "/api/auth/request-access",
                json={
                    "full_name": "Root Admin",
                    "email": "root@ml4ps.edu.ng",
                    "institution": "FUT Minna",
                    "reason": "Platform Setup",
                    "password": "AdminPass!42",
                },
            )
            assert boot.status_code == 200
            boot_body = boot.json()
            assert "password" not in boot_body["record"]
            assert "password_hash" not in boot_body["record"]

            # Login returns a valid signed bearer token
            login_res = await client.post(
                "/api/auth/login",
                json={"email": "root@ml4ps.edu.ng", "password": "AdminPass!42"},
            )
            assert login_res.status_code == 200
            admin_token = login_res.json()["access_token"]
            admin_headers = {"Authorization": f"Bearer {admin_token}"}

            # Second caller attempting to self-escalate to admin/approved is forced to pending/user
            escalation = await client.post(
                "/api/auth/request-access",
                json={
                    "full_name": "Standard Researcher",
                    "email": "researcher@ml4ps.edu.ng",
                    "institution": "FUT Minna",
                    "reason": "Grid Studies",
                    "password": "UserPass!42",
                    "role": "admin",
                    "status": "approved",
                },
            )
            assert escalation.status_code == 200
            rec = escalation.json()["record"]
            assert rec["role"] == "user"
            assert rec["status"] == "pending"
            assert "password" not in rec

            # Admin lists requests and verifies zero password leakage
            req_list = await client.get("/api/admin/requests", headers=admin_headers)
            assert req_list.status_code == 200
            for item in req_list.json():
                assert "password" not in item
                assert "password_hash" not in item

            # Admin approves researcher as standard user
            approve = await client.patch(
                "/api/admin/requests/researcher@ml4ps.edu.ng",
                json={"status": "approved", "role": "user"},
                headers=admin_headers,
            )
            assert approve.status_code == 200
            assert approve.json()["record"]["status"] == "approved"

            # Approved researcher logs in and gets 403 on admin-only routes
            user_login = await client.post(
                "/api/auth/login",
                json={"email": "researcher@ml4ps.edu.ng", "password": "UserPass!42"},
            )
            assert user_login.status_code == 200
            user_headers = {"Authorization": f"Bearer {user_login.json()['access_token']}"}

            assert (await client.get("/api/admin/requests", headers=user_headers)).status_code == 403
            assert (
                await client.post(
                    "/api/models/upload",
                    files={"file": ("case.m", matpower_330kv.encode("utf-8"), "text/plain")},
                    headers=user_headers,
                )
            ).status_code == 403
            assert (await client.delete("/api/models/case.m", headers=user_headers)).status_code == 403

            # Admin can upload, simulate, and delete the model
            up = await client.post(
                "/api/models/upload",
                files={"file": ("nesi_mini.m", matpower_330kv.encode("utf-8"), "text/plain")},
                headers=admin_headers,
            )
            assert up.status_code == 200
            assert up.json()["buses"] == 4

            pf = await client.post("/api/simulations/power-flow", json={"tripped_lines": []})
            assert pf.status_code == 200
            assert pf.json()["converged"] is True

            delete_res = await client.delete("/api/models/nesi_mini.m", headers=admin_headers)
            assert delete_res.status_code == 200

    asyncio.run(_run())
