#!/usr/bin/env bash
set -euo pipefail

# EduSignage Pi - Reglas udev y permisos V4L2 para webcam USB (Hall Cam)
UDEV_RULE="/etc/udev/rules.d/99-edusignage-webcam.rules"

echo "==> Configurando permisos V4L2 / udev para webcam USB..."

if id -u edusignage >/dev/null 2>&1; then
  usermod -aG video,render,audio,input edusignage 2>/dev/null || usermod -aG video edusignage 2>/dev/null || true
fi

cat <<'EOF' > "$UDEV_RULE"
# EduSignage Pi - Acceso a webcams USB (/dev/video*) para el usuario de servicio 'edusignage' (grupo video)
SUBSYSTEM=="video4linux", KERNEL=="video[0-9]*", GROUP="video", MODE="0660", TAG+="uaccess"
EOF
chmod 0644 "$UDEV_RULE"

if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules 2>/dev/null || true
  udevadm trigger --subsystem-match=video4linux 2>/dev/null || true
fi

# Ajuste inmediato en caliente sobre dispositivos ya enchufados
for dev in /dev/video[0-9]*; do
  if [[ -e "$dev" ]]; then
    chgrp video "$dev" 2>/dev/null || true
    chmod 0660 "$dev" 2>/dev/null || true
  fi
done

echo "  - Reglas udev V4L2 aplicadas."
