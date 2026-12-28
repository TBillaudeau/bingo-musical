import React from 'react';
import {WifiOff} from 'lucide-react';
import {useI18n} from '../context/I18nContext.tsx';
import {useOnlineStatus} from '../hooks/useOnlineStatus.ts';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const {tr} = useI18n();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-20 md:bottom-5 left-4 right-4 sm:right-auto z-50 flex items-center gap-2.5 rounded-xl bg-[#111318] border border-amber-400/50 px-4 py-2.5 text-xs font-medium text-amber-200 shadow-xl"
    >
      <WifiOff className="w-4 h-4 text-amber-400 shrink-0" />
      <span>
        {tr(
          'Mode hors ligne — Reconnectez-vous pour synchroniser le salon et lire Deezer.',
          'Offline mode — Reconnect to sync the room and stream Deezer previews.'
        )}
      </span>
    </div>
  );
};
