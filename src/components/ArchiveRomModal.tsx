import {
  ArrowLeft,
  CheckCircle2,
  Download,
  Gamepad2,
  Globe,
  HardDrive,
  Loader2,
  Search,
  X,
  AlertTriangle,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import type { ArchiveFileEntry, ArchiveImportJob, ArchiveItemSummary } from '../types';
import { apiRequest, formatBytes } from '../utils/api';

interface ArchiveRomModalProps {
  mediaRootSetting: string;
  onClose: () => void;
  onImported: (consoleFolder: string) => void;
  onNotify: (msg: string, isError?: boolean) => void;
}

interface ItemDetailResponse {
  identifier: string;
  title: string;
  creator: string;
  year: string;
  collections: string[];
  suggestedConsole: string;
  files: ArchiveFileEntry[];
  diskBudget: {
    freeBytes: number;
    reserveBytes: number;
    availableForImportBytes: number;
  };
}

const SYSTEM_PRESETS = [
  { id: '', label: 'Todos' },
  { id: 'nes', label: 'NES' },
  { id: 'snes', label: 'SNES' },
  { id: 'gba', label: 'GB / GBA' },
  { id: 'megadrive', label: 'Mega Drive' },
  { id: 'arcade', label: 'Arcade / MAME' },
  { id: 'homebrew', label: 'Homebrew Libre' },
];

const CONSOLE_FOLDERS = [
  { id: 'nes', label: 'nes (Nintendo NES / Famicom)' },
  { id: 'snes', label: 'snes (Super Nintendo)' },
  { id: 'gba', label: 'gba (Game Boy Advance)' },
  { id: 'gb', label: 'gb (Game Boy / Color)' },
  { id: 'megadrive', label: 'megadrive (Sega Mega Drive)' },
  { id: 'arcade', label: 'arcade (MAME / FBNeo)' },
  { id: 'mastersystem', label: 'mastersystem (Sega Master System)' },
  { id: 'gamegear', label: 'gamegear (Sega Game Gear)' },
  { id: 'pce', label: 'pce (PC Engine / TurboGrafx)' },
  { id: 'n64', label: 'n64 (Nintendo 64)' },
  { id: 'atari2600', label: 'atari2600 (Atari 2600)' },
  { id: 'retro', label: 'retro (Otros / Genérico)' },
];

export const ArchiveRomModal: React.FC<ArchiveRomModalProps> = ({
  mediaRootSetting,
  onClose,
  onImported,
  onNotify,
}) => {
  const [query, setQuery] = useState('');
  const [systemFilter, setSystemFilter] = useState('homebrew');
  const [page, setPage] = useState(1);
  const [searching, setSearching] = useState(false);
  const [items, setItems] = useState<ArchiveItemSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [searchError, setSearchError] = useState<string | null>(null);

  const [selectedDetail, setSelectedDetail] = useState<ItemDetailResponse | null>(null);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [fileFilter, setFileFilter] = useState('');
  const [consoleFolder, setConsoleFolder] = useState('retro');
  const [selectedFileNames, setSelectedFileNames] = useState<Set<string>>(new Set());

  const [activeJob, setActiveJob] = useState<ArchiveImportJob | null>(null);
  const [importing, setImporting] = useState(false);

  const runSearch = async (nextQuery: string, nextSystem: string, nextPage = 1) => {
    setSearching(true);
    setSearchError(null);
    try {
      const res = await apiRequest<{
        items: ArchiveItemSummary[];
        total: number;
        directIdentifier: string | null;
      }>(
        `/api/roms/archive/search?q=${encodeURIComponent(nextQuery)}&system=${encodeURIComponent(nextSystem)}&page=${nextPage}`
      );
      setItems(res.items);
      setTotal(res.total);
      setPage(nextPage);
      if (res.directIdentifier && res.items.length === 1) {
        await openItemFiles(res.directIdentifier);
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'No se pudo consultar Internet Archive.');
    } finally {
      setSearching(false);
    }
  };

  useEffect(() => {
    void runSearch('', 'homebrew', 1);
  }, []);

  const openItemFiles = async (identifier: string) => {
    setLoadingFiles(true);
    setSearchError(null);
    setSelectedFileNames(new Set());
    setFileFilter('');
    try {
      const detail = await apiRequest<ItemDetailResponse>(
        `/api/roms/archive/files?identifier=${encodeURIComponent(identifier)}`
      );
      setSelectedDetail(detail);
      setConsoleFolder(detail.suggestedConsole || 'retro');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error cargando archivos del ítem.';
      setSearchError(msg);
      onNotify(msg, true);
    } finally {
      setLoadingFiles(false);
    }
  };

  const visibleFiles = useMemo(() => {
    if (!selectedDetail) return [];
    const term = fileFilter.trim().toLowerCase();
    return selectedDetail.files.filter(
      (f) => !term || f.displayName.toLowerCase().includes(term) || f.ext.includes(term)
    );
  }, [selectedDetail, fileFilter]);

  const selectedEntries = useMemo(() => {
    if (!selectedDetail) return [];
    return selectedDetail.files.filter((f) => selectedFileNames.has(f.name));
  }, [selectedDetail, selectedFileNames]);

  const selectedTotalBytes = useMemo(
    () => selectedEntries.reduce((acc, f) => acc + f.sizeBytes, 0),
    [selectedEntries]
  );

  const exceedsDiskBudget = Boolean(
    selectedDetail && selectedTotalBytes > selectedDetail.diskBudget.availableForImportBytes
  );

  const toggleFile = (file: ArchiveFileEntry) => {
    if (file.tooLarge) return;
    setSelectedFileNames((prev) => {
      const next = new Set(prev);
      if (next.has(file.name)) {
        next.delete(file.name);
      } else {
        if (next.size >= 30) {
          onNotify('Máximo 30 ROMs por lote de importación.', true);
          return prev;
        }
        next.add(file.name);
      }
      return next;
    });
  };

  const selectFirstCompatible = () => {
    const next = new Set<string>();
    for (const f of visibleFiles) {
      if (!f.tooLarge) {
        next.add(f.name);
        if (next.size >= 15) break;
      }
    }
    setSelectedFileNames(next);
  };

  useEffect(() => {
    if (!activeJob || activeJob.status !== 'running') return;
    const timer = window.setInterval(async () => {
      try {
        const updated = await apiRequest<ArchiveImportJob>(`/api/roms/archive/jobs/${activeJob.id}`);
        setActiveJob(updated);
        if (updated.status !== 'running') {
          setImporting(false);
          const okCount = updated.results.filter((r) => r.ok).length;
          if (okCount > 0) {
            onNotify(`${okCount} ROM(s) importadas en /roms/${updated.consoleFolder}.`);
            onImported(updated.consoleFolder);
          } else {
            onNotify(updated.error || 'No se pudo completar la importación.', true);
          }
        }
      } catch {
        // retry on next tick
      }
    }, 800);
    return () => window.clearInterval(timer);
  }, [activeJob, onImported, onNotify]);

  const startImport = async () => {
    if (!selectedDetail || selectedEntries.length === 0 || exceedsDiskBudget) return;
    setImporting(true);
    try {
      const job = await apiRequest<ArchiveImportJob>('/api/roms/archive/import', {
        method: 'POST',
        body: JSON.stringify({
          identifier: selectedDetail.identifier,
          consoleFolder,
          files: selectedEntries.map((f) => ({ name: f.name, sizeBytes: f.sizeBytes })),
        }),
      });
      setActiveJob(job);
    } catch (err) {
      setImporting(false);
      onNotify(err instanceof Error ? err.message : 'Error iniciando importación.', true);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/70 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col overflow-hidden text-xs">
        {/* Cabecera */}
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Globe className="w-4 h-4 text-blue-600 shrink-0" />
            <div className="min-w-0">
              <h3 className="font-display text-sm font-semibold text-slate-900 dark:text-slate-100 truncate">
                Importar ROMs desde Internet Archive (archive.org)
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                Explora colecciones o pega un enlace de archive.org y descarga directamente en {mediaRootSetting}/roms/&lt;consola&gt;
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:hover:text-slate-100 shrink-0"
            aria-label="Cerrar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Barra de búsqueda o navegación */}
        {!selectedDetail ? (
          <div className="p-5 border-b border-slate-200 dark:border-slate-800 space-y-3 bg-slate-50/70 dark:bg-slate-950/40">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void runSearch(query, systemFilter, 1);
              }}
              className="flex flex-col sm:flex-row gap-2"
            >
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Buscar colección (ej. homebrew nes, no-intro, mame) o pegar URL https://archive.org/details/..."
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={searching}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {searching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Search className="w-3.5 h-3.5" />}
                <span>Buscar en Archive</span>
              </button>
            </form>

            <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-800 w-fit">
              {SYSTEM_PRESETS.map((sys) => (
                <button
                  key={sys.id || 'all'}
                  type="button"
                  onClick={() => {
                    setSystemFilter(sys.id);
                    void runSearch(query, sys.id, 1);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    systemFilter === sys.id
                      ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100 shadow-sm'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-100'
                  }`}
                >
                  {sys.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => {
                  setSelectedDetail(null);
                  setActiveJob(null);
                }}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-900 flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Volver</span>
              </button>
              <div className="min-w-0">
                <div className="font-semibold text-slate-900 dark:text-slate-100 truncate">
                  {selectedDetail.title}
                </div>
                <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  ID: {selectedDetail.identifier} · {selectedDetail.files.length} archivo(s) ROM compatible(s)
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 font-mono text-[11px] text-slate-600 dark:text-slate-300 tabular-nums">
              <HardDrive className="w-3.5 h-3.5 text-slate-400" />
              <span>
                Disponible para importar: {formatBytes(selectedDetail.diskBudget.availableForImportBytes)} (reserva SD:{' '}
                {formatBytes(selectedDetail.diskBudget.reserveBytes)})
              </span>
            </div>
          </div>
        )}

        {/* Contenido principal scrollable */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {searchError && (
            <div className="rounded-lg border border-red-200 dark:border-red-900 bg-red-50 dark:bg-red-950/40 px-4 py-3 text-red-700 dark:text-red-300 flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>{searchError}</span>
            </div>
          )}

          {!selectedDetail ? (
            searching || loadingFiles ? (
              <div className="py-12 text-center text-slate-500 flex flex-col items-center gap-2">
                <Loader2 className="w-5 h-5 animate-spin text-blue-600" />
                <span>{loadingFiles ? 'Cargando listado de ROMs del ítem…' : 'Consultando Internet Archive…'}</span>
              </div>
            ) : items.length === 0 ? (
              <div className="py-12 text-center text-slate-500 space-y-1">
                <p className="font-medium text-slate-700 dark:text-slate-300">No se encontraron colecciones con ese criterio.</p>
                <p>Prueba otro término o pega directamente una URL de archive.org/details/...</p>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>{total.toLocaleString('es-ES')} resultado(s) encontrados</span>
                  <span>Página {page}</span>
                </div>

                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  {items.map((item) => (
                    <div
                      key={item.identifier}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50 dark:hover:bg-slate-800/40"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="font-medium text-slate-900 dark:text-slate-100 truncate">
                          {item.title}
                        </div>
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono truncate">
                          {item.identifier}
                          {item.creator ? ` · ${item.creator}` : ''}
                          {item.year ? ` · ${item.year}` : ''}
                          {item.downloads > 0 ? ` · ${item.downloads.toLocaleString('es-ES')} descargas` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => openItemFiles(item.identifier)}
                        className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <Gamepad2 className="w-3.5 h-3.5" />
                        <span>Ver ROMs</span>
                      </button>
                    </div>
                  ))}
                </div>

                {total > 24 && (
                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={page <= 1 || searching}
                      onClick={() => void runSearch(query, systemFilter, page - 1)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                    >
                      Anterior
                    </button>
                    <button
                      type="button"
                      disabled={page * 24 >= total || searching}
                      onClick={() => void runSearch(query, systemFilter, page + 1)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 disabled:opacity-40"
                    >
                      Siguiente
                    </button>
                  </div>
                )}
              </div>
            )
          ) : (
            <div className="space-y-4">
              {/* Progreso de importación en curso o completada */}
              {activeJob && (
                <div className="rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 p-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 font-medium text-slate-900 dark:text-slate-100">
                      {activeJob.status === 'running' ? (
                        <Loader2 className="w-4 h-4 animate-spin text-blue-600" />
                      ) : activeJob.status === 'completed' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-red-600" />
                      )}
                      <span>
                        {activeJob.status === 'running'
                          ? `Descargando ${activeJob.currentFile || ''}…`
                          : activeJob.status === 'completed'
                          ? `Importación finalizada en /roms/${activeJob.consoleFolder}`
                          : activeJob.error || 'Error en la importación'}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] tabular-nums text-slate-600 dark:text-slate-300">
                      {activeJob.completedFiles} / {activeJob.totalFiles}
                      {activeJob.status === 'running' && activeJob.currentTotalBytes > 0
                        ? ` · ${formatBytes(activeJob.currentBytes)} / ${formatBytes(activeJob.currentTotalBytes)}`
                        : ''}
                    </span>
                  </div>

                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                    <div
                      className={`h-full transition-all duration-300 ${
                        activeJob.status === 'error' ? 'bg-red-600' : 'bg-blue-600'
                      }`}
                      style={{
                        width: `${Math.round(
                          (activeJob.completedFiles / Math.max(1, activeJob.totalFiles)) * 100
                        )}%`,
                      }}
                    />
                  </div>

                  {activeJob.results.length > 0 && (
                    <div className="max-h-28 overflow-y-auto space-y-1 text-[11px] font-mono">
                      {activeJob.results.map((r) => (
                        <div
                          key={r.fileName}
                          className={
                            r.ok ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-600 dark:text-red-400'
                          }
                        >
                          {r.ok ? `[OK] ${r.savedPath} (${formatBytes(r.sizeBytes)})` : `[ERROR] ${r.fileName}: ${r.error}`}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Controles de carpeta destino y filtro */}
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Subcarpeta de consola (/roms/&lt;consola&gt;)
                  </label>
                  <select
                    value={consoleFolder}
                    onChange={(e) => setConsoleFolder(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 font-mono"
                  >
                    {CONSOLE_FOLDERS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Filtrar archivos del ítem
                  </label>
                  <input
                    type="search"
                    value={fileFilter}
                    onChange={(e) => setFileFilter(e.target.value)}
                    placeholder="Buscar por nombre o extensión…"
                    className="w-full px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
                  />
                </div>

                <div className="flex items-center justify-end gap-2">
                  <button
                    type="button"
                    onClick={selectFirstCompatible}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Marcar compatibles (15)
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedFileNames(new Set())}
                    className="px-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
                  >
                    Limpiar
                  </button>
                </div>
              </div>

              {/* Tabla de archivos ROM del ítem */}
              {visibleFiles.length === 0 ? (
                <div className="py-10 text-center border border-slate-200 dark:border-slate-800 rounded-xl text-slate-500">
                  Este ítem no contiene archivos con extensiones de ROM compatibles (.zip, .7z, .nes, .sfc, .gba, .md, etc.).
                </div>
              ) : (
                <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                  <div className="max-h-80 overflow-y-auto">
                    <table className="w-full text-left">
                      <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950 border-b border-slate-200 dark:border-slate-800 text-slate-500">
                        <tr>
                          <th className="py-2 px-3 w-8"></th>
                          <th className="py-2 px-3 font-medium">Archivo ROM</th>
                          <th className="py-2 px-3 font-medium">Formato</th>
                          <th className="py-2 px-3 text-right font-medium">Tamaño</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 dark:divide-slate-800/70">
                        {visibleFiles.map((file) => {
                          const checked = selectedFileNames.has(file.name);
                          return (
                            <tr
                              key={file.name}
                              onClick={() => toggleFile(file)}
                              className={`cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/40 ${
                                file.tooLarge ? 'opacity-50 cursor-not-allowed' : ''
                              }`}
                            >
                              <td className="py-2 px-3">
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  disabled={file.tooLarge}
                                  onChange={() => {}}
                                />
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-900 dark:text-slate-100 break-all">
                                {file.displayName}
                                {file.tooLarge && (
                                  <span className="ml-2 text-red-600 dark:text-red-400">(Supera 512 MB)</span>
                                )}
                              </td>
                              <td className="py-2 px-3 font-mono text-slate-500">{file.ext}</td>
                              <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                                {formatBytes(file.sizeBytes)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {/* Pie con resumen de selección e importación */}
        <div className="px-5 py-3.5 border-t border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/40">
          <div className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-300">
            {selectedDetail ? (
              exceedsDiskBudget ? (
                <span className="text-red-600 dark:text-red-400 font-medium">
                  La selección ({formatBytes(selectedTotalBytes)}) supera el espacio seguro disponible en la tarjeta SD.
                </span>
              ) : (
                <span>
                  Seleccionadas: {selectedEntries.length} ROM(s) ({formatBytes(selectedTotalBytes)}) · Destino: /roms/
                  {consoleFolder}
                </span>
              )
            ) : (
              <span>Se conservan archivos .zip compatibles y permisos seguros 0644.</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 font-medium whitespace-nowrap shrink-0"
            >
              Cerrar
            </button>
            {selectedDetail && (
              <button
                type="button"
                disabled={importing || selectedEntries.length === 0 || exceedsDiskBudget}
                onClick={startImport}
                className="px-4 py-2 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-medium flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                {importing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                <span>
                  {importing ? 'Importando…' : `Importar ${selectedEntries.length} ROM(s)`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
