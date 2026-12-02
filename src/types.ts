export type ContentType = 'web' | 'images' | 'video' | 'app' | 'standby' | 'webcam';

export type RecurrenceMode = 'daily' | 'weekly' | 'dates';

export type OnFinishAction = 'standby' | 'next_schedule' | 'blank_screen' | 'keep_last';

export interface ScheduleRule {
  id: number;
  name: string;
  content_type: ContentType;
  target_ref: string;
  config_json: string;
  start_time: string;
  end_time: string;
  days_of_week: string; // e.g. "1,2,3,4,5"
  start_date: string;
  end_date: string;
  recurrence_mode: RecurrenceMode;
  priority: number;
  enabled: number;
  on_finish_action: OnFinishAction;
  created_at: string;
}

export interface AuthorizedApp {
  id: number;
  name: string;
  binary_path: string;
  args: string;
  display_mode: 'fullscreen' | 'windowed';
  default_duration_min: number;
  on_finish_action: OnFinishAction;
  rpi3b_compatible: number;
  ram_profile: 'low' | 'medium' | 'high';
  enabled: number;
  description: string;
}

export interface StandbyConfig {
  id: number;
  school_name: string;
  subtitle: string;
  messages_json: string;
  logo_path: string;
  photos_folder: string;
  show_clock: number;
  show_date: number;
  theme: 'dark' | 'light';
}

export interface SystemSettings {
  device_name: string;
  hostname: string;
  web_port: string;
  media_root: string;
  samba_enabled: string;
  ssh_enabled: string;
  mdns_enabled: string;
  resolution: string;
  orientation: 'normal' | 'left' | 'right' | 'inverted';
  timezone: string;
  swap_mb: string;
  boot_autostart: string;
  auth_enabled: string;
  app_version: string;
}

export interface MediaAsset {
  name: string;
  relativePath: string;
  category: 'images' | 'videos' | 'web' | 'roms';
  folder: string;
  isDirectory: boolean;
  sizeBytes: number;
  mimeType: string;
  permissions: string;
  modifiedAt: string;
  url: string;
}

export interface ServiceStatus {
  name: string;
  unit: string;
  role: string;
  status: 'active' | 'inactive' | 'degraded';
  pid: number | null;
  memoryMb: number;
  uptimeSec: number;
}

export interface PlayerState {
  status: 'playing' | 'standby' | 'stopped' | 'recovering' | 'error';
  source: 'schedule' | 'manual' | 'standby' | 'none';
  scheduleId: number | null;
  title: string;
  contentType: ContentType;
  targetRef: string;
  activeApp: string;
  commandPreview: string;
  config: Record<string, unknown>;
  startedAt: string;
  manualExpiresAt: string | null;
  exclusiveLockOwner: string;
  lastError: string | null;
}

export interface HostTelemetry {
  deviceName: string;
  hostname: string;
  mdnsAddress: string;
  localIp: string;
  osVersion: string;
  architecture: string;
  hardwareProfile: string;
  isRaspberryPi: boolean;
  uptimeSec: number;
  cpuPercent: number;
  cpuTempC: number | null;
  ramUsedMb: number;
  ramTotalMb: number;
  ramAvailableMb: number;
  swapUsedMb: number;
  swapTotalMb: number;
  diskFreeGb: number;
  diskTotalGb: number;
  diskUsedPercent: number;
  networkState: 'online' | 'degraded';
  networkInterfaces: Array<{ name: string; ip: string; mac: string; family: string }>;
  resolution: string;
  orientation: string;
  sshActive: boolean;
  sambaActive: boolean;
  mdnsActive: boolean;
  binaries: Record<string, { installed: boolean; path: string | null; rpi3bNote: string }>;
  services: ServiceStatus[];
  processes: Array<{ pid: number; command: string; cpu: number; mem: number; rssMb: number }>;
  timestamp: string;
}

export interface AuditLogEntry {
  id: number;
  timestamp: string;
  actor: string;
  category: string;
  level: 'info' | 'warning' | 'error';
  message: string;
}

export interface AuthStatus {
  authEnabled: boolean;
  hasAdminUser: boolean;
  authenticated: boolean;
  username: string | null;
}

export interface PackageFileEntry {
  path: string;
  sizeBytes: number;
  content: string;
}

export interface HealthCheckReport {
  overall: 'ok' | 'warning' | 'error';
  checkedAt: string;
  checks: Array<{
    id: string;
    component: string;
    status: 'ok' | 'warning' | 'error';
    detail: string;
  }>;
}

export interface ArchiveItemSummary {
  identifier: string;
  title: string;
  creator: string;
  year: string;
  downloads: number;
  collections: string[];
  mediatype: string;
}

export interface ArchiveFileEntry {
  name: string;
  displayName: string;
  ext: string;
  sizeBytes: number;
  format: string;
  tooLarge: boolean;
}

export interface ArchiveImportJob {
  id: string;
  identifier: string;
  consoleFolder: string;
  status: 'running' | 'completed' | 'error';
  createdAt: string;
  totalFiles: number;
  completedFiles: number;
  currentFile: string | null;
  currentBytes: number;
  currentTotalBytes: number;
  results: Array<{
    fileName: string;
    savedPath: string;
    sizeBytes: number;
    ok: boolean;
    error?: string;
  }>;
  error: string | null;
}

export interface BluetoothControllerDevice {
  mac: string;
  name: string;
  kind: 'ps3' | 'ps4' | 'gamepad' | 'other';
  paired: boolean;
  trusted: boolean;
  connected: boolean;
  batteryPercent?: number | null;
  icon?: string;
}

export interface JoystickSlotInfo {
  port: number;
  device: string;
  name: string;
  kind: 'ps3' | 'ps4' | 'gamepad' | 'other';
}

export interface BluetoothStatus {
  ok: boolean;
  simulated?: boolean;
  installed: boolean;
  serviceActive: boolean;
  rfkillBlocked: boolean;
  adapterPresent: boolean;
  adapterMac: string;
  adapterName: string;
  powered: boolean;
  pairable: boolean;
  discovering: boolean;
  ps3ClassicBondedDisabled: boolean;
  ps3UsbConnected: boolean;
  devices: BluetoothControllerDevice[];
  joystickSlots: JoystickSlotInfo[];
  message?: string;
}

export interface GamepadDiagnosticNode {
  path: string;
  name: string;
  readable: boolean;
  writable: boolean;
}

export interface GamepadDiagnostic {
  ok: boolean;
  simulated?: boolean;
  usbPs3Detected: boolean;
  usbPs3Product: string;
  hidSonyLoaded: boolean;
  inputGroupOk: boolean;
  udevRulesInstalled: boolean;
  retroarchInstalled: boolean;
  retroarchInputDriver: string;
  retroarchJoypadDriver: 'sdl2' | 'udev' | 'other';
  nodes: GamepadDiagnosticNode[];
  message?: string;
}

export interface LiveGamepadSnapshot {
  ok: boolean;
  simulated?: boolean;
  connected: boolean;
  device: string;
  name: string;
  kind: 'ps3' | 'ps4' | 'gamepad' | 'other';
  usbPs3Detected: boolean;
  needsPsWake: boolean;
  numButtons: number;
  numAxes: number;
  pressedButtons: number[];
  axes: number[];
  message?: string;
}

export type WebcamMode = 'mirror' | 'eyetoy' | 'presence' | 'photocall';

export type WebcamEffect = 'natural' | 'pixel' | 'gameboy' | 'neon' | 'comic';

export interface WebcamDeviceInfo {
  path: string;
  name: string;
  driver: string;
  readable: boolean;
  isUsb: boolean;
}

export interface WebcamPublicConfig {
  mode: WebcamMode;
  effect: WebcamEffect;
  greeting: string;
  showClock: boolean;
  devicePath: string;
  photoTriggerSeq: number;
  schoolName: string;
  subtitle: string;
  messages: string[];
  logoPath: string;
  lanBaseUrl: string;
  hasWebcamDevice: boolean;
  ffmpegInstalled: boolean;
  v4l2CtlInstalled: boolean;
  devices: WebcamDeviceInfo[];
  updatedAt: string;
}

export interface SambaUserInfo {
  username: string;
  uid: number;
  kind: 'ssh' | 'service';
  shell: string;
  hasSambaPassword: boolean;
  sambaEnabled: boolean;
  inMediaShare: boolean;
  inBackupsShare: boolean;
}

export interface SambaShareInfo {
  name: string;
  path: string;
  configured: boolean;
  validUsers: string[];
  readOnly: boolean;
}

export interface SambaStatus {
  ok: boolean;
  simulated?: boolean;
  installed: boolean;
  serviceActive: boolean;
  nmbdActive: boolean;
  primarySshUser: string | null;
  users: SambaUserInfo[];
  shares: SambaShareInfo[];
  message?: string;
}

