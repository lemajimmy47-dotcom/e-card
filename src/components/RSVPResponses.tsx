import React, { useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'motion/react';
import { Clipboard, CheckCircle, XCircle, HelpCircle, MessageSquare, AlertCircle, RefreshCw, Send, ArrowRight, Search, ArrowUpDown, ArrowUp, ArrowDown, Bell, CheckCircle2, Phone, Edit2, Check, X, ShieldCheck, Sparkles } from 'lucide-react';
import { EventDetails, Guest } from '../types';
import { useLanguage } from '../context/LanguageContext';
import { normalizeRsvpStatus, calculateRsvpPax } from '../utils/rsvpUtils';

interface RSVPResponsesProps {
  event: EventDetails;
  guests: Guest[];
  onUpdateGuests: (guests: Guest[]) => void;
  onNext: () => void;
  isScannerPortal?: boolean;
  allowRsvpEdit?: boolean;
  onScannerRsvpUpdate?: (
    guestId: string,
    newStatus: 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | 'Bado',
    count: number,
    comment?: string
  ) => Promise<void>;
}

export default function RSVPResponses({
  event,
  guests,
  onUpdateGuests,
  onNext,
  isScannerPortal = false,
  allowRsvpEdit = true,
  onScannerRsvpUpdate,
}: RSVPResponsesProps) {
  const { language } = useLanguage();
  const isEn = language === 'en';
  const [selectedSimGuestId, setSelectedSimGuestId] = useState('');
  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false);
  
  // Simulator form local fields
  const [simStatus, setSimStatus] = useState<'Atahudhuria' | 'Hatahudhuria' | 'Labda'>('Atahudhuria');
  const [simCompanions, setSimCompanions] = useState(1);
  const [simComment, setSimComment] = useState('');

  // Search and Sort states
  const [searchTerm, setSearchTerm] = useState('');
  const [sortBy, setSortBy] = useState<'name' | 'rsvpStatus' | 'none'>('name');
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');

  // WhatsApp Alert Receiver Phone state (Completely separate from RSVP 1-3 contacts)
  const [adminAlertPhone, setAdminAlertPhone] = useState<string>('');
  const [isEditingAlertPhone, setIsEditingAlertPhone] = useState(false);
  const [tempAlertPhone, setTempAlertPhone] = useState<string>('');
  const [isSavingAlertPhone, setIsSavingAlertPhone] = useState(false);
  const [alertPhoneSavedMsg, setAlertPhoneSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (isScannerPortal) return;
    fetch('/api/admin-alert-phone')
      .then(r => r.json())
      .then(d => {
        if (d && d.phone) {
          setAdminAlertPhone(d.phone);
          setTempAlertPhone(d.phone);
        }
      })
      .catch(() => {});
  }, [isScannerPortal]);

  const handleSaveAlertPhone = async () => {
    setIsSavingAlertPhone(true);
    setAlertPhoneSavedMsg(null);
    try {
      const res = await fetch('/api/admin-alert-phone', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: tempAlertPhone, eventId: event?.id })
      });
      const d = await res.json();
      if (d.success) {
        setAdminAlertPhone(d.phone);
        setIsEditingAlertPhone(false);
        setAlertPhoneSavedMsg(isEn ? "Notification phone saved successfully!" : "Namba ya arifa imehifadhiwa vizuri!");
        setTimeout(() => setAlertPhoneSavedMsg(null), 3500);
      }
    } catch (e: any) {
      console.error("Failed to save alert phone:", e);
    } finally {
      setIsSavingAlertPhone(false);
    }
  };

  // WhatsApp Alert Test state
  const [isTestingWhatsApp, setIsTestingWhatsApp] = useState(false);
  const [whatsAppTestFeedback, setWhatsAppTestFeedback] = useState<{ success: boolean; message: string; channel?: string; sentTo?: string } | null>(null);

  const handleTestWhatsAppAlert = async () => {
    setIsTestingWhatsApp(true);
    setWhatsAppTestFeedback(null);
    try {
      const targetPhone = adminAlertPhone || tempAlertPhone || undefined;
      const res = await fetch('/api/whatsapp/test-admin-alert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone: targetPhone })
      });
      const data = await res.json();
      setWhatsAppTestFeedback({
        success: !!data.success,
        message: data.message || (data.success ? 'Arifa ya WhatsApp imetumwa vizuri!' : 'Hitilafu: ' + (data.error || 'Haijatumiwa')),
        channel: data.channel,
        sentTo: data.sentTo
      });
    } catch (e: any) {
      setWhatsAppTestFeedback({
        success: false,
        message: e.message || 'Hitilafu ya muunganisho wa mfumo'
      });
    } finally {
      setIsTestingWhatsApp(false);
    }
  };
  
  // Multi-Filter sidebar states
  const [filterRsvpStatus, setFilterRsvpStatus] = useState<string>('ALL');
  const [filterCardType, setFilterCardType] = useState<string>('ALL');

  // Real-time background sync with server so WhatsApp and Web RSVPs appear live (Admin mode only)
  useEffect(() => {
    if (isScannerPortal) return;
    const syncInterval = setInterval(() => {
      fetch('/api/state')
        .then(r => r.json())
        .then(data => {
          if (data && Array.isArray(data.guests)) {
            const serverGuests: Guest[] = data.guests;
            // Check if any guest RSVP status or timestamps changed
            const hasRsvpDifference = serverGuests.some(sg => {
              const localG = guests.find(g => g.id === sg.id);
              if (!localG) return false;
              return normalizeRsvpStatus(localG.rsvpStatus) !== normalizeRsvpStatus(sg.rsvpStatus) ||
                localG.rsvpGuestsCount !== sg.rsvpGuestsCount ||
                localG.rsvpComment !== sg.rsvpComment;
            });
            if (hasRsvpDifference) {
              onUpdateGuests(serverGuests);
            }
          }
        })
        .catch(() => {});
    }, 4000);

    return () => clearInterval(syncInterval);
  }, [guests, onUpdateGuests, isScannerPortal]);

  // Computations with rock-solid normalization
  const totalGuests = guests.length;
  const attendingGuests = guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Atahudhuria');
  const countAttendingCards = attendingGuests.length;
  const countAttendingPax = attendingGuests.reduce((acc, current) => acc + calculateRsvpPax(current), 0);
  const attendingSingle = attendingGuests.filter(g => !g.cardType || g.cardType === 'SINGLE').length;
  const attendingDouble = attendingGuests.filter(g => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const declinedGuests = guests.filter(g => {
    const norm = normalizeRsvpStatus(g.rsvpStatus);
    const status = (g.rsvpStatus || '').toLowerCase();
    return norm === 'Hatahudhuria' || 
           status.includes('hatahudhuria') || 
           status.includes('declined') || 
           status.includes('sitakuja') || 
           status.includes('hapana') ||
           status === 'no';
  });
  const countDeclined = declinedGuests.length;
  const countDeclinedPax = declinedGuests.reduce((acc, current) => acc + (current.rsvpGuestsCount || ((current.cardType === 'DOUBLE' || current.cardType === 'COUPLE') ? 2 : 1)), 0);
  const declinedSingle = declinedGuests.filter(g => !g.cardType || g.cardType === 'SINGLE').length;
  const declinedDouble = declinedGuests.filter(g => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const maybeGuests = guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Labda');
  const countMaybe = maybeGuests.length;
  const countMaybePax = maybeGuests.reduce((acc, current) => acc + calculateRsvpPax(current), 0);
  const maybeSingle = maybeGuests.filter(g => !g.cardType || g.cardType === 'SINGLE').length;
  const maybeDouble = maybeGuests.filter(g => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const pendingGuests = guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Bado');
  const countNotResponded = pendingGuests.length;
  const countNotRespondedPax = pendingGuests.reduce((acc, current) => acc + (current.cardType === 'DOUBLE' || current.cardType === 'COUPLE' ? 2 : 1), 0);
  const pendingSingle = pendingGuests.filter(g => !g.cardType || g.cardType === 'SINGLE').length;
  const pendingDouble = pendingGuests.filter(g => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const countAttending = countAttendingPax;
  const unseenCount = guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) !== 'Bado' && !g.rsvpSeen).length;

  // Automatically mark all as seen when page opens (Admin mode only)
  React.useEffect(() => {
    if (isScannerPortal) return;
    const hasUnseen = guests.some(g => normalizeRsvpStatus(g.rsvpStatus) !== 'Bado' && !g.rsvpSeen);
    if (hasUnseen) {
      const updated = guests.map(g => 
        (normalizeRsvpStatus(g.rsvpStatus) !== 'Bado' && !g.rsvpSeen) ? { ...g, rsvpSeen: true } : g
      );
      onUpdateGuests(updated);
    }
  }, []);

  const handleMarkAllSeen = () => {
    const updated = guests.map(g => 
      (normalizeRsvpStatus(g.rsvpStatus) !== 'Bado') ? { ...g, rsvpSeen: true } : g
    );
    onUpdateGuests(updated);
  };

  const handleLaunchSimulator = (guestId: string) => {
    setSelectedSimGuestId(guestId);
    const target = guests.find(g => g.id === guestId);
    if (target) {
      const currentNorm = normalizeRsvpStatus(target.rsvpStatus);
      setSimStatus(currentNorm !== 'Bado' ? currentNorm as any : 'Atahudhuria');
      setSimCompanions(target.rsvpGuestsCount || (target.cardType === 'DOUBLE' ? 2 : 1));
      setSimComment(target.rsvpComment || '');
      setIsSimulatorOpen(true);
    }
  };

  const handleSaveSimulation = () => {
    if (!selectedSimGuestId) return;

    const nowIso = new Date().toISOString();
    const guestObj = guests.find(g => g.id === selectedSimGuestId);
    const updated = guests.map(g => {
      if (g.id === selectedSimGuestId) {
        return {
          ...g,
          rsvpStatus: simStatus as any,
          rsvpGuestsCount: simCompanions,
          rsvpComment: simComment ? simComment.trim() : undefined,
          rsvpUpdatedAt: nowIso,
          rsvpSeen: false
        };
      }
      return g;
    });

    onUpdateGuests(updated);
    setIsSimulatorOpen(false);

    // Trigger backend notification flow
    if (guestObj) {
      fetch('/api/rsvp-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId: selectedSimGuestId,
          phone: guestObj.phone,
          rsvpStatus: simStatus,
          rsvpGuestsCount: simCompanions,
          rsvpComment: simComment ? simComment.trim() : "",
          source: 'admin_panel'
        })
      }).catch(err => console.warn("Simulator RSVP update error:", err));
    }
  };

  const handleQuickStatusChange = (guestId: string, newStatus: 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | 'Bado') => {
    const nowIso = new Date().toISOString();
    const targetGuest = guests.find(g => g.id === guestId);
    const defaultCount = targetGuest ? (targetGuest.rsvpGuestsCount || (targetGuest.cardType === 'DOUBLE' || targetGuest.cardType === 'COUPLE' ? 2 : 1)) : 1;

    if (isScannerPortal) {
      if (!allowRsvpEdit || !onScannerRsvpUpdate) return;
      const count = newStatus === 'Atahudhuria' || newStatus === 'Labda' ? Math.max(1, defaultCount) : 0;
      onScannerRsvpUpdate(guestId, newStatus, count, targetGuest?.rsvpComment);
      return;
    }

    const updated = guests.map(g => {
      if (g.id === guestId) {
        const count = g.rsvpGuestsCount || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1);
        return {
          ...g,
          rsvpStatus: newStatus as any,
          rsvpGuestsCount: count,
          rsvpUpdatedAt: nowIso,
          rsvpSeen: false
        };
      }
      return g;
    });

    onUpdateGuests(updated);

    // Trigger backend notification flow
    if (targetGuest) {
      const count = newStatus === 'Atahudhuria' 
        ? (targetGuest.rsvpGuestsCount || (targetGuest.cardType === 'DOUBLE' ? 2 : 1))
        : 0;
      fetch('/api/rsvp-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId: guestId,
          phone: targetGuest.phone,
          rsvpStatus: newStatus,
          rsvpGuestsCount: count,
          rsvpComment: targetGuest.rsvpComment || "",
          source: 'admin_panel'
        })
      }).catch(err => console.warn("Quick status RSVP update error:", err));
    }
  };

  const handlePrepopulateRSVPs = () => {
    const statuses: ('Atahudhuria' | 'Hatahudhuria' | 'Labda')[] = ['Atahudhuria', 'Atahudhuria', 'Hatahudhuria', 'Labda', 'Atahudhuria'];
    const comments = [
      isEn ? 'Thank you so much, I will definitely attend!' : 'Asante sana, nitafika bila kukosa!',
      isEn ? 'Congratulations to our family, wishing you many blessings.' : 'Hongereni sana familia yetu, nawaombea baraka tele.',
      isEn ? 'I will not be able to attend due to a sudden business trip. So sorry.' : 'Sitaweza kuhudhuria kutokana na safari ya kikazi ya ghafla. Poleni sana.',
      isEn ? 'I am not sure, if I get a chance I will come.' : 'Sina uhakika, nikipata wepesi nitakuja.',
      isEn ? 'I will come with my wife as invited!' : 'Nitakuja na mke wangu kama mlivyotualika!'
    ];

    const nowIso = new Date().toISOString();
    const randomized = guests.map((g, idx) => {
      const isDeclined = statuses[idx % statusLength()] === 'Hatahudhuria';
      return {
        ...g,
        rsvpStatus: statuses[idx % statusLength()],
        rsvpGuestsCount: g.rsvpGuestsCount || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1),
        rsvpComment: comments[idx % commentLength()],
        rsvpUpdatedAt: nowIso,
        rsvpSeen: false
      };
    });

    function statusLength() { return statuses.length; }
    function commentLength() { return comments.length; }

    onUpdateGuests(randomized);
  };

  const handleSort = (field: 'name' | 'rsvpStatus') => {
    if (sortBy === field) {
      if (sortOrder === 'asc') {
        setSortOrder('desc');
      } else {
        setSortBy('none');
      }
    } else {
      setSortBy(field);
      setSortOrder('asc');
    }
  };

  const filteredGuests = guests.filter(g => {
    const matchSearch = g.name.toLowerCase().includes(searchTerm.toLowerCase()) || 
                        g.phone.includes(searchTerm) ||
                        (g.code && g.code.toLowerCase().includes(searchTerm.toLowerCase()));
    
    const norm = normalizeRsvpStatus(g.rsvpStatus);
    const matchStatus = filterRsvpStatus === 'ALL' || 
                        (filterRsvpStatus === 'BADO' && norm === 'Bado') ||
                        (filterRsvpStatus === 'Atahudhuria' && norm === 'Atahudhuria') ||
                        (filterRsvpStatus === 'Hatahudhuria' && norm === 'Hatahudhuria') ||
                        (filterRsvpStatus === 'Labda' && norm === 'Labda') ||
                        norm === filterRsvpStatus;

    const guestCardType = (!g.cardType || g.cardType.toUpperCase().trim() === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType;
    const matchCardType = filterCardType === 'ALL' || 
                          guestCardType === filterCardType ||
                          (filterCardType === 'WAKWE' && (g.cardType === 'UNCLASSIFIED' || g.cardType === 'WAKWE'));

    return matchSearch && matchStatus && matchCardType;
  });

  const sortedGuests = [...filteredGuests].sort((a, b) => {
    if (sortBy === 'name') {
      const valA = a.name.toLowerCase();
      const valB = b.name.toLowerCase();
      return sortOrder === 'asc' ? valA.localeCompare(valB, 'sw') : valB.localeCompare(valA, 'sw');
    }
    if (sortBy === 'rsvpStatus') {
      const valA = normalizeRsvpStatus(a.rsvpStatus);
      const valB = normalizeRsvpStatus(b.rsvpStatus);
      return sortOrder === 'asc' ? valA.localeCompare(valB, 'sw') : valB.localeCompare(valA, 'sw');
    }
    return 0;
  });

  return (
    <div className="backdrop-blur-xl bg-white/5 border border-white/10 rounded-[1.75rem] p-6 sm:p-8 space-y-6 font-sans text-xs text-white" id="rsvp-responses-container">
      
      {/* Header and top tools */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <h2 className="text-lg font-bold text-white tracking-tight flex items-center gap-2">
            <Clipboard className="w-5 h-5 text-blue-400" />
            <span>{isEn ? 'RSVP Responses' : 'Mrejesho wa Mwaliko (RSVP Responses)'}</span>
          </h2>
          <p className="text-slate-350 mt-0.5">{isEn ? 'View statistics, number of attending guests, and congratulatory messages.' : 'Angalia takwimu, idadi ya wageni wanaokuja, na ujumbe wa pongezi walioandika wageni.'}</p>
        </div>

        {!isScannerPortal && unseenCount > 0 && (
          <button
            onClick={handleMarkAllSeen}
            className="self-start sm:self-auto px-4 py-2 bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 hover:text-white border border-blue-500/30 rounded-xl font-bold text-[11px] transition-all flex items-center gap-2 shadow-sm cursor-pointer"
          >
            <CheckCircle className="w-4 h-4 text-blue-400" />
            <span>{isEn ? `Mark all as read (${unseenCount})` : `Weka zote zimesomwa (${unseenCount})`}</span>
          </button>
        )}
      </div>

      {/* WHATSAPP AUTOMATED INSTANT ALERTS STATUS BANNER (Admin only — hidden in Scanner Portal for privacy) */}
      {!isScannerPortal && (
      <div className="bg-gradient-to-r from-emerald-950/40 via-blue-950/20 to-slate-900/40 border border-emerald-500/30 rounded-2xl p-4 flex flex-col gap-3 shadow-lg">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 flex items-center justify-center shrink-0 mt-0.5">
              <Bell className="w-5 h-5" />
            </div>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-white flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse"></span>
                  <span>{isEn ? "Automated WhatsApp Alerts Active" : "Arifa za Moja kwa Moja za WhatsApp Ziko Hewani"}</span>
                </span>
                
                {/* Dedicated Alert Receiver Phone Badge */}
                <span className="text-[10px] font-mono px-2.5 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-400/40 flex items-center gap-1">
                  <Phone className="w-2.5 h-2.5 text-emerald-400" />
                  <span>{isEn ? "Alert Receiver Phone: " : "Mpokezi wa Arifa: "}</span>
                  <strong>{adminAlertPhone || (isEn ? "None set" : "Haijawekwa")}</strong>
                </span>

                <button
                  type="button"
                  onClick={() => {
                    setIsEditingAlertPhone(!isEditingAlertPhone);
                    setTempAlertPhone(adminAlertPhone);
                  }}
                  className="text-[10px] text-blue-400 hover:text-blue-300 underline font-semibold flex items-center gap-1 cursor-pointer transition"
                >
                  <Edit2 className="w-2.5 h-2.5" />
                  <span>{isEditingAlertPhone ? (isEn ? "Cancel" : "Funga") : (isEn ? "Change Number" : "Badili Namba")}</span>
                </button>
              </div>

              <p className="text-[11px] text-slate-350 mt-1">
                {isEn 
                  ? "The system automatically notifies your dedicated phone on WhatsApp whenever a guest responds or changes their mind." 
                  : "Mfumo unakutumia ujumbe wa WhatsApp papo hapo kila mgeni anapojibu mwaliko mtandaoni au akibadilisha mawazo yake."}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start md:self-auto shrink-0">
            <button
              type="button"
              onClick={handleTestWhatsAppAlert}
              disabled={isTestingWhatsApp}
              className="px-3.5 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-[11px] font-bold rounded-xl transition flex items-center gap-1.5 border border-emerald-400/30 cursor-pointer shadow-md shadow-emerald-900/20"
            >
              {isTestingWhatsApp ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              <span>{isTestingWhatsApp ? (isEn ? "Sending..." : "Inatuma...") : (isEn ? "Test WhatsApp Alert" : "Jaribu Arifa ya WhatsApp")}</span>
            </button>
          </div>
        </div>

        {/* INLINE EDIT FOR ALERT RECEIVER PHONE */}
        <AnimatePresence>
          {isEditingAlertPhone && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              className="bg-black/40 border border-emerald-500/20 rounded-xl p-3 space-y-2 mt-1"
            >
              <div className="flex items-center justify-between">
                <label className="text-[11px] font-bold text-emerald-300 flex items-center gap-1.5">
                  <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                  <span>{isEn ? "Custom WhatsApp Alert Receiver Phone (Admin Alert Receiver)" : "Namba Maalum ya Kupokea Arifa za WhatsApp (Msimamizi / Wewe Mwenyewe)"}</span>
                </label>
                <span className="text-[10px] text-amber-350 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded-md">
                  {isEn ? "Independent from RSVP 1, 2, 3" : "Haiingiliani na RSVP 1, 2, wala 3"}
                </span>
              </div>

              <div className="flex flex-col sm:flex-row gap-2">
                <input
                  type="text"
                  value={tempAlertPhone}
                  onChange={(e) => setTempAlertPhone(e.target.value)}
                  placeholder={isEn ? "e.g. 07xxxxxxxx or any phone number" : "Mfano: 07xxxxxxxx au namba yako yoyote"}
                  className="flex-1 bg-white/5 border border-white/10 rounded-xl px-3.5 py-2 text-white text-xs font-mono placeholder-slate-500 focus:outline-none focus:ring-1 focus:ring-emerald-500"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={handleSaveAlertPhone}
                    disabled={isSavingAlertPhone}
                    className="px-4 py-2 bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold rounded-xl transition flex items-center gap-1.5 cursor-pointer shadow"
                  >
                    {isSavingAlertPhone ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                    <span>{isSavingAlertPhone ? (isEn ? "Saving..." : "Inahifadhi...") : (isEn ? "Save Number" : "Hifadhi Namba")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setIsEditingAlertPhone(false)}
                    className="px-3 py-2 bg-white/5 hover:bg-white/10 text-slate-300 text-xs font-medium rounded-xl transition flex items-center gap-1 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                    <span>{isEn ? "Cancel" : "Ghairi"}</span>
                  </button>
                </div>
              </div>

              <p className="text-[10.5px] text-slate-400 leading-relaxed">
                {isEn 
                  ? "💡 You can put your own personal phone number here. All instant guest alerts will be sent here, while the 3 RSVP hotline numbers in Event Details remain untouched for guest inquiries."
                  : "💡 Unaweza kuweka namba yako binafsi hapa. Arifa zote za papo hapo za wageni zitatumwa kwenye namba hii pekee, huku zile namba 3 za RSVP za kwenye kadi zikibaki kama zilivyo kwa ajili ya wageni."}
              </p>
            </motion.div>
          )}
        </AnimatePresence>

        {alertPhoneSavedMsg && (
          <motion.div initial={{ opacity: 0, y: -5 }} animate={{ opacity: 1, y: 0 }} className="text-xs text-emerald-400 bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-lg flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            <span>{alertPhoneSavedMsg}</span>
          </motion.div>
        )}
      </div>
      )}

      {!isScannerPortal && whatsAppTestFeedback && (
        <div className={`p-3.5 rounded-xl border text-xs flex items-center justify-between gap-2.5 ${
          whatsAppTestFeedback.success 
            ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300' 
            : 'bg-rose-500/10 border-rose-500/30 text-rose-300'
        }`}>
          <div className="flex items-center gap-2">
            {whatsAppTestFeedback.success ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" /> : <AlertCircle className="w-4 h-4 text-rose-400 shrink-0" />}
            <div>
              <p className="font-semibold">{whatsAppTestFeedback.message}</p>
              {whatsAppTestFeedback.channel && (
                <p className="text-[10px] text-slate-400 font-mono mt-0.5">
                  Njia: {whatsAppTestFeedback.channel} | Ilipotumwa: {whatsAppTestFeedback.sentTo}
                </p>
              )}
            </div>
          </div>
          <button 
            onClick={() => setWhatsAppTestFeedback(null)}
            className="text-[10px] opacity-70 hover:opacity-100 font-bold px-2 py-1 rounded hover:bg-white/10"
          >
            ✕
          </button>
        </div>
      )}

      {/* Numerical Metrics Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        
        {/* Attending card */}
        <div className="backdrop-blur-md bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 flex flex-col justify-between text-white space-y-2">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 flex items-center justify-center shrink-0 border border-emerald-500/20">
              <CheckCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[9px] text-slate-400 font-mono tracking-wider font-semibold uppercase">{isEn ? 'Attending' : 'Wanakuja (Attending)'}</p>
              <p className="text-lg font-extrabold text-emerald-400 mt-0.5">{countAttendingCards} {isEn ? 'Cards' : 'Kadi'} <span className="text-xs font-normal text-slate-400">({countAttendingPax} pax)</span></p>
            </div>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono pt-2 border-t border-emerald-500/20 text-slate-300">
            <span>Single: <strong className="text-emerald-400 font-bold">{attendingSingle}</strong></span>
            <span>Double: <strong className="text-purple-300 font-bold">{attendingDouble}</strong></span>
          </div>
        </div>

        {/* Declined card */}
        <div className="backdrop-blur-md bg-red-500/10 border border-red-500/20 rounded-2xl p-4 flex flex-col justify-between text-white space-y-2">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-red-500/15 text-rose-400 flex items-center justify-center shrink-0 border border-red-500/20">
              <XCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[9px] text-slate-400 font-mono tracking-wider font-semibold uppercase">{isEn ? 'Declined' : 'Hawaji (Declined)'}</p>
              <p className="text-lg font-extrabold text-rose-400 mt-0.5">{countDeclined} {isEn ? 'Cards' : 'Kadi'} <span className="text-xs font-normal text-slate-400">({countDeclinedPax} pax)</span></p>
            </div>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono pt-2 border-t border-rose-500/20 text-slate-300">
            <span>Single: <strong className="text-rose-400 font-bold">{declinedSingle}</strong></span>
            <span>Double: <strong className="text-purple-300 font-bold">{declinedDouble}</strong></span>
          </div>
        </div>

        {/* Maybe Card */}
        <div className="backdrop-blur-md bg-amber-500/10 border border-amber-500/20 rounded-2xl p-4 flex flex-col justify-between text-white space-y-2">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-amber-500/15 text-amber-400 flex items-center justify-center shrink-0 border border-amber-500/20">
              <HelpCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[9px] text-slate-400 font-mono tracking-wider font-semibold uppercase">{isEn ? 'Maybe' : 'Hawana Uhakika'}</p>
              <p className="text-lg font-extrabold text-amber-400 mt-0.5">{countMaybe} {isEn ? 'Cards' : 'Kadi'} <span className="text-xs font-normal text-slate-400">({countMaybePax} pax)</span></p>
            </div>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono pt-2 border-t border-amber-500/20 text-slate-300">
            <span>Single: <strong className="text-amber-400 font-bold">{maybeSingle}</strong></span>
            <span>Double: <strong className="text-purple-300 font-bold">{maybeDouble}</strong></span>
          </div>
        </div>

        {/* Pending Card */}
        <div className="backdrop-blur-md bg-white/5 border border-white/10 rounded-2xl p-4 flex flex-col justify-between text-white space-y-2">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-white/10 text-slate-300 flex items-center justify-center shrink-0 border border-white/10">
              <MessageSquare className="w-5 h-5" />
            </div>
            <div>
              <p className="text-[9px] text-slate-400 font-mono tracking-wider font-semibold uppercase">{isEn ? 'Pending' : 'Bado Kujibu'}</p>
              <p className="text-lg font-extrabold text-white mt-0.5">{countNotResponded} {isEn ? 'Cards' : 'Kadi'} <span className="text-xs font-normal text-slate-400">({countNotRespondedPax} pax)</span></p>
            </div>
          </div>
          <div className="flex items-center justify-between text-[11px] font-mono pt-2 border-t border-white/10 text-slate-300">
            <span>Single: <strong className="text-slate-200 font-bold">{pendingSingle}</strong></span>
            <span>Double: <strong className="text-purple-300 font-bold">{pendingDouble}</strong></span>
          </div>
        </div>

      </div>

      {/* SVG-based bar graph design */}
      {guests.length > 0 && (
        <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-4 text-xs font-sans">
          <h3 className="font-bold text-white text-xs">{isEn ? 'RSVP Attendance Analytics' : 'Chati ya Mrejesho (RSVP Attendance Analytics)'}</h3>
          
          <div className="space-y-4">
            {/* Attending bar */}
            <div>
              <div className="flex justify-between font-semibold text-slate-300 font-mono text-[9px] mb-1">
                <span>{isEn ? `ATTENDING (${countAttending})` : `WATAKAO HUDHURIA (${countAttending})`}</span>
                <span>{totalGuests > 0 ? Math.round((guests.filter(g => g.rsvpStatus === 'Atahudhuria').length / totalGuests) * 100) : 0}%</span>
              </div>
              <div className="w-full bg-white/10 h-5 rounded-lg overflow-hidden flex border border-white/5">
                <motion.div 
                  initial={{ width: 0 }}
                  animate={{ width: `${totalGuests > 0 ? (guests.filter(g => g.rsvpStatus === 'Atahudhuria').length / totalGuests) * 100 : 0}%` }}
                  transition={{ duration: 0.8, ease: 'easeOut' }}
                  className="bg-gradient-to-r from-emerald-500 to-teal-400 h-full"
                />
              </div>
            </div>

            {/* Declined bar */}
            <div>
              <div className="flex justify-between font-semibold text-slate-300 font-mono text-[9px] mb-1">
                <span>{isEn ? `DECLINED (${countDeclined})` : `HAWATAWEZA KUJA (${countDeclined})`}</span>
                <span>{totalGuests > 0 ? Math.round((countDeclined / totalGuests) * 100) : 0}%</span>
              </div>
              <div className="w-full bg-white/10 h-5 rounded-lg overflow-hidden flex border border-white/5">
                <motion.div 
                  initial={{ width: 0 }}
                  animate={{ width: `${totalGuests > 0 ? (countDeclined / totalGuests) * 100 : 0}%` }}
                  transition={{ duration: 0.8, ease: 'easeOut' }}
                  className="bg-gradient-to-r from-red-500 to-rose-455 h-full"
                />
              </div>
            </div>

            {/* Not Responded bar */}
            <div>
              <div className="flex justify-between font-semibold text-slate-300 font-mono text-[9px] mb-1">
                <span>{isEn ? `PENDING (${countNotResponded})` : `BADO KUJIBU MREJESHO (${countNotResponded})`}</span>
                <span>{totalGuests > 0 ? Math.round((countNotResponded / totalGuests) * 100) : 0}%</span>
              </div>
              <div className="w-full bg-white/10 h-5 rounded-lg overflow-hidden flex border border-white/5">
                <motion.div 
                  initial={{ width: 0 }}
                  animate={{ width: `${totalGuests > 0 ? (countNotResponded / totalGuests) * 100 : 0}%` }}
                  transition={{ duration: 0.8, ease: 'easeOut' }}
                  className="bg-gradient-to-r from-slate-600 to-slate-400 h-full"
                />
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Multi-Filter and Directory Layout */}
      <div className="flex flex-col md:flex-row gap-6">
        
        {/* Dedicated Search and Filter Sidebar (Hidden on mobile in Scanner Portal to avoid duplicate search boxes) */}
        <div className={`${isScannerPortal ? 'hidden md:block' : 'block'} w-full md:w-64 bg-white/5 border border-white/10 rounded-2xl p-5 space-y-5 shrink-0 h-fit`} id="rsvp-filter-sidebar">
          <div>
            <h3 className="font-bold text-white text-xs tracking-tight flex items-center gap-1.5 uppercase font-sans">
              <svg className="w-4 h-4 text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" />
              </svg>
              <span>{isEn ? 'Filters' : 'Vichujio (Filters)'}</span>
            </h3>
            <p className="text-[10px] text-slate-400 mt-0.5">{isEn ? 'Search and filter guests by RSVP status or category.' : 'Tafuta mgeni na uchuje kwa hali ya rsvp au kundi la kadi.'}</p>
          </div>

          {/* Search Input */}
          <div className="space-y-1">
            <label className="font-bold text-slate-300 block text-[9px] uppercase font-mono tracking-wider">{isEn ? 'Search Name / Phone / Code' : 'Tafuta Jina / Simu / Code'}</label>
            <div className="relative">
              <span className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-slate-500">
                <Search className="w-3.5 h-3.5" />
              </span>
              <input 
                id="search-sidebar-input"
                type="text"
                placeholder={isEn ? "Search guest..." : "Tafuta mgeni..."}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-white/10 bg-[#050b18]/50 text-white focus:outline-none focus:ring-1 focus:ring-blue-550 text-xs font-sans placeholder-slate-500"
              />
            </div>
          </div>

          {/* RSVP Status Selection */}
          <div className="space-y-1">
            <label className="font-bold text-slate-300 block text-[9px] uppercase font-mono tracking-wider">{isEn ? 'RSVP Status' : 'Hali ya RSVP (Response)'}</label>
            <select
              id="sidebar-rsvp-filter"
              value={filterRsvpStatus}
              onChange={(e) => setFilterRsvpStatus(e.target.value)}
              className="w-full border border-white/10 bg-[#050b18] px-3.5 py-2.5 rounded-xl text-white focus:outline-none font-bold text-xs cursor-pointer"
            >
              <option value="ALL">{isEn ? 'All Responses' : 'Zote (All Responses)'}</option>
              <option value="Atahudhuria">{isEn ? 'Attending' : 'Atahudhuria (Attending)'}</option>
              <option value="Hatahudhuria">{isEn ? 'Declined' : 'Hatahudhuria (Declined)'}</option>
              <option value="Labda">{isEn ? 'Maybe' : 'Labda (Maybe)'}</option>
              <option value="BADO">{isEn ? 'Pending' : 'Bado Kujibu (Pending)'}</option>
            </select>
          </div>

          {/* Card Type Selection */}
          <div className="space-y-1">
            <label className="font-bold text-slate-300 block text-[9px] uppercase font-mono tracking-wider">{isEn ? 'Card Category' : 'Kundi / Aina ya Kadi (Category)'}</label>
            <select
              id="sidebar-cardtype-filter"
              value={filterCardType}
              onChange={(e) => setFilterCardType(e.target.value)}
              className="w-full border border-white/10 bg-[#050b18] px-3.5 py-2.5 rounded-xl text-white focus:outline-none font-bold text-xs cursor-pointer"
            >
              <option value="ALL">{isEn ? 'All Categories' : 'Kundi Lote (All Categories)'}</option>
              {Array.from(new Set(guests.map(g => (!g.cardType || g.cardType.toUpperCase().trim() === 'UNCLASSIFIED' ? 'WAKWE' : g.cardType)).filter(Boolean))).map(type => (
                <option key={type} value={type}>{type}</option>
              ))}
            </select>
          </div>

          {/* Reset Filters button */}
          {(searchTerm || filterRsvpStatus !== 'ALL' || filterCardType !== 'ALL') && (
            <button
              onClick={() => {
                setSearchTerm('');
                setFilterRsvpStatus('ALL');
                setFilterCardType('ALL');
              }}
              className="w-full py-2.5 bg-white/15 hover:bg-white/20 border border-white/10 text-white font-bold rounded-xl transition text-[10px] flex items-center justify-center space-x-1 cursor-pointer"
            >
              <RefreshCw className="w-3 h-3 text-blue-400" />
              <span>{isEn ? 'Reset Filters' : 'Safi Vichujio (Reset)'}</span>
            </button>
          )}

          {/* Directory Stats block */}
          <div className="bg-[#050b18]/30 p-3.5 rounded-xl border border-white/5 space-y-1.5 font-mono text-[9px] text-slate-400">
            <p className="font-bold text-white text-[9.5px] uppercase">{isEn ? 'Filter Stats:' : 'Takwimu za Chujio:'}</p>
            <div className="flex justify-between">
              <span>{isEn ? 'Found:' : 'Waliopatikana:'}</span>
              <span className="font-bold text-white">{filteredGuests.length} {isEn ? 'cards' : 'kadi'}</span>
            </div>
            <div className="flex justify-between">
              <span>{isEn ? 'Total:' : 'Kadi Zote:'}</span>
              <span className="font-bold text-white">{totalGuests} {isEn ? 'cards' : 'kadi'}</span>
            </div>
          </div>
        </div>

        {/* Column 2: Main RSVP Records Table & Search Toolbar */}
        <div className="flex-1 min-w-0 w-full space-y-3 h-fit self-start">
          {/* Quick Search Toolbar above Table */}
          <div className="bg-white/5 border border-white/10 rounded-2xl p-3.5 flex flex-col sm:flex-row items-center justify-between gap-3">
            <div className="relative w-full sm:w-80">
              <span className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none text-slate-400">
                <Search className="w-4 h-4" />
              </span>
              <input
                id="search-rsvp-guest-input"
                type="text"
                placeholder={isEn ? "Search guest name, phone or code..." : "Tafuta jina la mgeni, simu au kadi..."}
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full pl-9 pr-8 py-2 rounded-xl border border-white/10 bg-[#050b18]/70 text-white placeholder-slate-400 focus:outline-none focus:border-blue-500 text-xs transition"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute inset-y-0 right-0 pr-2.5 flex items-center text-slate-400 hover:text-white text-xs font-bold"
                  title="Futa utafutaji"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5 overflow-x-auto w-full sm:w-auto pb-1 sm:pb-0 custom-scrollbar">
              {[
                { id: 'ALL', label: isEn ? 'All' : 'Wote', count: guests.length },
                { id: 'Atahudhuria', label: isEn ? 'Attending' : 'Wanakuja', count: guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Atahudhuria').length, color: 'text-emerald-400 bg-emerald-500/10' },
                { id: 'Hatahudhuria', label: isEn ? 'Declined' : 'Hawaji', count: guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Hatahudhuria').length, color: 'text-rose-400 bg-rose-500/10' },
                { id: 'Labda', label: isEn ? 'Maybe' : 'Labda', count: guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Labda').length, color: 'text-amber-400 bg-amber-500/10' },
                { id: 'BADO', label: isEn ? 'Pending' : 'Bado', count: guests.filter(g => normalizeRsvpStatus(g.rsvpStatus) === 'Bado').length, color: 'text-slate-300 bg-white/10' },
              ].map(tab => (
                <button
                  key={tab.id}
                  onClick={() => setFilterRsvpStatus(tab.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[10.5px] font-bold whitespace-nowrap transition cursor-pointer flex items-center gap-1 border ${
                    filterRsvpStatus === tab.id
                      ? 'bg-blue-600 border-blue-500 text-white shadow-sm'
                      : 'bg-white/5 border-white/5 text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className={`px-1.5 py-0.2 rounded-full text-[9px] font-mono ${filterRsvpStatus === tab.id ? 'bg-black/30 text-white' : (tab.color || 'bg-white/10 text-slate-300')}`}>
                    {tab.count}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Main RSVP Records Table & Mobile Card List */}
          <div className="border border-white/10 rounded-2xl overflow-hidden bg-white/5 text-xs">
          {/* Mobile RSVP Card View (Zero Horizontal Scroll) */}
          <div className="md:hidden divide-y divide-white/10">
            {sortedGuests.length === 0 ? (
              <div className="text-center py-10 px-4 text-slate-400 font-sans">
                {isEn ? 'No guests found for RSVP tracking.' : 'Hakuna wageni waliopatikana kwa ajili ya kufuatilia RSVP.'}
              </div>
            ) : (
              sortedGuests.map((g) => (
                <div key={g.id} className="p-4 space-y-2.5 hover:bg-white/5 transition">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-bold text-white text-xs truncate">{g.name}</p>
                      <p className="text-[10.5px] font-mono text-slate-400 mt-0.5">{g.phone}</p>
                    </div>
                    <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border shrink-0 ${
                      g.cardType === 'DOUBLE' ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' :
                      g.cardType === 'SINGLE' ? 'bg-purple-500/10 text-purple-400 border-purple-500/20' :
                      (g.cardType === 'WAKWE' || g.cardType === 'UNCLASSIFIED') ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' :
                      'bg-slate-500/10 text-slate-400 border-slate-500/20'
                    }`}>
                      {g.cardType === 'UNCLASSIFIED' ? 'WAKWE' : (g.cardType || 'WAKWE')}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-1">
                    {isScannerPortal && !allowRsvpEdit ? (
                      <span className={`inline-block px-2.5 py-1 rounded-full text-[10px] font-bold border ${
                        g.rsvpStatus === 'Atahudhuria' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' :
                        g.rsvpStatus === 'Hatahudhuria' ? 'bg-red-500/10 text-rose-350 border-red-500/30' :
                        g.rsvpStatus === 'Labda' ? 'bg-amber-500/10 text-amber-400 border-amber-500/30' :
                        'bg-white/5 text-slate-400 border-white/10'
                      }`}>
                        {g.rsvpStatus === 'Atahudhuria' ? '🟢 Atahudhuria' :
                         g.rsvpStatus === 'Hatahudhuria' ? '🔴 Hatahudhuria' :
                         g.rsvpStatus === 'Labda' ? '🟡 Labda' : '⚪ Bado Jibu'}
                      </span>
                    ) : (
                      <select
                        value={g.rsvpStatus || 'Bado'}
                        onChange={(e) => handleQuickStatusChange(g.id, e.target.value as any)}
                        className={`px-2.5 py-1.5 rounded-xl text-[10px] font-bold border cursor-pointer focus:outline-none focus:ring-1 focus:ring-blue-400 ${
                          g.rsvpStatus === 'Atahudhuria' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' :
                          g.rsvpStatus === 'Hatahudhuria' ? 'bg-red-500/10 text-rose-350 border-red-500/30' :
                          g.rsvpStatus === 'Labda' ? 'bg-amber-500/10 text-amber-400 border-amber-500/30' :
                          'bg-white/5 text-slate-400 border-white/10'
                        }`}
                      >
                        <option value="Atahudhuria" className="bg-[#0c1427] text-emerald-400 font-bold">🟢 Atahudhuria</option>
                        <option value="Hatahudhuria" className="bg-[#0c1427] text-rose-400 font-bold">🔴 Hatahudhuria</option>
                        <option value="Labda" className="bg-[#0c1427] text-amber-400 font-bold">🟡 Labda</option>
                        <option value="Bado" className="bg-[#0c1427] text-slate-400 font-bold">⚪ Bado Jibu</option>
                      </select>
                    )}

                    <div className="flex items-center gap-2 text-[10px] font-mono text-slate-300">
                      <span className="bg-white/5 border border-white/10 px-2 py-0.5 rounded-lg">
                        {isEn ? 'Pax:' : 'Watu:'} <strong>{g.rsvpGuestsCount || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1)}</strong> / {g.maxGuests || (g.cardType === 'DOUBLE' ? 2 : (g.cardType === 'WAKWE' ? 2 : 1))}
                      </span>
                    </div>
                  </div>

                  {g.rsvpComment && (
                    <p className="text-[10.5px] italic text-slate-300 bg-[#050b18]/50 border border-white/5 rounded-xl px-3 py-2">
                      "{g.rsvpComment}"
                    </p>
                  )}
                </div>
              ))
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-white/5 border-b border-white/10 text-slate-400 font-mono font-bold uppercase text-[9px] tracking-wider">
                <th 
                  className="px-5 py-3 cursor-pointer select-none hover:text-white transition-colors"
                  onClick={() => handleSort('name')}
                >
                  <div className="flex items-center space-x-1">
                    <span>{isEn ? 'Guest Name' : 'Mwalikwa (Guest Name)'}</span>
                    {sortBy === 'name' ? (
                      sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-blue-400" /> : <ArrowDown className="w-3 h-3 text-blue-400" />
                    ) : (
                      <ArrowUpDown className="w-2.5 h-2.5 opacity-40" />
                    )}
                  </div>
                </th>
                <th className="px-5 py-3 whitespace-nowrap">{isEn ? 'Phone' : 'Mawasiliano (Phone)'}</th>
                <th className="px-5 py-3 text-center whitespace-nowrap">{isEn ? 'Card Type' : 'Aina ya Kadi'}</th>
                <th className="px-5 py-3 text-center whitespace-nowrap text-amber-300">{isEn ? 'Max Guests' : 'Upeo (Max)'}</th>
                <th 
                  className="px-5 py-3 text-center cursor-pointer select-none hover:text-white transition-colors whitespace-nowrap"
                  onClick={() => handleSort('rsvpStatus')}
                >
                  <div className="flex items-center justify-center space-x-1">
                    <span>RSVP Status</span>
                    {sortBy === 'rsvpStatus' ? (
                      sortOrder === 'asc' ? <ArrowUp className="w-3 h-3 text-blue-400" /> : <ArrowDown className="w-3 h-3 text-blue-400" />
                    ) : (
                      <ArrowUpDown className="w-2.5 h-2.5 opacity-40" />
                    )}
                  </div>
                </th>
                <th className="px-5 py-3 text-center whitespace-nowrap">{isEn ? 'Attending Count' : 'Wageni wanaokuja'}</th>
                <th className="px-5 py-3">{isEn ? 'Comments' : 'Kumbukumbu / Maoni ya pongezi'}</th>
                {!isScannerPortal && <th className="px-5 py-3 text-right">{isEn ? 'Tools' : 'Zana / Hali'}</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-white/5 text-white">
              {sortedGuests.length === 0 ? (
                <tr>
                  <td colSpan={8} className="text-center py-10 text-slate-400 font-sans">
                    {isEn ? 'No guests found for RSVP tracking.' : 'Hakuna wageni waliopatikana kwa ajili ya kufuatilia RSVP.'}
                  </td>
                </tr>
              ) : (
                sortedGuests.map((g) => (
                  <tr key={g.id} className="hover:bg-white/5 transition border-b border-white/5">
                    <td className="px-5 py-3 font-bold text-white">
                      <div>{g.name}</div>
                      {g.rsvpUpdatedAt && (
                        <div className="text-[9.5px] text-blue-300/80 font-normal font-mono flex items-center gap-1 mt-0.5">
                          <span>🕒 {isEn ? 'Updated:' : 'Ilibadilishwa:'}</span>
                          <span>{new Date(g.rsvpUpdatedAt).toLocaleDateString()} {new Date(g.rsvpUpdatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                        </div>
                      )}
                    </td>
                    <td className="px-5 py-3 font-mono text-slate-300">{g.phone}</td>
                    
                    {/* Card Type Badge */}
                    <td className="px-5 py-3 text-center">
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${
                        g.cardType === 'DOUBLE' ? 'bg-blue-500/10 text-blue-400 border-blue-500/20' :
                        g.cardType === 'SINGLE' ? 'bg-purple-500/10 text-purple-400 border-purple-500/20' :
                        (g.cardType === 'WAKWE' || g.cardType === 'UNCLASSIFIED') ? 'bg-amber-500/15 text-amber-300 border-amber-500/30' :
                        'bg-slate-500/10 text-slate-400 border-slate-500/20'
                      }`}>
                        {g.cardType === 'UNCLASSIFIED' ? 'WAKWE' : (g.cardType || 'WAKWE')}
                      </span>
                    </td>

                    {/* Upeo wa Wageni (Max) */}
                    <td className="px-5 py-3 text-center font-bold font-mono text-amber-300">
                      <span className="bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded text-[10px]">
                        {g.maxGuests || (g.cardType === 'DOUBLE' ? 2 : (g.cardType === 'WAKWE' ? 2 : 1))} watu
                      </span>
                    </td>

                    {/* Status Badge & Quick Change */}
                    <td className="px-5 py-3 text-center">
                      {isScannerPortal && !allowRsvpEdit ? (
                        <span className={`inline-block px-2.5 py-1 rounded-full text-[9.5px] font-bold border ${
                          g.rsvpStatus === 'Atahudhuria' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' :
                          g.rsvpStatus === 'Hatahudhuria' ? 'bg-red-500/10 text-rose-350 border-red-500/30' :
                          g.rsvpStatus === 'Labda' ? 'bg-amber-500/10 text-amber-400 border-amber-500/30' :
                          'bg-white/5 text-slate-400 border-white/10'
                        }`}>
                          {g.rsvpStatus === 'Atahudhuria' ? '🟢 Atahudhuria' :
                           g.rsvpStatus === 'Hatahudhuria' ? '🔴 Hatahudhuria' :
                           g.rsvpStatus === 'Labda' ? '🟡 Labda' : '⚪ Bado Jibu'}
                        </span>
                      ) : (
                        <select
                          value={g.rsvpStatus || 'Bado'}
                          onChange={(e) => handleQuickStatusChange(g.id, e.target.value as any)}
                          className={`px-2.5 py-1 rounded-full text-[9.5px] font-bold border cursor-pointer focus:outline-none focus:ring-1 focus:ring-blue-400 ${
                            g.rsvpStatus === 'Atahudhuria' ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/30' :
                            g.rsvpStatus === 'Hatahudhuria' ? 'bg-red-500/10 text-rose-350 border-red-500/30' :
                            g.rsvpStatus === 'Labda' ? 'bg-amber-500/10 text-amber-400 border-amber-500/30' :
                            'bg-white/5 text-slate-400 border-white/10'
                          }`}
                        >
                          <option value="Atahudhuria" className="bg-[#0c1427] text-emerald-400 font-bold">🟢 Atahudhuria</option>
                          <option value="Hatahudhuria" className="bg-[#0c1427] text-rose-400 font-bold">🔴 Hatahudhuria</option>
                          <option value="Labda" className="bg-[#0c1427] text-amber-400 font-bold">🟡 Labda</option>
                          <option value="Bado" className="bg-[#0c1427] text-slate-400 font-bold">⚪ Bado Jibu</option>
                        </select>
                      )}
                    </td>

                    <td className="px-5 py-3 text-center font-bold font-mono text-slate-200">
                      {g.rsvpGuestsCount || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1)}
                    </td>

                    <td className="px-5 py-3 italic text-slate-300 font-sans max-w-[200px] truncate" title={g.rsvpComment}>
                      {g.rsvpComment || '-'}
                    </td>

                    {/* Test IFrame / Simulator launch (Admin only) */}
                    {!isScannerPortal && (
                      <td className="px-5 py-3 text-right font-bold">
                        <button
                          onClick={() => handleLaunchSimulator(g.id)}
                          className="px-3 py-1.5 bg-white/10 hover:bg-white/15 border border-white/10 text-white text-[10px] font-bold rounded-lg transition shrink-0 cursor-pointer"
                        >
                          {isEn ? 'Simulate RSVP' : 'Jaribu RSVP (Simulate)'}
                        </button>
                      </td>
                    )}

                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
        </div>
        </div>
      </div> {/* End of main multi-filter layout container */}

      {/* Navigation section (Admin only) */}
      {!isScannerPortal && (
        <div className="flex justify-end pt-4 border-t border-white/10">
          <button
            onClick={onNext}
            className="px-6 py-3.5 bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.30)] text-white font-bold rounded-xl transition shadow flex items-center space-x-2 text-xs"
          >
            <span>{isEn ? 'Gate Check-in (QR Scanner)' : 'Uhakiki wa Mlangoni (QR Scanner)'}</span>
            <ArrowRight className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* GUEST RSVP SIMULATOR DIALOG */}
      <AnimatePresence>
        {isSimulatorOpen && selectedSimGuestId && (
          <div className="fixed inset-0 bg-black/80 backdrop-blur-xs flex items-center justify-center p-4 z-50">
            <motion.div 
              initial={{ opacity: 0, y: 25 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95 }}
              className="backdrop-blur-xl bg-[#090f1d] border border-white/15 p-6 sm:p-8 max-w-md w-full shadow-2xl space-y-6 text-xs text-white font-sans relative rounded-3xl"
            >
              
              <button 
                onClick={() => setIsSimulatorOpen(false)}
                className="absolute top-4 right-4 text-slate-400 hover:text-white bg-white/10 p-1.5 rounded-full"
              >
                ✕
              </button>

              {/* Simulation Header Badge */}
              <div className="bg-gradient-to-r from-blue-600 to-purple-600 text-white p-3.5 rounded-2xl text-center space-y-1">
                <p className="text-[9px] uppercase tracking-widest font-mono font-bold">{isEn ? 'Simulator: Mobile View for Guest' : 'Simulator: Muonekano upande wa Simu ya Mgeni'}</p>
                <h4 className="text-[10px] font-bold">{isEn ? 'PERSONAL INVITATION PORTAL (RSVP LINK)' : 'TOVUTI BINAFSI YA MWALIKO (RSVP LINK)'}</h4>
              </div>

              {/* Guest Card Mockup details */}
              <div className="border border-white/10 bg-[#050b18]/50 p-4 rounded-2xl flex flex-col items-center text-center space-y-1">
                <p className="text-[10px] text-blue-400 font-mono uppercase tracking-wider font-bold">{event.senderId || 'SEND OFF'}</p>
                <h3 className="font-bold text-white font-sans">
                  {guests.find(g => g.id === selectedSimGuestId)?.name.toUpperCase()}
                </h3>
                <p className="text-[10px] text-slate-350 italic mt-0.5">{isEn ? 'You are welcome to respond to your invitation now.' : 'Karibu sana kujibu mwaliko wa sherehe sasa.'}</p>
              </div>

              {/* Form elements mimicking what guests will click in real life */}
              <div className="space-y-4">
                
                {/* RSVP Choice Buttons */}
                <div className="space-y-1.5">
                  <label className="font-semibold text-slate-300 block">{isEn ? 'Will you be attending?' : 'Je, utahudhuria sherehe hii ya mwaliko?'}</label>
                  <div className="grid grid-cols-3 gap-2">
                    
                    <button
                      type="button"
                      onClick={() => setSimStatus('Atahudhuria')}
                      className={`py-2 rounded-xl border text-center font-bold tracking-tight transition text-[11px] cursor-pointer ${
                        simStatus === 'Atahudhuria' 
                          ? 'bg-emerald-500/10 border-emerald-500 text-emerald-300' 
                          : 'bg-[#050b18] border-white/10 text-slate-300'
                      }`}
                    >
                      {isEn ? '✓ Attending' : '✓ Nitafika'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSimStatus('Hatahudhuria')}
                      className={`py-2 rounded-xl border text-center font-bold tracking-tight transition text-[11px] cursor-pointer ${
                        simStatus === 'Hatahudhuria' 
                          ? 'bg-red-500/10 border-red-500 text-rose-300' 
                          : 'bg-[#050b18] border-white/10 text-slate-300'
                      }`}
                    >
                      {isEn ? '✕ Cannot Attend' : '✕ Sitaweza'}
                    </button>

                    <button
                      type="button"
                      onClick={() => setSimStatus('Labda')}
                      className={`py-2 rounded-xl border text-center font-bold tracking-tight transition text-[11px] cursor-pointer ${
                        simStatus === 'Labda' 
                          ? 'bg-amber-500/10 border-amber-500 text-amber-300' 
                          : 'bg-[#050b18] border-white/10 text-slate-300'
                      }`}
                    >
                      {isEn ? '? Maybe' : '? Labda'}
                    </button>

                  </div>
                </div>

                {/* Companions Counter for Attending */}
                {simStatus !== 'Hatahudhuria' && (
                  <div className="space-y-1.5 animate-fade-in">
                    <label className="font-semibold text-slate-300 block" htmlFor="companions-select">{isEn ? 'How many seats should we reserve?' : 'Umekuja na wenza wangapi kuhifadhi siti?'}</label>
                    <select
                      id="companions-select"
                      value={simCompanions}
                      onChange={(e) => setSimCompanions(parseInt(e.target.value))}
                      className="w-full border border-white/10 bg-[#050b18] rounded-xl px-3 py-2 text-white focus:outline-none"
                    >
                      <option value={1} className="bg-[#050b18] text-white">{isEn ? 'Just me (1 Seat)' : 'Mimi peke yangu (Siti 1)'}</option>
                      <option value={2} className="bg-[#050b18] text-white">{isEn ? 'With my partner (2 Seats)' : 'Nitafika na Mwenza wangu (Siti 2)'}</option>
                      <option value={3} className="bg-[#050b18] text-white">{isEn ? 'Three people (3 Seats)' : 'Watatu (Siti 3)'}</option>
                    </select>
                  </div>
                )}

                {/* Message Box */}
                <div className="space-y-1">
                  <label className="font-semibold text-slate-300 block" htmlFor="companions-comment">{isEn ? 'Message / Wishes for the hosts' : 'Ujumbe maalum wa Pongezi kwa Waandaji (Pongezi/Ombi)'}</label>
                  <textarea
                    id="companions-comment"
                    rows={3}
                    placeholder={isEn ? "e.g. Congratulations! We will be there to celebrate!" : "e.g. Hongereni sana, nitakuja kufanikisha sherehe hii!"}
                    value={simComment}
                    onChange={(e) => setSimComment(e.target.value)}
                    className="w-full border border-white/10 bg-[#050b18] rounded-xl p-3 text-white focus:outline-none focus:ring-1 focus:ring-blue-500/40"
                  />
                </div>

                {/* Submit simulation */}
                <button
                  type="button"
                  onClick={handleSaveSimulation}
                  className="w-full py-3 bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.30)] text-white font-bold rounded-xl transition shadow-md flex items-center justify-center space-x-1 cursor-pointer"
                >
                  <span>{isEn ? 'Submit RSVP ✓' : 'Wasilisha Mrejesho RSVP ✓'}</span>
                </button>

              </div>

            </motion.div>
          </div>
        )}
      </AnimatePresence>

    </div>
  );
}
