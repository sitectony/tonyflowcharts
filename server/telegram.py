"""Telegram messages for price alerts (added in TonyFlowCharts).

The bot token and chat id are kept in data/telegram.json on this computer only. The page never gets the token
back (only whether one is set), and messages go out from here, so they work the same in any browser.
"""
from __future__ import annotations

import json
import ssl

import httpx
import truststore

from .config import DATA_DIR

FILE = DATA_DIR / "telegram.json"
API = "https://api.telegram.org"


def load() -> dict:
    try:
        return json.loads(FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def save(token: str | None, chat: str | None) -> dict:
    cfg = load()
    if token is not None:
        cfg["token"] = token.strip()
    if chat is not None:
        cfg["chat"] = chat.strip()
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    FILE.write_text(json.dumps(cfg), encoding="utf-8")
    return public(cfg)


def public(cfg: dict | None = None) -> dict:
    cfg = load() if cfg is None else cfg
    return {"token_set": bool(cfg.get("token")), "chat": cfg.get("chat", "")}


def _client() -> httpx.Client:
    return httpx.Client(timeout=15.0, verify=truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT))


def _call(method: str, params: dict) -> dict:
    cfg = load()
    if not cfg.get("token"):
        raise ValueError("No bot token yet")
    try:
        with _client() as c:
            r = c.post(f"{API}/bot{cfg['token']}/{method}", data=params)
        x = r.json() if r.headers.get("content-type", "").startswith("application/json") else {}
    except (httpx.HTTPError, ValueError) as e:
        raise ValueError(f"No connection to Telegram ({type(e).__name__})") from e
    if not x.get("ok"):
        raise ValueError(x.get("description") or f"Telegram answered {r.status_code}")
    return x["result"]


def send(text: str) -> None:
    cfg = load()
    if not cfg.get("chat"):
        raise ValueError("No chat id yet: write to your bot, then press Find")
    _call("sendMessage", {"chat_id": cfg["chat"], "text": text, "disable_web_page_preview": "true"})


def find_chat() -> dict:
    """The chat of the newest message sent to the bot (write anything to it first)."""
    ups = _call("getUpdates", {"limit": 50})
    for u in reversed(ups):
        m = u.get("message") or u.get("channel_post") or {}
        if m.get("chat", {}).get("id") is not None:
            ch = m["chat"]
            save(None, str(ch["id"]))
            return {"chat": str(ch["id"]), "name": ch.get("first_name") or ch.get("title") or ch.get("username") or ""}
    raise ValueError("No message to the bot found: open your bot in Telegram, press Start or write anything, then press Find again")
