import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import {Disc3, Download, Share, Smartphone, X} from 'lucide-react';
import {usePWAInstall} from '../hooks/usePWAInstall.ts';
import {hapticTap} from '../utils/haptics.ts';

interface PWAInstallButtonProps {
  variant?: 'header' | 'card';
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
}) => {
  const {isInstallable, isInstalled, isIOS, install} = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  useEffect(() => {
    if (!showGuide) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowGuide(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showGuide]);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    hapticTap();
    if (isInstallable) {
      await install();
    } else {
      setShowGuide(true);
    }
  };

  const modal =
    showGuide && typeof document !== 'undefined'
      ? createPortal(
          <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[#0B0818]/75 backdrop-blur-sm p-4 overflow-y-auto"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-guide-title"
            onClick={() => setShowGuide(false)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="relative w-full max-w-md my-auto rounded-3xl bg-[#FFFDFA] dark:bg-[#17132E] border-2 border-[#6366F1]/25 dark:border-[#818CF8]/30 p-6 sm:p-7 shadow-2xl"
            >
              <div className="flex items-start justify-between gap-4">
                <div className="flex items-start gap-3">
                  <div className="h-11 w-11 rounded-2xl bg-gradient-to-br from-[#10B981] to-[#6366F1] text-white flex items-center justify-center shrink-0 shadow-md">
                    <Disc3 className="w-6 h-6" />
                  </div>
                  <div>
                    <h3
                      id="pwa-guide-title"
                      className="font-display text-2xl font-bold text-[#1A1330] dark:text-[#FAF7FF] leading-tight"
                    >
                      Installer ChronoBingo
                    </h3>
                    <p className="mt-1 text-sm text-[#574D73] dark:text-[#B8B0D4]">
                      Ajoutez l’app sur votre écran d’accueil pour lancer vos soirées disco en plein écran.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowGuide(false)}
                  aria-label="Fermer"
                  className="min-h-[42px] min-w-[42px] -mr-1 -mt-1 flex items-center justify-center rounded-xl bg-[#F2ECFA] dark:bg-[#241E42] text-[#3B3258] dark:text-[#E5DFFF] hover:bg-[#E7DEF6] dark:hover:bg-[#2F2754] transition-colors shrink-0 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {isIOS ? (
                <ol className="mt-6 space-y-3.5 text-sm text-[#2E2647] dark:text-[#DDD6F3]">
                  <li className="flex items-start gap-3">
                    <span className="font-mono text-xs text-[#059669] dark:text-emerald-400 mt-0.5 font-bold shrink-0">
                      01
                    </span>
                    <span>
                      Appuyez sur le bouton{' '}
                      <strong className="text-[#1A1330] dark:text-white inline-flex items-center gap-1">
                        Partager <Share className="w-3.5 h-3.5 inline" />
                      </strong>{' '}
                      dans la barre Safari.
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="font-mono text-xs text-[#6366F1] dark:text-indigo-400 mt-0.5 font-bold shrink-0">
                      02
                    </span>
                    <span>
                      Faites défiler vers le bas puis touchez{' '}
                      <strong className="text-[#1A1330] dark:text-white">
                        Sur l’écran d’accueil
                      </strong>
                      .
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="font-mono text-xs text-[#059669] dark:text-emerald-400 mt-0.5 font-bold shrink-0">
                      03
                    </span>
                    <span>
                      Validez avec{' '}
                      <strong className="text-[#1A1330] dark:text-white">Ajouter</strong>.
                    </span>
                  </li>
                </ol>
              ) : (
                <ol className="mt-6 space-y-3.5 text-sm text-[#2E2647] dark:text-[#DDD6F3]">
                  <li className="flex items-start gap-3">
                    <span className="font-mono text-xs text-[#059669] dark:text-emerald-400 mt-0.5 font-bold shrink-0">
                      01
                    </span>
                    <span>
                      Cliquez sur l’icône d’installation dans la barre d’adresse de votre navigateur (Chrome, Edge, Brave).
                    </span>
                  </li>
                  <li className="flex items-start gap-3">
                    <span className="font-mono text-xs text-[#6366F1] dark:text-indigo-400 mt-0.5 font-bold shrink-0">
                      02
                    </span>
                    <span>
                      Sélectionnez{' '}
                      <strong className="text-[#1A1330] dark:text-white">
                        Installer ChronoBingo
                      </strong>
                      .
                    </span>
                  </li>
                </ol>
              )}

              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="mt-5 w-full min-h-[42px] sm:min-h-[46px] rounded-xl sm:rounded-2xl bg-[#059669] hover:bg-[#047857] text-white font-display font-bold text-sm sm:text-base transition-colors cursor-pointer active:scale-[0.98]"
              >
                C’est noté !
              </button>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        aria-label={isInstallable ? "Installer l'app" : isIOS ? 'Installer sur iOS' : 'Installer en PWA'}
        className={
          variant === 'header'
            ? 'h-9 min-w-[36px] sm:h-10 sm:min-w-[40px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#6366F1]/25 dark:border-white/15 bg-[#FFFDFA] dark:bg-[#1E1938] hover:bg-[#F1EBFC] dark:hover:bg-[#29224D] px-2.5 sm:px-3.5 text-xs font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer'
            : 'min-h-[38px] sm:min-h-[42px] inline-flex items-center justify-center gap-2 rounded-xl border border-[#6366F1]/25 dark:border-white/15 bg-[#FFFDFA] dark:bg-[#1E1938] hover:bg-[#F1EBFC] dark:hover:bg-[#29224D] px-3.5 sm:px-4 py-1.5 sm:py-2 text-xs sm:text-sm font-semibold text-[#1A1330] dark:text-[#FAF7FF] transition-colors whitespace-nowrap shrink-0 cursor-pointer'
        }
      >
        {isIOS ? (
          <Smartphone className="w-4 h-4 text-[#10B981] shrink-0" />
        ) : (
          <Download className="w-4 h-4 text-[#10B981] shrink-0" />
        )}
        <span className={variant === 'header' ? 'hidden sm:inline' : ''}>
          {isInstallable ? "Installer l'app" : isIOS ? 'Installer sur iOS' : 'Installer en PWA'}
        </span>
      </button>

      {modal}
    </>
  );
};
