import React, { useState, useEffect, useCallback, useRef } from 'react';
import { QrCode, Lock, ShieldCheck, AlertTriangle, LogOut, Eye, EyeOff, KeyRound, Users, CheckCircle2, History } from 'lucide-react';
import QRScanner, { ScannerPortalPermissions } from './QRScanner';
import { PWAInstallButton, OfflineIndicator } from './PWAInstallButton';
import { EventDetails, Guest } from '../types';
import { useLanguage } from '../context/LanguageContext';

interface ScannerPortalPageProps {
  token: string;
}

export default function ScannerPortalPage({ token }: ScannerPortalPageProps) {
  const { language } = useLanguage();
  const isEn = language === 'en';

  // Keep session Bearer token strictly in React memory + ref (never stale in intervals/callbacks)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const sessionTokenRef = useRef<string | null>(null);
  const updateSessionToken = useCallback((next: string | null) => {
    sessionTokenRef.current = next;
    setSessionToken(next);
  }, []);
  const [portalEvent, setPortalEvent] = useState<EventDetails | null>(null);
  const [permissions, setPermissions] = useState<ScannerPortalPermissions | null>(null);
  const [guests, setGuests] = useState<Guest[]>([]);

  const [loading, setLoading] = useState(true);
  const [requiresPin, setRequiresPin] = useState(false);
  const [pinPreviewInfo, setPinPreviewInfo] = useState<{ eventName?: string; label?: string; allowRsvp?: boolean }>({});
  const [pinInput, setPinInput] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [pinSubmitting, setPinSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [lockedByUser, setLockedByUser] = useState(false);
  const [portalTab, setPortalTab] = useState<'scanner' | 'list' | 'logs' | 'rsvp'>('scanner');

  const authenticate = useCallback(async (pinValue?: string): Promise<string | null> => {
    setLockedByUser(false);
    try {
      if (pinValue !== undefined) {
        setPinSubmitting(true);
      } else {
        setLoading(true);
      }
      setErrorMsg(null);

      const res = await fetch('/api/scanner-portal/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          ...(pinValue !== undefined ? { pin: pinValue } : {}),
        }),
      });
      const data = await res.json();

      if (res.ok && data.authenticated && data.sessionToken) {
        updateSessionToken(data.sessionToken);
        setPortalEvent(data.event);
        setPermissions(data.permissions);
        setGuests(Array.isArray(data.guests) ? data.guests : []);
        setRequiresPin(false);
        setPinInput('');
        return data.sessionToken as string;
      }

      if (data.requiresPin) {
        setRequiresPin(true);
        setPinPreviewInfo({
          eventName: data.eventName || pinPreviewInfo.eventName,
          label: data.label || pinPreviewInfo.label,
          allowRsvp: data.allowRsvp !== undefined ? data.allowRsvp : pinPreviewInfo.allowRsvp,
        });
        if (!res.ok && data.error) {
          setErrorMsg(data.error);
        }
        return null;
      }

      updateSessionToken(null);
      setErrorMsg(data.error || (isEn ? 'Invalid or expired access link.' : 'Link hii si sahihi au imezimwa.'));
      return null;
    } catch {
      setErrorMsg(isEn ? 'Network error while verifying gate link.' : 'Hitilafu ya mtandao wakati wa kuhakiki link.');
      return null;
    } finally {
      setLoading(false);
      setPinSubmitting(false);
    }
  }, [token, isEn, pinPreviewInfo.eventName, pinPreviewInfo.label, pinPreviewInfo.allowRsvp, updateSessionToken]);

  useEffect(() => {
    authenticate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Poll scoped portal data cleanly every 5 seconds via POST JSON body + custom headers + cookies
  useEffect(() => {
    if (!sessionToken) return;
    let cancelled = false;
    const timer = setInterval(async () => {
      const activeTok = sessionTokenRef.current;
      if (!activeTok) return;
      try {
        const res = await fetch('/api/scanner-portal/data', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            'X-Scanner-Session': activeTok,
            'X-Scanner-Token': token,
            Authorization: `Bearer ${activeTok}`,
          },
          body: JSON.stringify({ sessionToken: activeTok, token }),
          cache: 'no-store',
        });
        if (res.status === 401) {
          // Silently try refreshing session token if the link does not require a PIN
          const refreshed = await fetch('/api/scanner-portal/auth', {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token }),
            cache: 'no-store',
          }).then(r => r.json().catch(() => null)).catch(() => null);
          if (cancelled) return;
          if (refreshed && refreshed.authenticated && refreshed.sessionToken) {
            updateSessionToken(refreshed.sessionToken);
            if (refreshed.event) setPortalEvent(refreshed.event);
            if (refreshed.permissions) setPermissions(refreshed.permissions);
            if (Array.isArray(refreshed.guests)) setGuests(refreshed.guests);
            return;
          }
          if (refreshed && refreshed.requiresPin) {
            updateSessionToken(null);
            setRequiresPin(true);
            return;
          }
          // Ignore transient empty/network 401 responses during polling rather than locking out the usher
          return;
        }
        if (res.status === 403) {
          const errData = await res.json().catch(() => ({}));
          if (cancelled) return;
          updateSessionToken(null);
          setPortalEvent(null);
          setGuests([]);
          setErrorMsg(errData.error || (isEn ? 'Access was revoked or expired.' : 'Ufikiaji umezimwa au muda umekwisha.'));
          return;
        }
        if (res.ok) {
          const d = await res.json();
          if (cancelled) return;
          if (d.event) setPortalEvent(d.event);
          if (d.permissions) setPermissions(d.permissions);
          if (Array.isArray(d.guests)) setGuests(d.guests);
        }
      } catch {
        // Ignore transient network drops (offline mode handles gate check-ins safely)
      }
    }, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [sessionToken, token, isEn, updateSessionToken]);

  const handleScannerCheckIn = async (guestId: string, payload: { checkedInTime?: string; photoUrl?: string; admitCount?: number }) => {
    const activeTok = sessionTokenRef.current || '';
    const sendCheckIn = (tok: string) =>
      fetch('/api/scanner-portal/check-in', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { 'X-Scanner-Session': tok, Authorization: `Bearer ${tok}` } : {}),
          'X-Scanner-Token': token,
        },
        body: JSON.stringify({ guestId, sessionToken: tok, token, ...payload }),
      });

    let res = await sendCheckIn(activeTok);
    if (res.status === 401) {
      const refreshed = await fetch('/api/scanner-portal/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
      }).then(r => r.json().catch(() => null)).catch(() => null);
      if (refreshed && refreshed.authenticated && refreshed.sessionToken) {
        updateSessionToken(refreshed.sessionToken);
        res = await sendCheckIn(refreshed.sessionToken);
      } else if (refreshed && refreshed.requiresPin) {
        updateSessionToken(null);
        setRequiresPin(true);
        throw new Error('Tafadhali ingiza PIN tena.');
      }
    }
    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 403) {
        updateSessionToken(null);
        setErrorMsg(errData.error || 'Link imezimwa na Msimamizi.');
      }
      throw new Error(errData.error || 'Unauthorized');
    }
    const data = await res.json();
    if (res.status === 409 && data.guest) {
      setGuests(prev => prev.map(g => (g.id === data.guest.id ? data.guest : g)));
      throw new Error(data.error || 'Card already full');
    }
    if (!res.ok) throw new Error(data.error || 'Check-in failed');
    if (data.guest) {
      setGuests(prev => prev.map(g => (g.id === data.guest.id ? data.guest : g)));
    }
  };

  const handleScannerRsvpUpdate = async (
    guestId: string,
    newStatus: 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | 'Bado',
    count: number,
    comment?: string
  ) => {
    const activeTok = sessionTokenRef.current || '';
    const sendRsvp = (tok: string) =>
      fetch('/api/scanner-portal/rsvp', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          ...(tok ? { 'X-Scanner-Session': tok, Authorization: `Bearer ${tok}` } : {}),
          'X-Scanner-Token': token,
        },
        body: JSON.stringify({
          guestId,
          sessionToken: tok,
          token,
          rsvpStatus: newStatus,
          rsvpGuestsCount: count,
          rsvpComment: comment,
        }),
      });

    let res = await sendRsvp(activeTok);
    if (res.status === 401) {
      const refreshed = await fetch('/api/scanner-portal/auth', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token }),
        cache: 'no-store',
      }).then(r => r.json().catch(() => null)).catch(() => null);
      if (refreshed && refreshed.authenticated && refreshed.sessionToken) {
        updateSessionToken(refreshed.sessionToken);
        res = await sendRsvp(refreshed.sessionToken);
      } else if (refreshed && refreshed.requiresPin) {
        updateSessionToken(null);
        setRequiresPin(true);
        return;
      }
    }
    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 403) {
        updateSessionToken(null);
        setErrorMsg(errData.error || 'Huna ruhusa ya kubadilisha RSVP.');
      }
      return;
    }
    const data = await res.json();
    if (res.ok && data.guest) {
      setGuests(prev => prev.map(g => (g.id === data.guest.id ? data.guest : g)));
    }
  };

  const handleLockPortal = () => {
    updateSessionToken(null);
    setGuests([]);
    setPortalEvent(null);
    setLockedByUser(true);
  };

  if (lockedByUser) {
    return (
      <div className="min-h-screen bg-[#020617] text-white flex flex-col items-center justify-center p-6 text-center font-sans">
        <div className="w-16 h-16 rounded-2xl bg-slate-800/80 border border-white/10 flex items-center justify-center mb-4">
          <Lock className="w-8 h-8 text-amber-400" />
        </div>
        <h2 className="text-xl font-black uppercase mb-2">
          {isEn ? 'Gate Terminal Locked' : 'Kituo Kimefungwa'}
        </h2>
        <p className="text-xs text-slate-400 max-w-sm leading-relaxed mb-6">
          {isEn
            ? 'Session cleared from memory for privacy. Click below to unlock and resume.'
            : 'Taarifa zimefichwa kwa usalama. Bofya hapa chini kufungua tena kituo.'}
        </p>
        <button
          type="button"
          onClick={() => authenticate()}
          className="px-6 py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold rounded-xl text-xs uppercase tracking-wider shadow-lg cursor-pointer transition"
        >
          {isEn ? 'Unlock Gate Terminal' : 'Fungua Kituo Tena'}
        </button>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-[#020617] text-white flex flex-col items-center justify-center font-sans p-6 text-center">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-blue-500 mb-6" />
        <p className="text-sm text-slate-300 font-bold uppercase tracking-widest animate-pulse">
          {isEn ? 'Verifying Protected Gate Session...' : 'Inahakiki Ulinzi wa Kituo cha Mlangoni...'}
        </p>
      </div>
    );
  }

  if (requiresPin && !sessionToken) {
    return (
      <div className="min-h-screen bg-[#020617] text-white flex items-center justify-center p-4 font-sans">
        <div className="w-full max-w-md bg-[#0b1328]/90 backdrop-blur-xl border border-white/10 rounded-3xl p-7 shadow-2xl space-y-6">
          <div className="text-center space-y-2">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-blue-500/15 border border-blue-500/30 flex items-center justify-center">
              <Lock className="w-7 h-7 text-blue-400" />
            </div>
            <p className="text-[10px] font-mono uppercase tracking-widest text-emerald-400 font-bold">
              {isEn ? 'Protected Gate Terminal' : 'Kituo cha Mlangoni Kilicholindwa'}
            </p>
            <h1 className="text-lg font-black text-white">
              {pinPreviewInfo.eventName || (isEn ? 'Event Verification' : 'Uhakiki wa Sherehe')}
            </h1>
            {pinPreviewInfo.label && (
              <p className="text-xs text-slate-400 font-semibold">{pinPreviewInfo.label}</p>
            )}
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (pinInput.trim()) authenticate(pinInput.trim());
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-slate-300 flex items-center gap-1.5">
                <KeyRound className="w-3.5 h-3.5 text-amber-400" />
                <span>{isEn ? 'Enter Gate Security PIN' : 'Ingiza PIN ya Ulinzi ya Mlangoni'}</span>
              </label>
              <div className="relative">
                <input
                  type={showPin ? 'text' : 'password'}
                  value={pinInput}
                  onChange={(e) => setPinInput(e.target.value)}
                  placeholder="••••"
                  autoFocus
                  className="w-full bg-[#050b18] border border-white/15 rounded-xl px-4 py-3 pr-10 text-center text-lg tracking-[0.35em] font-mono text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button
                  type="button"
                  onClick={() => setShowPin(!showPin)}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white cursor-pointer"
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {errorMsg && (
              <div className="bg-rose-500/15 border border-rose-500/30 text-rose-300 rounded-xl px-3.5 py-2.5 text-xs font-semibold text-center">
                {errorMsg}
              </div>
            )}

            <button
              type="submit"
              disabled={pinSubmitting || !pinInput.trim()}
              className="w-full py-3 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 disabled:opacity-50 text-white font-bold rounded-xl transition shadow-lg cursor-pointer text-xs"
            >
              {pinSubmitting
                ? (isEn ? 'Verifying...' : 'Inahakiki...')
                : (isEn ? 'Unlock Gate Terminal' : 'Fungua Kituo cha Uhakiki')}
            </button>
          </form>

            <div className="flex items-center justify-between gap-2 pt-1">
              <PWAInstallButton compact={true} />
              <p className="text-[10px] text-slate-500 text-right leading-relaxed flex-1">
                {isEn
                  ? 'Protected gate access.'
                  : 'Usiri umelindwa mlangoni.'}
              </p>
            </div>
        </div>
      </div>
    );
  }

  if (!sessionToken || !portalEvent || !permissions) {
    return (
      <div className="min-h-screen bg-[#020617] text-white flex flex-col items-center justify-center p-6 text-center font-sans">
        <AlertTriangle className="w-16 h-16 text-rose-500 mb-4" />
        <h2 className="text-xl font-black uppercase mb-2">
          {isEn ? 'Access Locked / Invalid Link' : 'Ufikiaji Umefungwa'}
        </h2>
        <p className="text-xs text-slate-300 max-w-md leading-relaxed mb-6">
          {errorMsg || (isEn ? 'This gate link is invalid, expired, or has been revoked by the organizer.' : 'Link hii si sahihi, muda wake umeisha, au imezimwa na Msimamizi wa sherehe.')}
        </p>
        <button
          type="button"
          onClick={() => authenticate()}
          className="px-6 py-2.5 bg-blue-600 hover:bg-blue-500 text-white font-bold rounded-xl text-xs uppercase tracking-wider shadow-lg cursor-pointer transition"
        >
          {isEn ? 'Retry Connection' : 'Jaribu Tena'}
        </button>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#020617] text-white font-sans pb-24 md:pb-8">
      <header className="px-4 sm:px-6 py-3 sm:py-4 border-b border-white/5 bg-[#0b1328]/90 backdrop-blur-md sticky top-0 z-40 flex flex-wrap items-center justify-between gap-2.5 sm:gap-4">
        <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
          <div className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-blue-500/15 flex items-center justify-center border border-blue-500/30 shrink-0">
            <QrCode className="w-4 h-4 sm:w-5 sm:h-5 text-blue-400" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 sm:gap-2">
              <h1 className="text-xs sm:text-sm font-black uppercase tracking-wider text-white truncate">
                {isEn ? 'Gate Terminal' : 'Kituo cha Mlangoni'}
              </h1>
              <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[9.5px] font-bold">
                <ShieldCheck className="w-3 h-3" />
                <span>{permissions.label}</span>
              </span>
            </div>
            <p className="text-[10px] sm:text-[11px] uppercase font-bold tracking-wider text-slate-400 truncate mt-0.5">
              {portalEvent.name}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span className="hidden lg:inline-flex px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-[10px] font-semibold text-slate-300 items-center gap-1.5">
            <Lock className="w-3 h-3 text-emerald-400" />
            <span>
              {permissions.allowRsvp
                ? (permissions.allowRsvpEdit
                    ? (isEn ? 'Scanner + RSVP (Full)' : 'Skani + RSVP (Kamili)')
                    : (isEn ? 'Scanner + RSVP (Read-Only)' : 'Skani + RSVP (Soma Tu)'))
                : (isEn ? 'Scanner Only' : 'Skani Pekee')}
            </span>
          </span>

          <PWAInstallButton compact={true} />

          <button
            type="button"
            onClick={handleLockPortal}
            className="px-2.5 sm:px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 text-[10px] font-bold uppercase transition flex items-center gap-1 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">{isEn ? 'Lock / Exit' : 'Funga Kituo'}</span>
            <span className="sm:hidden">{isEn ? 'Lock' : 'Funga'}</span>
          </button>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-3 sm:px-4 py-4 sm:py-8">
        <QRScanner
          guests={guests}
          onUpdateGuests={(updated) => setGuests(updated)}
          event={portalEvent}
          isStandaloneOnly={true}
          scannerPermissions={permissions}
          controlledTab={portalTab}
          onTabChange={setPortalTab}
          onScannerCheckIn={handleScannerCheckIn}
          onScannerRsvpUpdate={handleScannerRsvpUpdate}
        />
      </div>

      {/* Mobile App Bottom Navigation Bar */}
      <nav
        aria-label="Gate Portal Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-[#070e1e]/95 backdrop-blur-xl border-t border-white/10 px-2 py-1.5 flex items-center justify-around shadow-[0_-8px_30px_rgba(0,0,0,0.65)]"
      >
        <button
          type="button"
          onClick={() => setPortalTab('scanner')}
          className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition cursor-pointer ${
            portalTab === 'scanner' ? 'text-blue-400 bg-blue-500/15' : 'text-slate-400 hover:text-white'
          }`}
        >
          <QrCode className="w-4 h-4" />
          <span>{isEn ? 'Scan QR' : 'Skani QR'}</span>
        </button>

        <button
          type="button"
          onClick={() => setPortalTab('list')}
          className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition cursor-pointer ${
            portalTab === 'list' ? 'text-blue-400 bg-blue-500/15' : 'text-slate-400 hover:text-white'
          }`}
        >
          <Users className="w-4 h-4" />
          <span>{isEn ? 'Guests' : 'Wageni'}</span>
        </button>

        {permissions.allowRsvp && (
          <button
            type="button"
            onClick={() => setPortalTab('rsvp')}
            className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition cursor-pointer ${
              portalTab === 'rsvp' ? 'text-emerald-400 bg-emerald-500/15' : 'text-slate-400 hover:text-white'
            }`}
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>RSVP</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setPortalTab('logs')}
          className={`flex-1 flex flex-col items-center justify-center gap-0.5 py-1.5 rounded-xl text-[10px] font-bold transition cursor-pointer ${
            portalTab === 'logs' ? 'text-blue-400 bg-blue-500/15' : 'text-slate-400 hover:text-white'
          }`}
        >
          <History className="w-4 h-4" />
          <span>{isEn ? 'Logs' : 'Ripoti'}</span>
        </button>
      </nav>

      <OfflineIndicator />
    </div>
  );
}
