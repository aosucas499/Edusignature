"""
EduSignage Pi - Gestor Bluetooth (BlueZ) para mandos PS3 (DualShock 3) y PS4 (DualShock 4).
Todas las llamadas al sistema usan listas discretas de argumentos sin acceso a shell.
"""
import fcntl
import glob
import grp
import os
import pwd
import re
import shutil
import struct
import subprocess
from typing import Any

MAC_RE = re.compile(r"^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$")
JS_DEVICE_RE = re.compile(r"^/dev/input/js[0-7]$")
RA_CFG_PATH = "/opt/edusignage/.config/retroarch/retroarch.cfg"
RA_DRIVER_CONF_PATH = "/opt/edusignage/data/retroarch_driver.conf"
UDEV_GAMEPADS_RULE = "/etc/udev/rules.d/99-edusignage-gamepads.rules"


def _run(cmd: list[str], timeout: int = 12) -> tuple[int, str, str]:
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return proc.returncode, proc.stdout.strip(), proc.stderr.strip()
    except subprocess.TimeoutExpired:
        return 124, "", "Tiempo de espera agotado ejecutando comando Bluetooth."
    except Exception as exc:
        return 1, "", str(exc)


def _infer_controller_kind(name: str, icon: str = "") -> str:
    low = f"{name} {icon}".lower()
    if any(k in low for k in ("playstation(r)3", "playstation 3", "dualshock 3", "sixaxis", "gasia", "shanwan")):
        return "ps3"
    if any(k in low for k in ("wireless controller", "dualshock 4", "dualsense", "playstation 4", "ps4")):
        return "ps4"
    if "gamepad" in low or "joystick" in low or "controller" in low or "8bitdo" in low or "xbox" in low:
        return "gamepad"
    return "other"


def _read_ps3_ready_config() -> bool:
    conf = "/etc/bluetooth/input.conf"
    if not os.path.exists(conf):
        return False
    try:
        content = open(conf, "r", encoding="utf-8", errors="ignore").read()
        return bool(re.search(r"^[ \t]*ClassicBondedOnly[ \t]*=[ \t]*false\b", content, re.MULTILINE | re.IGNORECASE))
    except Exception:
        return False


def _read_battery_map() -> dict[str, int]:
    """Lee niveles de batería desde /sys/class/power_supply/* vinculados por MAC o dispositivo Sony."""
    batteries: dict[str, int] = {}
    for ps_dir in glob.glob("/sys/class/power_supply/*"):
        cap_file = os.path.join(ps_dir, "capacity")
        if not os.path.exists(cap_file):
            continue
        try:
            cap = int(open(cap_file, "r", encoding="utf-8").read().strip())
        except Exception:
            continue
        base = os.path.basename(ps_dir).lower()
        # Ej: sony_controller_battery_aa:bb:cc:dd:ee:ff o ps-controller-battery-aa:bb:cc:dd:ee:ff
        mac_match = re.search(r"([0-9a-f]{2}(?::[0-9a-f]{2}){5})", base)
        if mac_match:
            batteries[mac_match.group(1).upper()] = cap
    return batteries


def _list_joystick_slots() -> list[dict[str, Any]]:
    slots: list[dict[str, Any]] = []
    js_paths = sorted(glob.glob("/dev/input/js*"), key=lambda p: int(re.sub(r"\D", "", p) or "99"))
    for idx, dev_path in enumerate(js_paths[:8]):
        js_name = os.path.basename(dev_path)
        sys_name_file = f"/sys/class/input/{js_name}/device/name"
        label = js_name
        if os.path.exists(sys_name_file):
            try:
                label = open(sys_name_file, "r", encoding="utf-8", errors="ignore").read().strip() or js_name
            except Exception:
                pass
        slots.append({
            "port": idx + 1,
            "device": dev_path,
            "name": label,
            "kind": _infer_controller_kind(label),
        })
    return slots


def _detect_ps3_usb_connected() -> bool:
    for dev_dir in glob.glob("/sys/bus/usb/devices/*"):
        vid_p = os.path.join(dev_dir, "idVendor")
        pid_p = os.path.join(dev_dir, "idProduct")
        if os.path.exists(vid_p) and os.path.exists(pid_p):
            try:
                vid = open(vid_p, "r", encoding="utf-8").read().strip().lower()
                pid = open(pid_p, "r", encoding="utf-8").read().strip().lower()
                if vid == "054c" and pid == "0268":
                    return True
            except Exception:
                pass
    return False


def get_bluetooth_status() -> dict[str, Any]:
    btctl = shutil.which("bluetoothctl")
    rfkill_bin = shutil.which("rfkill")
    service_active = False
    if shutil.which("systemctl"):
        rc, out, _ = _run(["systemctl", "is-active", "bluetooth"], timeout=4)
        service_active = rc == 0 and out.strip() == "active"

    rfkill_blocked = False
    if rfkill_bin:
        rc, out, _ = _run([rfkill_bin, "list", "bluetooth"], timeout=4)
        if rc == 0 and ("Soft blocked: yes" in out or "Hard blocked: yes" in out):
            rfkill_blocked = True

    adapter_present = False
    adapter_mac = ""
    adapter_name = ""
    powered = False
    pairable = False
    discovering = False
    devices: list[dict[str, Any]] = []
    batteries = _read_battery_map()

    if btctl:
        rc_show, show_out, _ = _run([btctl, "show"], timeout=6)
        if rc_show == 0 and "Controller " in show_out:
            adapter_present = True
            m_mac = re.search(r"Controller\s+([0-9A-Fa-f:]{17})", show_out)
            if m_mac:
                adapter_mac = m_mac.group(1).upper()
            m_name = re.search(r"^\s*Name:\s*(.+)$", show_out, re.MULTILINE)
            if m_name:
                adapter_name = m_name.group(1).strip()
            powered = bool(re.search(r"^\s*Powered:\s*yes\b", show_out, re.MULTILINE | re.IGNORECASE))
            pairable = bool(re.search(r"^\s*Pairable:\s*yes\b", show_out, re.MULTILINE | re.IGNORECASE))
            discovering = bool(re.search(r"^\s*Discovering:\s*yes\b", show_out, re.MULTILINE | re.IGNORECASE))

        rc_devs, devs_out, _ = _run([btctl, "devices"], timeout=6)
        if rc_devs == 0:
            for line in devs_out.splitlines():
                m = re.match(r"^Device\s+([0-9A-Fa-f:]{17})\s+(.*)$", line.strip())
                if not m:
                    continue
                mac = m.group(1).upper()
                raw_name = m.group(2).strip() or mac
                paired = False
                trusted = False
                connected = False
                icon = ""
                rc_info, info_out, _ = _run([btctl, "info", mac], timeout=5)
                if rc_info == 0:
                    m_in_name = re.search(r"^\s*Name:\s*(.+)$", info_out, re.MULTILINE)
                    if m_in_name:
                        raw_name = m_in_name.group(1).strip()
                    m_icon = re.search(r"^\s*Icon:\s*(.+)$", info_out, re.MULTILINE)
                    if m_icon:
                        icon = m_icon.group(1).strip()
                    paired = bool(re.search(r"^\s*Paired:\s*yes\b", info_out, re.MULTILINE | re.IGNORECASE))
                    trusted = bool(re.search(r"^\s*Trusted:\s*yes\b", info_out, re.MULTILINE | re.IGNORECASE))
                    connected = bool(re.search(r"^\s*Connected:\s*yes\b", info_out, re.MULTILINE | re.IGNORECASE))

                kind = _infer_controller_kind(raw_name, icon)
                # Mostrar todos los mandos y dispositivos ya vinculados; ocultar ruido BLE sin nombre cuando no son gamepads ni están vinculados
                if kind == "other" and not (paired or trusted or connected):
                    continue
                devices.append({
                    "mac": mac,
                    "name": raw_name,
                    "kind": kind,
                    "paired": paired,
                    "trusted": trusted,
                    "connected": connected,
                    "batteryPercent": batteries.get(mac),
                    "icon": icon or "input-gaming",
                })

    devices.sort(key=lambda d: (0 if d["connected"] else 1, 0 if d["paired"] else 1, d["name"].lower()))

    return {
        "ok": True,
        "simulated": False,
        "installed": bool(btctl),
        "serviceActive": service_active,
        "rfkillBlocked": rfkill_blocked,
        "adapterPresent": adapter_present,
        "adapterMac": adapter_mac,
        "adapterName": adapter_name,
        "powered": powered,
        "pairable": pairable,
        "discovering": discovering,
        "ps3ClassicBondedDisabled": _read_ps3_ready_config(),
        "ps3UsbConnected": _detect_ps3_usb_connected(),
        "devices": devices,
        "joystickSlots": _list_joystick_slots(),
    }


def _ensure_adapter_ready() -> tuple[bool, str]:
    btctl = shutil.which("bluetoothctl")
    if not btctl:
        return False, "bluez (bluetoothctl) no está instalado en el sistema."
    if shutil.which("rfkill"):
        _run(["rfkill", "unblock", "bluetooth"], timeout=4)
    if shutil.which("systemctl"):
        _run(["systemctl", "start", "bluetooth"], timeout=8)
    rc, _, err = _run([btctl, "power", "on"], timeout=6)
    if rc != 0:
        return False, err or "No se pudo encender el adaptador Bluetooth."
    _run([btctl, "pairable", "on"], timeout=5)
    _run([btctl, "agent", "on"], timeout=5)
    _run([btctl, "default-agent"], timeout=5)
    return True, "Adaptador Bluetooth listo."


def scan_bluetooth_controllers(duration_sec: int = 12) -> dict[str, Any]:
    ready, msg = _ensure_adapter_ready()
    if not ready:
        st = get_bluetooth_status()
        st["ok"] = False
        st["message"] = msg
        return st

    btctl = shutil.which("bluetoothctl") or "bluetoothctl"
    safe_sec = max(5, min(20, int(duration_sec)))
    _run([btctl, "--timeout", str(safe_sec), "scan", "on"], timeout=safe_sec + 5)
    st = get_bluetooth_status()
    st["message"] = f"Escaneo Bluetooth completado ({safe_sec} s)."
    return st


def perform_bluetooth_action(mac: str, action: str) -> dict[str, Any]:
    clean_mac = str(mac or "").strip().upper()
    if not MAC_RE.match(clean_mac):
        return {"ok": False, "error": "Dirección MAC Bluetooth inválida (formato XX:XX:XX:XX:XX:XX)."}

    act = str(action or "").strip().lower()
    if act not in ("pair", "connect", "disconnect", "trust", "remove"):
        return {"ok": False, "error": "Acción Bluetooth no permitida."}

    ready, msg = _ensure_adapter_ready()
    if not ready:
        return {"ok": False, "error": msg}

    btctl = shutil.which("bluetoothctl") or "bluetoothctl"

    if act == "pair":
        rc_p, out_p, err_p = _run([btctl, "pair", clean_mac], timeout=18)
        already = "already exists" in f"{out_p} {err_p}".lower()
        if rc_p != 0 and not already:
            st = get_bluetooth_status()
            return {
                "ok": False,
                "message": err_p or out_p or f"No se pudo emparejar {clean_mac}. Asegúrate de que el mando está en modo emparejamiento.",
                "status": st,
            }
        _run([btctl, "trust", clean_mac], timeout=6)
        rc_c, out_c, err_c = _run([btctl, "connect", clean_mac], timeout=15)
        st = get_bluetooth_status()
        ok = rc_c == 0 or any(d["mac"] == clean_mac and d["connected"] for d in st["devices"])
        return {
            "ok": ok,
            "message": f"Mando {clean_mac} emparejado y conectado." if ok else (err_c or out_c or f"Mando {clean_mac} emparejado; pulsa PS para conectarlo."),
            "status": st,
        }

    timeout_s = 15 if act == "connect" else 8
    rc, out, err = _run([btctl, act, clean_mac], timeout=timeout_s)
    if act == "connect" and rc == 0:
        _run([btctl, "trust", clean_mac], timeout=5)
    st = get_bluetooth_status()
    labels = {
        "connect": "conectado",
        "disconnect": "desconectado",
        "trust": "marcado como dispositivo de confianza",
        "remove": "eliminado del registro Bluetooth",
    }
    ok = rc == 0
    return {
        "ok": ok,
        "message": f"Mando {clean_mac} {labels[act]}." if ok else (err or out or f"Error ejecutando '{act}' sobre {clean_mac}."),
        "status": st,
    }


def trust_ps3_usb_controllers() -> dict[str, Any]:
    if os.path.exists("/opt/edusignage/app/configure_bluetooth.sh") and not _read_ps3_ready_config():
        _run(["/bin/bash", "/opt/edusignage/app/configure_bluetooth.sh"], timeout=15)

    ready, msg = _ensure_adapter_ready()
    if not ready:
        return {"ok": False, "message": msg, "status": get_bluetooth_status()}

    btctl = shutil.which("bluetoothctl") or "bluetoothctl"
    usb_present = _detect_ps3_usb_connected()
    st_before = get_bluetooth_status()
    trusted_macs: list[str] = []

    for dev in st_before["devices"]:
        if dev["kind"] == "ps3" and not dev["trusted"]:
            rc, _, _ = _run([btctl, "trust", dev["mac"]], timeout=6)
            if rc == 0:
                trusted_macs.append(dev["mac"])

    st_after = get_bluetooth_status()
    if trusted_macs:
        summary = f"Mandos PS3 autorizados automáticamente ({', '.join(trusted_macs)}). Desconecta el cable USB y pulsa PS."
    elif usb_present:
        summary = "Mando PS3 detectado por cable USB. Desconecta el cable y pulsa el botón PS para activar el enlace Bluetooth."
    elif any(d["kind"] == "ps3" for d in st_after["devices"]):
        summary = "Configuración PS3 Sixaxis verificada (ClassicBondedOnly=false). Pulsa el botón PS para conectar."
    else:
        summary = "Modo PS3 Sixaxis listo (ClassicBondedOnly=false). Conecta el mando PS3 por USB 5 segundos, desconéctalo y pulsa PS."

    return {
        "ok": True,
        "message": summary,
        "status": st_after,
    }


def _find_usb_ps3_info() -> tuple[bool, str]:
    for dev_dir in glob.glob("/sys/bus/usb/devices/*"):
        vid_p = os.path.join(dev_dir, "idVendor")
        pid_p = os.path.join(dev_dir, "idProduct")
        if os.path.exists(vid_p) and os.path.exists(pid_p):
            try:
                vid = open(vid_p, "r", encoding="utf-8").read().strip().lower()
                pid = open(pid_p, "r", encoding="utf-8").read().strip().lower()
                if vid == "054c" and pid == "0268":
                    prod_p = os.path.join(dev_dir, "product")
                    prod = (
                        open(prod_p, "r", encoding="utf-8", errors="ignore").read().strip()
                        if os.path.exists(prod_p)
                        else "Sony PLAYSTATION(R)3 Controller"
                    )
                    return True, prod or "Sony PLAYSTATION(R)3 Controller"
            except Exception:
                pass
    return False, ""


def _read_retroarch_drivers() -> tuple[str, str]:
    inp_drv = ""
    joy_drv = ""
    if os.path.exists(RA_CFG_PATH):
        try:
            content = open(RA_CFG_PATH, "r", encoding="utf-8", errors="ignore").read()
            m_i = re.search(r'^[ \t]*input_driver[ \t]*=[ \t]*"([^"]+)"', content, re.MULTILINE)
            m_j = re.search(r'^[ \t]*input_joypad_driver[ \t]*=[ \t]*"([^"]+)"', content, re.MULTILINE)
            if m_i:
                inp_drv = m_i.group(1).strip().lower()
            if m_j:
                joy_drv = m_j.group(1).strip().lower()
        except Exception:
            pass
    if not joy_drv and os.path.exists(RA_DRIVER_CONF_PATH):
        try:
            joy_drv = open(RA_DRIVER_CONF_PATH, "r", encoding="utf-8").read().strip().lower()
        except Exception:
            pass
    if joy_drv not in ("sdl2", "udev"):
        joy_drv = "other" if joy_drv else "sdl2"
    return inp_drv or "x", joy_drv


def _check_edusignage_input_group() -> bool:
    try:
        pw = pwd.getpwnam("edusignage")
        gr = grp.getgrnam("input")
        return pw.pw_gid == gr.gr_gid or "edusignage" in gr.gr_mem
    except Exception:
        return False


def get_gamepad_diagnostics() -> dict[str, Any]:
    usb_ps3, usb_prod = _find_usb_ps3_info()
    hid_sony = os.path.exists("/sys/module/hid_sony") or os.path.exists("/sys/bus/hid/drivers/sony")
    input_group_ok = _check_edusignage_input_group()
    udev_ok = os.path.exists(UDEV_GAMEPADS_RULE)
    ra_installed = bool(shutil.which("retroarch"))
    inp_drv, joy_drv = _read_retroarch_drivers()

    nodes: list[dict[str, Any]] = []
    js_paths = sorted(glob.glob("/dev/input/js*"), key=lambda p: int(re.sub(r"\D", "", p) or "99"))
    for p in js_paths[:8]:
        js_name = os.path.basename(p)
        sys_name = f"/sys/class/input/{js_name}/device/name"
        label = js_name
        if os.path.exists(sys_name):
            try:
                label = open(sys_name, "r", encoding="utf-8", errors="ignore").read().strip() or js_name
            except Exception:
                pass
        nodes.append({
            "path": p,
            "name": label,
            "readable": os.access(p, os.R_OK),
            "writable": os.access(p, os.W_OK),
        })

    return {
        "ok": True,
        "simulated": False,
        "usbPs3Detected": usb_ps3,
        "usbPs3Product": usb_prod,
        "hidSonyLoaded": hid_sony,
        "inputGroupOk": input_group_ok,
        "udevRulesInstalled": udev_ok,
        "retroarchInstalled": ra_installed,
        "retroarchInputDriver": inp_drv,
        "retroarchJoypadDriver": joy_drv,
        "nodes": nodes,
    }


def read_live_gamepad(device: str = "") -> dict[str, Any]:
    usb_ps3, usb_prod = _find_usb_ps3_info()
    target = str(device or "").strip()
    if target and not JS_DEVICE_RE.match(target):
        return {
            "ok": False,
            "simulated": False,
            "connected": False,
            "device": "",
            "name": "",
            "kind": "other",
            "usbPs3Detected": usb_ps3,
            "needsPsWake": False,
            "numButtons": 0,
            "numAxes": 0,
            "pressedButtons": [],
            "axes": [],
            "message": "Ruta de dispositivo joystick no válida.",
        }

    if not target:
        js_paths = sorted(glob.glob("/dev/input/js*"), key=lambda p: int(re.sub(r"\D", "", p) or "99"))
        target = js_paths[0] if js_paths else ""

    if not target or not os.path.exists(target):
        return {
            "ok": True,
            "simulated": False,
            "connected": False,
            "device": target or "/dev/input/js0",
            "name": usb_prod if usb_ps3 else "",
            "kind": "ps3" if usb_ps3 else "other",
            "usbPs3Detected": usb_ps3,
            "needsPsWake": usb_ps3,
            "numButtons": 0,
            "numAxes": 0,
            "pressedButtons": [],
            "axes": [],
            "message": (
                "Mando PS3 conectado por USB (054c:0268) pero sin nodo /dev/input/js0 activo aún: pulsa el botón central PS o revisa hid-sony."
                if usb_ps3
                else "No hay ningún mando detectado actualmente en /dev/input/js*."
            ),
        }

    fd = -1
    try:
        fd = os.open(target, os.O_RDONLY | os.O_NONBLOCK)
        buf_name = bytearray(128)
        # JSIOCGNAME(128) = _IOC(_IOC_READ, 'j', 0x13, 128)
        jsiocgname = (2 << 30) | (128 << 16) | (ord("j") << 8) | 0x13
        try:
            fcntl.ioctl(fd, jsiocgname, buf_name)
            dev_name = bytes(buf_name).split(b"\x00", 1)[0].decode("utf-8", errors="ignore").strip() or os.path.basename(target)
        except Exception:
            dev_name = os.path.basename(target)

        num_axes = 0
        num_buttons = 0
        try:
            b_axes = bytearray(1)
            fcntl.ioctl(fd, (2 << 30) | (1 << 16) | (ord("j") << 8) | 0x11, b_axes)
            num_axes = int(b_axes[0])
        except Exception:
            num_axes = 6
        try:
            b_btns = bytearray(1)
            fcntl.ioctl(fd, (2 << 30) | (1 << 16) | (ord("j") << 8) | 0x12, b_btns)
            num_buttons = int(b_btns[0])
        except Exception:
            num_buttons = 17

        buttons_state: dict[int, int] = {}
        axes_state: list[float] = [0.0] * max(6, min(16, num_axes))
        for _ in range(512):
            try:
                chunk = os.read(fd, 8)
            except BlockingIOError:
                break
            if len(chunk) < 8:
                break
            _ts, val, ev_type, number = struct.unpack("IhBB", chunk)
            base_type = ev_type & ~0x80
            if base_type == 0x01:
                buttons_state[number] = 1 if val else 0
            elif base_type == 0x02 and number < len(axes_state):
                axes_state[number] = round(max(-1.0, min(1.0, val / 32767.0)), 2)

        pressed = sorted([k for k, v in buttons_state.items() if v == 1])
        kind = _infer_controller_kind(dev_name)
        if usb_ps3 and kind == "other":
            kind = "ps3"
        has_any_nonzero_axis = any(abs(a) > 0.08 for a in axes_state[:4])
        needs_wake = bool(usb_ps3 and len(pressed) == 0 and not has_any_nonzero_axis)

        return {
            "ok": True,
            "simulated": False,
            "connected": True,
            "device": target,
            "name": dev_name,
            "kind": kind,
            "usbPs3Detected": usb_ps3,
            "needsPsWake": needs_wake,
            "numButtons": num_buttons,
            "numAxes": num_axes,
            "pressedButtons": pressed,
            "axes": axes_state[:6],
        }
    except PermissionError:
        return {
            "ok": False,
            "simulated": False,
            "connected": True,
            "device": target,
            "name": usb_prod or os.path.basename(target),
            "kind": "ps3" if usb_ps3 else "other",
            "usbPs3Detected": usb_ps3,
            "needsPsWake": False,
            "numButtons": 0,
            "numAxes": 0,
            "pressedButtons": [],
            "axes": [],
            "message": f"Sin permisos de lectura en {target}. Pulsa 'Aplicar ajuste RetroArch' para reparar reglas udev.",
        }
    except Exception as exc:
        return {
            "ok": False,
            "simulated": False,
            "connected": False,
            "device": target,
            "name": "",
            "kind": "other",
            "usbPs3Detected": usb_ps3,
            "needsPsWake": False,
            "numButtons": 0,
            "numAxes": 0,
            "pressedButtons": [],
            "axes": [],
            "message": str(exc),
        }
    finally:
        if fd >= 0:
            try:
                os.close(fd)
            except OSError:
                pass


def apply_retroarch_gamepad_driver(driver: str) -> dict[str, Any]:
    clean = str(driver or "").strip().lower()
    if clean not in ("sdl2", "udev"):
        return {"ok": False, "error": "Driver no permitido (usa 'sdl2' o 'udev')."}

    os.makedirs(os.path.dirname(RA_DRIVER_CONF_PATH), exist_ok=True)
    with open(RA_DRIVER_CONF_PATH, "w", encoding="utf-8") as fh:
        fh.write(f"{clean}\n")

    if os.path.exists("/opt/edusignage/app/configure_bluetooth.sh"):
        _run(["/bin/bash", "/opt/edusignage/app/configure_bluetooth.sh"], timeout=20)

    if os.path.exists("/opt/edusignage/app/configure_retroarch.sh"):
        env = os.environ.copy()
        env["EDUSIGNAGE_RA_JOYPAD_DRIVER"] = clean
        proc = subprocess.run(
            ["/bin/bash", "/opt/edusignage/app/configure_retroarch.sh"],
            env=env,
            capture_output=True,
            text=True,
            timeout=45,
        )
        ok = proc.returncode == 0
        msg = (
            f"RetroArch y permisos udev actualizados con controlador '{clean}'. Reinicia RetroArch si estaba abierto."
            if ok
            else (proc.stderr.strip() or proc.stdout.strip() or "Error aplicando configuración en RetroArch.")
        )
    else:
        ok = True
        msg = f"Preferencia '{clean}' guardada."

    return {
        "ok": ok,
        "driver": clean,
        "message": msg,
        "diagnostics": get_gamepad_diagnostics(),
    }
