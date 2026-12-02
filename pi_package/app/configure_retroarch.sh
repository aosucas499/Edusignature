#!/usr/bin/env bash
set -euo pipefail

# EduSignage Pi - Autoconfiguración local de RetroArch, núcleos ligeros y mandos PS3/PS4
INSTALL_DIR="/opt/edusignage"
ROMS_DIR="${INSTALL_DIR}/media/roms"
RA_CFG_DIR="${INSTALL_DIR}/.config/retroarch"
RA_CFG_FILE="${RA_CFG_DIR}/retroarch.cfg"
RA_AUTOCONFIG_DIR="${RA_CFG_DIR}/autoconfig"
RA_UDEV_DIR="${RA_AUTOCONFIG_DIR}/udev"
RA_SAVES_DIR="${INSTALL_DIR}/data/retroarch/saves"
RA_STATES_DIR="${INSTALL_DIR}/data/retroarch/states"

RA_SDL2_DIR="${RA_AUTOCONFIG_DIR}/sdl2"
RA_DRIVER_CONF="${INSTALL_DIR}/data/retroarch_driver.conf"
JOYPAD_DRIVER="${EDUSIGNAGE_RA_JOYPAD_DRIVER:-}"
if [[ -z "$JOYPAD_DRIVER" && -f "$RA_DRIVER_CONF" ]]; then
  JOYPAD_DRIVER="$(tr -d '[:space:]' < "$RA_DRIVER_CONF" 2>/dev/null || true)"
fi
if [[ "$JOYPAD_DRIVER" != "udev" && "$JOYPAD_DRIVER" != "sdl2" ]]; then
  JOYPAD_DRIVER="sdl2"
fi

mkdir -p "$ROMS_DIR" "$RA_SAVES_DIR" "$RA_STATES_DIR" "$RA_UDEV_DIR" "$RA_SDL2_DIR"
chmod 0755 "$ROMS_DIR"
chown -R edusignage:edusignage "$ROMS_DIR" "${INSTALL_DIR}/data/retroarch" 2>/dev/null || true

if ! command -v retroarch >/dev/null 2>&1; then
  exit 0
fi

echo "==> Configurando RetroArch hacia ${ROMS_DIR}, núcleos ligeros y mandos PS3/PS4 (driver=${JOYPAD_DRIVER})..."

CANDIDATE_CORES=(
  libretro-nestopia
  libretro-fceumm
  libretro-snes9x
  libretro-bsnes-mercury-performance
  libretro-genesisplusgx
  libretro-picodrive
  libretro-gambatte
  libretro-mgba
  libretro-gpsp
  libretro-beetle-pce-fast
  libretro-mame2003-plus
  retroarch-assets
)

AVAILABLE_CORES=()
for core in "${CANDIDATE_CORES[@]}"; do
  if apt-cache show "$core" >/dev/null 2>&1; then
    AVAILABLE_CORES+=("$core")
  fi
done

if [[ ${#AVAILABLE_CORES[@]} -gt 0 ]]; then
  DEBIAN_FRONTEND=noninteractive apt-get install -y "${AVAILABLE_CORES[@]}" >/dev/null 2>&1 || true
  echo "  - Paquetes/núcleos libretro verificados: ${AVAILABLE_CORES[*]}"
fi

CORES_DIR=""
MULTIARCH=""
if command -v dpkg-architecture >/dev/null 2>&1; then
  MULTIARCH="$(dpkg-architecture -qDEB_HOST_MULTIARCH 2>/dev/null || true)"
fi
for candidate in \
  "/usr/lib/${MULTIARCH}/libretro" \
  "/usr/lib/arm-linux-gnueabihf/libretro" \
  "/usr/lib/aarch64-linux-gnu/libretro" \
  "/usr/lib/x86_64-linux-gnu/libretro" \
  "/usr/lib/libretro"; do
  if [[ -n "$candidate" && -d "$candidate" ]]; then
    CORES_DIR="$candidate"
    break
  fi
done

INFO_DIR=""
if [[ -d /usr/share/libretro/info ]]; then
  INFO_DIR="/usr/share/libretro/info"
elif [[ -n "$CORES_DIR" ]]; then
  INFO_DIR="$CORES_DIR"
fi

# Copiar perfiles autoconfig del sistema si existen (sin sobrescribir personalizaciones)
for sys_auto in /usr/share/libretro/autoconfig /usr/share/retroarch/autoconfig; do
  if [[ -d "$sys_auto" ]]; then
    cp -rn "$sys_auto/"* "$RA_AUTOCONFIG_DIR/" 2>/dev/null || true
  fi
done

# Perfiles explícitos DualShock 3 y DualShock 4 para udev
cat <<'EOF' > "${RA_UDEV_DIR}/Sony_DualShock3.cfg"
input_driver = "udev"
input_device = "Sony PLAYSTATION(R)3 Controller"
input_vendor_id = "1356"
input_product_id = "616"
input_b_btn = "0"
input_y_btn = "3"
input_select_btn = "8"
input_start_btn = "9"
input_up_btn = "13"
input_down_btn = "14"
input_left_btn = "15"
input_right_btn = "16"
input_a_btn = "1"
input_x_btn = "2"
input_l_btn = "4"
input_r_btn = "5"
input_l2_btn = "6"
input_r2_btn = "7"
input_l3_btn = "11"
input_r3_btn = "12"
input_l_x_plus_axis = "+0"
input_l_x_minus_axis = "-0"
input_l_y_plus_axis = "+1"
input_l_y_minus_axis = "-1"
input_r_x_plus_axis = "+3"
input_r_x_minus_axis = "-3"
input_r_y_plus_axis = "+4"
input_r_y_minus_axis = "-4"
input_enable_hotkey_btn = "8"
input_exit_emulator_btn = "9"
input_menu_toggle_btn = "10"
EOF

cp "${RA_UDEV_DIR}/Sony_DualShock3.cfg" "${RA_UDEV_DIR}/PLAYSTATION3_Controller.cfg"
sed -i 's/input_device = "Sony PLAYSTATION(R)3 Controller"/input_device = "PLAYSTATION(R)3 Controller"/' "${RA_UDEV_DIR}/PLAYSTATION3_Controller.cfg"

# Perfiles explícitos DualShock 3 para SDL2 (GameController API en Linux 6.x / RPi OS)
cat <<'EOF' > "${RA_SDL2_DIR}/Sony_DualShock3.cfg"
input_driver = "sdl2"
input_device = "Sony PLAYSTATION(R)3 Controller"
input_vendor_id = "1356"
input_product_id = "616"
input_b_btn = "0"
input_y_btn = "2"
input_select_btn = "4"
input_start_btn = "6"
input_up_btn = "11"
input_down_btn = "12"
input_left_btn = "13"
input_right_btn = "14"
input_a_btn = "1"
input_x_btn = "3"
input_l_btn = "9"
input_r_btn = "10"
input_l2_axis = "+4"
input_r2_axis = "+5"
input_l3_btn = "7"
input_r3_btn = "8"
input_l_x_plus_axis = "+0"
input_l_x_minus_axis = "-0"
input_l_y_plus_axis = "+1"
input_l_y_minus_axis = "-1"
input_r_x_plus_axis = "+2"
input_r_x_minus_axis = "-2"
input_r_y_plus_axis = "+3"
input_r_y_minus_axis = "-3"
input_enable_hotkey_btn = "4"
input_exit_emulator_btn = "6"
input_menu_toggle_btn = "5"
EOF

cp "${RA_SDL2_DIR}/Sony_DualShock3.cfg" "${RA_SDL2_DIR}/PLAYSTATION3_Controller.cfg"
sed -i 's/input_device = "Sony PLAYSTATION(R)3 Controller"/input_device = "PLAYSTATION(R)3 Controller"/' "${RA_SDL2_DIR}/PLAYSTATION3_Controller.cfg"

cp "${RA_SDL2_DIR}/Sony_DualShock3.cfg" "${RA_SDL2_DIR}/PS3_Controller.cfg"
sed -i 's/input_device = "Sony PLAYSTATION(R)3 Controller"/input_device = "PS3 Controller"/' "${RA_SDL2_DIR}/PS3_Controller.cfg"

cat <<'EOF' > "${RA_UDEV_DIR}/Sony_DualShock4.cfg"
input_driver = "udev"
input_device = "Sony Interactive Entertainment Wireless Controller"
input_vendor_id = "1356"
input_product_id = "2508"
input_b_btn = "0"
input_y_btn = "3"
input_select_btn = "8"
input_start_btn = "9"
input_up_btn = "h0up"
input_down_btn = "h0down"
input_left_btn = "h0left"
input_right_btn = "h0right"
input_a_btn = "1"
input_x_btn = "2"
input_l_btn = "4"
input_r_btn = "5"
input_l2_btn = "6"
input_r2_btn = "7"
input_l3_btn = "11"
input_r3_btn = "12"
input_l_x_plus_axis = "+0"
input_l_x_minus_axis = "-0"
input_l_y_plus_axis = "+1"
input_l_y_minus_axis = "-1"
input_r_x_plus_axis = "+3"
input_r_x_minus_axis = "-3"
input_r_y_plus_axis = "+4"
input_r_y_minus_axis = "-4"
input_enable_hotkey_btn = "8"
input_exit_emulator_btn = "9"
input_menu_toggle_btn = "10"
EOF

cp "${RA_UDEV_DIR}/Sony_DualShock4.cfg" "${RA_UDEV_DIR}/Sony_DualShock4_v1.cfg"
sed -i 's/input_device = "Sony Interactive Entertainment Wireless Controller"/input_device = "Wireless Controller"/; s/input_product_id = "2508"/input_product_id = "1476"/' "${RA_UDEV_DIR}/Sony_DualShock4_v1.cfg"

mkdir -p "$RA_CFG_DIR"
touch "$RA_CFG_FILE"

set_ra_key() {
  local key="$1"
  local val="$2"
  local escaped_val
  escaped_val="$(printf '%s' "$val" | sed 's/[&/\]/\\&/g')"
  if grep -qE "^[[:space:]]*${key}[[:space:]]*=" "$RA_CFG_FILE"; then
    sed -i -E "s|^[[:space:]]*${key}[[:space:]]*=.*|${key} = \"${escaped_val}\"|" "$RA_CFG_FILE"
  else
    echo "${key} = \"${val}\"" >> "$RA_CFG_FILE"
  fi
}

set_ra_key "rgui_browser_directory" "$ROMS_DIR"
set_ra_key "content_directory" "$ROMS_DIR"
set_ra_key "savefile_directory" "$RA_SAVES_DIR"
set_ra_key "savestate_directory" "$RA_STATES_DIR"
set_ra_key "system_directory" "$ROMS_DIR"
set_ra_key "video_fullscreen" "true"
set_ra_key "menu_show_online_updater" "false"

# Mandos PS3/PS4 USB y Bluetooth: driver sdl2 por defecto bajo X11/systemd (o udev si se elige en panel)
if [[ "$JOYPAD_DRIVER" == "sdl2" ]]; then
  set_ra_key "input_driver" "x"
  set_ra_key "input_joypad_driver" "sdl2"
else
  set_ra_key "input_driver" "udev"
  set_ra_key "input_joypad_driver" "udev"
fi
set_ra_key "input_autodetect_enable" "true"
set_ra_key "joypad_autoconfig_dir" "$RA_AUTOCONFIG_DIR"
set_ra_key "input_all_users_control_menu" "true"
set_ra_key "input_max_users" "4"
set_ra_key "input_rumble_enable" "true"
set_ra_key "enable_device_vibration" "true"
set_ra_key "input_menu_toggle_gamepad_combo" "4"

if [[ -n "$CORES_DIR" ]]; then
  set_ra_key "libretro_directory" "$CORES_DIR"
fi
if [[ -n "$INFO_DIR" ]]; then
  set_ra_key "libretro_info_path" "$INFO_DIR"
fi

echo "$JOYPAD_DRIVER" > "$RA_DRIVER_CONF"
chown -R edusignage:edusignage "${INSTALL_DIR}/.config" "${INSTALL_DIR}/data/retroarch" "$ROMS_DIR" 2>/dev/null || true
chown edusignage:edusignage "$RA_DRIVER_CONF" 2>/dev/null || true
chmod 0644 "$RA_CFG_FILE" "$RA_DRIVER_CONF" "${RA_UDEV_DIR}/"*.cfg "${RA_SDL2_DIR}/"*.cfg
echo "  - RetroArch configurado con driver '${JOYPAD_DRIVER}' y soporte PS3/PS4 (${RA_CFG_FILE})."
