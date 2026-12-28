import React, {Suspense, lazy, useEffect, useRef, useState} from 'react';
import {
  Camera,
  Check,
  Copy,
  Download,
  KeyRound,
  Link2,
  Loader2,
  Play,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import type {BingoTrack, CustomPlaylist} from '../types/bingo.ts';
import {fetchJsonSafe} from '../utils/api.ts';
import {
  decodePlaylistsTransferCode,
  encodePlaylistsTransferCode,
  encodeSharedPlaylistUrl,
  exportCustomPlaylistsJson,
  parseImportedPlaylistsJson,
} from '../utils/storage.ts';
import {PlayableCover} from './PlayableCover.tsx';

const PrintableCardsModal = lazy(() =>
  import('./PrintableCardsModal.tsx').then((m) => ({default: m.PrintableCardsModal}))
);
const InstaStoryModal = lazy(() =>
  import('./InstaStoryModal.tsx').then((m) => ({default: m.InstaStoryModal}))
);

interface PlaylistBuilderViewProps {
  playlists: CustomPlaylist[];
  onSavePlaylist: (playlist: CustomPlaylist) => void;
  onImportPlaylists: (incoming: CustomPlaylist[]) => {addedCount: number; updatedCount: number};
  onDeletePlaylist: (id: string) => void;
  onPlayCustomPlaylist: (id: string) => void;
}

export const PlaylistBuilderView: React.FC<PlaylistBuilderViewProps> = ({
  playlists,
  onSavePlaylist,
  onImportPlaylists,
  onDeletePlaylist,
  onPlayCustomPlaylist,
}) => {
  const {tr, ts} = useI18n();
  const [title, setTitle] = useState('');
  const [draftTracks, setDraftTracks] = useState<BingoTrack[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<BingoTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [printTarget, setPrintTarget] = useState<CustomPlaylist | null>(null);
  const [storyTarget, setStoryTarget] = useState<CustomPlaylist | null>(null);
  const [copiedTransferCode, setCopiedTransferCode] = useState(false);
  const [showCodeImport, setShowCodeImport] = useState(false);
  const [transferCodeInput, setTransferCodeInput] = useState('');
  const [importingCode, setImportingCode] = useState(false);
  const [transferStatus, setTransferStatus] = useState<{
    type: 'success' | 'error';
    message: string;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleCopyShareLink = async (pl: CustomPlaylist) => {
    const shareUrl = encodeSharedPlaylistUrl(
      pl.title,
      pl.tracks.map((t) => t.id)
    );
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopiedId(pl.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === pl.id ? null : prev));
      }, 2200);
    } catch {
      // Clipboard blocked in restricted context
    }
  };

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setError(null);
      setSearching(false);
      return;
    }

    const controller = new AbortController();
    setSearching(true);
    setError(null);

    const timer = window.setTimeout(async () => {
      try {
        const {ok, data, error: fetchErr} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
          `/api/deezer/search?type=track&q=${encodeURIComponent(q)}`,
          {signal: controller.signal}
        );
        if (!ok || !data) throw new Error(fetchErr || 'Erreur Deezer');
        setResults(Array.isArray(data.tracks) ? data.tracks : []);
      } catch (err) {
        if (err instanceof Error && err.name === 'AbortError') return;
        setError(err instanceof Error ? ts(err.message) : tr('Erreur de recherche.', 'Search error.'));
      } finally {
        if (!controller.signal.aborted) {
          setSearching(false);
        }
      }
    }, 300);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  const addTrack = (track: BingoTrack) => {
    if (draftTracks.some((t) => t.id === track.id)) return;
    setDraftTracks((prev) => [...prev, track]);
  };

  const removeTrack = (trackId: number) => {
    setDraftTracks((prev) => prev.filter((t) => t.id !== trackId));
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || draftTracks.length < 12) return;
    const newPlaylist: CustomPlaylist = {
      id: `pl-${Date.now()}`,
      title: title.trim(),
      createdAt: Date.now(),
      tracks: draftTracks,
    };
    onSavePlaylist(newPlaylist);
    setTitle('');
    setDraftTracks([]);
  };

  const handleExportJson = () => {
    if (playlists.length === 0) return;
    const json = exportCustomPlaylistsJson(playlists);
    const blob = new Blob([json], {type: 'application/json'});
    const url = URL.createObjectURL(blob);
    const dateStamp = new Date().toISOString().slice(0, 10);
    const link = document.createElement('a');
    link.href = url;
    link.download = `chronobingo-playlists-${dateStamp}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setTransferStatus({
      type: 'success',
      message: tr(
        `${playlists.length} playlist${playlists.length > 1 ? 's exportées' : ' exportée'} en fichier JSON.`,
        `${playlists.length} playlist${playlists.length > 1 ? 's' : ''} exported to JSON.`
      ),
    });
  };

  const handleImportJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const rawText = await file.text();
      const parsed = parseImportedPlaylistsJson(rawText);
      if (!parsed.ok) {
        setTransferStatus({type: 'error', message: ts(parsed.error)});
        return;
      }
      const {addedCount, updatedCount} = onImportPlaylists(parsed.playlists);
      const parts: string[] = [];
      if (addedCount > 0) {
        parts.push(tr(`${addedCount} ajoutée${addedCount > 1 ? 's' : ''}`, `${addedCount} added`));
      }
      if (updatedCount > 0) {
        parts.push(
          tr(`${updatedCount} mise${updatedCount > 1 ? 's' : ''} à jour`, `${updatedCount} updated`)
        );
      }
      setTransferStatus({
        type: 'success',
        message: tr(
          `Sauvegarde importée (${parts.join(', ') || 'aucun changement'}).`,
          `Backup imported (${parts.join(', ') || 'no changes'}).`
        ),
      });
    } catch {
      setTransferStatus({
        type: 'error',
        message: tr('Impossible de lire ce fichier.', 'Unable to read this file.'),
      });
    }
  };

  const handleCopyTransferCode = async () => {
    if (playlists.length === 0) return;
    const code = encodePlaylistsTransferCode(playlists);
    try {
      await navigator.clipboard.writeText(code);
      setCopiedTransferCode(true);
      setTransferStatus({
        type: 'success',
        message: tr(
          'Code de transfert copié. Collez-le sur un autre appareil.',
          'Transfer code copied. Paste it on another device.'
        ),
      });
      window.setTimeout(() => setCopiedTransferCode(false), 2400);
    } catch {
      setTransferStatus({
        type: 'error',
        message: tr(
          'Copie bloquée par le navigateur. Utilisez l’export .json à la place.',
          'Clipboard blocked by browser. Use .json export instead.'
        ),
      });
    }
  };

  const handleImportTransferCode = async (e: React.FormEvent) => {
    e.preventDefault();
    const decoded = decodePlaylistsTransferCode(transferCodeInput);
    if (!decoded.ok) {
      setTransferStatus({type: 'error', message: ts(decoded.error)});
      return;
    }

    setImportingCode(true);
    setTransferStatus(null);
    try {
      const uniqueIds = Array.from(new Set(decoded.entries.flatMap((entry) => entry.ids)));
      const trackById = new Map<number, BingoTrack>();
      for (let offset = 0; offset < uniqueIds.length; offset += 50) {
        const batch = uniqueIds.slice(offset, offset + 50);
        const {ok, data, error: fetchErr} = await fetchJsonSafe<{tracks?: BingoTrack[]}>(
          '/api/deezer/refresh-tracks',
          {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({ids: batch}),
          }
        );
        if (!ok || !data) {
          throw new Error(
            fetchErr ||
              tr(
                'Impossible de récupérer les titres depuis Deezer.',
                'Unable to load tracks from Deezer.'
              )
          );
        }
        if (Array.isArray(data.tracks)) {
          for (const trackItem of data.tracks) {
            trackById.set(trackItem.id, trackItem);
          }
        }
      }

      const rebuilt: CustomPlaylist[] = [];
      for (let i = 0; i < decoded.entries.length; i++) {
        const entry = decoded.entries[i];
        const tracks = entry.ids
          .map((id) => trackById.get(id))
          .filter((item): item is BingoTrack => Boolean(item));
        if (tracks.length > 0) {
          rebuilt.push({
            id: `pl-code-${Date.now()}-${i}`,
            title: entry.title,
            createdAt: Date.now(),
            tracks,
          });
        }
      }

      if (rebuilt.length === 0) {
        setTransferStatus({
          type: 'error',
          message: tr(
            'Aucun titre Deezer valide n’a pu être restauré depuis ce code.',
            'No valid Deezer tracks could be restored from this code.'
          ),
        });
        return;
      }

      const {addedCount, updatedCount} = onImportPlaylists(rebuilt);
      const parts: string[] = [];
      if (addedCount > 0) {
        parts.push(tr(`${addedCount} ajoutée${addedCount > 1 ? 's' : ''}`, `${addedCount} added`));
      }
      if (updatedCount > 0) {
        parts.push(
          tr(`${updatedCount} mise${updatedCount > 1 ? 's' : ''} à jour`, `${updatedCount} updated`)
        );
      }
      setTransferCodeInput('');
      setShowCodeImport(false);
      setTransferStatus({
        type: 'success',
        message: tr(
          `Playlists restaurées (${parts.join(', ') || 'aucun changement'}).`,
          `Playlists restored (${parts.join(', ') || 'no changes'}).`
        ),
      });
    } catch (err) {
      setTransferStatus({
        type: 'error',
        message:
          err instanceof Error
            ? ts(err.message)
            : tr('Erreur lors de la restauration.', 'Error while restoring playlists.'),
      });
    } finally {
      setImportingCode(false);
    }
  };

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-10 space-y-7 sm:space-y-8">
      <div>
        <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF]">
          {tr('Mes playlists', 'My playlists')}
        </h1>
        <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
          {tr(
            'Composez vos propres sélections Deezer pour vos soirées.',
            'Build your own Deezer selections for your music bingo nights.'
          )}
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 lg:gap-8 items-start">
        {/* Search Tracks */}
        <div className="lg:col-span-7 disco-card rounded-3xl p-4 sm:p-5 space-y-4 min-w-0">
          <div className="relative">
            <Search className="w-4 h-4 text-[#6B7280] dark:text-[#9CA3AF] absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label={tr(
                'Rechercher un titre ou un artiste sur Deezer',
                'Search a track or artist on Deezer'
              )}
              placeholder={tr('Titre ou artiste sur Deezer…', 'Track or artist on Deezer…')}
              className="w-full min-h-[46px] pl-10 pr-12 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
            />
            {searching ? (
              <Loader2 className="w-4 h-4 text-[#10B981] animate-spin absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            ) : query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label={tr('Effacer la recherche', 'Clear search')}
                className="h-9 w-9 rounded-lg flex items-center justify-center text-[#525866] dark:text-[#9CA3AF] hover:text-[#111318] dark:hover:text-white absolute right-1.5 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            ) : null}
          </div>

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

          {results.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#5B606E] dark:text-[#9CA3AF]">
              {tr('Recherchez un titre ou un artiste.', 'Search for a track or artist.')}
            </p>
          ) : (
            <ul className="divide-y divide-black/5 dark:divide-white/10 max-h-[460px] overflow-y-auto pr-1">
              {results.map((track) => {
                const alreadyAdded = draftTracks.some((t) => t.id === track.id);
                return (
                  <li
                    key={track.id}
                    className="py-2.5 flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      <PlayableCover track={track} sizeClass="h-11 w-11" roundedClass="rounded-xl" buttonSize="xs" />
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                          {track.titleShort}
                        </p>
                        <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF] truncate">{track.artist}</p>
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={alreadyAdded}
                      onClick={() => addTrack(track)}
                      className="min-h-[40px] px-3.5 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#047857] dark:hover:bg-[#047857] hover:text-white disabled:opacity-45 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {alreadyAdded ? tr('Ajouté', 'Added') : tr('Ajouter', 'Add')}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {/* Current Draft Playlist */}
        <form
          onSubmit={handleSave}
          className="lg:col-span-5 disco-card rounded-3xl p-5 space-y-4"
        >
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
              {tr('Nouvelle playlist', 'New playlist')}
            </h2>
            <span
              className={`font-mono text-xs font-semibold tabular-nums ${
                draftTracks.length >= 12 ? 'text-emerald-700 dark:text-emerald-400' : 'text-[#5B606E] dark:text-[#9CA3AF]'
              }`}
            >
              {draftTracks.length} / 12 min
            </span>
          </div>

          <input
            type="text"
            required
            maxLength={48}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            aria-label={tr('Nom de la playlist', 'Playlist name')}
            placeholder={tr('Nom de la playlist', 'Playlist name')}
            className="w-full min-h-[46px] px-4 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
          />

          {draftTracks.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#5B606E] dark:text-[#9CA3AF]">
              {tr('12 titres minimum.', 'At least 12 tracks.')}
            </p>
          ) : (
            <ul className="divide-y divide-black/5 dark:divide-white/10 max-h-64 overflow-y-auto pr-1">
              {draftTracks.map((t, i) => (
                <li key={t.id} className="py-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <span className="font-mono text-xs text-[#6B7280] dark:text-[#9CA3AF] w-5 shrink-0 tabular-nums">
                      {i + 1}.
                    </span>
                    <PlayableCover track={t} sizeClass="h-9 w-9" roundedClass="rounded-lg" buttonSize="xs" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] truncate">
                        {t.titleShort}
                      </p>
                      <p className="text-[11px] text-[#5B606E] dark:text-[#9CA3AF] truncate">{t.artist}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => removeTrack(t.id)}
                    aria-label={tr(`Retirer ${t.titleShort}`, `Remove ${t.titleShort}`)}
                    className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-[#525866] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button
            type="submit"
            disabled={!title.trim() || draftTracks.length < 12}
            className="w-full min-h-[44px] sm:min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 text-sm font-semibold text-white transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" aria-hidden="true" />
            {tr('Enregistrer la playlist', 'Save playlist')}
          </button>
        </form>
      </div>

      {/* Account-Free Backup & Cross-Device Transfer */}
      <section className="disco-card rounded-3xl p-4 sm:p-5 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-base sm:text-lg font-bold text-[#111318] dark:text-[#F5F4F0]">
              {tr('Sauvegarde & transfert sans compte', 'Account-free backup & transfer')}
            </h2>
            <p className="text-xs text-[#5B606E] dark:text-[#9CA3AF]">
              {tr(
                'Exportez vos playlists en fichier JSON ou via un code à copier sur un autre appareil.',
                'Export your playlists as a JSON file or copy a transfer code to another device.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleImportJsonFile}
              className="hidden"
            />
            <button
              type="button"
              onClick={handleExportJson}
              disabled={playlists.length === 0}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] disabled:opacity-40 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#10B981]" aria-hidden="true" />
              {tr('Exporter (.json)', 'Export (.json)')}
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5 text-[#6366F1]" aria-hidden="true" />
              {tr('Importer (.json)', 'Import (.json)')}
            </button>
            <button
              type="button"
              onClick={handleCopyTransferCode}
              disabled={playlists.length === 0}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] disabled:opacity-40 border border-black/10 dark:border-white/10 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              {copiedTransferCode ? (
                <>
                  <Check className="w-3.5 h-3.5 text-[#10B981]" aria-hidden="true" />
                  {tr('Code copié', 'Code copied')}
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5 text-[#10B981]" aria-hidden="true" />
                  {tr('Copier le code', 'Copy code')}
                </>
              )}
            </button>
            <button
              type="button"
              aria-expanded={showCodeImport}
              onClick={() => {
                setShowCodeImport((v) => !v);
                setTransferStatus(null);
              }}
              className="min-h-[40px] px-3 py-1.5 rounded-xl bg-[#047857] hover:bg-[#065F46] text-xs font-semibold text-white inline-flex items-center gap-1.5 transition-colors whitespace-nowrap cursor-pointer"
            >
              <KeyRound className="w-3.5 h-3.5" aria-hidden="true" />
              {showCodeImport ? tr('Fermer', 'Close') : tr('Importer un code', 'Import code')}
            </button>
          </div>
        </div>

        {showCodeImport && (
          <form onSubmit={handleImportTransferCode} className="space-y-2.5 pt-2 border-t border-black/5 dark:border-white/10">
            <textarea
              rows={3}
              value={transferCodeInput}
              onChange={(e) => setTransferCodeInput(e.target.value)}
              aria-label={tr('Code de transfert de playlists', 'Playlist transfer code')}
              placeholder={tr('Collez ici un code commençant par CBPL1:…', 'Paste a code starting with CBPL1:…')}
              className="w-full p-3 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 font-mono text-xs text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#525866] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
            />
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={importingCode || !transferCodeInput.trim()}
                className="min-h-[40px] px-4 rounded-xl bg-[#6366F1] hover:bg-[#4F46E5] disabled:opacity-45 text-xs font-semibold text-white inline-flex items-center gap-2 transition-colors cursor-pointer"
              >
                {importingCode && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {importingCode
                  ? tr('Restauration Deezer…', 'Restoring from Deezer…')
                  : tr('Restaurer les playlists', 'Restore playlists')}
              </button>
            </div>
          </form>
        )}

        {transferStatus && (
          <p
            role="status"
            className={`rounded-xl px-3.5 py-2 text-xs font-medium border ${
              transferStatus.type === 'success'
                ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300'
                : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300'
            }`}
          >
            {transferStatus.message}
          </p>
        )}
      </section>

      {/* Saved Custom Playlists Shelf */}
      {playlists.length > 0 && (
        <section className="pt-4 border-t border-black/10 dark:border-white/10 space-y-4">
          <h2 className="font-display text-xl font-bold text-[#111318] dark:text-[#F5F4F0]">
            {tr('Enregistrées', 'Saved')}
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {playlists.map((pl) => (
              <div
                key={pl.id}
                className="disco-card rounded-3xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                    {tr(`${pl.tracks.length} titres`, `${pl.tracks.length} tracks`)}
                  </p>
                  <h3 className="mt-1 font-display text-lg font-bold text-[#111318] dark:text-[#F5F4F0] truncate">
                    {pl.title}
                  </h3>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {pl.tracks.slice(0, 4).map((t) => (
                      <PlayableCover key={t.id} track={t} sizeClass="h-10 w-10" roundedClass="rounded-lg" buttonSize="xs" />
                    ))}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onPlayCustomPlaylist(pl.id)}
                      className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#047857] hover:bg-[#065F46] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" aria-hidden="true" />
                      {tr('Jouer', 'Play')}
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePlaylist(pl.id)}
                      aria-label={tr(`Supprimer ${pl.title}`, `Delete ${pl.title}`)}
                      className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-red-50 dark:hover:bg-red-950/50 text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" aria-hidden="true" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyShareLink(pl)}
                      className="min-h-[40px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      {copiedId === pl.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" aria-hidden="true" />
                          {tr('Copié', 'Copied')}
                        </>
                      ) : (
                        <>
                          <Link2 className="w-3.5 h-3.5 text-[#6366F1] shrink-0" aria-hidden="true" />
                          {tr('Lien', 'Link')}
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintTarget(pl)}
                      className="min-h-[40px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[#10B981] shrink-0" aria-hidden="true" />
                      {tr('Papier', 'Print')}
                    </button>
                    <button
                      type="button"
                      onClick={() => setStoryTarget(pl)}
                      className="min-h-[40px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#6366F1] shrink-0" aria-hidden="true" />
                      Story
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {printTarget && (
        <Suspense fallback={null}>
          <PrintableCardsModal
            title={printTarget.title}
            tracks={printTarget.tracks}
            onClose={() => setPrintTarget(null)}
          />
        </Suspense>
      )}

      {storyTarget && (
        <Suspense fallback={null}>
          <InstaStoryModal
            mode="playlist"
            playlistTitle={storyTarget.title}
            shareUrl={encodeSharedPlaylistUrl(
              storyTarget.title,
              storyTarget.tracks.map((t) => t.id)
            )}
            tracks={storyTarget.tracks}
            onClose={() => setStoryTarget(null)}
          />
        </Suspense>
      )}
    </div>
  );
};
