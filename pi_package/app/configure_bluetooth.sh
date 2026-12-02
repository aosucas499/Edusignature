#!/usr/bin/env bash
set -euo pipefail

# EduSignage Pi - Configuración de BlueZ y permisos udev para mandos PS3 (DualShock 3) y PS4 (DualShock 4)
INSTALL_DIR="/opt/edusignage"
BT_INPUT_CONF="/etc/bluetooth/input.conf"
UDEV_RULE="/etc/udev/rules.d/99-edusignage-gamepads.rules"

echo "==> Configurando pila Bluetooth (BlueZ) para mandos PS3 y PS4..."

if id -u edusignage >/dev/null 2>&1; then
  usermod -aG input,bluetooth edusignage 2>/dev/null || usermod -aG input edusignage 2>/dev/null || true
fi

if [[ -d /etc/bluetooth ]]; then
  if [[ ! -f "$BT_INPUT_CONF" ]]; then
    printf '[General]\nClassicBondedOnly=false\nUserspaceHID=true\n' > "$BT_INPUT_CONF"
  else
    cp -n "$BT_INPUT_CONF" "${INSTALL_DIR}/backups/bluetooth_input.conf.bak" 2>/dev/null || true
    if ! grep -qE '^\[General\]' "$BT_INPUT_CONF"; then
      sed -i '1i [General]' "$BT_INPUT_CONF"
    fi
    if grep -qE '^[#[:space:]]*ClassicBondedOnly=' "$BT_INPUT_CONF"; then
      sed -i -E 's/^[#[:space:]]*ClassicBondedOnly=.*/ClassicBondedOnly=false/' "$BT_INPUT_CONF"
    else
      sed -i '/^\[General\]/a ClassicBondedOnly=false' "$BT_INPUT_CONF"
    fi
    if grep -qE '^[#[:space:]]*UserspaceHID=' "$BT_INPUT_CONF"; then
      sed -i -E 's/^[#[:space:]]*UserspaceHID=.*/UserspaceHID=true/' "$BT_INPUT_CONF"
    else
      sed -i '/^\[General\]/a UserspaceHID=true' "$BT_INPUT_CONF"
    fi
  fi
fi

if command -v modprobe >/dev/null 2>&1; then
  modprobe hid_sony 2>/dev/null || true
fi

cat <<'EOF' > "$UDEV_RULE"
# EduSignage Pi - Permisos para mandos PS3 / PS4 (USB y Bluetooth: evdev, js, hidraw y vibración) para grupo input
SUBSYSTEM=="input", KERNEL=="event*|js*", MODE="0660", GROUP="input"
SUBSYSTEM=="input", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0268", ENV{ID_INPUT}="1", ENV{ID_INPUT_JOYSTICK}="1", MODE="0660", GROUP="input"
SUBSYSTEM=="input", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="05c4", ENV{ID_INPUT}="1", ENV{ID_INPUT_JOYSTICK}="1", MODE="0660", GROUP="input"
SUBSYSTEM=="input", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="09cc", ENV{ID_INPUT}="1", ENV{ID_INPUT_JOYSTICK}="1", MODE="0660", GROUP="input"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0268", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="05c4", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="09cc", MODE="0660", GROUP="input", TAG+="uaccess"
SUBSYSTEM=="hidraw", ATTRS{idVendor}=="054c", ATTRS{idProduct}=="0ce6", MODE="0660", GROUP="input", TAG+="uaccess"
EOF
chmod 0644 "$UDEV_RULE"

if command -v udevadm >/dev/null 2>&1; then
  udevadm control --reload-rules 2>/dev/null || true
  udevadm trigger --subsystem-match=input --subsystem-match=hidraw 2>/dev/null || true
fi

chgrp input /dev/input/event* /dev/input/js* /dev/hidraw* 2>/dev/null || true
chmod 0660 /dev/input/event* /dev/input/js* /dev/hidraw* 2>/dev/null || true

if command -v rfkill >/dev/null 2>&1; then
  rfkill unblock bluetooth 2>/dev/null || true
fi

if systemctl list-unit-files bluetooth.service >/dev/null 2>&1; then
  systemctl enable bluetooth.service 2>/dev/null || true
  systemctl restart bluetooth.service 2>/dev/null || true
fi

if command -v bluetoothctl >/dev/null 2>&1; then
  bluetoothctl power on >/dev/null 2>&1 || true
  bluetoothctl pairable on >/dev/null 2>&1 || true
fi

echo "  - Bluetooth y reglas udev PS3/PS4 configurados correctamente."
