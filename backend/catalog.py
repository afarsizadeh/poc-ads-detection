"""
The whole iptv-org catalogue (github.com/iptv-org/iptv), searchable by name, country and category.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
import urllib.request
from typing import Any

from fastapi import APIRouter

INDEX_URL = "https://iptv-org.github.io/iptv/index.m3u"
COUNTRIES_URL = "https://iptv-org.github.io/api/countries.json"
TTL = 6 * 3600

router = APIRouter()
_lock = threading.Lock()
_cache: dict[str, Any] = {"at": 0.0, "channels": [], "countries": {}, "loading": False, "error": None}


def _get(url: str) -> bytes:
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def _parse(text: str) -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    info: str | None = None
    for raw in text.splitlines():
        line = raw.strip()
        if line.startswith("#EXTINF"):
            info = line
        elif line and not line.startswith("#") and info:
            name = info.rsplit(",", 1)[-1].strip() or "Channel"
            tvg = re.search(r'tvg-id="([^"]*)"', info)
            logo = re.search(r'tvg-logo="([^"]*)"', info)
            group = re.search(r'group-title="([^"]*)"', info)
            tvg_id = tvg.group(1) if tvg else ""
            country = tvg_id.split("@", 1)[0].rsplit(".", 1)[-1].upper() if "." in tvg_id else ""
            categories = [c.strip() for c in (group.group(1) if group else "").split(";") if c.strip()]
            if not categories or categories == ["Undefined"]:
                categories = ["General"]
            out.append(
                {
                    "id": f"org-{len(out)}",
                    "name": name,
                    "src": line,
                    "logo": logo.group(1) if logo else "",
                    "country": country if len(country) == 2 else "",
                    "categories": categories,
                    "key": name.lower(),
                }
            )
            info = None
    return out


def _refresh() -> None:
    try:
        channels = _parse(_get(INDEX_URL).decode("utf-8", errors="replace"))
        try:
            countries = {c["code"]: c for c in json.loads(_get(COUNTRIES_URL))}
        except Exception:  # noqa: BLE001
            countries = _cache["countries"]
        with _lock:
            _cache.update(at=time.time(), channels=channels, countries=countries, error=None)
    except Exception as exc:  # noqa: BLE001
        with _lock:
            _cache["error"] = str(exc)
    finally:
        with _lock:
            _cache["loading"] = False


def ensure_catalog() -> None:
    with _lock:
        if _cache["loading"] or (_cache["channels"] and time.time() - _cache["at"] < TTL):
            return
        _cache["loading"] = True
    threading.Thread(target=_refresh, daemon=True).start()


def _public(ch: dict[str, Any], countries: dict[str, Any]) -> dict[str, Any]:
    country = countries.get(ch["country"], {})
    where = country.get("name", ch["country"] or "International")
    return {
        "id": ch["id"],
        "name": ch["name"],
        "url": f"/api/tv?u={urllib.parse.quote(ch['src'], safe='')}",
        "kind": "live",
        "note": f"{where} · {', '.join(ch['categories'])}",
        "group": "Search results",
        "logo": ch["logo"],
        "country": ch["country"],
        "flag": country.get("flag", ""),
        "categories": ch["categories"],
    }


@router.get("/api/iptv/facets")
def facets() -> dict[str, Any]:
    ensure_catalog()
    with _lock:
        channels, countries = _cache["channels"], _cache["countries"]
        state = {"loading": _cache["loading"], "error": _cache["error"]}
    by_country: dict[str, int] = {}
    by_category: dict[str, int] = {}
    for ch in channels:
        by_country[ch["country"]] = by_country.get(ch["country"], 0) + 1
        for cat in ch["categories"]:
            by_category[cat] = by_category.get(cat, 0) + 1
    return {
        **state,
        "total": len(channels),
        "countries": sorted(
            (
                {
                    "code": code,
                    "name": countries.get(code, {}).get("name", code or "International"),
                    "flag": countries.get(code, {}).get("flag", ""),
                    "count": n,
                }
                for code, n in by_country.items()
            ),
            key=lambda c: c["name"],
        ),
        "categories": sorted(({"name": k, "count": v} for k, v in by_category.items()), key=lambda c: c["name"]),
    }


@router.get("/api/iptv/search")
def search(q: str = "", country: str = "", category: str = "", limit: int = 60) -> dict[str, Any]:
    ensure_catalog()
    with _lock:
        channels, countries = _cache["channels"], _cache["countries"]
        loading = _cache["loading"]
    words = q.lower().split()
    code = country.upper()
    hits = [
        ch
        for ch in channels
        if (not country or ch["country"] == (code if code != "INT" else ""))
        and (not category or category in ch["categories"])
        and all(w in ch["key"] for w in words)
    ]
    if words:
        hits.sort(key=lambda ch: (not ch["key"].startswith(words[0]), len(ch["key"])))
    limit = max(1, min(limit, 200))
    return {
        "loading": loading,
        "total": len(hits),
        "results": [_public(ch, countries) for ch in hits[:limit]],
    }
