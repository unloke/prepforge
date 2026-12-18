import asyncio
from concurrent.futures import ThreadPoolExecutor
from threading import Lock
from time import sleep

import httpx
import pytest

from prepforge_chess.services import lichess_fetch as fetch


@pytest.fixture(autouse=True)
def reset_exports(monkeypatch):
    fetch._export_cache.clear()
    monkeypatch.setattr(fetch, "_export_cooldown_until", 0)
    monkeypatch.setattr(fetch, "_export_client", None)
    yield
    fetch._export_cache.clear()


def _mock_export(monkeypatch, handler):
    client = httpx.Client(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(fetch, "_export_client", client)
    return client


def test_cached_exports_are_bounded_and_isolated_by_format(monkeypatch):
    calls = []

    def handler(request):
        calls.append(str(request.url))
        return httpx.Response(200, content=b"public games")

    client = _mock_export(monkeypatch, handler)
    try:
        monkeypatch.setattr(fetch, "_EXPORT_CACHE_BYTES", 12)
        url = "https://lichess.org/first"
        assert fetch._read_game_export(url, "pgn", timeout=1) == "public games"
        fetch._read_game_export(url, "pgn", timeout=1)
        assert len(calls) == 1
        fetch._read_game_export(url, "json", timeout=1)
        assert len(calls) == 2
        assert len(fetch._export_cache) == 1
    finally:
        client.close()


def test_cache_expires(monkeypatch):
    now = [0]
    monkeypatch.setattr(fetch.time, "monotonic", lambda: now[0])
    calls = []
    client = _mock_export(monkeypatch, lambda request: calls.append(1) or httpx.Response(200, content=b""))
    try:
        url = "https://lichess.org/export"
        fetch._read_game_export(url, timeout=1)
        now[0] = fetch._EXPORT_CACHE_TTL + 1
        fetch._read_game_export(url, timeout=1)
        assert len(calls) == 2
    finally:
        client.close()


def test_shared_429_cooldown_prevents_other_username_requests(monkeypatch):
    calls = []

    def handler(request):
        calls.append(1)
        return httpx.Response(429, headers={"Retry-After": "120"})

    client = _mock_export(monkeypatch, handler)
    try:
        for name in ["alpha", "beta"]:
            with pytest.raises(fetch.GamesRateLimitedError) as error:
                fetch.fetch_recent_pgns(name, 10)
            assert 1 <= error.value.retry_after <= 120
        assert len(calls) == 1
    finally:
        client.close()


def test_response_size_is_bounded(monkeypatch):
    monkeypatch.setattr(fetch, "_EXPORT_RESPONSE_BYTES", 5)
    client = _mock_export(monkeypatch, lambda request: httpx.Response(200, content=b"123456"))
    try:
        with pytest.raises(fetch.LichessFetchError, match="size limit"):
            fetch.fetch_recent_pgns("alpha", 10)
        assert not fetch._export_cache
    finally:
        client.close()


def test_parallel_requests_share_four_upstream_slots(monkeypatch):
    lock = Lock()
    active = 0
    peak = 0

    def handler(request):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        sleep(0.02)
        with lock:
            active -= 1
        return httpx.Response(200, content=b"")

    client = _mock_export(monkeypatch, handler)
    try:
        with ThreadPoolExecutor(max_workers=12) as pool:
            list(pool.map(lambda i: fetch.fetch_recent_pgns(f"user{i}", 10), range(12)))
        assert peak <= 4
    finally:
        client.close()


def test_service_budget_rejects_before_repository_or_upstream():
    with pytest.raises(ValueError, match="at most"):
        fetch.compare_many_identities(None, [f"user{i}" for i in range(9)], 10)
    with pytest.raises(ValueError, match="fewer accounts"):
        fetch.compare_many_identities(None, [f"user{i}" for i in range(5)], 50)


class _FailingStream(httpx.SyncByteStream):
    """A response whose body read fails the way a dropped connection does."""

    def __init__(self, error):
        self.error = error

    def __iter__(self):
        raise self.error
        yield b""


@pytest.mark.parametrize("error", [httpx.ReadTimeout("timed out"), ConnectionResetError("reset")])
def test_mid_body_failures_are_fetch_errors(monkeypatch, error):
    client = _mock_export(monkeypatch, lambda request: httpx.Response(200, stream=_FailingStream(error)))
    try:
        with pytest.raises(fetch.LichessFetchError, match="Could not reach Lichess"):
            fetch.fetch_recent_pgns("alpha", 10)
    finally:
        client.close()


def _explorer(monkeypatch, handler):
    """Run one explorer fetch against ``handler`` through a pooled client."""
    client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    monkeypatch.setattr(fetch, "_explorer_client", client)

    async def run():
        try:
            return await fetch.fetch_explorer_json("https://explorer.lichess.ovh/masters", "tok")
        finally:
            await client.aclose()

    return asyncio.run(run())


@pytest.mark.parametrize("error", [httpx.ReadTimeout("timed out"), httpx.ConnectError("reset")])
def test_explorer_network_failures_are_fetch_errors(monkeypatch, error):
    def handler(request):
        raise error

    with pytest.raises(fetch.LichessFetchError, match="Could not reach the Lichess explorer"):
        _explorer(monkeypatch, handler)


def test_explorer_non_json_body_is_a_fetch_error(monkeypatch):
    with pytest.raises(fetch.LichessFetchError, match="malformed"):
        _explorer(monkeypatch, lambda request: httpx.Response(200, content=b"<html>busy</html>"))


def test_explorer_status_mapping_and_token(monkeypatch):
    with pytest.raises(fetch.ExplorerRateLimitedError):
        _explorer(monkeypatch, lambda request: httpx.Response(429))
    with pytest.raises(fetch.LichessFetchError, match="HTTP 503"):
        _explorer(monkeypatch, lambda request: httpx.Response(503))

    seen = {}

    def handler(request):
        seen["auth"] = request.headers["Authorization"]
        return httpx.Response(200, content=b'{"white": 1}')

    assert _explorer(monkeypatch, handler) == ({"white": 1}, 12)
    assert seen["auth"] == "Bearer tok"


def test_cache_hit_does_not_wait_for_an_upstream_slot(monkeypatch):
    client = _mock_export(monkeypatch, lambda request: httpx.Response(200, content=b"cached games"))
    try:
        url = "https://lichess.org/hit"
        fetch._read_game_export(url, timeout=1)

        class _BusySlots:  # every slot is held by a slow export
            def __enter__(self):
                raise AssertionError("a cache hit waited for an upstream slot")

            def __exit__(self, *exc):
                return False

        monkeypatch.setattr(fetch, "_export_slots", _BusySlots())
        assert fetch._read_game_export(url, timeout=1) == "cached games"
    finally:
        client.close()
