#!/usr/bin/env bash
set -euo pipefail

# EduSignage Pi - Configurador Idempotente de Samba (Media + Backups + Usuarios SSH y edusignage)
INSTALL_DIR="${EDUSIGNAGE_INSTALL_DIR:-/opt/edusignage}"
SMB_CONF="/etc/samba/smb.conf"

if [[ $EUID -ne 0 ]]; then
  echo "ERROR: configure_samba.sh debe ejecutarse como root." >&2
  exit 1
fi

mkdir -p "${INSTALL_DIR}/media" "${INSTALL_DIR}/backups"

# Detectar usuarios humanos (SSH) con UID >= 1000 y shell válido + añadirlos al grupo edusignage
HUMAN_USERS=()
if [[ -n "${SUDO_USER:-}" && "${SUDO_USER}" != "root" && "${SUDO_USER}" != "edusignage" ]]; then
  if id -u "${SUDO_USER}" >/dev/null 2>&1; then
    HUMAN_USERS+=("${SUDO_USER}")
  fi
fi

while IFS=: read -r uname _ uid _ _ _ shell; do
  if [[ "$uid" -ge 1000 && "$uid" -lt 65000 ]]; then
    case "$shell" in
      */nologin|*/false|"") continue ;;
    esac
    if [[ "$uname" != "nobody" && "$uname" != "edusignage" ]]; then
      if [[ ! " ${HUMAN_USERS[*]:-} " =~ " ${uname} " ]]; then
        HUMAN_USERS+=("$uname")
      fi
    fi
  fi
done < /etc/passwd

for hu in "${HUMAN_USERS[@]}"; do
  usermod -aG edusignage "$hu" 2>/dev/null || true
done

VALID_USERS_LIST="${HUMAN_USERS[*]:-} edusignage"
VALID_USERS_LIST="$(echo "$VALID_USERS_LIST" | xargs)"
if [[ -z "$VALID_USERS_LIST" ]]; then
  VALID_USERS_LIST="edusignage"
fi

if [[ -f "$SMB_CONF" ]]; then
  python3 - "$SMB_CONF" "$VALID_USERS_LIST" "$INSTALL_DIR" <<'PYEOF'
import re
import sys

smb_conf, valid_users, install_dir = sys.argv[1], sys.argv[2], sys.argv[3]
raw = open(smb_conf, "r", encoding="utf-8", errors="ignore").read()

# 1. Eliminar bloque gestionado previo
raw = re.sub(
    r"\n?# >>> EDUSIGNAGE SAMBA BEGIN >>>.*?# <<< EDUSIGNAGE SAMBA END <<<\n?",
    "\n",
    raw,
    flags=re.DOTALL,
)

# 2. Eliminar secciones heredadas [EduSignage-Media] o [EduSignage-Backups] sin marcadores
for section in ("EduSignage-Media", "EduSignage-Backups"):
    raw = re.sub(
        rf"\n?\[{re.escape(section)}\][^\[]*",
        "\n",
        raw,
        flags=re.IGNORECASE,
    )

managed_block = f"""
# >>> EDUSIGNAGE SAMBA BEGIN >>>
[EduSignage-Media]
   comment = Carpeta Multimedia EduSignage Pi
   path = {install_dir}/media
   browseable = yes
   read only = no
   guest ok = no
   valid users = {valid_users}
   create mask = 0644
   directory mask = 0755
   force user = edusignage
   force group = edusignage

[EduSignage-Backups]
   comment = Copias de Seguridad EduSignage Pi
   path = {install_dir}/backups
   browseable = yes
   read only = no
   guest ok = no
   valid users = {valid_users}
   create mask = 0640
   directory mask = 0750
   force user = edusignage
   force group = edusignage
# <<< EDUSIGNAGE SAMBA END <<<
"""

out = raw.rstrip() + "\n" + managed_block
with open(smb_conf, "w", encoding="utf-8") as fh:
    fh.write(out)
PYEOF

  if command -v testparm >/dev/null 2>&1; then
    testparm -s "$SMB_CONF" >/dev/null 2>&1 || true
  fi
fi

# Permitir acceso de grupo en backups y media manteniendo permisos seguros
chmod 2775 "${INSTALL_DIR}/media" 2>/dev/null || true
chmod 2750 "${INSTALL_DIR}/backups" 2>/dev/null || true

if command -v systemctl >/dev/null 2>&1; then
  systemctl enable smbd >/dev/null 2>&1 || true
  systemctl enable nmbd >/dev/null 2>&1 || true
  if systemctl is-active --quiet smbd 2>/dev/null; then
    systemctl reload-or-restart smbd >/dev/null 2>&1 || true
  fi
  if systemctl list-unit-files | grep -q '^nmbd\.service'; then
    systemctl start nmbd >/dev/null 2>&1 || true
  fi
fi

echo "SAMBA_CONFIG_OK valid_users=${VALID_USERS_LIST}"
