import React, {Suspense, lazy, useEffect, useState} from 'react';
import {
  Camera,
  Check,
  Link2,
  Loader2,
  Play,
  Plus,
  Printer,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type {BingoTrack, CustomPlaylist} from '../types/bingo.ts';
import {fetchJsonSafe} from '../utils/api.ts';
import {encodeSharedPlaylistUrl} from '../utils/storage.ts';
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
  onDeletePlaylist: (id: string) => void;
  onPlayCustomPlaylist: (id: string) => void;
}

export const PlaylistBuilderView: React.FC<PlaylistBuilderViewProps> = ({
  playlists,
  onSavePlaylist,
  onDeletePlaylist,
  onPlayCustomPlaylist,
}) => {
  const [title, setTitle] = useState('');
  const [draftTracks, setDraftTracks] = useState<BingoTrack[]>([]);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<BingoTrack[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [printTarget, setPrintTarget] = useState<CustomPlaylist | null>(null);
  const [storyTarget, setStoryTarget] = useState<CustomPlaylist | null>(null);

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
        setError(err instanceof Error ? err.message : 'Erreur de recherche.');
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

  return (
    <div className="max-w-7xl mx-auto px-3.5 sm:px-6 lg:px-8 py-5 sm:py-10 space-y-7 sm:space-y-8">
      <div>
        <h1 className="font-display text-2xl sm:text-4xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF]">
          Mes playlists
        </h1>
        <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
          Composez vos propres sélections Deezer pour vos soirées.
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
              placeholder="Titre ou artiste sur Deezer…"
              className="w-full min-h-[46px] pl-10 pr-10 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#6B7280] dark:placeholder:text-[#6B7280] focus:outline-none focus:border-[#10B981]"
            />
            {searching ? (
              <Loader2 className="w-4 h-4 text-[#10B981] animate-spin absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            ) : query ? (
              <button
                type="button"
                onClick={() => setQuery('')}
                aria-label="Effacer la recherche"
                className="h-7 w-7 rounded-lg flex items-center justify-center text-[#6B7280] hover:text-[#111318] dark:hover:text-white absolute right-2 top-1/2 -translate-y-1/2 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            ) : null}
          </div>

          {error && <p className="text-xs text-red-600 dark:text-red-400">{error}</p>}

          {results.length === 0 ? (
            <p className="py-8 text-center text-sm text-[#5B606E] dark:text-[#9CA3AF]">
              Recherchez un titre ou un artiste.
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
                      className="min-h-[40px] px-3.5 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#059669] dark:hover:bg-[#059669] hover:text-white disabled:opacity-45 text-xs font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      {alreadyAdded ? 'Ajouté' : 'Ajouter'}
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
              Nouvelle playlist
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
            placeholder="Nom de la playlist"
            className="w-full min-h-[46px] px-4 rounded-xl bg-[#F4F5F7] dark:bg-[#101218] border border-black/10 dark:border-white/10 text-sm text-[#111318] dark:text-[#F5F4F0] placeholder:text-[#6B7280] focus:outline-none focus:border-[#10B981]"
          />

          {draftTracks.length === 0 ? (
            <p className="py-6 text-center text-xs text-[#5B606E] dark:text-[#9CA3AF]">
              12 titres minimum.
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
                    aria-label={`Retirer ${t.titleShort}`}
                    className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-[#6B7280] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </li>
              ))}
            </ul>
          )}

          <button
            type="submit"
            disabled={!title.trim() || draftTracks.length < 12}
            className="w-full min-h-[42px] sm:min-h-[46px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl bg-[#059669] hover:bg-[#047857] disabled:opacity-40 text-sm font-semibold text-white transition-colors cursor-pointer"
          >
            <Save className="w-4 h-4" />
            Enregistrer la playlist
          </button>
        </form>
      </div>

      {/* Saved Custom Playlists Shelf */}
      {playlists.length > 0 && (
        <section className="pt-4 border-t border-black/10 dark:border-white/10 space-y-4">
          <h2 className="font-display text-xl font-bold text-[#111318] dark:text-[#F5F4F0]">
            Enregistrées
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {playlists.map((pl) => (
              <div
                key={pl.id}
                className="disco-card rounded-3xl p-5 flex flex-col justify-between gap-4"
              >
                <div className="min-w-0">
                  <p className="font-mono text-xs text-[#5B606E] dark:text-[#9CA3AF] tabular-nums">
                    {pl.tracks.length} titres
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
                      className="flex-1 min-h-[38px] sm:min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#059669] hover:bg-[#047857] text-white text-xs font-semibold transition-colors cursor-pointer"
                    >
                      <Play className="w-3.5 h-3.5" />
                      Jouer
                    </button>
                    <button
                      type="button"
                      onClick={() => onDeletePlaylist(pl.id)}
                      aria-label={`Supprimer ${pl.title}`}
                      className="min-h-[38px] min-w-[38px] sm:min-h-[40px] sm:min-w-[40px] flex items-center justify-center rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-red-50 dark:hover:bg-red-950/50 text-[#5B606E] dark:text-[#9CA3AF] hover:text-red-600 dark:hover:text-red-400 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>

                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleCopyShareLink(pl)}
                      className="min-h-[34px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      {copiedId === pl.id ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                          Copié
                        </>
                      ) : (
                        <>
                          <Link2 className="w-3.5 h-3.5 text-[#6366F1] shrink-0" />
                          Lien
                        </>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => setPrintTarget(pl)}
                      className="min-h-[34px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      <Printer className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
                      Papier
                    </button>
                    <button
                      type="button"
                      onClick={() => setStoryTarget(pl)}
                      className="min-h-[34px] px-2 rounded-xl bg-[#F4F5F7] dark:bg-[#1E212B] hover:bg-[#E7E9EE] dark:hover:bg-[#282C38] text-[11px] font-semibold text-[#111318] dark:text-[#F5F4F0] inline-flex items-center justify-center gap-1 transition-colors cursor-pointer"
                    >
                      <Camera className="w-3.5 h-3.5 text-[#6366F1] shrink-0" />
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
