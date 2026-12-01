"""
EduSignage Pi - Gestor Samba (smbd) y sincronización de credenciales SSH/Samba.
Todas las contraseñas se envían únicamente por entrada estándar (stdin) sin usar shell.
"""
import os
import pwd
import re
import shutil
import subprocess
from typing import Any

USERNAME_RE = re.compile(r"^[a-z_][a-z0-9_-]{0,31}$")
SMB_CONF = "/etc/samba/smb.conf"
CONFIGURE_SAMBA_SH = "/opt/edusignage/app/configure_samba.sh"


def _run(cmd: list[str], stdin_text: str | None = None, timeout: int = 15) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(
            cmd,
            input=stdin_text,
            capture_output=True,
            text=True,
            timeout=timeout,
        )
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except subprocess.TimeoutExpired:
        return 124, "", "Tiempo de espera agotado ejecutando operación Samba."
    except Exception as exc:
        return 1, "", str(exc)


def _list_linux_candidates() -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    seen: set[str] = set()
    for entry in pwd.getpwall():
        uname = entry.pw_name
        uid = entry.pw_uid
        shell = entry.pw_shell or ""
        is_edusignage = uname == "edusignage"
        is_human_ssh = (
            1000 <= uid < 65000
            and uname != "nobody"
            and not shell.endswith("nologin")
            and not shell.endswith("/false")
        )
        if not (is_edusignage or is_human_ssh):
            continue
        if uname in seen:
            continue
        seen.add(uname)
        candidates.append(
            {
                "username": uname,
                "uid": uid,
                "kind": "service" if is_edusignage else "ssh",
                "shell": shell,
            }
        )
    candidates.sort(key=lambda u: (0 if u["kind"] == "ssh" else 1, u["uid"]))
    return candidates


def _read_samba_db_users() -> dict[str, dict[str, bool]]:
    result: dict[str, dict[str, bool]] = {}
    pdbedit = shutil.which("pdbedit")
    if not pdbedit:
        return result
    rc, out, _ = _run([pdbedit, "-L", "-v"], timeout=10)
    if rc == 0 and out:
        current_user: str | None = None
        for line in out.splitlines():
            stripped = line.strip()
            if stripped.lower().startswith("unix username:"):
                current_user = stripped.split(":", 1)[1].strip()
                result[current_user] = {"hasSambaPassword": True, "sambaEnabled": True}
            elif current_user and stripped.lower().startswith("account flags:"):
                flags = stripped.split(":", 1)[1].strip()
                result[current_user]["sambaEnabled"] = "D" not in flags and "N" not in flags
        if result:
            return result

    rc2, out2, _ = _run([pdbedit, "-L"], timeout=8)
    if rc2 == 0 and out2:
        for line in out2.splitlines():
            uname = line.split(":", 1)[0].strip()
            if uname:
                result[uname] = {"hasSambaPassword": True, "sambaEnabled": True}
    return result


def _parse_share_valid_users() -> dict[str, set[str]]:
    shares: dict[str, set[str]] = {}
    if not os.path.exists(SMB_CONF):
        return shares
    try:
        raw = open(SMB_CONF, "r", encoding="utf-8", errors="ignore").read()
    except Exception:
        return shares

    current_section = ""
    for line in raw.splitlines():
        s = line.strip()
        if not s or s.startswith("#") or s.startswith(";"):
            continue
        if s.startswith("[") and s.endswith("]"):
            current_section = s[1:-1].strip()
            shares.setdefault(current_section, set())
            continue
        if current_section and "=" in s:
            k, v = s.split("=", 1)
            if k.strip().lower() == "valid users":
                tokens = [tok.strip().lstrip("@+") for tok in re.split(r"[\s,]+", v.strip()) if tok.strip()]
                shares[current_section].update(tokens)
    return shares


def get_samba_status() -> dict[str, Any]:
    smbd_bin = shutil.which("smbd")
    smbpasswd_bin = shutil.which("smbpasswd")
    installed = bool(smbd_bin and smbpasswd_bin)

    service_active = False
    nmbd_active = False
    if shutil.which("systemctl"):
        rc, out, _ = _run(["systemctl", "is-active", "smbd"], timeout=4)
        service_active = rc == 0 and out.strip() == "active"
        rc_n, out_n, _ = _run(["systemctl", "is-active", "nmbd"], timeout=4)
        nmbd_active = rc_n == 0 and out_n.strip() == "active"

    candidates = _list_linux_candidates()
    smb_db = _read_samba_db_users()
    share_acl = _parse_share_valid_users()
    media_acl = share_acl.get("EduSignage-Media", set())
    backups_acl = share_acl.get("EduSignage-Backups", set())

    users: list[dict[str, Any]] = []
    for cand in candidates:
        uname = cand["username"]
        db_info = smb_db.get(uname, {"hasSambaPassword": False, "sambaEnabled": False})
        users.append(
            {
                **cand,
                "hasSambaPassword": db_info["hasSambaPassword"],
                "sambaEnabled": db_info["sambaEnabled"],
                "inMediaShare": uname in media_acl,
                "inBackupsShare": uname in backups_acl,
            }
        )

    primary_ssh = next((u["username"] for u in users if u["kind"] == "ssh"), None)
    shares = [
        {
            "name": "EduSignage-Media",
            "path": "/opt/edusignage/media",
            "configured": "EduSignage-Media" in share_acl,
            "validUsers": sorted(media_acl),
            "readOnly": False,
        },
        {
            "name": "EduSignage-Backups",
            "path": "/opt/edusignage/backups",
            "configured": "EduSignage-Backups" in share_acl,
            "validUsers": sorted(backups_acl),
            "readOnly": False,
        },
    ]

    return {
        "ok": True,
        "installed": installed,
        "serviceActive": service_active,
        "nmbdActive": nmbd_active,
        "primarySshUser": primary_ssh,
        "users": users,
        "shares": shares,
        "message": (
            "Samba activo y listo." if service_active else "Servicio Samba detenido o pendiente de configurar."
        ),
    }


def sync_samba_credentials(target: str, password: str, sync_linux: bool = False) -> dict[str, Any]:
    if not shutil.which("smbpasswd"):
        return {"ok": False, "error": "Samba no está instalado en este dispositivo (falta smbpasswd)."}

    if not isinstance(password, str) or len(password) < 4 or len(password) > 128:
        return {"ok": False, "error": "La contraseña debe tener entre 4 y 128 caracteres."}
    if any(ch in password for ch in ("\n", "\r", "\x00")):
        return {"ok": False, "error": "La contraseña contiene caracteres no permitidos."}

    candidates = _list_linux_candidates()
    candidate_map = {c["username"]: c for c in candidates}

    req_target = str(target or "").strip()
    if req_target == "both":
        ssh_users = [c["username"] for c in candidates if c["kind"] == "ssh"]
        target_users = []
        if ssh_users:
            target_users.append(ssh_users[0])
        if "edusignage" in candidate_map:
            target_users.append("edusignage")
    else:
        if not USERNAME_RE.match(req_target) or req_target not in candidate_map:
            return {
                "ok": False,
                "error": "Usuario no autorizado. Solo se permiten usuarios SSH locales reales o 'edusignage'.",
            }
        target_users = [req_target]

    if not target_users:
        return {"ok": False, "error": "No se encontró ningún usuario válido para configurar en Samba."}

    updated_users: list[str] = []
    linux_synced: list[str] = []

    for uname in target_users:
        if shutil.which("usermod") and uname != "edusignage":
            _run(["usermod", "-aG", "edusignage", uname], timeout=8)

        rc_pw, _, err_pw = _run(
            ["smbpasswd", "-s", "-a", uname],
            stdin_text=f"{password}\n{password}\n",
            timeout=12,
        )
        if rc_pw != 0:
            return {"ok": False, "error": f"Error asignando contraseña Samba a '{uname}': {err_pw or 'fallo smbpasswd'}"}

        _run(["smbpasswd", "-e", uname], timeout=8)
        updated_users.append(uname)

        if sync_linux:
            if uname == "edusignage" and candidate_map[uname]["shell"].endswith(("nologin", "/false")):
                if shutil.which("usermod"):
                    _run(["usermod", "-s", "/bin/bash", "edusignage"], timeout=8)
            rc_ch, _, err_ch = _run(
                ["chpasswd"],
                stdin_text=f"{uname}:{password}\n",
                timeout=12,
            )
            if rc_ch != 0:
                return {
                    "ok": False,
                    "error": f"Contraseña Samba guardada, pero falló sincronización SSH/Linux para '{uname}': {err_ch}",
                }
            linux_synced.append(uname)

    if os.path.exists(CONFIGURE_SAMBA_SH):
        _run(["/bin/bash", CONFIGURE_SAMBA_SH], timeout=20)

    if shutil.which("systemctl"):
        _run(["systemctl", "enable", "--now", "smbd"], timeout=15)
        _run(["systemctl", "restart", "smbd"], timeout=15)

    status = get_samba_status()
    extra = f" (también sincronizada con SSH/Linux para {', '.join(linux_synced)})" if linux_synced else ""
    status["message"] = f"Acceso Samba configurado para {', '.join(updated_users)}{extra}."
    return status


def toggle_samba_service(action: str) -> dict[str, Any]:
    act = str(action or "").strip().lower()
    if act not in ("start", "stop", "restart", "configure"):
        return {"ok": False, "error": "Acción Samba inválida (usa start, stop, restart o configure)."}

    if act in ("start", "restart", "configure") and os.path.exists(CONFIGURE_SAMBA_SH):
        rc_cfg, _, err_cfg = _run(["/bin/bash", CONFIGURE_SAMBA_SH], timeout=20)
        if rc_cfg != 0:
            return {"ok": False, "error": err_cfg or "Error aplicando configuración /etc/samba/smb.conf."}

    if shutil.which("systemctl"):
        if act == "stop":
            _run(["systemctl", "disable", "--now", "smbd"], timeout=15)
        elif act == "start":
            _run(["systemctl", "enable", "--now", "smbd"], timeout=15)
        elif act == "restart":
            _run(["systemctl", "restart", "smbd"], timeout=15)
        elif act == "configure":
            _run(["systemctl", "reload-or-restart", "smbd"], timeout=15)

    status = get_samba_status()
    labels = {
        "start": "Servicio Samba iniciado y habilitado.",
        "stop": "Servicio Samba detenido.",
        "restart": "Servicio Samba reiniciado.",
        "configure": "Recursos Media y Backups reconfigurados en Samba.",
    }
    status["message"] = labels[act]
    return status
