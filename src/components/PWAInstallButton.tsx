import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, WifiOff, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { useLanguage } from '../context/LanguageContext';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { language } = useLanguage();
  const isEn = language === 'en';
  const { isInstallable, isInstalled, isIOS, isMobile, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // Hide automatically when already launched as an installed standalone PWA
  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
    } else {
      setShowGuideModal(true);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        className={`inline-flex items-center gap-1.5 rounded-xl font-bold transition shadow-lg cursor-pointer ${
          isInstallable
            ? 'bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white shadow-emerald-950/40'
            : 'bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30'
        } ${compact ? 'px-2.5 py-1.5 text-[10px]' : 'px-3.5 py-2 text-xs'}`}
        title={isEn ? 'Install Gate Scanner & RSVP as Mobile App' : 'Weka Kituo hiki kama App kwenye Simu (PWA)'}
      >
        {isInstallable ? <Download className="w-3.5 h-3.5" /> : <Smartphone className="w-3.5 h-3.5" />}
        <span>
          {isInstallable
            ? (isEn ? 'Install App' : 'Weka App')
            : isIOS
              ? (isEn ? 'Install iOS' : 'Weka iPhone')
              : (isEn ? 'Install PWA' : 'Weka App')}
        </span>
      </button>

      {showGuideModal && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4">
          <div className="w-full max-w-sm rounded-3xl bg-[#0b1328] border border-white/15 p-6 shadow-2xl space-y-4 text-white relative">
            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="absolute top-4 right-4 p-1.5 rounded-full bg-white/10 text-slate-300 hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="flex items-center gap-3">
              <div className="w-11 h-11 rounded-2xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center shrink-0">
                <Smartphone className="w-5 h-5 text-emerald-400" />
              </div>
              <div>
                <h3 className="text-sm font-black uppercase tracking-wide">
                  {isIOS
                    ? (isEn ? 'Install on iPhone / iPad' : 'Weka App Kwenye iPhone / iPad')
                    : (isEn ? 'Install GateScan App' : 'Weka App ya GateScan Simuni')}
                </h3>
                <p className="text-[11px] text-slate-400">
                  {isEn ? 'Opens full screen directly to this gate portal.' : 'Itafunguka skrini nzima moja kwa moja kwenye kituo hiki.'}
                </p>
              </div>
            </div>

            {isIOS ? (
              <ol className="space-y-2.5 text-xs text-slate-200 bg-[#050b18] border border-white/10 rounded-2xl p-4">
                <li className="flex items-start gap-2.5">
                  <Share className="w-4 h-4 text-blue-400 shrink-0 mt-0.5" />
                  <span>
                    {isEn
                      ? '1. Tap the Share button at the bottom of Safari.'
                      : '1. Bonyeza alama ya Share (mshale wa juu) chini kwenye Safari.'}
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PlusSquare className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                  <span>
                    {isEn
                      ? '2. Scroll down and tap "Add to Home Screen".'
                      : '2. Shuka chini kisha chagua "Add to Home Screen" (Ongeza Kwenye Skrini ya Kwanza).'}
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-2 text-xs text-slate-200 bg-[#050b18] border border-white/10 rounded-2xl p-4">
                <li>
                  {isMobile
                    ? (isEn ? '1. Tap your browser menu (⋮) at top-right.' : '1. Bonyeza nukta tatu (⋮) juu kulia kwenye Chrome.')
                    : (isEn ? '1. Click the Install icon in your browser address bar or menu (⋮).' : '1. Bofya alama ya Install juu kwenye upau wa anwani au menyu (⋮).')}
                </li>
                <li>
                  {isEn
                    ? '2. Choose "Install app" or "Add to Home screen".'
                    : '2. Chagua "Install app" au "Add to Home screen" (Weka Kwenye Simu).'}
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuideModal(false)}
              className="w-full py-2.5 rounded-xl bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold cursor-pointer transition"
            >
              {isEn ? 'Got it' : 'Nimeelewa'}
            </button>
          </div>
        </div>
      )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const { language } = useLanguage();
  const isEn = language === 'en';

  if (isOnline) return null;

  return (
    <div className="fixed bottom-20 sm:bottom-4 left-4 right-4 sm:right-auto z-50 flex items-center justify-center sm:justify-start gap-2 rounded-xl bg-amber-600/95 border border-amber-400/40 px-3.5 py-2 text-[11px] font-bold text-white shadow-xl backdrop-blur-md">
      <WifiOff className="w-3.5 h-3.5 shrink-0 animate-pulse" />
      <span>
        {isEn
          ? 'Offline Mode — Cached data active. Gate scans are queued.'
          : 'Hali ya Offline — Taarifa zilizohifadhiwa zinatumika; skani zinatunzwa.'}
      </span>
    </div>
  );
};
