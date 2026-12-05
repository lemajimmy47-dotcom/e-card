import React, { useState, useEffect, useCallback } from 'react';
import { QrCode, Lock, ShieldCheck, AlertTriangle, LogOut, Eye, EyeOff, KeyRound } from 'lucide-react';
import QRScanner, { ScannerPortalPermissions } from './QRScanner';
import { EventDetails, Guest } from '../types';
import { useLanguage } from '../context/LanguageContext';

interface ScannerPortalPageProps {
  token: string;
}

export default function ScannerPortalPage({ token }: ScannerPortalPageProps) {
  const { language } = useLanguage();
  const isEn = language === 'en';

  // Keep session Bearer token strictly in React memory (never localStorage/sessionStorage)
  const [sessionToken, setSessionToken] = useState<string | null>(null);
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

  const authenticate = useCallback(async (pinValue?: string) => {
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          token,
          ...(pinValue !== undefined ? { pin: pinValue } : {}),
        }),
      });
      const data = await res.json();

      if (res.ok && data.authenticated && data.sessionToken) {
        setSessionToken(data.sessionToken);
        setPortalEvent(data.event);
        setPermissions(data.permissions);
        setGuests(Array.isArray(data.guests) ? data.guests : []);
        setRequiresPin(false);
        setPinInput('');
        return;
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
        return;
      }

      setSessionToken(null);
      setErrorMsg(data.error || (isEn ? 'Invalid or expired access link.' : 'Link hii si sahihi au imezimwa.'));
    } catch {
      setErrorMsg(isEn ? 'Network error while verifying gate link.' : 'Hitilafu ya mtandao wakati wa kuhakiki link.');
    } finally {
      setLoading(false);
      setPinSubmitting(false);
    }
  }, [token, isEn, pinPreviewInfo.eventName, pinPreviewInfo.label, pinPreviewInfo.allowRsvp]);

  useEffect(() => {
    authenticate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // Poll scoped portal data cleanly every 5 seconds using in-memory Bearer token
  useEffect(() => {
    if (!sessionToken) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch('/api/scanner-portal/data', {
          headers: { Authorization: `Bearer ${sessionToken}` },
        });
        if (res.status === 401 || res.status === 403) {
          const errData = await res.json().catch(() => ({}));
          setSessionToken(null);
          setPortalEvent(null);
          setGuests([]);
          setErrorMsg(errData.error || (isEn ? 'Access was revoked or expired.' : 'Ufikiaji umezimwa au muda umekwisha.'));
          return;
        }
        if (res.ok) {
          const d = await res.json();
          if (d.event) setPortalEvent(d.event);
          if (d.permissions) setPermissions(d.permissions);
          if (Array.isArray(d.guests)) setGuests(d.guests);
        }
      } catch {
        // Ignore transient network drops (offline mode handles gate check-ins safely)
      }
    }, 5000);
    return () => clearInterval(timer);
  }, [sessionToken, isEn]);

  const handleScannerCheckIn = async (guestId: string, payload: { checkedInTime?: string; photoUrl?: string }) => {
    if (!sessionToken) throw new Error('Hakuna kikao hai.');
    const res = await fetch('/api/scanner-portal/check-in', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({ guestId, ...payload }),
    });
    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      setSessionToken(null);
      setErrorMsg(errData.error || 'Link imezimwa na Msimamizi.');
      throw new Error(errData.error || 'Unauthorized');
    }
    const data = await res.json();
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
    if (!sessionToken) return;
    const res = await fetch('/api/scanner-portal/rsvp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${sessionToken}`,
      },
      body: JSON.stringify({
        guestId,
        rsvpStatus: newStatus,
        rsvpGuestsCount: count,
        rsvpComment: comment,
      }),
    });
    if (res.status === 401 || res.status === 403) {
      const errData = await res.json().catch(() => ({}));
      if (res.status === 401) setSessionToken(null);
      setErrorMsg(errData.error || 'Huna ruhusa ya kubadilisha RSVP.');
      return;
    }
    const data = await res.json();
    if (res.ok && data.guest) {
      setGuests(prev => prev.map(g => (g.id === data.guest.id ? data.guest : g)));
    }
  };

  const handleLockPortal = () => {
    setSessionToken(null);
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

          <p className="text-[10px] text-slate-500 text-center leading-relaxed">
            {isEn
              ? 'Protected access: only event check-in data is visible after PIN verification.'
              : 'Usiri umelindwa: taarifa za mfumo mkuu, fedha, na akaunti ya mmiliki zimefichwa.'}
          </p>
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
        <p className="text-xs text-slate-300 max-w-md leading-relaxed">
          {errorMsg || (isEn ? 'This gate link is invalid, expired, or has been revoked by the organizer.' : 'Link hii si sahihi, muda wake umeisha, au imezimwa na Msimamizi wa sherehe.')}
        </p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#020617] text-white font-sans">
      <header className="px-6 py-4 border-b border-white/5 bg-[#0b1328]/85 backdrop-blur-md sticky top-0 z-50 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-blue-500/15 flex items-center justify-center border border-blue-500/30">
            <QrCode className="w-5 h-5 text-blue-400" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-sm font-black uppercase tracking-wider text-white">
                {isEn ? 'Gate Check-in Terminal' : 'Kituo cha Uhakiki Mlangoni'}
              </h1>
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 text-[9.5px] font-bold">
                <ShieldCheck className="w-3 h-3" />
                <span>{permissions.label}</span>
              </span>
            </div>
            <p className="text-[11px] uppercase font-bold tracking-widest text-slate-400 mt-0.5">
              {portalEvent.name}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <span className="px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-[10px] font-semibold text-slate-300 flex items-center gap-1.5">
            <Lock className="w-3 h-3 text-emerald-400" />
            <span>
              {permissions.allowRsvp
                ? (permissions.allowRsvpEdit
                    ? (isEn ? 'Scanner + RSVP (Full)' : 'Skani + RSVP (Kamili)')
                    : (isEn ? 'Scanner + RSVP (Read-Only)' : 'Skani + RSVP (Soma Tu)'))
                : (isEn ? 'Scanner Only' : 'Skani Pekee')}
            </span>
          </span>

          <button
            type="button"
            onClick={handleLockPortal}
            className="px-3 py-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 text-[10px] font-bold uppercase transition flex items-center gap-1.5 cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>{isEn ? 'Lock / Exit' : 'Funga Kituo'}</span>
          </button>
        </div>
      </header>

      <div className="max-w-7xl mx-auto px-4 py-8">
        <QRScanner
          guests={guests}
          onUpdateGuests={(updated) => setGuests(updated)}
          event={portalEvent}
          isStandaloneOnly={true}
          scannerPermissions={permissions}
          onScannerCheckIn={handleScannerCheckIn}
          onScannerRsvpUpdate={handleScannerRsvpUpdate}
        />
      </div>
    </div>
  );
}
