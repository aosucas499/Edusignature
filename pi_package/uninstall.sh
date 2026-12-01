#!/usr/bin/env bash
set -euo pipefail

# EduSignage Pi - Desinstalador Seguro (restaura escritorio previo si existía)
if [[ $EUID -ne 0 ]]; then
  echo "ERROR: Ejecuta con sudo: sudo ./uninstall.sh"
  exit 1
fi

echo "==> Deteniendo y deshabilitando servicios EduSignage..."
for svc in edusignage-web edusignage-scheduler edusignage-player edusignage-x11 edusignage-cec-boot edusignage-system-helper; do
  systemctl disable --now "${svc}.service" 2>/dev/null || true
  rm -f "/etc/systemd/system/${svc}.service"
done
systemctl daemon-reload

rm -f /etc/avahi/services/edusignage.service
rm -f /etc/xdg/openbox/edusignage-xinitrc
rm -f /etc/udev/rules.d/99-edusignage-gamepads.rules
udevadm control --reload-rules 2>/dev/null || true

for unit in display-manager lightdm greetd gdm3 sddm xdm getty@tty1 autologin@tty1; do
  systemctl unmask "${unit}.service" 2>/dev/null || true
done

if [[ -f /opt/edusignage/backups/prev_default_target.txt ]]; then
  PREV_TARGET="$(cat /opt/edusignage/backups/prev_default_target.txt | tr -d '[:space:]')"
  if [[ -n "$PREV_TARGET" ]]; then
    systemctl set-default "$PREV_TARGET" || true
  fi
fi

if [[ -f /opt/edusignage/backups/prev_tty1.txt ]]; then
  while IFS= read -r tty_unit; do
    [[ -n "$tty_unit" ]] && systemctl enable --now "${tty_unit}.service" 2>/dev/null || true
  done < /opt/edusignage/backups/prev_tty1.txt
else
  systemctl enable --now getty@tty1.service 2>/dev/null || true
fi

if [[ -f /opt/edusignage/backups/prev_dm.txt ]]; then
  while IFS= read -r dm; do
    [[ -n "$dm" ]] && systemctl enable --now "${dm}.service" || true
  done < /opt/edusignage/backups/prev_dm.txt
fi

read -r -p "¿Eliminar también la base de datos y archivos multimedia en /opt/edusignage? [s/N]: " PURGE
if [[ "${PURGE,,}" == "s" || "${PURGE,,}" == "y" ]]; then
  rm -rf /opt/edusignage
  userdel edusignage 2>/dev/null || true
  echo "==> Todos los archivos y datos fueron eliminados."
else
  echo "==> Servicios eliminados. Datos preservados en /opt/edusignage."
fi
