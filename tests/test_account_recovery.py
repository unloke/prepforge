"""Getting back in: which ways are offered, a wrong email corrected, a link that expired."""
from __future__ import annotations

import ssl
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import update

from api_helpers import csrf_headers, register_user
from prepforge_chess.api.config import get_settings
from prepforge_chess.api.routers import auth
from prepforge_chess.storage import sa_tables as t


@pytest.fixture
def mails(monkeypatch):
    sent = []
    monkeypatch.setattr(auth, "_deliver_mail", lambda to, subject, body, settings: sent.append((to, subject, body)))
    return sent


def post(client, path, **body):
    return client.post(path, json=body, headers=csrf_headers(client))


def test_a_deployment_without_mail_offers_no_reset(client, monkeypatch):
    settings = get_settings()
    monkeypatch.setattr(settings, "env", "production")
    assert client.get("/api/auth/providers").json()["password_reset"] is False
    for key in ("smtp_host", "smtp_from", "public_base_url"):
        monkeypatch.setattr(settings, key, "set")
    assert client.get("/api/auth/providers").json()["password_reset"] is True


def test_a_mistyped_email_can_be_corrected(client, mails, monkeypatch):
    monkeypatch.setattr(get_settings(), "password_reset_dev_link", True)
    register_user(client, "tpyo@example.com")
    link = post(client, "/api/auth/password/forgot", email="tpyo@example.com").json()["dev_reset_token"]
    mails.clear()

    refused = post(client, "/api/auth/email", email="typo@example.com", current_password="wrong-password")
    assert (refused.status_code, refused.json()["detail"]) == (400, "current password is incorrect")
    changed = post(client, "/api/auth/email", email="Typo@Example.com", current_password="longpassword1")
    assert changed.status_code == 200, changed.text
    assert client.get("/api/auth/me").json()["email"] == "typo@example.com"
    assert [mail[0] for mail in mails] == ["tpyo@example.com"]
    # The link that went to the wrong address opens nothing now.
    assert post(client, "/api/auth/password/reset", token=link, password="newpassword1").status_code == 400
    with TestClient(client.app) as other:
        for email, status in (("tpyo@example.com", 401), ("typo@example.com", 200)):
            assert post(other, "/api/auth/login", email=email, password="longpassword1").status_code == status


def test_an_email_in_use_and_a_guest_are_refused(client, mails):
    register_user(client, "taken@example.com")
    with TestClient(client.app) as other:
        register_user(other, "other@example.com")
        assert post(other, "/api/auth/email", email="taken@example.com",
                    current_password="longpassword1").status_code == 409
        assert other.get("/api/auth/me").json()["email"] == "other@example.com"
    with TestClient(client.app) as guest:
        post(guest, "/api/auth/guest")
        assert post(guest, "/api/auth/email", email="new@example.com", current_password="x").status_code == 400
    assert mails == []


def test_a_reset_link_is_checked_before_a_password_is_typed(client, monkeypatch):
    monkeypatch.setattr(get_settings(), "password_reset_dev_link", True)
    register_user(client, "late@example.com")
    link = post(client, "/api/auth/password/forgot", email="late@example.com").json()["dev_reset_token"]
    assert post(client, "/api/auth/password/reset/check", token=link).status_code == 204
    # Checking spends nothing.
    assert post(client, "/api/auth/password/reset/check", token=link).status_code == 204
    from prepforge_chess.api.db import get_engine
    with get_engine().begin() as conn:
        conn.execute(update(t.password_reset_tokens).values(expires_at=datetime.now(timezone.utc) - timedelta(minutes=1)))
    assert post(client, "/api/auth/password/reset/check", token=link).status_code == 400
    assert post(client, "/api/auth/password/reset/check", token="nonsense").status_code == 400


def test_recovery_mail_is_sent_after_the_reply(client, monkeypatch):
    """A mail server's seconds inside the request told an account from a stranger."""
    from fastapi import BackgroundTasks

    register_user(client, "slow@example.com")
    queued = []
    monkeypatch.setattr(BackgroundTasks, "add_task", lambda self, task, *args: queued.append((task, args[0])))
    monkeypatch.setattr(auth, "_deliver_mail", lambda *args: pytest.fail("sent inside the request"))
    for email in ("slow@example.com", "nobody@example.com"):
        assert post(client, "/api/auth/password/forgot", email=email).json() == {"status": "sent"}
    assert [to for _, to in queued] == ["slow@example.com"]


def test_mail_is_not_handed_to_a_server_without_a_valid_certificate(monkeypatch):
    from unittest.mock import MagicMock

    transport = MagicMock()
    monkeypatch.setattr(auth.smtplib, "SMTP", transport)
    monkeypatch.setattr(get_settings(), "smtp_host", "mail.invalid")
    auth._deliver_mail("a@example.com", "s", "b", get_settings())
    context = transport.return_value.__enter__.return_value.starttls.call_args.kwargs["context"]
    assert context.verify_mode == ssl.CERT_REQUIRED and context.check_hostname
