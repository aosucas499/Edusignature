"""
EduSignage Pi - Almacén efímero en RAM (0 escrituras en SD) y estado para Hall Cam Interactiva.
"""
import base64
import glob
import hmac
import os
import re
import secrets
import time
from datetime import datetime
from typing import Any, Optional

ALLOWED_MODES = {"mirror", "eyetoy", "presence", "photocall"}
ALLOWED_EFFECTS = {"natural", "pixel", "gameboy", "neon", "comic"}
EPHEMERAL_TTL_SEC = 90.0
MAX_PHOTO_BYTES = 2_500_000
DATA_URL_RE = re.compile(r"^data:(image/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$")

hall_cam_state: dict[str, Any] = {
    "mode": "mirror",
    "effect": "pixel",
    "greeting": "¡Hola! Muévete frente a la pantalla para interactuar",
    "showClock": True,
    "photoTriggerSeq": 0,
    "updatedAt": datetime.utcnow().isoformat() + "Z",
}

_ephemeral_photo: Optional[dict[str, Any]] = None


def get_hall_cam_state() -> dict[str, Any]:
    return dict(hall_cam_state)


def update_hall_cam_state(patch: dict[str, Any]) -> dict[str, Any]:
    mode = patch.get("mode")
    if isinstance(mode, str) and mode in ALLOWED_MODES:
        hall_cam_state["mode"] = mode

    effect = patch.get("effect")
    if isinstance(effect, str) and effect in ALLOWED_EFFECTS:
        hall_cam_state["effect"] = effect

    greeting = patch.get("greeting")
    if isinstance(greeting, str):
        clean = greeting.strip()[:140]
        if clean:
            hall_cam_state["greeting"] = clean

    if isinstance(patch.get("showClock"), bool):
        hall_cam_state["showClock"] = patch["showClock"]

    if patch.get("triggerPhoto") is True:
        hall_cam_state["mode"] = "photocall"
        hall_cam_state["photoTriggerSeq"] = int(hall_cam_state.get("photoTriggerSeq", 0)) + 1

    hall_cam_state["updatedAt"] = datetime.utcnow().isoformat() + "Z"
    return get_hall_cam_state()


def sync_from_player_config(cfg: Any) -> None:
    if isinstance(cfg, dict):
        update_hall_cam_state(cfg)


def has_physical_webcam() -> bool:
    return any(re.match(r"^/dev/video\d+$", p) for p in glob.glob("/dev/video*"))


def save_ephemeral_photo(image_data_url: str) -> dict[str, Any]:
    global _ephemeral_photo
    m = DATA_URL_RE.match(str(image_data_url or ""))
    if not m:
        raise ValueError("Formato de captura inválido (solo JPEG o PNG en base64).")
    mime = m.group(1)
    try:
        raw = base64.b64decode(m.group(2), validate=True)
    except Exception as exc:
        raise ValueError("Base64 inválido.") from exc
    if not raw or len(raw) > MAX_PHOTO_BYTES:
        raise ValueError("Tamaño de captura fuera de límite (máximo 2,5 MB en RAM).")
    token = secrets.token_urlsafe(18)
    _ephemeral_photo = {
        "token": token,
        "mime": mime,
        "data": raw,
        "expires_at": time.time() + EPHEMERAL_TTL_SEC,
    }
    return {
        "token": token,
        "expiresInSec": int(EPHEMERAL_TTL_SEC),
        "downloadPath": f"/api/webcam/ephemeral/{token}",
    }


def get_ephemeral_photo(token: str) -> Optional[tuple[str, bytes]]:
    global _ephemeral_photo
    if not _ephemeral_photo:
        return None
    if time.time() > float(_ephemeral_photo["expires_at"]):
        _ephemeral_photo = None
        return None
    if not hmac.compare_digest(str(token or ""), _ephemeral_photo["token"]):
        return None
    return _ephemeral_photo["mime"], _ephemeral_photo["data"]


def clear_ephemeral_photo() -> None:
    global _ephemeral_photo
    _ephemeral_photo = None
