"""
EduSignage Pi - Almacén efímero en RAM (0 escrituras en SD), detección USB V4L2 y stream MJPEG para Hall Cam Interactiva.
"""
import asyncio
import base64
import glob
import hmac
import os
import re
import secrets
import shutil
import subprocess
import time
from datetime import datetime
from typing import Any, Optional

ALLOWED_MODES = {"mirror", "eyetoy", "presence", "photocall"}
ALLOWED_EFFECTS = {"natural", "pixel", "gameboy", "neon", "comic"}
EPHEMERAL_TTL_SEC = 90.0
MAX_PHOTO_BYTES = 2_500_000
DATA_URL_RE = re.compile(r"^data:(image/(?:jpeg|png));base64,([A-Za-z0-9+/=]+)$")
VIDEO_DEV_RE = re.compile(r"^/dev/video(\d+)$")

INTERNAL_SOC_NAME_HINTS = (
    "bcm2835-codec",
    "bcm2835-isp",
    "rpi-hevc-dec",
    "rpivid",
    "pispbe",
    "fe-stats",
)

hall_cam_state: dict[str, Any] = {
    "mode": "mirror",
    "effect": "pixel",
    "greeting": "¡Hola! Muévete frente a la pantalla para interactuar",
    "showClock": True,
    "devicePath": "",
    "photoTriggerSeq": 0,
    "updatedAt": datetime.utcnow().isoformat() + "Z",
}

_ephemeral_photo: Optional[dict[str, Any]] = None
_active_stream_proc: Optional[subprocess.Popen] = None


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

    if "devicePath" in patch:
        dev = str(patch.get("devicePath") or "").strip()
        if dev == "" or VIDEO_DEV_RE.match(dev):
            hall_cam_state["devicePath"] = dev

    if patch.get("triggerPhoto") is True:
        hall_cam_state["mode"] = "photocall"
        hall_cam_state["photoTriggerSeq"] = int(hall_cam_state.get("photoTriggerSeq", 0)) + 1

    hall_cam_state["updatedAt"] = datetime.utcnow().isoformat() + "Z"
    return get_hall_cam_state()


def sync_from_player_config(cfg: Any) -> None:
    if isinstance(cfg, dict):
        update_hall_cam_state(cfg)


def _v4l2_is_capture(dev_path: str, v4l2_bin: Optional[str]) -> tuple[bool, str]:
    if not v4l2_bin:
        return True, "v4l2"
    try:
        proc = subprocess.run(
            [v4l2_bin, "--device", dev_path, "--info"],
            capture_output=True,
            text=True,
            timeout=2,
        )
        out = proc.stdout or ""
        driver = ""
        m_drv = re.search(r"Driver name\s*:\s*(.+)", out)
        if m_drv:
            driver = m_drv.group(1).strip()
        # Si Device Caps está presente, exigir Video Capture (excluye nodos de metadata video1 / codecs)
        caps_block = re.search(r"Device Caps\s*:\s*(.*?)(?:\n\S|\Z)", out, re.DOTALL)
        if caps_block:
            return ("Video Capture" in caps_block.group(1)), driver or "uvcvideo"
        if "Video Capture" in out:
            return True, driver or "uvcvideo"
        return True, driver or "v4l2"
    except Exception:
        return True, "v4l2"


def list_usb_webcams() -> list[dict[str, Any]]:
    v4l2_bin = shutil.which("v4l2-ctl")
    devices: list[dict[str, Any]] = []
    seen_names_capture: set[str] = set()

    candidates = []
    for p in glob.glob("/dev/video*"):
        m = VIDEO_DEV_RE.match(p)
        if m:
            candidates.append((int(m.group(1)), p))
    candidates.sort(key=lambda item: item[0])

    for idx, dev_path in candidates:
        sys_dir = f"/sys/class/video4linux/video{idx}"
        name = f"Cámara USB (video{idx})"
        name_file = os.path.join(sys_dir, "name")
        if os.path.exists(name_file):
            try:
                raw_name = open(name_file, "r", encoding="utf-8", errors="ignore").read().strip()
                if raw_name:
                    name = raw_name
            except Exception:
                pass

        low_name = name.lower()
        if any(h in low_name for h in INTERNAL_SOC_NAME_HINTS):
            continue

        is_usb = False
        uevent_file = os.path.join(sys_dir, "device", "uevent")
        if os.path.exists(uevent_file):
            try:
                uevent = open(uevent_file, "r", encoding="utf-8", errors="ignore").read().lower()
                is_usb = "usb" in uevent or "uvcvideo" in uevent
            except Exception:
                pass
        else:
            try:
                real_sys = os.path.realpath(sys_dir).lower()
                is_usb = "/usb" in real_sys
            except Exception:
                pass

        is_cap, driver = _v4l2_is_capture(dev_path, v4l2_bin)
        if not is_cap:
            continue

        # Sin v4l2-ctl, UVC suele crear dos nodos por cámara física (captura + metadata); quedarse con el primero por nombre
        if not v4l2_bin and name in seen_names_capture:
            continue
        seen_names_capture.add(name)

        devices.append(
            {
                "path": dev_path,
                "name": name,
                "driver": driver,
                "readable": os.access(dev_path, os.R_OK),
                "isUsb": is_usb or idx < 10,
            }
        )

    devices.sort(key=lambda d: (0 if d["isUsb"] else 1, d["path"]))
    return devices


def has_physical_webcam() -> bool:
    return len(list_usb_webcams()) > 0


def resolve_capture_device(requested: str = "") -> Optional[dict[str, Any]]:
    devices = list_usb_webcams()
    if not devices:
        return None
    target = (requested or str(hall_cam_state.get("devicePath") or "")).strip()
    if target and VIDEO_DEV_RE.match(target):
        for d in devices:
            if d["path"] == target:
                return d
    return devices[0]


def stop_active_v4l2_stream() -> None:
    global _active_stream_proc
    proc = _active_stream_proc
    _active_stream_proc = None
    if proc and proc.poll() is None:
        try:
            proc.terminate()
            proc.wait(timeout=1.5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


def _spawn_ffmpeg_mjpeg(dev_path: str, constrained: bool = True) -> subprocess.Popen:
    ffmpeg_bin = shutil.which("ffmpeg")
    if not ffmpeg_bin:
        raise RuntimeError("ffmpeg no está instalado en el sistema.")
    cmd = [ffmpeg_bin, "-hide_banner", "-loglevel", "error", "-f", "v4l2"]
    if constrained:
        cmd.extend(["-video_size", "640x480", "-framerate", "20"])
    cmd.extend(["-i", dev_path, "-f", "mjpeg", "-q:v", "7", "pipe:1"])
    return subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        bufsize=0,
    )


async def mjpeg_frame_generator(dev_path: str):
    """Emite stream multipart MJPEG en RAM leyendo directamente de V4L2 vía ffmpeg."""
    global _active_stream_proc
    stop_active_v4l2_stream()

    proc = _spawn_ffmpeg_mjpeg(dev_path, constrained=True)
    _active_stream_proc = proc
    buf = bytearray()
    emitted_any = False

    try:
        loop = asyncio.get_running_loop()
        while True:
            if proc.stdout is None:
                break
            chunk = await loop.run_in_executor(None, proc.stdout.read, 16384)
            if not chunk:
                if not emitted_any and proc.poll() not in (None, 0):
                    # Reintento sin restricciones de resolución/fps para webcams UVC antiguas
                    stop_active_v4l2_stream()
                    proc = _spawn_ffmpeg_mjpeg(dev_path, constrained=False)
                    _active_stream_proc = proc
                    emitted_any = True
                    buf.clear()
                    continue
                break
            buf.extend(chunk)
            while True:
                soi = buf.find(b"\xff\xd8")
                if soi == -1:
                    if len(buf) > 65536:
                        del buf[:-2]
                    break
                if soi > 0:
                    del buf[:soi]
                eoi = buf.find(b"\xff\xd9", 2)
                if eoi == -1:
                    break
                frame = bytes(buf[: eoi + 2])
                del buf[: eoi + 2]
                emitted_any = True
                header = (
                    b"--edusignageframe\r\n"
                    b"Content-Type: image/jpeg\r\n"
                    + f"Content-Length: {len(frame)}\r\n\r\n".encode("ascii")
                )
                yield header + frame + b"\r\n"
    finally:
        if _active_stream_proc is proc:
            stop_active_v4l2_stream()
        elif proc.poll() is None:
            try:
                proc.terminate()
            except Exception:
                pass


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
