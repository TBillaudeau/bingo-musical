import React, {useEffect, useState} from 'react';
import {ArrowRight, Loader2, Users} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import {fetchJsonSafe} from '../utils/api.ts';
import {AVATAR_EMOJIS} from '../utils/bingoLogic.ts';
import {
  loadSavedAvatarEmoji,
  loadSavedNickname,
  saveAvatarEmoji,
  saveNickname,
} from '../utils/storage.ts';

interface RoomPreviewInfo {
  code: string;
  playlistTitle: string;
  playerCount: number;
  status: string;
  gridSize: number;
  winMode: string;
}

interface JoinRoomViewProps {
  initialCode?: string;
  connecting: boolean;
  socketError: string | null;
  onJoinRoom: (code: string, playerName: string, avatarEmoji?: string) => void;
}

export const JoinRoomView: React.FC<JoinRoomViewProps> = ({
  initialCode = '',
  connecting,
  socketError,
  onJoinRoom,
}) => {
  const {tr, ts} = useI18n();
  const [code, setCode] = useState(initialCode.toUpperCase().slice(0, 4));
  const [playerName, setPlayerName] = useState(() => loadSavedNickname() || '');
  const [avatarEmoji, setAvatarEmoji] = useState(() => loadSavedAvatarEmoji());
  const [roomPreview, setRoomPreview] = useState<RoomPreviewInfo | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  useEffect(() => {
    const clean = code.trim().toUpperCase();
    if (clean.length !== 4) {
      setRoomPreview(null);
      setLookupError(null);
      return;
    }

    let cancelled = false;
    setLookingUp(true);
    setLookupError(null);

    const timer = window.setTimeout(() => {
      fetchJsonSafe<RoomPreviewInfo & {exists?: boolean}>(
        `/api/rooms/${encodeURIComponent(clean)}`
      )
        .then(({ok, data, error}) => {
          if (cancelled) return;
          if (ok && data?.exists) {
            setRoomPreview(data);
            setLookupError(null);
          } else {
            setRoomPreview(null);
            setLookupError(error ? ts(error) : tr('Salon introuvable.', 'Room not found.'));
          }
        })
        .catch(() => {
          if (!cancelled) {
            setRoomPreview(null);
            setLookupError(
              tr(
                'Impossible de vérifier ce code pour le moment.',
                'Unable to check this code right now.'
              )
            );
          }
        })
        .finally(() => {
          if (!cancelled) setLookingUp(false);
        });
    }, 300);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [code]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanCode = code.trim().toUpperCase();
    const cleanName = playerName.trim();
    if (cleanCode.length !== 4 || !cleanName) return;
    saveNickname(cleanName);
    saveAvatarEmoji(avatarEmoji);
    onJoinRoom(cleanCode, cleanName, avatarEmoji);
  };

  return (
    <div className="max-w-xl mx-auto px-3.5 sm:px-6 py-6 sm:py-16">
      <div className="disco-card rounded-3xl overflow-hidden">
        <div className="h-1.5 w-full disco-ribbon" aria-hidden="true" />
        <div className="p-5 sm:p-8 space-y-5 sm:space-y-6">
          <div>
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-tight text-[#1A1330] dark:text-[#FAF7FF]">
              {tr('Rejoindre un salon', 'Join a room')}
            </h1>
            <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
              {tr(
                'Entrez le code à 4 lettres donné par l’hôte.',
                'Enter the 4-letter code shared by the host.'
              )}
            </p>
          </div>

          <form onSubmit={handleSubmit} className="space-y-5">
            <div className="space-y-1.5">
              <label htmlFor="join-code" className="block text-xs font-semibold text-[#3B3258] dark:text-[#DDD6F3]">
                {tr('Code du salon', 'Room code')}
              </label>
              <input
                id="join-code"
                type="text"
                required
                maxLength={4}
                autoCapitalize="characters"
                autoComplete="off"
                value={code}
                onChange={(e) =>
                  setCode(e.target.value.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 4))
                }
                placeholder="K4MX"
                className="w-full min-h-[48px] sm:min-h-[54px] px-3 sm:px-4 rounded-xl sm:rounded-2xl bg-[#F5F0FC] dark:bg-[#110D24] border border-[#6366F1]/20 dark:border-white/15 font-mono text-xl sm:text-2xl font-bold tracking-[0.2em] sm:tracking-[0.28em] text-center text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#574D73] dark:placeholder:text-[#9CA3AF] placeholder:tracking-[0.12em] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
              />
            </div>

            {lookingUp && (
              <div className="flex items-center gap-2 text-xs text-[#574D73] dark:text-[#B8B0D4]">
                <Loader2 className="w-4 h-4 animate-spin text-[#10B981]" />
                {tr('Vérification du salon…', 'Checking room…')}
              </div>
            )}

            {roomPreview && (
              <div className="rounded-2xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-500/30 p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-display text-base font-bold text-[#1A1330] dark:text-[#FAF7FF] truncate">
                    {roomPreview.playlistTitle}
                  </p>
                  <p className="text-xs text-[#574D73] dark:text-[#B8B0D4]">
                    {roomPreview.gridSize}×{roomPreview.gridSize} ·{' '}
                    {roomPreview.status === 'lobby'
                      ? tr('En attente du lancement', 'Waiting to start')
                      : roomPreview.status === 'playing'
                        ? tr(
                            'En cours — tu peux rejoindre en direct !',
                            'In progress — you can still join live!'
                          )
                        : tr(
                            'Manche terminée — prêt pour la suivante',
                            'Round finished — ready for the next one'
                          )}
                  </p>
                </div>
                <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-[#1A1330] dark:text-[#FAF7FF] shrink-0">
                  <Users className="w-4 h-4 text-[#10B981]" />
                  {roomPreview.playerCount}
                </div>
              </div>
            )}

            {lookupError && !roomPreview && (
              <p className="text-xs text-amber-700 dark:text-amber-400 font-medium">{lookupError}</p>
            )}

            <div className="space-y-1.5">
              <label htmlFor="join-name" className="block text-xs font-semibold text-[#3B3258] dark:text-[#DDD6F3]">
                {tr('Pseudo', 'Nickname')}
              </label>
              <input
                id="join-name"
                type="text"
                required
                maxLength={24}
                value={playerName}
                onChange={(e) => setPlayerName(e.target.value)}
                placeholder={tr('Votre pseudo', 'Your nickname')}
                className="w-full min-h-[44px] sm:min-h-[46px] px-3.5 sm:px-4 rounded-xl bg-[#F5F0FC] dark:bg-[#110D24] border border-[#6366F1]/20 dark:border-white/15 text-sm text-[#1A1330] dark:text-[#FAF7FF] placeholder:text-[#574D73] dark:placeholder:text-[#9CA3AF] focus:border-[#10B981] focus-visible:ring-2 focus-visible:ring-[#10B981]"
              />
            </div>

            <div className="space-y-1.5">
              <span className="block text-xs font-semibold text-[#3B3258] dark:text-[#DDD6F3]">
                Avatar
              </span>
              <div className="grid grid-cols-6 gap-1.5">
                {AVATAR_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    type="button"
                    onClick={() => setAvatarEmoji(emoji)}
                    aria-label={tr(`Choisir l'avatar ${emoji}`, `Choose avatar ${emoji}`)}
                    aria-pressed={avatarEmoji === emoji}
                    className={`h-10 rounded-xl text-lg flex items-center justify-center border transition-all cursor-pointer ${
                      avatarEmoji === emoji
                        ? 'bg-emerald-50 dark:bg-emerald-950/50 border-[#10B981] scale-105'
                        : 'bg-[#F5F0FC] dark:bg-[#110D24] border-transparent hover:border-[#6366F1]/25'
                    }`}
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            </div>

            {socketError && (
              <p className="rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-500/30 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300">
                {ts(socketError)}
              </p>
            )}

            <button
              type="submit"
              disabled={code.trim().length !== 4 || !playerName.trim() || connecting}
              className="w-full min-h-[44px] sm:min-h-[50px] inline-flex items-center justify-center gap-2 rounded-xl sm:rounded-2xl bg-[#047857] hover:bg-[#065F46] disabled:opacity-40 disabled:cursor-not-allowed px-5 sm:px-6 py-2.5 sm:py-3 font-display text-base sm:text-lg font-bold text-white transition-colors cursor-pointer active:scale-[0.98] shadow-[0_3px_0_rgba(4,120,87,0.28)] sm:shadow-[0_5px_0_rgba(4,120,87,0.3)]"
            >
              {connecting ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin" />
                  {tr('Connexion…', 'Connecting…')}
                </>
              ) : (
                <>
                  {roomPreview?.status === 'playing'
                    ? tr('Rejoindre la partie en cours', 'Join live game')
                    : tr('Rejoindre', 'Join')}
                  <ArrowRight className="w-5 h-5" />
                </>
              )}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
};
