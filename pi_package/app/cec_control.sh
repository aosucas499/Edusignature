#!/usr/bin/env bash
set -uo pipefail

# EduSignage Pi - Controlador unificado HDMI-CEC
# Usa cec-ctl (v4l-utils, interfaz KMS moderna /dev/cec*) como motor principal
# y cec-client (cec-utils) como respaldo automático.

ACTION="${1:-status}"
MODE="${2:-}"
IS_BOOT=false
if [[ "$MODE" == "--boot" ]]; then
  IS_BOOT=true
fi

CEC_CTL_BIN="$(command -v cec-ctl || true)"
CEC_CLIENT_BIN="$(command -v cec-client || true)"

find_cec_devices() {
  local devs=()
  local dev
  for dev in /dev/cec0 /dev/cec1 /dev/cec[0-9]*; do
    if [[ -e "$dev" ]]; then
      local seen=false
      local existing
      for existing in "${devs[@]+"${devs[@]}"}"; do
        if [[ "$existing" == "$dev" ]]; then
          seen=true
          break
        fi
      done
      if [[ "$seen" == "false" ]]; then
        devs+=("$dev")
      fi
    fi
  done
  printf '%s\n' "${devs[@]+"${devs[@]}"}"
}

get_phys_addr() {
  local dev="$1"
  if [[ -z "$CEC_CTL_BIN" ]]; then
    return 0
  fi
  "$CEC_CTL_BIN" -d "$dev" 2>/dev/null \
    | sed -n 's/.*Physical Address[[:space:]]*:[[:space:]]*\([0-9a-fA-F.]*\).*/\1/p' \
    | head -n 1 \
    | tr '[:upper:]' '[:lower:]'
}

json_escape() {
  local s="${1:-}"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/ }"
  s="${s//$'\r'/ }"
  printf '%s' "$s"
}

emit_json() {
  local ok="$1"
  local action="$2"
  local engine="$3"
  local device="$4"
  local phys="$5"
  local msg="$6"
  printf '{"ok":%s,"action":"%s","engine":"%s","device":"%s","physicalAddress":"%s","cecCtlInstalled":%s,"cecClientInstalled":%s,"message":"%s"}\n' \
    "$ok" \
    "$(json_escape "$action")" \
    "$(json_escape "$engine")" \
    "$(json_escape "$device")" \
    "$(json_escape "$phys")" \
    "$( [[ -n "$CEC_CTL_BIN" ]] && echo true || echo false )" \
    "$( [[ -n "$CEC_CLIENT_BIN" ]] && echo true || echo false )" \
    "$(json_escape "$msg")"
}

mapfile -t CEC_DEVS < <(find_cec_devices)

if [[ "$ACTION" == "status" ]]; then
  first_dev="${CEC_DEVS[0]:-}"
  phys=""
  engine="none"
  if [[ -n "$CEC_CTL_BIN" && -n "$first_dev" ]]; then
    engine="cec-ctl"
    phys="$(get_phys_addr "$first_dev" || true)"
  elif [[ -n "$CEC_CLIENT_BIN" ]]; then
    engine="cec-client"
  fi
  if [[ -n "$CEC_CTL_BIN" || -n "$CEC_CLIENT_BIN" ]]; then
    msg="CEC disponible (${engine}${first_dev:+, ${first_dev}}${phys:+, dir. física ${phys}})."
    emit_json "true" "status" "$engine" "$first_dev" "$phys" "$msg"
    exit 0
  else
    emit_json "false" "status" "none" "" "" "No se encontraron cec-ctl ni cec-client instalados."
    exit 1
  fi
fi

if [[ "$ACTION" != "on" && "$ACTION" != "off" ]]; then
  emit_json "false" "$ACTION" "none" "" "" "Acción CEC no válida: usa on, off o status."
  exit 1
fi

USED_ENGINE=""
USED_DEV=""
USED_PHYS=""
CEC_SUCCESS=false

if [[ -n "$CEC_CTL_BIN" && ${#CEC_DEVS[@]} -gt 0 ]]; then
  for dev in "${CEC_DEVS[@]}"; do
    # Registrar adaptador como Playback Device (necesario en KMS para emitir comandos CEC)
    "$CEC_CTL_BIN" -d "$dev" --playback --osd-name "EduSignage" >/dev/null 2>&1 || true

    if [[ "$ACTION" == "on" ]]; then
      view_ok=false
      if "$CEC_CTL_BIN" -d "$dev" --to 0 --image-view-on >/dev/null 2>&1; then
        view_ok=true
      fi

      # Esperar brevemente a que la TV publique su dirección física EDID tras despertar
      max_tries=3
      sleep_sec=0.4
      if [[ "$IS_BOOT" == "true" ]]; then
        max_tries=8
        sleep_sec=1
      fi

      phys=""
      for _ in $(seq 1 "$max_tries"); do
        phys="$(get_phys_addr "$dev" || true)"
        if [[ -n "$phys" && "$phys" != "f.f.f.f" ]]; then
          break
        fi
        sleep "$sleep_sec"
      done

      if [[ -z "$phys" || "$phys" == "f.f.f.f" ]]; then
        phys="1.0.0.0"
      fi

      active_ok=false
      if "$CEC_CTL_BIN" -d "$dev" --active-source "phys-addr=${phys}" >/dev/null 2>&1; then
        active_ok=true
      fi

      if [[ "$view_ok" == "true" || "$active_ok" == "true" ]]; then
        CEC_SUCCESS=true
        USED_ENGINE="cec-ctl"
        USED_DEV="$dev"
        USED_PHYS="$phys"
        break
      fi
    else
      if "$CEC_CTL_BIN" -d "$dev" --to 0 --standby >/dev/null 2>&1; then
        CEC_SUCCESS=true
        USED_ENGINE="cec-ctl"
        USED_DEV="$dev"
        USED_PHYS="$(get_phys_addr "$dev" || true)"
        break
      fi
    fi
  done
fi

# Respaldo automático con cec-client (cec-utils) si cec-ctl no pudo ejecutarse o falló
if [[ "$CEC_SUCCESS" != "true" && -n "$CEC_CLIENT_BIN" ]]; then
  if [[ "$ACTION" == "on" ]]; then
    if printf 'on 0\nas\n' | timeout 12 "$CEC_CLIENT_BIN" -s -d 1 >/dev/null 2>&1; then
      CEC_SUCCESS=true
      USED_ENGINE="cec-client"
      USED_DEV="cec-client"
    fi
  else
    if printf 'standby 0\n' | timeout 10 "$CEC_CLIENT_BIN" -s -d 1 >/dev/null 2>&1; then
      CEC_SUCCESS=true
      USED_ENGINE="cec-client"
      USED_DEV="cec-client"
    fi
  fi
fi

if [[ "$CEC_SUCCESS" == "true" ]]; then
  if [[ "$ACTION" == "on" ]]; then
    emit_json "true" "on" "$USED_ENGINE" "$USED_DEV" "$USED_PHYS" \
      "Señal CEC de encendido y HDMI activo enviada mediante ${USED_ENGINE} (${USED_DEV}${USED_PHYS:+, ${USED_PHYS}})."
  else
    emit_json "true" "off" "$USED_ENGINE" "$USED_DEV" "$USED_PHYS" \
      "Señal CEC de apagado (Standby) enviada mediante ${USED_ENGINE} (${USED_DEV})."
  fi
  exit 0
fi

emit_json "false" "$ACTION" "none" "${CEC_DEVS[0]:-}" "" \
  "No se pudo enviar señal CEC (${ACTION}). Comprueba que el televisor soporte HDMI-CEC (Anynet+/SimpLink/BRAVIA Sync) y el cable HDMI."
if [[ "$IS_BOOT" == "true" ]]; then
  exit 0
fi
exit 1
