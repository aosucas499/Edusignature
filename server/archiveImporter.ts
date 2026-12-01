import { execFile } from 'child_process';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import { promisify } from 'util';
import type { ArchiveFileEntry, ArchiveImportJob, ArchiveItemSummary } from '../src/types.ts';
import { addAuditLog, MEDIA_BASE_DIR } from './db.ts';

const execFileAsync = promisify(execFile);

export const ALLOWED_ROM_EXTS = new Set([
  '.zip', '.7z', '.nes', '.fds', '.sfc', '.smc',
  '.gb', '.gbc', '.gba', '.md', '.gen', '.smd',
  '.bin', '.sms', '.gg', '.pce', '.n64', '.z64', '.v64',
  '.cue', '.chd', '.iso', '.a26', '.rom',
]);

export const MAX_ROM_FILE_BYTES = 512 * 1024 * 1024; // 512 MB por ROM
export const SD_SAFETY_RESERVE_BYTES = 512 * 1024 * 1024; // Dejar siempre al menos 512 MB libres
const SAFE_IDENTIFIER_RE = /^[a-zA-Z0-9._\-]{1,160}$/;
const SAFE_CONSOLE_RE = /^[a-z0-9][a-z0-9_\-]{0,31}$/;

const SYSTEM_SEARCH_MAP: Record<string, string> = {
  nes: '(nes OR famicom OR "nintendo entertainment system") AND (rom OR roms OR homebrew)',
  snes: '(snes OR "super nintendo" OR "super famicom") AND (rom OR roms OR homebrew)',
  gba: '(gba OR "game boy advance" OR "game boy") AND (rom OR roms OR homebrew)',
  megadrive: '("mega drive" OR "sega genesis") AND (rom OR roms OR homebrew)',
  arcade: '(mame OR arcade OR "mame 2003" OR fbneo) AND (rom OR roms OR romset)',
  homebrew: '(homebrew OR "public domain") AND (nes OR snes OR gba OR genesis OR arcade)',
};

const jobs = new Map<string, ArchiveImportJob>();

export function extractArchiveIdentifier(input: string): string | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^https?:\/\/(?:[a-z0-9-]+\.)?archive\.org\/(?:details|download|metadata)\/([a-zA-Z0-9._\-]+)/i);
  if (match && SAFE_IDENTIFIER_RE.test(match[1])) {
    return match[1];
  }
  if (!/\s/.test(trimmed) && !trimmed.includes('/') && SAFE_IDENTIFIER_RE.test(trimmed) && (trimmed.includes('-') || trimmed.includes('_') || trimmed.includes('.'))) {
    return trimmed;
  }
  return null;
}

export function isAllowedArchiveUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (host !== 'archive.org' && !host.endsWith('.archive.org')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchArchiveWithSafeRedirects(url: string, accept = 'application/json', timeoutMs = 20000): Promise<Response> {
  let current = url;
  for (let hop = 0; hop < 6; hop++) {
    if (!isAllowedArchiveUrl(current)) {
      throw new Error('URL externa rechazada: solo se permiten dominios oficiales de archive.org.');
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let resp: Response;
    try {
      resp = await fetch(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'EduSignagePi/1.0 (+https://archive.org)',
          Accept: accept,
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if (resp.status >= 300 && resp.status < 400) {
      const loc = resp.headers.get('location');
      if (!loc) {
        throw new Error(`Redirección sin destino desde Archive.org (${resp.status}).`);
      }
      const nextUrl = new URL(loc, current).toString();
      current = nextUrl;
      continue;
    }
    return resp;
  }
  throw new Error('Demasiadas redirecciones al conectar con Internet Archive.');
}

export async function getDiskBudgetBytes(): Promise<{ freeBytes: number; reserveBytes: number; availableForImportBytes: number }> {
  try {
    const romsDir = path.join(MEDIA_BASE_DIR, 'roms');
    fs.mkdirSync(romsDir, { recursive: true, mode: 0o755 });
    const { stdout } = await execFileAsync('df', ['-B1', romsDir], { timeout: 3000 });
    const lines = stdout.trim().split('\n');
    if (lines.length >= 2) {
      const cols = lines[1].trim().split(/\s+/);
      const freeBytes = Number(cols[3]) || 0;
      return {
        freeBytes,
        reserveBytes: SD_SAFETY_RESERVE_BYTES,
        availableForImportBytes: Math.max(0, freeBytes - SD_SAFETY_RESERVE_BYTES),
      };
    }
  } catch {
    // fallback if df unavailable
  }
  return {
    freeBytes: 4 * 1024 * 1024 * 1024,
    reserveBytes: SD_SAFETY_RESERVE_BYTES,
    availableForImportBytes: 3.5 * 1024 * 1024 * 1024,
  };
}

export function detectConsoleFolder(
  identifier: string,
  title: string,
  collections: string[],
  files: Array<{ name: string }>
): string {
  const hay = `${identifier} ${title} ${collections.join(' ')}`.toLowerCase();
  const exts = new Set(files.map((f) => path.extname(f.name).toLowerCase()));

  if (exts.has('.nes') || exts.has('.fds') || /\b(nes|famicom|nintendo entertainment)\b/.test(hay)) return 'nes';
  if (exts.has('.sfc') || exts.has('.smc') || /\b(snes|super nintendo|super famicom)\b/.test(hay)) return 'snes';
  if (exts.has('.gba') || /\b(gba|game boy advance)\b/.test(hay)) return 'gba';
  if (exts.has('.gb') || exts.has('.gbc') || /\b(game boy|gameboy)\b/.test(hay)) return 'gb';
  if (exts.has('.md') || exts.has('.gen') || exts.has('.smd') || /\b(megadrive|mega drive|genesis)\b/.test(hay)) return 'megadrive';
  if (exts.has('.sms') || /\b(master system)\b/.test(hay)) return 'mastersystem';
  if (exts.has('.gg') || /\b(game gear)\b/.test(hay)) return 'gamegear';
  if (exts.has('.pce') || /\b(pc engine|turbografx)\b/.test(hay)) return 'pce';
  if (exts.has('.n64') || exts.has('.z64') || exts.has('.v64') || /\b(n64|nintendo 64)\b/.test(hay)) return 'n64';
  if (exts.has('.a26') || /\b(atari 2600)\b/.test(hay)) return 'atari2600';
  if (/\b(mame|arcade|fbneo|neogeo|cps1|cps2)\b/.test(hay)) return 'arcade';
  return 'retro';
}

export async function searchArchiveRoms(query: string, system = '', page = 1): Promise<{
  items: ArchiveItemSummary[];
  total: number;
  directIdentifier: string | null;
}> {
  const directId = extractArchiveIdentifier(query);
  if (directId) {
    try {
      const detail = await listArchiveItemFiles(directId);
      return {
        items: [
          {
            identifier: detail.identifier,
            title: detail.title,
            creator: detail.creator,
            year: detail.year,
            downloads: 0,
            collections: detail.collections,
            mediatype: 'software',
          },
        ],
        total: 1,
        directIdentifier: detail.identifier,
      };
    } catch {
      // fall through to normal search if identifier doesn't exist
    }
  }

  const cleanQ = query.trim().replace(/[{}[\]~^\\]/g, ' ');
  const sysClause = SYSTEM_SEARCH_MAP[system] || '';
  let fullQuery = '';
  if (cleanQ && sysClause) {
    fullQuery = `(${cleanQ}) AND (${sysClause})`;
  } else if (cleanQ) {
    fullQuery = `(${cleanQ}) AND mediatype:(software OR data)`;
  } else if (sysClause) {
    fullQuery = `(${sysClause}) AND mediatype:(software OR data)`;
  } else {
    fullQuery = '(rom OR roms OR homebrew) AND (nes OR snes OR gba OR mame) AND mediatype:(software OR data)';
  }

  const params = new URLSearchParams();
  params.set('q', fullQuery);
  for (const field of ['identifier', 'title', 'creator', 'year', 'downloads', 'collection', 'mediatype']) {
    params.append('fl[]', field);
  }
  params.append('sort[]', 'downloads desc');
  params.set('rows', '24');
  params.set('page', String(Math.max(1, page)));
  params.set('output', 'json');

  const url = `https://archive.org/advancedsearch.php?${params.toString()}`;
  const resp = await fetchArchiveWithSafeRedirects(url);
  if (!resp.ok) {
    throw new Error(`Internet Archive respondió con estado ${resp.status}.`);
  }
  const data = (await resp.json()) as {
    response?: {
      numFound?: number;
      docs?: Array<{
        identifier?: string;
        title?: string | string[];
        creator?: string | string[];
        year?: string | number;
        downloads?: number;
        collection?: string | string[];
        mediatype?: string;
      }>;
    };
  };

  const docs = data.response?.docs || [];
  const items: ArchiveItemSummary[] = docs
    .filter((d) => d.identifier && SAFE_IDENTIFIER_RE.test(d.identifier))
    .map((d) => ({
      identifier: String(d.identifier),
      title: Array.isArray(d.title) ? String(d.title[0] || d.identifier) : String(d.title || d.identifier),
      creator: Array.isArray(d.creator) ? String(d.creator[0] || '') : String(d.creator || ''),
      year: d.year ? String(d.year) : '',
      downloads: Number(d.downloads || 0),
      collections: Array.isArray(d.collection) ? d.collection.map(String) : d.collection ? [String(d.collection)] : [],
      mediatype: String(d.mediatype || 'software'),
    }));

  return {
    items,
    total: Number(data.response?.numFound || items.length),
    directIdentifier: null,
  };
}

export async function listArchiveItemFiles(identifier: string): Promise<{
  identifier: string;
  title: string;
  creator: string;
  year: string;
  collections: string[];
  suggestedConsole: string;
  files: ArchiveFileEntry[];
  diskBudget: { freeBytes: number; reserveBytes: number; availableForImportBytes: number };
}> {
  if (!SAFE_IDENTIFIER_RE.test(identifier)) {
    throw new Error('Identificador de Internet Archive inválido.');
  }

  const url = `https://archive.org/metadata/${encodeURIComponent(identifier)}`;
  const resp = await fetchArchiveWithSafeRedirects(url);
  if (!resp.ok) {
    throw new Error(`No se pudo consultar el ítem '${identifier}' en Internet Archive (${resp.status}).`);
  }

  const data = (await resp.json()) as {
    metadata?: {
      identifier?: string;
      title?: string | string[];
      creator?: string | string[];
      year?: string | number;
      collection?: string | string[];
    };
    files?: Array<{
      name?: string;
      size?: string | number;
      format?: string;
      source?: string;
    }>;
  };

  if (!data.metadata && !Array.isArray(data.files)) {
    throw new Error(`El ítem '${identifier}' no existe o no es público en Internet Archive.`);
  }

  const title = Array.isArray(data.metadata?.title)
    ? String(data.metadata?.title[0] || identifier)
    : String(data.metadata?.title || identifier);
  const creator = Array.isArray(data.metadata?.creator)
    ? String(data.metadata?.creator[0] || '')
    : String(data.metadata?.creator || '');
  const year = data.metadata?.year ? String(data.metadata.year) : '';
  const collections = Array.isArray(data.metadata?.collection)
    ? data.metadata.collection.map(String)
    : data.metadata?.collection
    ? [String(data.metadata.collection)]
    : [];

  const files: ArchiveFileEntry[] = (data.files || [])
    .filter((f) => {
      if (!f.name) return false;
      const ext = path.extname(f.name).toLowerCase();
      if (!ALLOWED_ROM_EXTS.has(ext)) return false;
      if (f.name.endsWith('_archive.torrent')) return false;
      return true;
    })
    .map((f) => {
      const name = String(f.name);
      const sizeBytes = Number(f.size || 0);
      return {
        name,
        displayName: path.basename(name),
        ext: path.extname(name).toLowerCase(),
        sizeBytes,
        format: String(f.format || ''),
        tooLarge: sizeBytes > MAX_ROM_FILE_BYTES,
      };
    })
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  const suggestedConsole = detectConsoleFolder(identifier, title, collections, files);
  const diskBudget = await getDiskBudgetBytes();

  return {
    identifier,
    title,
    creator,
    year,
    collections,
    suggestedConsole,
    files,
    diskBudget,
  };
}

function sanitizeConsoleFolder(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_\-]/g, '_');
  if (!SAFE_CONSOLE_RE.test(cleaned)) {
    throw new Error('Nombre de consola/carpeta inválido (usa letras, números o guiones).');
  }
  return cleaned;
}

function sanitizeRomFilename(archiveFilePath: string): string {
  const base = path.basename(archiveFilePath).replace(/[^a-zA-Z0-9._\-]/g, '_');
  const ext = path.extname(base).toLowerCase();
  if (!base || base === '.' || base === '..' || !ALLOWED_ROM_EXTS.has(ext)) {
    throw new Error(`Nombre o extensión de ROM no permitida (${archiveFilePath}).`);
  }
  return base;
}

function encodeArchiveFileUrl(identifier: string, remotePath: string): string {
  const segments = remotePath
    .split('/')
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg));
  return `https://archive.org/download/${encodeURIComponent(identifier)}/${segments.join('/')}`;
}

async function runImportJob(
  job: ArchiveImportJob,
  files: Array<{ name: string; sizeBytes: number }>
): Promise<void> {
  const romsRoot = path.resolve(MEDIA_BASE_DIR, 'roms');
  const targetDir = path.resolve(romsRoot, job.consoleFolder);
  if (!targetDir.startsWith(romsRoot + path.sep)) {
    job.status = 'error';
    job.error = 'Ruta destino fuera de /media/roms bloqueada.';
    return;
  }
  fs.mkdirSync(targetDir, { recursive: true, mode: 0o755 });

  for (const entry of files) {
    let safeName = '';
    try {
      safeName = sanitizeRomFilename(entry.name);
    } catch (err) {
      job.results.push({
        fileName: entry.name,
        savedPath: '',
        sizeBytes: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'Nombre inválido',
      });
      job.completedFiles += 1;
      continue;
    }

    const destPath = path.resolve(targetDir, safeName);
    if (!destPath.startsWith(targetDir + path.sep)) {
      job.results.push({
        fileName: safeName,
        savedPath: '',
        sizeBytes: 0,
        ok: false,
        error: 'Ruta de destino no permitida.',
      });
      job.completedFiles += 1;
      continue;
    }

    const budget = await getDiskBudgetBytes();
    if (entry.sizeBytes > MAX_ROM_FILE_BYTES) {
      job.results.push({
        fileName: safeName,
        savedPath: '',
        sizeBytes: entry.sizeBytes,
        ok: false,
        error: 'Supera el límite de 512 MB por archivo.',
      });
      job.completedFiles += 1;
      continue;
    }
    if (entry.sizeBytes > 0 && entry.sizeBytes > budget.availableForImportBytes) {
      job.results.push({
        fileName: safeName,
        savedPath: '',
        sizeBytes: entry.sizeBytes,
        ok: false,
        error: 'Espacio insuficiente en la tarjeta SD respetando el margen de seguridad de 512 MB.',
      });
      job.completedFiles += 1;
      continue;
    }

    job.currentFile = safeName;
    job.currentBytes = 0;
    job.currentTotalBytes = entry.sizeBytes;
    const partPath = `${destPath}.part-${crypto.randomBytes(4).toString('hex')}`;

    try {
      const downloadUrl = encodeArchiveFileUrl(job.identifier, entry.name);
      const resp = await fetchArchiveWithSafeRedirects(downloadUrl, '*/*', 60000);
      if (!resp.ok || !resp.body) {
        throw new Error(`Descarga fallida (HTTP ${resp.status}).`);
      }

      const contentLen = Number(resp.headers.get('content-length') || entry.sizeBytes || 0);
      if (contentLen > MAX_ROM_FILE_BYTES) {
        throw new Error('El archivo excede el máximo de 512 MB permitido.');
      }
      if (contentLen > budget.availableForImportBytes) {
        throw new Error('Espacio insuficiente en la tarjeta SD (margen de 512 MB requerido).');
      }
      job.currentTotalBytes = contentLen;

      const writeStream = fs.createWriteStream(partPath, { mode: 0o644 });
      const nodeReadable = Readable.fromWeb(resp.body as unknown as import('stream/web').ReadableStream);
      let written = 0;

      await new Promise<void>((resolve, reject) => {
        nodeReadable.on('data', (chunk: Buffer) => {
          written += chunk.length;
          job.currentBytes = written;
          if (written > MAX_ROM_FILE_BYTES + 1024 * 1024) {
            nodeReadable.destroy(new Error('Archivo excede el límite máximo de 512 MB durante la descarga.'));
          }
        });
        nodeReadable.on('error', (err) => {
          writeStream.destroy();
          reject(err);
        });
        writeStream.on('error', (err) => {
          nodeReadable.destroy();
          reject(err);
        });
        writeStream.on('finish', resolve);
        nodeReadable.pipe(writeStream);
      });

      fs.chmodSync(partPath, 0o644);
      fs.renameSync(partPath, destPath);

      job.results.push({
        fileName: safeName,
        savedPath: `roms/${job.consoleFolder}/${safeName}`,
        sizeBytes: written,
        ok: true,
      });
    } catch (err) {
      if (fs.existsSync(partPath)) {
        try {
          fs.unlinkSync(partPath);
        } catch {
          // ignore cleanup error
        }
      }
      job.results.push({
        fileName: safeName,
        savedPath: '',
        sizeBytes: 0,
        ok: false,
        error: err instanceof Error ? err.message : 'Error descargando archivo',
      });
    } finally {
      job.completedFiles += 1;
    }
  }

  const okCount = job.results.filter((r) => r.ok).length;
  job.currentFile = null;
  job.status = okCount > 0 || job.results.length === 0 ? 'completed' : 'error';
  if (job.status === 'error') {
    job.error = job.results[0]?.error || 'No se pudo importar ninguna ROM.';
  }
  addAuditLog(
    'admin',
    'media',
    okCount > 0 ? 'info' : 'warning',
    `Importación Internet Archive (${job.identifier} -> roms/${job.consoleFolder}): ${okCount}/${job.totalFiles} ROMs guardadas (0644).`
  );
}

export async function startArchiveImportJob(params: {
  identifier: string;
  consoleFolder: string;
  files: Array<{ name: string; sizeBytes?: number }>;
}): Promise<ArchiveImportJob> {
  if (!SAFE_IDENTIFIER_RE.test(params.identifier)) {
    throw new Error('Identificador de Internet Archive inválido.');
  }
  const consoleFolder = sanitizeConsoleFolder(params.consoleFolder || 'retro');
  if (!Array.isArray(params.files) || params.files.length === 0) {
    throw new Error('Selecciona al menos una ROM para importar.');
  }
  if (params.files.length > 30) {
    throw new Error('Máximo 30 ROMs por lote de importación.');
  }

  const sanitizedList = params.files.map((f) => {
    sanitizeRomFilename(f.name);
    const sizeBytes = Math.max(0, Number(f.sizeBytes || 0));
    if (sizeBytes > MAX_ROM_FILE_BYTES) {
      throw new Error(`El archivo '${path.basename(f.name)}' supera el límite de 512 MB.`);
    }
    return { name: String(f.name), sizeBytes };
  });

  const totalBytes = sanitizedList.reduce((acc, f) => acc + f.sizeBytes, 0);
  const budget = await getDiskBudgetBytes();
  if (totalBytes > budget.availableForImportBytes) {
    throw new Error('Espacio libre insuficiente en la tarjeta SD para este lote (se conserva un margen de seguridad de 512 MB).');
  }

  const job: ArchiveImportJob = {
    id: crypto.randomUUID(),
    identifier: params.identifier,
    consoleFolder,
    status: 'running',
    createdAt: new Date().toISOString(),
    totalFiles: sanitizedList.length,
    completedFiles: 0,
    currentFile: sanitizedList[0]?.name || null,
    currentBytes: 0,
    currentTotalBytes: sanitizedList[0]?.sizeBytes || 0,
    results: [],
    error: null,
  };

  jobs.set(job.id, job);
  if (jobs.size > 20) {
    const oldest = jobs.keys().next().value;
    if (oldest) jobs.delete(oldest);
  }

  void runImportJob(job, sanitizedList);
  return job;
}

export function getArchiveImportJob(jobId: string): ArchiveImportJob | null {
  return jobs.get(jobId) || null;
}

export function listArchiveImportJobs(): ArchiveImportJob[] {
  return Array.from(jobs.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
