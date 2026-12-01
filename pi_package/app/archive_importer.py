"""
EduSignage Pi - Importador seguro de ROMs desde Internet Archive (archive.org)
Inspirado en IAGL (Kodi): busca colecciones o ítems por URL/ID, lista archivos ROM
y descarga por streaming directo hacia /opt/edusignage/media/roms/<consola>/
validando dominio archive.org, extensiones permitidas y espacio libre en la tarjeta SD.
"""
import ipaddress
import json
import os
import re
import shutil
import threading
import urllib.parse
import urllib.request
import uuid
from datetime import datetime
from typing import Any, Optional

ALLOWED_ROM_EXTS = {
    ".zip", ".7z", ".nes", ".fds", ".sfc", ".smc",
    ".gb", ".gbc", ".gba", ".md", ".gen", ".smd",
    ".bin", ".sms", ".gg", ".pce", ".n64", ".z64", ".v64",
    ".cue", ".chd", ".iso", ".a26", ".rom",
}

MAX_ROM_FILE_BYTES = 512 * 1024 * 1024
SD_SAFETY_RESERVE_BYTES = 512 * 1024 * 1024
SAFE_IDENTIFIER_RE = re.compile(r"^[a-zA-Z0-9._\-]{1,160}$")
SAFE_CONSOLE_RE = re.compile(r"^[a-z0-9][a-z0-9_\-]{0,31}$")

SYSTEM_SEARCH_MAP = {
    "nes": '(nes OR famicom OR "nintendo entertainment system") AND (rom OR roms OR homebrew)',
    "snes": '(snes OR "super nintendo" OR "super famicom") AND (rom OR roms OR homebrew)',
    "gba": '(gba OR "game boy advance" OR "game boy") AND (rom OR roms OR homebrew)',
    "megadrive": '("mega drive" OR "sega genesis") AND (rom OR roms OR homebrew)',
    "arcade": '(mame OR arcade OR "mame 2003" OR fbneo) AND (rom OR roms OR romset)',
    "homebrew": '(homebrew OR "public domain") AND (nes OR snes OR gba OR genesis OR arcade)',
}

_JOBS: dict[str, dict[str, Any]] = {}
_JOBS_LOCK = threading.Lock()


def _is_allowed_archive_url(raw_url: str) -> bool:
    try:
        parsed = urllib.parse.urlparse(raw_url)
        if parsed.scheme != "https":
            return False
        host = (parsed.hostname or "").lower()
        if not host:
            return False
        try:
            ipaddress.ip_address(host)
            return False
        except ValueError:
            pass
        return host == "archive.org" or host.endswith(".archive.org")
    except Exception:
        return False


class _SafeArchiveRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        resolved = urllib.parse.urljoin(req.full_url, newurl)
        if not _is_allowed_archive_url(resolved):
            raise ValueError("Redirección externa bloqueada: solo se permiten dominios oficiales de archive.org.")
        return super().redirect_request(req, fp, code, msg, headers, resolved)


_OPENER = urllib.request.build_opener(_SafeArchiveRedirectHandler())


def _open_archive_url(url: str, accept: str = "application/json", timeout: int = 25):
    if not _is_allowed_archive_url(url):
        raise ValueError("URL externa rechazada: solo se permiten dominios oficiales de archive.org.")
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "EduSignagePi/1.0 (+https://archive.org)",
            "Accept": accept,
        },
    )
    return _OPENER.open(req, timeout=timeout)


def extract_archive_identifier(raw_input: str) -> Optional[str]:
    trimmed = (raw_input or "").strip()
    if not trimmed:
        return None
    m = re.match(
        r"^https?://(?:[a-z0-9-]+\.)?archive\.org/(?:details|download|metadata)/([a-zA-Z0-9._\-]+)",
        trimmed,
        re.IGNORECASE,
    )
    if m and SAFE_IDENTIFIER_RE.match(m.group(1)):
        return m.group(1)
    if not re.search(r"\s", trimmed) and "/" not in trimmed and SAFE_IDENTIFIER_RE.match(trimmed):
        if "-" in trimmed or "_" in trimmed or "." in trimmed:
            return trimmed
    return None


def get_disk_budget(media_root: str) -> dict[str, int]:
    roms_dir = os.path.join(media_root, "roms")
    os.makedirs(roms_dir, mode=0o755, exist_ok=True)
    usage = shutil.disk_usage(roms_dir)
    free_bytes = int(usage.free)
    return {
        "freeBytes": free_bytes,
        "reserveBytes": SD_SAFETY_RESERVE_BYTES,
        "availableForImportBytes": max(0, free_bytes - SD_SAFETY_RESERVE_BYTES),
    }


def detect_console_folder(identifier: str, title: str, collections: list[str], files: list[dict[str, Any]]) -> str:
    hay = f"{identifier} {title} {' '.join(collections)}".lower()
    exts = {os.path.splitext(f["name"])[1].lower() for f in files}
    if ".nes" in exts or ".fds" in exts or re.search(r"\b(nes|famicom|nintendo entertainment)\b", hay):
        return "nes"
    if ".sfc" in exts or ".smc" in exts or re.search(r"\b(snes|super nintendo|super famicom)\b", hay):
        return "snes"
    if ".gba" in exts or re.search(r"\b(gba|game boy advance)\b", hay):
        return "gba"
    if ".gb" in exts or ".gbc" in exts or re.search(r"\b(game boy|gameboy)\b", hay):
        return "gb"
    if ".md" in exts or ".gen" in exts or ".smd" in exts or re.search(r"\b(megadrive|mega drive|genesis)\b", hay):
        return "megadrive"
    if ".sms" in exts or re.search(r"\bmaster system\b", hay):
        return "mastersystem"
    if ".gg" in exts or re.search(r"\bgame gear\b", hay):
        return "gamegear"
    if ".pce" in exts or re.search(r"\b(pc engine|turbografx)\b", hay):
        return "pce"
    if ".n64" in exts or ".z64" in exts or ".v64" in exts or re.search(r"\b(n64|nintendo 64)\b", hay):
        return "n64"
    if ".a26" in exts or re.search(r"\batari 2600\b", hay):
        return "atari2600"
    if re.search(r"\b(mame|arcade|fbneo|neogeo|cps1|cps2)\b", hay):
        return "arcade"
    return "retro"


def list_archive_item_files(identifier: str, media_root: str) -> dict[str, Any]:
    if not SAFE_IDENTIFIER_RE.match(identifier):
        raise ValueError("Identificador de Internet Archive inválido.")

    url = f"https://archive.org/metadata/{urllib.parse.quote(identifier, safe='')}"
    with _open_archive_url(url, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    meta = data.get("metadata") or {}
    raw_files = data.get("files") or []
    if not meta and not raw_files:
        raise ValueError(f"El ítem '{identifier}' no existe o no es público en Internet Archive.")

    raw_title = meta.get("title") or identifier
    title = str(raw_title[0] if isinstance(raw_title, list) else raw_title)
    raw_creator = meta.get("creator") or ""
    creator = str(raw_creator[0] if isinstance(raw_creator, list) else raw_creator)
    year = str(meta.get("year") or "")
    raw_col = meta.get("collection") or []
    collections = [str(c) for c in raw_col] if isinstance(raw_col, list) else ([str(raw_col)] if raw_col else [])

    files = []
    for f in raw_files:
        name = str(f.get("name") or "")
        if not name:
            continue
        ext = os.path.splitext(name)[1].lower()
        if ext not in ALLOWED_ROM_EXTS or name.endswith("_archive.torrent"):
            continue
        try:
            size_bytes = int(f.get("size") or 0)
        except (TypeError, ValueError):
            size_bytes = 0
        files.append({
            "name": name,
            "displayName": os.path.basename(name),
            "ext": ext,
            "sizeBytes": size_bytes,
            "format": str(f.get("format") or ""),
            "tooLarge": size_bytes > MAX_ROM_FILE_BYTES,
        })

    files.sort(key=lambda x: x["displayName"].lower())
    suggested_console = detect_console_folder(identifier, title, collections, files)
    return {
        "identifier": identifier,
        "title": title,
        "creator": creator,
        "year": year,
        "collections": collections,
        "suggestedConsole": suggested_console,
        "files": files,
        "diskBudget": get_disk_budget(media_root),
    }


def search_archive_roms(query: str, system: str, page: int, media_root: str) -> dict[str, Any]:
    direct_id = extract_archive_identifier(query)
    if direct_id:
        try:
            detail = list_archive_item_files(direct_id, media_root)
            return {
                "items": [{
                    "identifier": detail["identifier"],
                    "title": detail["title"],
                    "creator": detail["creator"],
                    "year": detail["year"],
                    "downloads": 0,
                    "collections": detail["collections"],
                    "mediatype": "software",
                }],
                "total": 1,
                "directIdentifier": detail["identifier"],
            }
        except Exception:
            pass

    clean_q = re.sub(r"[{}[\]~^\\]", " ", (query or "").strip())
    sys_clause = SYSTEM_SEARCH_MAP.get(system or "", "")
    if clean_q and sys_clause:
        full_q = f"({clean_q}) AND ({sys_clause})"
    elif clean_q:
        full_q = f"({clean_q}) AND mediatype:(software OR data)"
    elif sys_clause:
        full_q = f"({sys_clause}) AND mediatype:(software OR data)"
    else:
        full_q = "(rom OR roms OR homebrew) AND (nes OR snes OR gba OR mame) AND mediatype:(software OR data)"

    params: list[tuple[str, str]] = [("q", full_q)]
    for field in ("identifier", "title", "creator", "year", "downloads", "collection", "mediatype"):
        params.append(("fl[]", field))
    params.extend([
        ("sort[]", "downloads desc"),
        ("rows", "24"),
        ("page", str(max(1, int(page or 1)))),
        ("output", "json"),
    ])

    url = "https://archive.org/advancedsearch.php?" + urllib.parse.urlencode(params)
    with _open_archive_url(url, timeout=20) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    docs = (data.get("response") or {}).get("docs") or []
    items = []
    for d in docs:
        ident = str(d.get("identifier") or "")
        if not ident or not SAFE_IDENTIFIER_RE.match(ident):
            continue
        raw_title = d.get("title") or ident
        raw_creator = d.get("creator") or ""
        raw_col = d.get("collection") or []
        items.append({
            "identifier": ident,
            "title": str(raw_title[0] if isinstance(raw_title, list) else raw_title),
            "creator": str(raw_creator[0] if isinstance(raw_creator, list) else raw_creator),
            "year": str(d.get("year") or ""),
            "downloads": int(d.get("downloads") or 0),
            "collections": [str(c) for c in raw_col] if isinstance(raw_col, list) else ([str(raw_col)] if raw_col else []),
            "mediatype": str(d.get("mediatype") or "software"),
        })

    return {
        "items": items,
        "total": int((data.get("response") or {}).get("numFound") or len(items)),
        "directIdentifier": None,
    }


def _sanitize_console_folder(raw: str) -> str:
    cleaned = re.sub(r"[^a-z0-9_\-]", "_", (raw or "").strip().lower())
    if not SAFE_CONSOLE_RE.match(cleaned):
        raise ValueError("Nombre de consola/carpeta inválido.")
    return cleaned


def _sanitize_rom_filename(archive_path: str) -> str:
    base = re.sub(r"[^a-zA-Z0-9._\-]", "_", os.path.basename(archive_path))
    ext = os.path.splitext(base)[1].lower()
    if not base or base in (".", "..") or ext not in ALLOWED_ROM_EXTS:
        raise ValueError(f"Nombre o extensión de ROM no permitida ({archive_path}).")
    return base


def _encode_archive_download_url(identifier: str, remote_path: str) -> str:
    segs = [urllib.parse.quote(seg, safe="") for seg in remote_path.split("/") if seg]
    return f"https://archive.org/download/{urllib.parse.quote(identifier, safe='')}/{'/'.join(segs)}"


def _run_import_job(job_id: str, media_root: str, file_entries: list[dict[str, Any]]) -> None:
    with _JOBS_LOCK:
        job = _JOBS[job_id]
        identifier = job["identifier"]
        console_folder = job["consoleFolder"]

    roms_root = os.path.abspath(os.path.join(media_root, "roms"))
    target_dir = os.path.abspath(os.path.join(roms_root, console_folder))
    if not target_dir.startswith(roms_root + os.sep):
        with _JOBS_LOCK:
            job["status"] = "error"
            job["error"] = "Ruta destino fuera de /media/roms bloqueada."
        return
    os.makedirs(target_dir, mode=0o755, exist_ok=True)

    for entry in file_entries:
        try:
            safe_name = _sanitize_rom_filename(entry["name"])
        except Exception as exc:
            with _JOBS_LOCK:
                job["results"].append({"fileName": entry["name"], "savedPath": "", "sizeBytes": 0, "ok": False, "error": str(exc)})
                job["completedFiles"] += 1
            continue

        dest_path = os.path.abspath(os.path.join(target_dir, safe_name))
        if not dest_path.startswith(target_dir + os.sep):
            with _JOBS_LOCK:
                job["results"].append({"fileName": safe_name, "savedPath": "", "sizeBytes": 0, "ok": False, "error": "Ruta de destino no permitida."})
                job["completedFiles"] += 1
            continue

        expected_size = int(entry.get("sizeBytes") or 0)
        budget = get_disk_budget(media_root)
        if expected_size > MAX_ROM_FILE_BYTES:
            with _JOBS_LOCK:
                job["results"].append({"fileName": safe_name, "savedPath": "", "sizeBytes": expected_size, "ok": False, "error": "Supera el límite de 512 MB por archivo."})
                job["completedFiles"] += 1
            continue
        if expected_size > 0 and expected_size > budget["availableForImportBytes"]:
            with _JOBS_LOCK:
                job["results"].append({"fileName": safe_name, "savedPath": "", "sizeBytes": expected_size, "ok": False, "error": "Espacio insuficiente en la tarjeta SD (margen de 512 MB requerido)."})
                job["completedFiles"] += 1
            continue

        with _JOBS_LOCK:
            job["currentFile"] = safe_name
            job["currentBytes"] = 0
            job["currentTotalBytes"] = expected_size

        part_path = f"{dest_path}.part-{uuid.uuid4().hex[:8]}"
        try:
            dl_url = _encode_archive_download_url(identifier, entry["name"])
            with _open_archive_url(dl_url, accept="*/*", timeout=60) as resp:
                hdr_len = int(resp.headers.get("Content-Length") or expected_size or 0)
                if hdr_len > MAX_ROM_FILE_BYTES:
                    raise ValueError("El archivo excede el máximo de 512 MB permitido.")
                if hdr_len > budget["availableForImportBytes"]:
                    raise ValueError("Espacio insuficiente en la tarjeta SD (margen de 512 MB requerido).")
                with _JOBS_LOCK:
                    job["currentTotalBytes"] = hdr_len

                written = 0
                with open(part_path, "wb") as out_fh:
                    while True:
                        chunk = resp.read(65536)
                        if not chunk:
                            break
                        written += len(chunk)
                        if written > MAX_ROM_FILE_BYTES + 1024 * 1024:
                            raise ValueError("Archivo excede el límite máximo de 512 MB durante la descarga.")
                        out_fh.write(chunk)
                        with _JOBS_LOCK:
                            job["currentBytes"] = written

            os.chmod(part_path, 0o644)
            os.replace(part_path, dest_path)
            with _JOBS_LOCK:
                job["results"].append({
                    "fileName": safe_name,
                    "savedPath": f"roms/{console_folder}/{safe_name}",
                    "sizeBytes": written,
                    "ok": True,
                })
        except Exception as exc:
            if os.path.exists(part_path):
                try:
                    os.remove(part_path)
                except OSError:
                    pass
            with _JOBS_LOCK:
                job["results"].append({"fileName": safe_name, "savedPath": "", "sizeBytes": 0, "ok": False, "error": str(exc)})
        finally:
            with _JOBS_LOCK:
                job["completedFiles"] += 1

    with _JOBS_LOCK:
        ok_count = sum(1 for r in job["results"] if r["ok"])
        job["currentFile"] = None
        job["status"] = "completed" if (ok_count > 0 or not job["results"]) else "error"
        if job["status"] == "error":
            job["error"] = job["results"][0].get("error") if job["results"] else "Error de importación"


def start_import_job(identifier: str, console_folder: str, files: list[dict[str, Any]], media_root: str) -> dict[str, Any]:
    if not SAFE_IDENTIFIER_RE.match(identifier or ""):
        raise ValueError("Identificador de Internet Archive inválido.")
    clean_console = _sanitize_console_folder(console_folder or "retro")
    if not files:
        raise ValueError("Selecciona al menos una ROM para importar.")
    if len(files) > 30:
        raise ValueError("Máximo 30 ROMs por lote de importación.")

    sanitized_list = []
    total_size = 0
    for f in files:
        name = str(f.get("name") or "")
        _sanitize_rom_filename(name)
        size_bytes = max(0, int(f.get("sizeBytes") or 0))
        if size_bytes > MAX_ROM_FILE_BYTES:
            raise ValueError(f"El archivo '{os.path.basename(name)}' supera el límite de 512 MB.")
        total_size += size_bytes
        sanitized_list.append({"name": name, "sizeBytes": size_bytes})

    budget = get_disk_budget(media_root)
    if total_size > budget["availableForImportBytes"]:
        raise ValueError("Espacio libre insuficiente en la tarjeta SD (se conserva un margen de seguridad de 512 MB).")

    job_id = str(uuid.uuid4())
    job = {
        "id": job_id,
        "identifier": identifier,
        "consoleFolder": clean_console,
        "status": "running",
        "createdAt": datetime.utcnow().isoformat() + "Z",
        "totalFiles": len(sanitized_list),
        "completedFiles": 0,
        "currentFile": sanitized_list[0]["name"],
        "currentBytes": 0,
        "currentTotalBytes": sanitized_list[0]["sizeBytes"],
        "results": [],
        "error": None,
    }
    with _JOBS_LOCK:
        _JOBS[job_id] = job
        if len(_JOBS) > 20:
            oldest = next(iter(_JOBS))
            _JOBS.pop(oldest, None)

    t = threading.Thread(target=_run_import_job, args=(job_id, media_root, sanitized_list), daemon=True)
    t.start()
    return dict(job)


def get_import_job(job_id: str) -> Optional[dict[str, Any]]:
    with _JOBS_LOCK:
        j = _JOBS.get(job_id)
        return dict(j) if j else None


def list_import_jobs() -> list[dict[str, Any]]:
    with _JOBS_LOCK:
        return sorted([dict(v) for v in _JOBS.values()], key=lambda x: x["createdAt"], reverse=True)
