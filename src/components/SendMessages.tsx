import React, { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'motion/react';
import { Send, RefreshCw, CheckCircle, MessageCircle, AlertCircle, PlayCircle, ArrowRight, X, Clipboard, Check, ExternalLink, Smartphone, MessageSquare, Search, User, Filter, Zap, Clock, Eye, ChevronLeft, ChevronRight, Copy } from 'lucide-react';
import { EventDetails, Guest, TemplateSettings } from '../types';
import { drawCardToCanvas, generateGuestCardImage, getCardDimensions, preloadImage } from '../utils/canvasHelper';
import { safeLocalStorage } from '../utils/storage';
import { convertWebPToJpeg } from '../utils/imageUtils';
import { isStatusSent } from '../utils/statusHelper';
import { isEligibleWhatsAppNumber } from '../utils/phoneUtils';
import { compactSmsToMax3Parts, getSmsStats, MAX_SMS_3_PARTS_CHARS } from '../utils/smsUtils';
import { formatEventDate, formatEventTime } from '../utils/dateUtils';

interface SendMessagesProps {
  event: EventDetails;
  settings: TemplateSettings;
  guests: Guest[];
  language: string;
  onUpdateEvent: (event: EventDetails) => void;
  onUpdateGuests: (guests: Guest[], actionDesc?: string, skipServerSave?: boolean) => void;
  onNext: () => void;
}

const PortalModal: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  return createPortal(children, document.body);
};

export default function SendMessages({ event, settings, guests, language, onUpdateEvent, onUpdateGuests, onNext }: SendMessagesProps) {
  const isEn = language === 'en';

  const addSystemNotification = (type: 'payment' | 'pledge' | 'completed' | 'error' | 'guest' | 'rsvp', title: string, message: string) => {
    try {
      const saved = localStorage.getItem(`kadi_committee_notifications_${event.id}`);
      const list = saved ? JSON.parse(saved) : [];
      const newNotif = {
        id: 'n-auto-' + Date.now() + Math.random().toString(36).substr(2, 5),
        type,
        title,
        message,
        createdAt: new Date().toLocaleTimeString('sw-TZ', { hour: '2-digit', minute: '2-digit' }),
        read: false
      };
      const updated = [newNotif, ...list].slice(0, 50);
      localStorage.setItem(`kadi_committee_notifications_${event.id}`, JSON.stringify(updated));
    } catch (e) {
      console.error(e);
    }
  };

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
    setTimeout(() => {
      setToast(prev => (prev?.message === message ? null : prev));
    }, 4500);
  };

  const [confirmModalConfig, setConfirmModalConfig] = useState<{
    isOpen: boolean;
    title: string;
    message: string;
    confirmText: string;
    previewText?: string;
    onConfirm: () => void;
  }>({
    isOpen: false,
    title: '',
    message: '',
    confirmText: '',
    onConfirm: () => {}
  });
  const [isSendingAll, setIsSendingAll] = useState(false);
  const [isBatchSending, setIsBatchSending] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(null);
  const [currentSendingIndex, setCurrentSendingIndex] = useState(-1);
  const [sendLogs, setSendLogs] = useState<string[]>([]);
  const [sendingProgress, setSendingProgress] = useState(0);
  const [messageType, setMessageType] = useState<'invitation' | 'meeting' | 'reminder' | 'thank-you'>('invitation');
  const [thankYouAudience, setThankYouAudience] = useState<'all' | 'confirmed' | 'attended'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending-sms' | 'pending-wa' | 'sent' | 'wa-only' | 'sms-only'>('all');

  const [isScheduling, setIsScheduling] = useState(false);
  const [scheduleTime, setScheduleTime] = useState('');
  const [sendMethod, setSendMethod] = useState<'direct' | 'queue'>('direct');

  const [activeSendTarget, setActiveSendTarget] = useState<{ guest: Guest, channel: 'sms' | 'whatsapp' } | null>(null);
  const [copySuccess, setCopySuccess] = useState(false);
  const [modalCardUrl, setModalCardUrl] = useState<string>('');
  const [modalImageLoaded, setModalImageLoaded] = useState<boolean>(false);
  const [copyImageSuccess, setCopyImageSuccess] = useState(false);

  // Dedicated preview feature state
  const [previewGuestIndex, setPreviewGuestIndex] = useState<number>(0);
  const [previewChannel, setPreviewChannel] = useState<'sms' | 'whatsapp'>('sms');
  const [previewModalGuest, setPreviewModalGuest] = useState<Guest | null>(null);
  const [previewModalChannel, setPreviewModalChannel] = useState<'sms' | 'whatsapp'>('sms');
  const [copyPreviewSuccess, setCopyPreviewSuccess] = useState<boolean>(false);

  useEffect(() => {
    if (!activeSendTarget) {
      setModalCardUrl('');
      setModalImageLoaded(false);
      return;
    }
    const guest = activeSendTarget.guest;
    const canvas = document.createElement('canvas');
    
    const dims = getCardDimensions(settings.orientation, 3);
    canvas.width = dims.width;
    canvas.height = dims.height;
    setModalImageLoaded(false);
    drawCardToCanvas(
      canvas, 
      event, 
      settings, 
      guest.name.toUpperCase(), 
      guest.cardType, 
      guest.code ? `EVENTCARD-${guest.code}` : `EVENTCARD-${guest.id}`,
      () => {
        setModalCardUrl(canvas.toDataURL('image/jpeg', 0.95));
        setModalImageLoaded(true);
      }
    );
  }, [activeSendTarget, messageType, event, settings]);

  const handleCopyImageToClipboard = async () => {
    if (!modalCardUrl) return;
    try {
      if (typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write) {
        alert('Mfumo wa kivinjari chako hauruhusu kunakili picha moja kwa moja. Tafadhali bonyeza kitufe cha "Pakua Picha ya Kadi" hapo chini ili kuipakua na kuituma kwa WhatsApp.');
        return;
      }
      const response = await fetch(modalCardUrl);
      const blob = await response.blob();
      
      let finalBlob = blob;
      if (blob.type !== 'image/png') {
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        const img = new Image();
        await new Promise<void>((resolve, reject) => {
          img.onload = () => {
            canvas.width = img.width;
            canvas.height = img.height;
            ctx?.drawImage(img, 0, 0);
            canvas.toBlob((pngBlob) => {
              if (pngBlob) {
                finalBlob = pngBlob;
                resolve();
              } else {
                reject(new Error('PNG conversion failed'));
              }
            }, 'image/png');
          };
          img.onerror = reject;
          img.src = modalCardUrl;
        });
      }

      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': finalBlob })
      ]);
      setCopyImageSuccess(true);
      setTimeout(() => setCopyImageSuccess(false), 2500);
    } catch (err) {
      console.error('Failed to copy image to clipboard:', err);
      alert('Imeshindwa kunakili picha kiotomatiki. Tafadhali bonyeza kitufe cha "Pakua Picha ya Kadi" chini kuipakua kwenye simu yako kisha uitume kwa WhatsApp.');
    }
  };

  // SMS & WhatsApp Gateway Config states
  const [gatewaySettings, setGatewaySettings] = useState({
    provider: 'simulation',
    url: '',
    apiKey: '',
    apiSecret: '',
    senderId: '',
    senderIdStatus: 'approved' as 'pending' | 'approved' | 'rejected',
    whatsappUrl: '',
    customHeaders: '{}',
    customBody: '{\n  "to": "{to}",\n  "message": "{message}"\n}'
  });

  const isMetaWhatsApp = React.useMemo(() => {
    if (!gatewaySettings.whatsappUrl) return false;
    if (gatewaySettings.whatsappUrl.trim().startsWith('{') && gatewaySettings.whatsappUrl.trim().endsWith('}')) {
      try {
        const parsed = JSON.parse(gatewaySettings.whatsappUrl);
        return parsed.provider === 'meta';
      } catch(e) { return false; }
    }
    return false;
  }, [gatewaySettings.whatsappUrl]);

  const metaTemplateName = React.useMemo(() => {
    if (!gatewaySettings.whatsappUrl) return null;
    try {
      const parsed = JSON.parse(gatewaySettings.whatsappUrl);
      return parsed.template_name || null;
    } catch(e) { return null; }
  }, [gatewaySettings.whatsappUrl]);

  const [isGatewayModalOpen, setIsGatewayModalOpen] = useState(false);
  const [isSavingGateway, setIsSavingGateway] = useState(false);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  // Editing individual guest states
  const [editingGuest, setEditingGuest] = useState<Guest | null>(null);
  const [editGuestName, setEditGuestName] = useState('');
  const [editGuestPhone, setEditGuestPhone] = useState('');
  const [editGuestType, setEditGuestType] = useState('DOUBLE');
  const [editGuestMaxGuests, setEditGuestMaxGuests] = useState<number | string>(2);
  const [editCustomCategoryInput, setEditCustomCategoryInput] = useState('');

  // Toggle for sending physical link in SMS (Default: false inline with visitor's preference to conserve balance)
  const [sendSmsLink, setSendSmsLink] = useState<boolean>(() => {
    const saved = safeLocalStorage.getItem('send_sms_link');
    return saved === 'true'; // Default is false because 'saved' is null/undefined initially
  });

  useEffect(() => {
    safeLocalStorage.setItem('send_sms_link', String(sendSmsLink));
  }, [sendSmsLink]);

  // Template Editing states
  const oldDefaultEn = `Hello {name},
The family of {host_name} together with the Organizing Committee, are pleased to welcome you to join us for {event_name}.

EVENT DETAILS
Date: {date}
Venue: {venue}
Time: {time}
Card No: {card_number}
Card Type: {card_type}

Please click this link to view your special invitation card and confirm your attendance (RSVP):
{kiungo}

Contacts:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

You are warmly welcome!`;

  const prevDefaultEn = `Hello {name},
The family of {host_name} , are pleased to welcome you to join us for {event_name}.

EVENT DETAILS
Date: {date}
Venue: {venue}
Time: {time}
Card No: {card_number}
Card Type: {card_type}

{Link}

Contacts:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

You are warmly welcome!`;

  const newDefaultEn = `Hello {name},
The family of {host_name} invites you to {event_name}.
Date: {date} | Time: {time}
Venue: {venue}
Card: {card_number} ({card_type})
{Link}
Contacts: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Warmly welcome!`;

  const oldDefaultSw = `Habari {name},
Familia ya {host_name} kwa kushirikiana na Kamati ya Maandalizi, wanayo furaha kubwa kukukaribisha kushiriki katika {event_name}.

TAARIFA ZA SHEREHE
Tarehe: {date}
Ukumbi: {venue}
Muda: {time}
Kadi Na: {card_number}
Aina ya Kadi: {card_type}

Bofya kiungo hiki ili kuona kadi yako ya mwaliko, ramani ya ukumbi, na kuthibitisha mahudhurio yako (RSVP):
{kiungo}

Mawasiliano:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

Karibu sana.`;

  const oldDefaultSw2 = `Habari {name},
Familia ya {host_name} kwa kushirikiana na Kamati ya Maandalizi, wanayo furaha kubwa kukukaribisha kushiriki katika {event_name}.

TAARIFA ZA SHEREHE

Tarehe: {date}
Ukumbi: {venue}
Muda: {time}
Kadi Na: {card_number}
Aina ya Kadi: {card_type}

Uwepo wako ni wa thamani kubwa kwetu na utachangia kuifanya siku hii kuwa ya furaha na kumbukumbu nzuri.

Ikiwa namba hii ipo WhatsApp, kadi yako ya mwaliko imetumwa huko pia.

Mawasiliano:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

Karibu sana.`;

  const oldDefaultEn2 = `Hello {name},
The family of {host_name} in collaboration with the Organizing Committee, are pleased to welcome you to participate in {event_name}.

EVENT DETAILS

Date: {date}
Venue: {venue}
Time: {time}
Card No: {card_number}
Card Type: {card_type}

Your presence is highly valued and will contribute to making this day joyous and memorable.

If this number is on WhatsApp, your invitation card has been sent there as well.

Contact:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

You are warmly welcome.`;

  const prevDefaultSw = `Habari {name},
Familia ya {host_name} , inayo furaha kubwa kukukaribisha kushiriki katika {event_name}.

TAARIFA ZA SHEREHE
Tarehe: {date}
Ukumbi: {venue}
Muda: {time}
Kadi Na: {card_number}
Aina ya Kadi: {card_type}

{Link}

Mawasiliano:
- {contact_1_name}: {contact_1_phone}
- {contact_2_name}: {contact_2_phone}

Karibu sana!`;

  const newDefaultSw = `Habari {name},
Familia ya {host_name} inakualika kwenye {event_name}.
Tarehe: {date} | Muda: {time}
Ukumbi: {venue}
Kadi: {card_number} ({card_type})
{Link}
Mawasiliano: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Karibu sana!`;

  const getKipaimaraModeForEvent = (ev?: EventDetails) => ev?.smsTemplates?.kipaimaraMode || 'same_day';
  const checkIsKipaimaraEvent = (ev?: EventDetails) =>
    Boolean(
      ev &&
      ((ev.senderId || '').toUpperCase().includes('KIPAIMARA') ||
        (ev.eventType || '').toUpperCase().includes('KIPAIMARA') ||
        (ev.name || '').toLowerCase().includes('kipaimara'))
    );

  const getDefaultInviteForEvent = (ev: EventDetails | undefined, lang: 'sw' | 'en'): string => {
    if (!checkIsKipaimaraEvent(ev)) {
      return lang === 'en' ? newDefaultEn : newDefaultSw;
    }
    const mode = getKipaimaraModeForEvent(ev);
    if (lang === 'en') {
      if (mode === 'celebration_only') {
        return `Hello {name},
The family of {host_name} thanks God{kipaimara_note} & invites you to {event_name}.
Date: {date} | Time: {time}
Venue: {venue}
Card: {card_number} ({card_type})
{Link}
Contacts: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Welcome & God bless!`;
      }
      if (mode === 'separate_dates') {
        return `Hello {name},
The family of {host_name} invites you to the Confirmation & Celebration of {event_name}.
{ratiba_ibada}
Celebration: {date}, {time} at {venue}
Card: {card_number} ({card_type})
{Link}
Contacts: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
God bless!`;
      }
      return `Hello {name},
The family of {host_name} invites you to the Confirmation & Celebration of {event_name}.
Date: {date} | {ratiba_ibada}
Reception: {venue} ({time})
Card: {card_number} ({card_type})
{Link}
Contacts: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
God bless!`;
    }

    if (mode === 'celebration_only') {
      return `Habari {name},
Familia ya {host_name} inamshukuru Mungu{kipaimara_note} na kukualika Sherehe ya {event_name}.
Tarehe: {date} | Muda: {time}
Ukumbi: {venue}
Kadi: {card_number} ({card_type})
{Link}
Mawasiliano: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Karibu, Mungu akubariki!`;
    }
    if (mode === 'separate_dates') {
      return `Habari {name},
Familia ya {host_name} inakualika Ibada na Sherehe ya {event_name}.
{ratiba_ibada}
Sherehe: {date}, {time} - {venue}
Kadi: {card_number} ({card_type})
{Link}
Mawasiliano: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Karibu, Mungu akubariki!`;
    }
    return `Habari {name},
Familia ya {host_name} inakualika Ibada na Sherehe ya {event_name}.
Tarehe: {date} | {ratiba_ibada}
Ukumbi: {venue} ({time})
Kadi: {card_number} ({card_type})
{Link}
Mawasiliano: {contact_1_name} {contact_1_phone}, {contact_2_name} {contact_2_phone}
Karibu, Mungu akubariki!`;
  };

  const isSystemDefaultTemplate = (cleanText: string): boolean => {
    const builtInDefaults = [
      prevDefaultSw.trim(),
      prevDefaultEn.trim(),
      newDefaultSw.trim(),
      newDefaultEn.trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'celebration_only' } }, 'sw').trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'same_day' } }, 'sw').trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'separate_dates' } }, 'sw').trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'celebration_only' } }, 'en').trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'same_day' } }, 'en').trim(),
      getDefaultInviteForEvent({ ...(event || ({} as EventDetails)), senderId: 'KIPAIMARA', smsTemplates: { kipaimaraMode: 'separate_dates' } }, 'en').trim(),
    ];
    return (
      builtInDefaults.includes(cleanText) ||
      cleanText.includes('TAARIFA ZA SHEREHE') ||
      cleanText.includes('EVENT DETAILS') ||
      cleanText.includes('CELEBRATION DETAILS') ||
      cleanText.includes('RATIBA YA TUKIO') ||
      cleanText.includes('RATIBA YA MATUKIO') ||
      cleanText.includes('EVENT SCHEDULE')
    );
  };

  const upgradeTemplate = (text: string | null | undefined, newText: string, oldTexts: string[]): string => {
    if (!text) return newText;
    const cleanText = text.trim().replace(/\r\n/g, '\n');
    for (const oldText of oldTexts) {
      if (cleanText === oldText.trim().replace(/\r\n/g, '\n')) return newText;
    }
    if (isSystemDefaultTemplate(cleanText)) {
      return newText;
    }
    return text;
  };

  const [invitationTemplateSw, setInvitationTemplateSw] = useState<string>(() => {
    const targetDefaultSw = getDefaultInviteForEvent(event, 'sw');
    const fromEvent = event?.smsTemplates?.invitationTemplateSw;
    if (fromEvent) {
      return upgradeTemplate(fromEvent, targetDefaultSw, [oldDefaultSw, oldDefaultSw2, prevDefaultSw]);
    }
    const key = event?.id ? `kadi_message_template_${event.id}_sw_v2` : 'kadi_message_template_sw_v2';
    const saved = safeLocalStorage.getItem(key);
    if (saved) {
      return upgradeTemplate(saved, targetDefaultSw, [oldDefaultSw, oldDefaultSw2, prevDefaultSw]);
    }
    return targetDefaultSw;
  });

  const [invitationTemplateEn, setInvitationTemplateEn] = useState<string>(() => {
    const targetDefaultEn = getDefaultInviteForEvent(event, 'en');
    const fromEvent = event?.smsTemplates?.invitationTemplateEn;
    if (fromEvent) {
      return upgradeTemplate(fromEvent, targetDefaultEn, [oldDefaultEn, oldDefaultEn2, prevDefaultEn]);
    }
    const key = event?.id ? `kadi_message_template_${event.id}_en_v2` : 'kadi_message_template_en_v2';
    const saved = safeLocalStorage.getItem(key);
    if (saved) {
      return upgradeTemplate(saved, targetDefaultEn, [oldDefaultEn, oldDefaultEn2, prevDefaultEn]);
    }
    return targetDefaultEn;
  });

  const [isTemplateEditorOpen, setIsTemplateEditorOpen] = useState(false);
  const [isTemplateSaving, setIsTemplateSaving] = useState(false);
  const [templateSavedSuccess, setTemplateSavedSuccess] = useState(false);

  // Sync state when event.id changes or database config updates
  useEffect(() => {
    if (event?.id) {
      const targetDefaultSw = getDefaultInviteForEvent(event, 'sw');
      const savedSw = event.smsTemplates?.invitationTemplateSw || safeLocalStorage.getItem(`kadi_message_template_${event.id}_sw`);
      if (savedSw) {
        setInvitationTemplateSw(upgradeTemplate(savedSw, targetDefaultSw, [oldDefaultSw, oldDefaultSw2, prevDefaultSw]));
      } else {
        const fallbackSw = safeLocalStorage.getItem('kadi_message_template_sw') || safeLocalStorage.getItem('kadi_message_template');
        if (fallbackSw && !checkIsKipaimaraEvent(event)) {
          setInvitationTemplateSw(upgradeTemplate(fallbackSw, targetDefaultSw, [oldDefaultSw, oldDefaultSw2, prevDefaultSw]));
        } else {
          setInvitationTemplateSw(targetDefaultSw);
        }
      }

      const targetDefaultEn = getDefaultInviteForEvent(event, 'en');
      const savedEn = event.smsTemplates?.invitationTemplateEn || safeLocalStorage.getItem(`kadi_message_template_${event.id}_en`);
      if (savedEn) {
        setInvitationTemplateEn(upgradeTemplate(savedEn, targetDefaultEn, [oldDefaultEn, oldDefaultEn2, prevDefaultEn]));
      } else {
        const fallbackEn = safeLocalStorage.getItem('kadi_message_template_en');
        if (fallbackEn && !checkIsKipaimaraEvent(event)) {
          setInvitationTemplateEn(upgradeTemplate(fallbackEn, targetDefaultEn, [oldDefaultEn, oldDefaultEn2, prevDefaultEn]));
        } else {
          setInvitationTemplateEn(targetDefaultEn);
        }
      }
    }
  }, [event?.id, event?.smsTemplates, event?.senderId, event?.eventType]);

  const handleSaveTemplate = (overrides?: Partial<{
    meetingVenue: string;
    meetingDay: string;
    meetingDate: string;
    meetingTime: string;
    meetingTemplateSw: string;
    meetingTemplateEn: string;
  }>) => {
    setIsTemplateSaving(true);
    setTemplateSavedSuccess(false);

    const nextMeetingVenue = overrides?.meetingVenue ?? meetingVenue;
    const nextMeetingDay = overrides?.meetingDay ?? meetingDay;
    const nextMeetingDate = overrides?.meetingDate ?? meetingDate;
    const nextMeetingTime = overrides?.meetingTime ?? meetingTime;
    const nextMeetingTemplateSw = overrides?.meetingTemplateSw ?? meetingTemplateSw;
    const nextMeetingTemplateEn = overrides?.meetingTemplateEn ?? meetingTemplateEn;

    // Save to local storage
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_message_template_${event.id}_sw`, invitationTemplateSw);
      safeLocalStorage.setItem(`kadi_message_template_${event.id}_en`, invitationTemplateEn);
      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_sw`, thankYouTemplateSw);
      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_en`, thankYouTemplateEn);
      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_sw`, reminderTemplateSw);
      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_en`, reminderTemplateEn);
      safeLocalStorage.setItem(`kadi_meeting_template_${event.id}_sw`, nextMeetingTemplateSw);
      safeLocalStorage.setItem(`kadi_meeting_template_${event.id}_en`, nextMeetingTemplateEn);
      safeLocalStorage.setItem(`kadi_meeting_venue_${event.id}`, nextMeetingVenue);
      safeLocalStorage.setItem(`kadi_meeting_day_${event.id}`, nextMeetingDay);
      safeLocalStorage.setItem(`kadi_meeting_date_${event.id}`, nextMeetingDate);
      safeLocalStorage.setItem(`kadi_meeting_time_${event.id}`, nextMeetingTime);
    }
    safeLocalStorage.setItem('kadi_message_template_sw', invitationTemplateSw);
    safeLocalStorage.setItem('kadi_message_template_en', invitationTemplateEn);
    safeLocalStorage.setItem('kadi_thanks_template_sw', thankYouTemplateSw);
    safeLocalStorage.setItem('kadi_thanks_template_en', thankYouTemplateEn);
    safeLocalStorage.setItem('kadi_reminder_template_sw', reminderTemplateSw);
    safeLocalStorage.setItem('kadi_reminder_template_en', reminderTemplateEn);
    safeLocalStorage.setItem('kadi_meeting_template_sw', nextMeetingTemplateSw);
    safeLocalStorage.setItem('kadi_meeting_template_en', nextMeetingTemplateEn);
    safeLocalStorage.setItem('kadi_meeting_venue', nextMeetingVenue);
    safeLocalStorage.setItem('kadi_meeting_day', nextMeetingDay);
    safeLocalStorage.setItem('kadi_meeting_date', nextMeetingDate);
    safeLocalStorage.setItem('kadi_meeting_time', nextMeetingTime);

    // Save to general database state
    if (onUpdateEvent && event) {
      onUpdateEvent({
        ...event,
        smsTemplates: {
          ...(event.smsTemplates || {}),
          invitationTemplateSw,
          invitationTemplateEn,
          generalThanksSw: thankYouTemplateSw,
          generalThanksEn: thankYouTemplateEn,
          reminderTemplateSw,
          reminderTemplateEn,
          meetingTemplateSw: nextMeetingTemplateSw,
          meetingTemplateEn: nextMeetingTemplateEn,
          meetingVenue: nextMeetingVenue,
          meetingDay: nextMeetingDay,
          meetingDate: nextMeetingDate,
          meetingTime: nextMeetingTime
        }
      });
    }

    setTimeout(() => {
      setIsTemplateSaving(false);
      setTemplateSavedSuccess(true);
      setTimeout(() => setTemplateSavedSuccess(false), 2000);
    }, 400);
  };

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_message_template_${event.id}_sw`, invitationTemplateSw);
    }
    safeLocalStorage.setItem('kadi_message_template_sw', invitationTemplateSw);
  }, [invitationTemplateSw, event?.id]);

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_message_template_${event.id}_en`, invitationTemplateEn);
    }
    safeLocalStorage.setItem('kadi_message_template_en', invitationTemplateEn);
  }, [invitationTemplateEn, event?.id]);

  const isOldThankYouSw = (txt: string | null | undefined): boolean => {
    if (!txt) return true;
    if (txt.includes('kuhudhuria') || txt.includes('Mawasiliano:') || !txt.includes('0653578184')) return true;
    if (
      txt.includes('shukrani za dhati kwa upendo, mchango, maombi na ushirikiano wako') ||
      txt.includes('Ushiriki wako umefanya sherehe yetu kuwa ya kipekee') ||
      txt.includes('Pata kadi za kisasa za kidijitali za QR Code, mfumo wa kukumbusha michango')
    ) return true;
    if (txt.includes('SAMWELY ALEXANDER MLAY') || txt.includes('Manase Mlay') || txt.includes('Mwamakimbula')) return true;
    return false;
  };

  // Utility to replace hardcoded names with dynamic placeholders {hostName} and {eventName}
  const convertHardcodedNamesToPlaceholders = (text: string | null | undefined): string => {
    if (!text) return "";
    let res = text;
    // Replace host name variations
    res = res.replace(/BWANA NA BIBI\.?\s+SAMWELY ALEXANDER MLAY/gi, '{hostName}');
    res = res.replace(/BWANA NA BIBI SAMWELY ALEXANDER MLAY/gi, '{hostName}');
    res = res.replace(/SAMWELY ALEXANDER MLAY/gi, '{hostName}');

    // Replace event title / couple names
    res = res.replace(/Harusi\s+ya\s+vijana\s+wao\s+wapendwa\s+Manase\s+Mlay\s+(&|na)\s+Winfrida\s+Mwamakimbula/gi, '{eventName}');
    res = res.replace(/Harusi\s+ya\s+Manase\s+Mlay\s+(&|na)\s+Winfrida\s+Mwamakimbula/gi, '{eventName}');
    res = res.replace(/Manase\s+Mlay\s+(&|na)\s+Winfrida\s+Mwamakimbula/gi, '{eventName}');
    res = res.replace(/Manase\s+Mlay/gi, '{eventName}');
    res = res.replace(/Winfrida\s+Mwamakimbula/gi, '{eventName}');

    // Clean up potential duplicate phrases
    res = res.replace(/Familia\s+ya\s+Familia\s+ya/gi, 'Familia ya');
    res = res.replace(/Familia\s+ya\s+Familia\s+yetu/gi, 'Familia yetu');
    res = res.replace(/kufanikisha\s+kufanikisha/gi, 'kufanikisha');
    res = res.replace(/The\s+family\s+of\s+The\s+family\s+of/gi, 'The family of');

    return res;
  };

  const isOldThankYouEn = (txt: string | null | undefined): boolean => {
    if (!txt) return true;
    if (txt.includes('attending') || txt.includes('Contacts:') || !txt.includes('0653578184')) return true;
    if (txt.includes('DIGITAL INVITATION CARDS & SMS') || txt.includes('express our deepest gratitude for your love, support, prayers')) return true;
    if (txt.includes('SAMWELY ALEXANDER MLAY') || txt.includes('Manase Mlay') || txt.includes('Mwamakimbula')) return true;
    return false;
  };

  const defaultThankYouSwText = `Habari {name},

Familia ya {hostName} inakushukuru sana kwa upendo, mchango, maombi na ushirikiano wako kufanikisha {eventName}. Mungu akubariki!

* HUDUMA YA KADI ZA KIDIJITALI & SMS
Unatayarisha Harusi, Sendoff au Sherehe? Pata kadi za QR Code, ukumbusho wa michango & SMS za mialiko kwa bei nafuu! Piga/WA: 0653578184`;

  const defaultThankYouEnText = `Hello {name},
The family of {hostName} sincerely thanks you for your love, prayers & support in making {eventName} a success. God bless you!
--
Digital QR Cards & Bulk SMS: Call/WA 0653578184`;

  const defaultReminderSwText = `Habari {name}, tunakukumbusha kuhudhuria {event_name} LEO tarehe {date}. Usisahau kadi yako ya mwaliko! Kwa msaada wasiliana nasi. Asante - EVENT CARD`;

  const defaultReminderEnText = `Hello {name}, reminder to attend {event_name} TODAY on {date}. Please bring your invitation card! Contact us if you need help. Thank you - EVENT CARD`;

  const [reminderTemplateSw, setReminderTemplateSw] = useState<string>(() => {
    const fromEvent = event?.smsTemplates?.reminderTemplateSw;
    if (fromEvent) return convertHardcodedNamesToPlaceholders(fromEvent);
    const key = event?.id ? `kadi_reminder_template_${event.id}_sw` : 'kadi_reminder_template_sw';
    const saved = safeLocalStorage.getItem(key);
    if (saved) return convertHardcodedNamesToPlaceholders(saved);
    return defaultReminderSwText;
  });

  const [reminderTemplateEn, setReminderTemplateEn] = useState<string>(() => {
    const fromEvent = event?.smsTemplates?.reminderTemplateEn;
    if (fromEvent) return convertHardcodedNamesToPlaceholders(fromEvent);
    const key = event?.id ? `kadi_reminder_template_${event.id}_en` : 'kadi_reminder_template_en';
    const saved = safeLocalStorage.getItem(key);
    if (saved) return convertHardcodedNamesToPlaceholders(saved);
    return defaultReminderEnText;
  });

  const [thankYouTemplateSw, setThankYouTemplateSw] = useState<string>(() => {
    if (event?.smsTemplates?.generalThanksSw && !isOldThankYouSw(event.smsTemplates.generalThanksSw)) {
      return convertHardcodedNamesToPlaceholders(event.smsTemplates.generalThanksSw);
    }
    const key = event?.id ? `kadi_thanks_template_${event.id}_sw` : 'kadi_thanks_template_sw';
    const saved = safeLocalStorage.getItem(key);
    if (saved && !isOldThankYouSw(saved)) return convertHardcodedNamesToPlaceholders(saved);
    return defaultThankYouSwText;
  });

  const [thankYouTemplateEn, setThankYouTemplateEn] = useState<string>(() => {
    if (event?.smsTemplates?.generalThanksEn && !isOldThankYouEn(event.smsTemplates.generalThanksEn)) {
      return convertHardcodedNamesToPlaceholders(event.smsTemplates.generalThanksEn);
    }
    const key = event?.id ? `kadi_thanks_template_${event.id}_en` : 'kadi_thanks_template_en';
    const saved = safeLocalStorage.getItem(key);
    if (saved && !isOldThankYouEn(saved)) return convertHardcodedNamesToPlaceholders(saved);
    return defaultThankYouEnText;
  });

  useEffect(() => {
    if (event?.smsTemplates?.generalThanksSw && !isOldThankYouSw(event.smsTemplates.generalThanksSw)) {
      setThankYouTemplateSw(convertHardcodedNamesToPlaceholders(event.smsTemplates.generalThanksSw));
    } else if (!event?.smsTemplates?.generalThanksSw || isOldThankYouSw(event?.smsTemplates?.generalThanksSw)) {
      setThankYouTemplateSw(defaultThankYouSwText);
    }
  }, [event?.id, event?.smsTemplates?.generalThanksSw]);

  useEffect(() => {
    if (event?.smsTemplates?.generalThanksEn && !isOldThankYouEn(event.smsTemplates.generalThanksEn)) {
      setThankYouTemplateEn(convertHardcodedNamesToPlaceholders(event.smsTemplates.generalThanksEn));
    } else if (!event?.smsTemplates?.generalThanksEn || isOldThankYouEn(event?.smsTemplates?.generalThanksEn)) {
      setThankYouTemplateEn(defaultThankYouEnText);
    }
  }, [event?.id, event?.smsTemplates?.generalThanksEn]);

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_sw`, thankYouTemplateSw);
    }
    safeLocalStorage.setItem('kadi_thanks_template_sw', thankYouTemplateSw);
  }, [thankYouTemplateSw, event?.id]);

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_en`, thankYouTemplateEn);
    }
    safeLocalStorage.setItem('kadi_thanks_template_en', thankYouTemplateEn);
  }, [thankYouTemplateEn, event?.id]);

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_sw`, reminderTemplateSw);
      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_en`, reminderTemplateEn);
    }
    safeLocalStorage.setItem('kadi_reminder_template_sw', reminderTemplateSw);
    safeLocalStorage.setItem('kadi_reminder_template_en', reminderTemplateEn);
  }, [reminderTemplateSw, reminderTemplateEn, event?.id]);

  const defaultMeetingSwText = `Habari {name},
Karibu kikao cha maandalizi ya {eventName}.
Ukumbi: {ukumbi_kikao}
Siku: {siku_kikao}, {tarehe_kikao} saa {muda_kikao}
Tujitahidi kuwahi. Mawasiliano: {mwasiliano}`;

  const defaultMeetingEnText = `Hello {name},
You are invited to the prep meeting for {eventName}.
Venue: {ukumbi_kikao}
Day: {siku_kikao}, {tarehe_kikao} at {muda_kikao}
Please be on time. Inquiries: {mwasiliano}`;

  const [meetingVenue, setMeetingVenue] = useState<string>(() => {
    if (event?.smsTemplates?.meetingVenue) return event.smsTemplates.meetingVenue;
    const key = event?.id ? `kadi_meeting_venue_${event.id}` : 'kadi_meeting_venue';
    return safeLocalStorage.getItem(key) || 'Kimara Korogwe Resort Pub';
  });

  const [meetingDay, setMeetingDay] = useState<string>(() => {
    if (event?.smsTemplates?.meetingDay) return event.smsTemplates.meetingDay;
    const key = event?.id ? `kadi_meeting_day_${event.id}` : 'kadi_meeting_day';
    return safeLocalStorage.getItem(key) || 'Jumapili';
  });

  const [meetingDate, setMeetingDate] = useState<string>(() => {
    if (event?.smsTemplates?.meetingDate) return event.smsTemplates.meetingDate;
    const key = event?.id ? `kadi_meeting_date_${event.id}` : 'kadi_meeting_date';
    return safeLocalStorage.getItem(key) || '22/11/2026';
  });

  const [meetingTime, setMeetingTime] = useState<string>(() => {
    if (event?.smsTemplates?.meetingTime) return event.smsTemplates.meetingTime;
    const key = event?.id ? `kadi_meeting_time_${event.id}` : 'kadi_meeting_time';
    return safeLocalStorage.getItem(key) || 'saa 10:00 jioni';
  });

  const [meetingTemplateSw, setMeetingTemplateSw] = useState<string>(() => {
    const fromEvent = event?.smsTemplates?.meetingTemplateSw;
    if (fromEvent) return fromEvent;
    const key = event?.id ? `kadi_meeting_template_${event.id}_sw` : 'kadi_meeting_template_sw';
    return safeLocalStorage.getItem(key) || defaultMeetingSwText;
  });

  const [meetingTemplateEn, setMeetingTemplateEn] = useState<string>(() => {
    const fromEvent = event?.smsTemplates?.meetingTemplateEn;
    if (fromEvent) return fromEvent;
    const key = event?.id ? `kadi_meeting_template_${event.id}_en` : 'kadi_meeting_template_en';
    return safeLocalStorage.getItem(key) || defaultMeetingEnText;
  });

  useEffect(() => {
    if (event?.smsTemplates?.meetingTemplateSw) {
      setMeetingTemplateSw(event.smsTemplates.meetingTemplateSw);
    }
    if (event?.smsTemplates?.meetingTemplateEn) {
      setMeetingTemplateEn(event.smsTemplates.meetingTemplateEn);
    }
    if (event?.smsTemplates?.meetingVenue !== undefined) {
      setMeetingVenue(event.smsTemplates.meetingVenue);
    }
    if (event?.smsTemplates?.meetingDay !== undefined) {
      setMeetingDay(event.smsTemplates.meetingDay);
    }
    if (event?.smsTemplates?.meetingDate !== undefined) {
      setMeetingDate(event.smsTemplates.meetingDate);
    }
    if (event?.smsTemplates?.meetingTime !== undefined) {
      setMeetingTime(event.smsTemplates.meetingTime);
    }
  }, [
    event?.id,
    event?.smsTemplates?.meetingTemplateSw,
    event?.smsTemplates?.meetingTemplateEn,
    event?.smsTemplates?.meetingVenue,
    event?.smsTemplates?.meetingDay,
    event?.smsTemplates?.meetingDate,
    event?.smsTemplates?.meetingTime
  ]);

  useEffect(() => {
    if (event?.id) {
      safeLocalStorage.setItem(`kadi_meeting_template_${event.id}_sw`, meetingTemplateSw);
      safeLocalStorage.setItem(`kadi_meeting_template_${event.id}_en`, meetingTemplateEn);
      safeLocalStorage.setItem(`kadi_meeting_venue_${event.id}`, meetingVenue);
      safeLocalStorage.setItem(`kadi_meeting_day_${event.id}`, meetingDay);
      safeLocalStorage.setItem(`kadi_meeting_date_${event.id}`, meetingDate);
      safeLocalStorage.setItem(`kadi_meeting_time_${event.id}`, meetingTime);
    }
    safeLocalStorage.setItem('kadi_meeting_template_sw', meetingTemplateSw);
    safeLocalStorage.setItem('kadi_meeting_template_en', meetingTemplateEn);
    safeLocalStorage.setItem('kadi_meeting_venue', meetingVenue);
    safeLocalStorage.setItem('kadi_meeting_day', meetingDay);
    safeLocalStorage.setItem('kadi_meeting_date', meetingDate);
    safeLocalStorage.setItem('kadi_meeting_time', meetingTime);
  }, [meetingTemplateSw, meetingTemplateEn, meetingVenue, meetingDay, meetingDate, meetingTime, event?.id]);

  const activeTemplateValue = messageType === 'thank-you' 
    ? (language === 'en' ? thankYouTemplateEn : thankYouTemplateSw)
    : messageType === 'meeting'
    ? (language === 'en' ? meetingTemplateEn : meetingTemplateSw)
    : messageType === 'reminder'
    ? (language === 'en' ? reminderTemplateEn : reminderTemplateSw)
    : (language === 'en' ? invitationTemplateEn : invitationTemplateSw);
    
  const setActiveTemplateValue = (val: string) => {
    // If the text contains the specific hardcoded names, automatically convert them into dynamic placeholders {hostName} and {eventName}
    const cleanVal = convertHardcodedNamesToPlaceholders(val);
    if (messageType === 'thank-you') {
      if (language === 'en') {
        setThankYouTemplateEn(cleanVal);
      } else {
        setThankYouTemplateSw(cleanVal);
      }
    } else if (messageType === 'meeting') {
      if (language === 'en') {
        setMeetingTemplateEn(cleanVal);
      } else {
        setMeetingTemplateSw(cleanVal);
      }
    } else if (messageType === 'reminder') {
      if (language === 'en') {
        setReminderTemplateEn(cleanVal);
      } else {
        setReminderTemplateSw(cleanVal);
      }
    } else {
      if (language === 'en') {
        setInvitationTemplateEn(cleanVal);
      } else {
        setInvitationTemplateSw(cleanVal);
      }
    }
  };

  // Load gateway configurations from API
  useEffect(() => {
    fetch('/api/sms-settings')
      .then(async (res) => {
        const contentType = res.headers.get("content-type");
        if (!res.ok) {
          if (contentType && contentType.includes("application/json")) {
            const errData = await res.json();
            throw new Error(errData.error || "Hairuhusu kusoma");
          }
          throw new Error(`Server returned error ${res.status}`);
        }
        if (!contentType || !contentType.includes("application/json")) {
          const text = await res.text();
          console.error("Non-JSON response from /api/sms-settings:", text.substring(0, 200));
          throw new Error("Server returned non-JSON response. This might happen if the server is restarting.");
        }
        return res.json();
      })
      .then(data => {
        if (data && data.provider) {
          setGatewaySettings(prev => ({ ...prev, ...data }));
        }
      })
      .catch(err => {
        console.error("Error fetching SMS/WA gateway settings:", err);
        // Silently ignore during initial mount if it's a common restart issue, 
        // or show a subtle notification if needed.
      });
  }, []);

  // BACKGROUND QUEUE JOBS STATE & ACTIONS
  const [queueJobs, setQueueJobs] = useState<any[]>([]);
  const [activeJob, setActiveJob] = useState<any>(null);

  const fetchQueueJobs = async () => {
    try {
      const res = await fetch('/api/queue/jobs');
      if (res.ok) {
        let jobs;
        try {
          jobs = await res.json();
        } catch (parseErr) {
          console.warn("Queue jobs endpoint returned non-JSON:", parseErr);
          return; // Ignore if not JSON (e.g. 502 Bad Gateway)
        }
        setQueueJobs(jobs);
        
        // Find if there is an active running/pending job
        const active = jobs.find((j: any) => j.status === 'running' || j.status === 'pending');
        if (active) {
          setActiveJob(active);
          // Sync log viewer with the background logs
          if (active.logs && active.logs.length > 0) {
            setSendLogs(active.logs.slice().reverse()); // Reverse to match the log viewer layout order
          }
        } else {
          const wasActive = activeJob;
          setActiveJob(null);
          // If a job just completed, fetch fresh guest list to show new statuses
          const lastActive = jobs[0];
          if (lastActive && lastActive.status === 'completed' && wasActive && wasActive.status !== 'completed') {
            if (onUpdateGuests) {
              fetch('/api/guests')
                .then(r => {
                  if (!r.ok) throw new Error(`HTTP ${r.status}`);
                  return r.json();
                })
                .then(data => {
                  if (Array.isArray(data)) {
                    onUpdateGuests(data, "Queue finished", true);
                  }
                })
                .catch(err => console.error("Error refreshing guests:", err));
            }
          }
        }
      }
    } catch (err) {
      console.debug("Error fetching queue jobs:", err);
    }
  };

  const handleControlQueue = async (jobId: string, action: 'pause' | 'resume' | 'cancel' | 'clear') => {
    try {
      const res = await fetch('/api/queue/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jobId, action })
      });
      if (res.ok) {
        fetchQueueJobs();
      }
    } catch (err) {
      console.error("Error controlling queue job:", err);
    }
  };

  // Poll queue jobs if there is an active job running or periodically
  useEffect(() => {
    fetchQueueJobs();
    const interval = setInterval(() => {
      fetchQueueJobs();
    }, 2000);
    return () => clearInterval(interval);
  }, [activeJob?.id]);

  const insertPlaceholder = (tag: string) => {
    const textarea = document.getElementById('message-template-textarea') as HTMLTextAreaElement;
    if (textarea) {
      const start = textarea.selectionStart;
      const end = textarea.selectionEnd;
      const text = textarea.value;
      const before = text.substring(0, start);
      const after = text.substring(end, text.length);
      const updated = before + tag + after;
      setActiveTemplateValue(updated);
      
      setTimeout(() => {
        textarea.focus();
        textarea.selectionStart = textarea.selectionEnd = start + tag.length;
      }, 50);
    } else {
      setActiveTemplateValue(activeTemplateValue + tag);
    }
  };

  const handleResetTemplate = () => {
    setShowResetConfirm(true);
  };

   const executeResetTemplate = () => {
    if (messageType === 'thank-you') {
      if (language === 'en') {
        setThankYouTemplateEn(defaultThankYouEnText);
      } else {
        setThankYouTemplateSw(defaultThankYouSwText);
      }
    } else if (messageType === 'meeting') {
      if (language === 'en') {
        setMeetingTemplateEn(defaultMeetingEnText);
      } else {
        setMeetingTemplateSw(defaultMeetingSwText);
      }
    } else if (messageType === 'reminder') {
      if (language === 'en') {
        setReminderTemplateEn(defaultReminderEnText);
      } else {
        setReminderTemplateSw(defaultReminderSwText);
      }
    } else {
      if (language === 'en') {
        setInvitationTemplateEn(getDefaultInviteForEvent(event, 'en'));
      } else {
        setInvitationTemplateSw(getDefaultInviteForEvent(event, 'sw'));
      }
    }
  };

  // Get unique categories list dynamically for edit select category input dropdown
  const availableCategories = Array.from(new Set(guests.map(g => g.cardType).filter(Boolean)));

  // Get delivery status for guest based on active messageType
  const getGuestSmsStatus = (g: Guest): 'Sijatuma' | 'Inatuma' | 'Imetumia' => {
    if (messageType === 'meeting') {
      const st = g.meetingSmsStatus || g.customFields?.meetingSmsStatus;
      if (isStatusSent(st)) return 'Imetumia';
      if (st === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (messageType === 'reminder') {
      if (isStatusSent(g.reminderSmsStatus)) return 'Imetumia';
      if (g.reminderSmsStatus === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (messageType === 'thank-you') {
      if (isStatusSent(g.thankYouSmsStatus)) return 'Imetumia';
      if (g.thankYouSmsStatus === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (isStatusSent(g.invitationSmsStatus) || isStatusSent(g.smsStatus)) return 'Imetumia';
    if (g.invitationSmsStatus === 'Inatuma' || g.smsStatus === 'Inatuma') return 'Inatuma';
    return 'Sijatuma';
  };

  const getGuestWhatsappStatus = (g: Guest): 'Sijatuma' | 'Inatuma' | 'Imetumia' => {
    if (messageType === 'meeting') {
      const st = g.meetingWhatsappStatus || g.customFields?.meetingWhatsappStatus;
      if (isStatusSent(st)) return 'Imetumia';
      if (st === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (messageType === 'reminder') {
      if (isStatusSent(g.reminderWhatsappStatus)) return 'Imetumia';
      if (g.reminderWhatsappStatus === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (messageType === 'thank-you') {
      if (isStatusSent(g.thankYouWhatsappStatus)) return 'Imetumia';
      if (g.thankYouWhatsappStatus === 'Inatuma') return 'Inatuma';
      return 'Sijatuma';
    }
    if (isStatusSent(g.invitationWhatsappStatus) || isStatusSent(g.whatsappStatus)) return 'Imetumia';
    if (g.invitationWhatsappStatus === 'Inatuma' || g.whatsappStatus === 'Inatuma') return 'Inatuma';
    return 'Sijatuma';
  };

  const handleToggleSingleStatus = (guestId: string, channel: 'sms' | 'whatsapp') => {
    const updated = guests.map(g => {
      if (g.id === guestId) {
        if (channel === 'sms') {
          const cur = getGuestSmsStatus(g);
          const next = isStatusSent(cur) ? 'Sijatuma' : 'Imetumia';
          if (messageType === 'meeting') {
            const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
            cf.meetingSmsStatus = next;
            return { ...g, customFields: cf, meetingSmsStatus: next as any };
          } else if (messageType === 'reminder') {
            return { ...g, reminderSmsStatus: next as any };
          } else if (messageType === 'thank-you') {
            return { ...g, thankYouSmsStatus: next as any };
          } else {
            return { ...g, smsStatus: next as any, invitationSmsStatus: next as any };
          }
        } else {
          const cur = getGuestWhatsappStatus(g);
          const next = isStatusSent(cur) ? 'Sijatuma' : 'Imetumia';
          if (messageType === 'meeting') {
            const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
            cf.meetingWhatsappStatus = next;
            return { ...g, customFields: cf, meetingWhatsappStatus: next as any };
          } else if (messageType === 'reminder') {
            return { ...g, reminderWhatsappStatus: next as any };
          } else if (messageType === 'thank-you') {
            return { ...g, thankYouWhatsappStatus: next as any };
          } else {
            return { ...g, whatsappStatus: next as any, invitationWhatsappStatus: next as any };
          }
        }
      }
      return g;
    });
    onUpdateGuests(updated);
  };

  const handleResetSingleGuest = (guestId: string, channel: 'sms' | 'whatsapp' | 'all' = 'all') => {
    const target = guests.find(g => g.id === guestId);
    const label = channel === 'sms' ? 'SMS' : channel === 'whatsapp' ? 'WhatsApp' : 'SMS na WhatsApp';
    const updated = guests.map(g => {
      if (g.id === guestId) {
        if (messageType === 'meeting') {
          const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
          if (channel === 'sms' || channel === 'all') cf.meetingSmsStatus = 'Sijatuma';
          if (channel === 'whatsapp' || channel === 'all') cf.meetingWhatsappStatus = 'Sijatuma';
          return {
            ...g,
            customFields: cf,
            ...(channel === 'sms' || channel === 'all' ? { meetingSmsStatus: 'Sijatuma' as const } : {}),
            ...(channel === 'whatsapp' || channel === 'all' ? { meetingWhatsappStatus: 'Sijatuma' as const } : {})
          };
        } else if (messageType === 'reminder') {
          return {
            ...g,
            ...(channel === 'sms' || channel === 'all' ? { reminderSmsStatus: 'Sijatuma' as const } : {}),
            ...(channel === 'whatsapp' || channel === 'all' ? { reminderWhatsappStatus: 'Sijatuma' as const } : {})
          };
        } else if (messageType === 'thank-you') {
          return {
            ...g,
            ...(channel === 'sms' || channel === 'all' ? { thankYouSmsStatus: 'Sijatuma' as const } : {}),
            ...(channel === 'whatsapp' || channel === 'all' ? { thankYouWhatsappStatus: 'Sijatuma' as const } : {})
          };
        } else {
          return {
            ...g,
            ...(channel === 'sms' || channel === 'all' ? { smsStatus: 'Sijatuma' as const, invitationSmsStatus: 'Sijatuma' as const } : {}),
            ...(channel === 'whatsapp' || channel === 'all' ? { whatsappStatus: 'Sijatuma' as const, invitationWhatsappStatus: 'Sijatuma' as const } : {})
          };
        }
      }
      return g;
    });
    onUpdateGuests(updated, `Amefuta hali ya ${label} (${messageType}) kwa mgeni: ${target?.name || guestId}`);
    
    if (target) {
      setSendLogs(prev => [
        `[${new Date().toLocaleTimeString()}] ↺ Hali ya ${label} imefutwa (${messageType}) kwa: ${target.name}`,
        ...prev
      ]);
    }
  };

  const handleStartEdit = (guest: Guest) => {
    setEditingGuest(guest);
    setEditGuestName(guest.name);
    setEditGuestPhone(guest.phone);
    const initialType = (guest.cardType === 'UNCLASSIFIED' || !guest.cardType) ? 'WAKWE' : guest.cardType;
    setEditGuestType(['SINGLE', 'DOUBLE', 'WAKWE'].includes(initialType) ? initialType : 'WAKWE');
    setEditGuestMaxGuests(guest.maxGuests || (initialType === 'DOUBLE' ? 2 : (initialType === 'WAKWE' ? 2 : 1)));
  };

  const handleSaveEditGuest = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingGuest) return;

    const finalType = ['SINGLE', 'DOUBLE', 'WAKWE'].includes(editGuestType) ? editGuestType : 'WAKWE';
    const parsedMax = (editGuestMaxGuests !== '' && !isNaN(Number(editGuestMaxGuests)) && Number(editGuestMaxGuests) > 0)
      ? Number(editGuestMaxGuests)
      : (finalType === 'DOUBLE' ? 2 : (finalType === 'WAKWE' ? 2 : 1));
    const rsvpCount = parsedMax;

    const updatedGuest: Guest = {
      ...editingGuest,
      name: editGuestName.trim(),
      phone: editGuestPhone.trim(),
      cardType: finalType,
      maxGuests: parsedMax,
      rsvpGuestsCount: rsvpCount,
    };

    // Update guests list
    const updatedList = guests.map(g => g.id === editingGuest.id ? updatedGuest : g);
    onUpdateGuests(updatedList);

    setEditingGuest(null);
  };

  // Filtered guests based on message type, search query and status - Memoized for performance, sorted alphabetically A-Z
  const filteredGuests = React.useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return guests
      .filter(g => {
        // Search filter by name, phone, code or card category
        if (query) {
          const matchName = (g.name || '').toLowerCase().includes(query);
          const matchPhone = (g.phone || '').toLowerCase().includes(query);
          const matchCode = (g.code || '').toLowerCase().includes(query) || `eventcard-${g.code || g.id}`.toLowerCase().includes(query);
          const matchType = (g.cardType || '').toLowerCase().includes(query);
          if (!matchName && !matchPhone && !matchCode && !matchType) {
            return false;
          }
        }

        // Status filter
        const currentSmsStatus = getGuestSmsStatus(g);
        const currentWaStatus = getGuestWhatsappStatus(g);

        if (statusFilter === 'pending-sms' && isStatusSent(currentSmsStatus)) {
          return false;
        }
        if (statusFilter === 'pending-wa' && isStatusSent(currentWaStatus)) {
          return false;
        }
        if (statusFilter === 'sent' && !isStatusSent(currentSmsStatus) && !isStatusSent(currentWaStatus)) {
          return false;
        }
        if (statusFilter === 'wa-only' && !isEligibleWhatsAppNumber(g.phone, g)) {
          return false;
        }
        if (statusFilter === 'sms-only' && isEligibleWhatsAppNumber(g.phone, g)) {
          return false;
        }

        if (messageType === 'save_the_date') {
          return g.rsvpStatus === 'Atahudhuria';
        }
        if (messageType === 'thank-you') {
          if (thankYouAudience === 'attended') {
            return g.checkedIn === true;
          }
          if (thankYouAudience === 'confirmed') {
            return g.rsvpStatus === 'Atahudhuria';
          }
          // If 'all', return true
          return true;
        }
        return true;
      })
      .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'sw'));
  }, [guests, messageType, thankYouAudience, searchQuery, statusFilter]);

  // Status Metrics - Memoized
  const { countSmsSent, countWhatsappSent, countPending } = React.useMemo(() => {
    const sms = filteredGuests.filter(g => isStatusSent(getGuestSmsStatus(g))).length;
    const wa = filteredGuests.filter(g => isStatusSent(getGuestWhatsappStatus(g))).length;
    const pending = filteredGuests.filter(g => !isStatusSent(getGuestSmsStatus(g)) || !isStatusSent(getGuestWhatsappStatus(g))).length;
    return { countSmsSent: sms, countWhatsappSent: wa, countPending: pending };
  }, [filteredGuests, messageType]);

  const getGuestMessageText = (g: Guest, isSms: boolean = false, forceAppendLink: boolean = false) => {
    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://eventcard.co.tz';
    const appUrl = `${currentOrigin}/?invite=${g.code || g.id}&eventId=${event.id}&lang=${language}`;

    let text = messageType === 'thank-you' 
      ? (language === 'en' ? thankYouTemplateEn : thankYouTemplateSw)
      : messageType === 'meeting'
      ? (language === 'en' ? meetingTemplateEn : meetingTemplateSw)
      : messageType === 'reminder'
      ? (language === 'en' ? reminderTemplateEn : reminderTemplateSw)
      : (language === 'en' ? invitationTemplateEn : invitationTemplateSw);
    const contacts = messageType === 'meeting'
      ? [event.contact1, event.contact2, event.contact3].filter(Boolean).join(', ')
      : [event.contact1, event.contact2, event.contact3].filter(Boolean).join('\n');

    const translatePeriod = (p: string | null | undefined, lang: string) => {
      if (!p) return lang === 'en' ? "Afternoon" : "Mchana";
      if (lang === 'en') {
        if (p === 'Asubuhi') return 'Morning';
        if (p === 'Mchana') return 'Afternoon';
        if (p === 'Jioni') return 'Evening';
        if (p === 'Usiku') return 'Night';
      }
      return p;
    };
    const formattedPeriod = translatePeriod(event.period, language);
    const isEn = language === 'en';
    const resolvedEventName = (event.title || event.name || (isEn ? "Our Event" : "Sherehe yetu")).trim();
    const resolvedHostName = (event.hostName || (isEn ? "Our Family" : "Familia yetu")).trim();

    const kipaimaraMode = getKipaimaraModeForEvent(event);
    const kipaimaraChurch = (event.smsTemplates?.kipaimaraChurchName || '').trim();
    const kipaimaraServiceDate = (event.smsTemplates?.kipaimaraServiceDate || '').trim();
    const kipaimaraServiceTime = (event.smsTemplates?.kipaimaraServiceTime || '').trim();
    const kipaimaraCandidate = (event.smsTemplates?.kipaimaraCandidateName || resolvedEventName).trim();
    const mentionPriorService = Boolean(event.smsTemplates?.kipaimaraMentionPriorService);

    const formatKipaimaraDate = (d: string) => {
      if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
        const [y, m, day] = d.split('-');
        return `${day}.${m}.${y}`;
      }
      return d;
    };

    const kipaimaraNote =
      kipaimaraMode === 'celebration_only' && mentionPriorService && kipaimaraServiceDate
        ? (isEn
            ? ` for the grace of Confirmation (service held on ${formatKipaimaraDate(kipaimaraServiceDate)})`
            : ` kwa neema ya Kipaimara (ibada iliyofanyika tar ${formatKipaimaraDate(kipaimaraServiceDate)})`)
        : '';

    let ratibaIbada = '';
    if (kipaimaraMode === 'same_day' && (kipaimaraChurch || kipaimaraServiceTime)) {
      ratibaIbada = isEn
        ? `Church Service: ${kipaimaraChurch || 'At Church'}${kipaimaraServiceTime ? ` (${kipaimaraServiceTime})` : ''}`
        : `Ibada Kanisani: ${kipaimaraChurch || 'Kanisani'}${kipaimaraServiceTime ? ` (${kipaimaraServiceTime})` : ''}`;
    } else if (kipaimaraMode === 'separate_dates' && (kipaimaraServiceDate || kipaimaraChurch || kipaimaraServiceTime)) {
      const formattedSvcDate = kipaimaraServiceDate ? formatKipaimaraDate(kipaimaraServiceDate) : '';
      ratibaIbada = isEn
        ? `Church Service: ${[formattedSvcDate, kipaimaraServiceTime, kipaimaraChurch].filter(Boolean).join(' • ')}`
        : `Ibada Kanisani: ${[formattedSvcDate, kipaimaraServiceTime, kipaimaraChurch].filter(Boolean).join(' • ')}`;
    }

    if (!ratibaIbada) {
      text = text.replace(/\n\{ratiba_ibada\}/g, '').replace(/\{ratiba_ibada\}\n/g, '');
    }

    const replacements: { [key: string]: string } = {
      '{mgeni}': g.name,
      '{name}': g.name,
      '{{1}}': g.name,
      '{1}': g.name,
      '{{name}}': g.name,
      '{guestName}': g.name,
      '{jina_la_mgeni}': g.name,
      '(jina_la_mgeni)': g.name,
      '(Jina la Mgeni)': g.name,
      '{Jina la Mgeni}': g.name,
      '(jina la mgeni)': g.name,
      '{jina la mgeni}': g.name,
      '{mwenyeji}': resolvedHostName,
      '{hostName}': resolvedHostName,
      '{host_name}': resolvedHostName,
      '{{2}}': resolvedHostName,
      '{2}': resolvedHostName,
      '{{host_name}}': resolvedHostName,
      '{sherehe}': resolvedEventName,
      '{event_name}': resolvedEventName,
      '{eventName}': resolvedEventName,
      '{eventTitle}': resolvedEventName,
      '{title}': resolvedEventName,
      '{tukio}': resolvedEventName,
      '{Tukio}': resolvedEventName,
      '(JINA LA SHEREHE)': resolvedEventName,
      '{JINA LA SHEREHE}': resolvedEventName,
      '(jina la sherehe)': resolvedEventName,
      '{jina la sherehe}': resolvedEventName,
      '{{3}}': resolvedEventName,
      '{3}': resolvedEventName,
      '{{event_name}}': resolvedEventName,
      '{tarehe}': formatEventDate(event.date) || "26.11.2026",
      '{date}': formatEventDate(event.date) || "26.11.2026",
      '{eventDate}': formatEventDate(event.date) || "26.11.2026",
      '(tarehe ya siku ya sherehe)': formatEventDate(event.date) || "26.11.2026",
      '{tarehe ya siku ya sherehe}': formatEventDate(event.date) || "26.11.2026",
      '{{4}}': formatEventDate(event.date) || "26.11.2026",
      '{4}': formatEventDate(event.date) || "26.11.2026",
      '{{date}}': formatEventDate(event.date) || "26.11.2026",
      '{muda}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{time}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{eventTime}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{{5}}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{5}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{{venue}}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{ukumbi}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{venue}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{eventHall}': event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")),
      '{mahali}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
      '{mahali_ukumbi}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
      '{location}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
      '{venueLocation}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
      '{{mahali}}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
      '{{6}}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{6}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{{time}}': formatEventTime(event.time || "12:00", formattedPeriod),
      '{vazi}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
      '{dressCode}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
      '{Link}': (messageType === 'thank-you' || (isSms && !forceAppendLink)) ? "" : appUrl,
      '{kiungo}': (messageType === 'thank-you' || (isSms && !forceAppendLink)) ? "" : appUrl,
      '{inviteUrl}': (messageType === 'thank-you' || (isSms && !forceAppendLink)) ? "" : appUrl,
      '{link_ramani}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{{link_ramani}}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{{location_link}}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{LINK_RAMANI}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{ramani}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{{ramani}}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{map_link}': (event.mapsLink && event.mapsLink.trim().length > 0) 
        ? (event.mapsLink.trim().startsWith('http') ? event.mapsLink.trim() : `https://${event.mapsLink.trim()}`) 
        : (event.coordinates && event.coordinates.trim().length > 0)
        ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
        : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent((event.eventHallName || event.name || 'Dar es Salaam') + ' Dar es Salaam')}`,
      '{namba_mwaliko}': g.code || "[Code]",
      '{card_number}': g.code || "[Code]",
      '{inviteCode}': g.code || "[Code]",
      '{{7}}': g.code || "[Code]",
      '{7}': g.code || "[Code]",
      '{{card_number}}': g.code || "[Code]",
      '{aina}': (!g.cardType || g.cardType === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType,
      '{card_type}': (!g.cardType || g.cardType === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType,
      '{{8}}': (!g.cardType || g.cardType === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType,
      '{8}': (!g.cardType || g.cardType === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType,
      '{{card_type}}': (!g.cardType || g.cardType === 'UNCLASSIFIED') ? 'WAKWE' : g.cardType,
      '{mwasiliano}': contacts,
      '{{contacts}}': contacts,
      '{{9}}': event.contact1Name || "",
      '{9}': event.contact1Name || "",
      '{{10}}': event.contact1 || "",
      '{10}': event.contact1 || "",
      '{{11}}': event.contact2Name || "",
      '{11}': event.contact2Name || "",
      '{{12}}': event.contact2 || "",
      '{12}': event.contact2 || "",
      '{contact_1_name}': event.contact1Name || "",
      '{contact_1_phone}': event.contact1 || "",
      '{contact_2_name}': event.contact2Name || "",
      '{contact_2_phone}': event.contact2 || "",
      '{{13}}': event.contact3Name || "",
      '{13}': event.contact3Name || "",
      '{{14}}': event.contact3 || "",
      '{14}': event.contact3 || "",
      '{ukumbi_kikao}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
      '{meetingVenue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
      '{meeting_venue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
      '{siku_kikao}': (meetingDay || 'Jumapili').trim(),
      '{meetingDay}': (meetingDay || 'Jumapili').trim(),
      '{meeting_day}': (meetingDay || 'Jumapili').trim(),
      '{tarehe_kikao}': (meetingDate || '22/11/2026').trim(),
      '{meetingDate}': (meetingDate || '22/11/2026').trim(),
      '{meeting_date}': (meetingDate || '22/11/2026').trim(),
      '{muda_kikao}': (meetingTime || 'saa 10:00 jioni').trim(),
      '{meetingTime}': (meetingTime || 'saa 10:00 jioni').trim(),
      '{meeting_time}': (meetingTime || 'saa 10:00 jioni').trim(),
      '{kipaimara_note}': kipaimaraNote,
      '{ratiba_ibada}': ratibaIbada,
      '{kanisa}': kipaimaraChurch,
      '{church}': kipaimaraChurch,
      '{tarehe_ibada}': kipaimaraServiceDate ? formatKipaimaraDate(kipaimaraServiceDate) : '',
      '{muda_ibada}': kipaimaraServiceTime,
      '{mkipaimara}': kipaimaraCandidate,
      '{contact_3_name}': event.contact3Name || "",
      '{contact_3_phone}': event.contact3 || ""
    };

    Object.keys(replacements).forEach(key => {
      text = text.split(key).join(replacements[key]);
    });

    // Clean up empty contact label if no contact numbers exist on the event
    if (!contacts) {
      text = text.replace(/^(Kwa mawasiliano|For inquiries):\s*$/gim, '');
    }

    // Clean up potential duplicate phrases if hostName or eventName already contains prefix words
    text = text.replace(/Familia\s+ya\s+Familia\s+ya/gi, 'Familia ya');
    text = text.replace(/Familia\s+ya\s+Familia\s+yetu/gi, 'Familia yetu');
    text = text.replace(/The\s+family\s+of\s+The\s+family\s+of/gi, 'The family of');
    text = text.replace(/The\s+family\s+of\s+Our\s+Family/gi, 'Our family');

    // Replace three or more consecutive newlines with two newlines to avoid huge gaps
    text = text.replace(/\n\s*\n\s*\n+/g, '\n\n').trim();
    
    // Clean up empty bulleted contact lines
    text = text.replace(/-\s*:\s*\n/g, '').replace(/-\s*:\s*$/g, '');
    
    // Additional cleanup for partial contact info:
    // 1. Remove trailing colons/dashes if phone is missing
    text = text.replace(/- ([^:\n]+)[:\-]\s*(\n|$)/g, '- $1$2');
    // 2. Remove leading colons/dashes if name is missing
    text = text.replace(/- \s*[:\-]\s*([^:\n]+)/g, '- $1');
    // 3. Fix weird double spacing or mixed punctuation
    text = text.replace(/- \s+/g, '- ');
    // 4. Remove empty lines in contact section if they became empty
    text = text.replace(/\n-\s*\n/g, '\n');

    let finalText = text
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/[–—]/g, '-')
      .replace(/[•●▪]/g, '*')
      .trim();

    if (isSms) {
      finalText = compactSmsToMax3Parts(finalText, MAX_SMS_3_PARTS_CHARS);
    }
    return finalText;
  };

  const cleanPhoneForWhatsapp = (phoneStr: string) => {
    if (!phoneStr) return "";
    let cleaned = phoneStr.replace(/\s+/g, '').replace(/[+\-]/g, '');
    if (cleaned.startsWith('0')) {
      cleaned = '255' + cleaned.substring(1);
    }
    if (!cleaned.startsWith('255') && cleaned.length === 9) {
      cleaned = '255' + cleaned;
    }
    return cleaned;
  };

  const [isDispatching, setIsDispatching] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const handleToggleWhatsAppStatus = (guestId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    const target = guests.find(g => g.id === guestId);
    if (!target) return;
    const isCurrentlyWa = isEligibleWhatsAppNumber(target.phone, target);
    const nextStatus = !isCurrentlyWa;

    const updated = guests.map(g => {
      if (g.id === guestId) {
        const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
        cf.noWhatsApp = nextStatus ? 'false' : 'true';
        return {
          ...g,
          hasWhatsApp: nextStatus,
          waStatusDetail: nextStatus ? 'Ipo WhatsApp' : 'Haipo WhatsApp (SMS Tu)',
          customFields: cf
        };
      }
      return g;
    });
    onUpdateGuests(updated);
    showToast(
      isEn 
        ? `WhatsApp status changed to ${nextStatus ? 'WhatsApp' : 'SMS Only'}.` 
        : `Namba imebadilishwa kuwa: ${nextStatus ? '🟢 WhatsApp' : '🚫 SMS Tu (Haina WA)'}.`, 
      "info"
    );

    // Call server to persist immediately
    fetch('/api/guest/toggle-whatsapp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        guestId,
        hasWhatsApp: nextStatus
      })
    }).catch(err => console.warn("Toggle WhatsApp API error:", err));
  };

  const handleSendSingle = (guestId: string, channel: 'sms' | 'whatsapp') => {
    console.log(`[Diagnostic] Single send triggered: guestId=${guestId}, channel=${channel}`);
    const target = guests.find(g => g.id === guestId);
    if (target) {
      if (channel === 'whatsapp' && !isEligibleWhatsAppNumber(target.phone, target)) {
        showToast(
          isEn 
            ? `Notice: ${target.name}'s phone (${target.phone}) is not on WhatsApp (SMS-Only). System redirected to standard SMS.` 
            : `Angalizo: Namba ya ${target.name} (${target.phone}) haiko WhatsApp (SMS Tu). Mfumo umeizuia kwenye WhatsApp na kuielekeza kwenye SMS ya kawaida.`,
          "info"
        );
        setModalError(null);
        setActiveSendTarget({ guest: target, channel: 'sms' });
        setCopySuccess(false);
        return;
      }
      setModalError(null);
      setActiveSendTarget({ guest: target, channel });
      setCopySuccess(false);
    } else {
      console.warn(`[Diagnostic] Guest not found for ID: ${guestId}`);
    }
  };

  const handleMarkManualSent = (guestId: string, channel: 'sms' | 'whatsapp') => {
    const updated = guests.map(g => {
      if (g.id === guestId) {
        const currentSmsCount = typeof g.smsCount === 'number' ? g.smsCount : (isStatusSent(g.smsStatus) ? 1 : 0);
        const currentWhatsappCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (isStatusSent(g.whatsappStatus) ? 1 : 0);
        return {
          ...g,
          smsStatus: channel === 'sms' ? 'Imetumia' as const : g.smsStatus,
          whatsappStatus: channel === 'whatsapp' ? 'Imetumia' as const : g.whatsappStatus,
          smsCount: channel === 'sms' ? currentSmsCount + 1 : currentSmsCount,
          whatsappCount: channel === 'whatsapp' ? currentWhatsappCount + 1 : currentWhatsappCount
        };
      }
      return g;
    });
    onUpdateGuests(updated);
    setActiveSendTarget(null);
  };

  const handleConfirmSent = async (guestId: string, channel: 'sms' | 'whatsapp') => {
    if (isDispatching) {
      console.log("[Diagnostic] Already dispatching, ignoring click.");
      return;
    }
    
    const target = guests.find(g => g.id === guestId);
    if (!target) {
      console.warn(`[Diagnostic] Target guest for confirmation not found: ${guestId}`);
      return;
    }

    console.log(`[Diagnostic] Confirm Sent: id=${guestId}, channel=${channel}`);
    setIsDispatching(true);
    
    try {
      const mainText = getGuestMessageText(target, channel === 'sms');
      const formattedScheduleTime = isScheduling && scheduleTime ? scheduleTime.replace('T', ' ') + ':00' : undefined;

      // Extract template params dynamically for official Meta WhatsApp template matching
      let templateParams: string[] | undefined = undefined;
      if (channel === 'whatsapp') {
        const rawTemplate = messageType === 'thank-you' 
          ? (language === 'en' ? thankYouTemplateEn : thankYouTemplateSw)
          : messageType === 'meeting'
          ? (language === 'en' ? meetingTemplateEn : meetingTemplateSw)
          : (messageType === 'reminder'
              ? (language === 'en' ? reminderTemplateEn : reminderTemplateSw)
              : (language === 'en' ? invitationTemplateEn : invitationTemplateSw));
        const currentOrigin = typeof window !== 'undefined' && !window.location.hostname.includes('europe-west2.run.app') && !window.location.hostname.includes('localhost') 
          ? window.location.origin 
          : 'https://eventcard.co.tz';
        const appUrl = `${currentOrigin}/?invite=${target.code || target.id}&eventId=${event.id}&lang=${language}`;
        const contacts = messageType === 'meeting'
          ? [event.contact1, event.contact2, event.contact3].filter(Boolean).join(', ')
          : [event.contact1, event.contact2, event.contact3].filter(Boolean).join('\n');

        const translatePeriod = (p: string | null | undefined, lang: string) => {
          if (!p) return lang === 'en' ? "Afternoon" : "Mchana";
          if (lang === 'en') {
            if (p === 'Asubuhi') return 'Morning';
            if (p === 'Mchana') return 'Afternoon';
            if (p === 'Jioni') return 'Evening';
            if (p === 'Usiku') return 'Night';
          }
          return p;
        };
        const formattedPeriod = translatePeriod(event.period, language);
        const isEn = language === 'en';
        const resolvedEventName = (event.title || event.name || (isEn ? "Our Event" : "Sherehe yetu")).trim();
        const resolvedHostName = (event.hostName || (isEn ? "Our Family" : "Familia yetu")).trim();
        const kMode = getKipaimaraModeForEvent(event);
        const kChurch = (event.smsTemplates?.kipaimaraChurchName || '').trim();
        const kSvcDate = (event.smsTemplates?.kipaimaraServiceDate || '').trim();
        const kSvcTime = (event.smsTemplates?.kipaimaraServiceTime || '').trim();
        const kMentionPrior = Boolean(event.smsTemplates?.kipaimaraMentionPriorService);
        const fmtKDate = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('.') : d);

        let metaEventName = resolvedEventName;
        if (checkIsKipaimaraEvent(event) && messageType === 'invitation') {
          if (kMode === 'celebration_only') {
            const base = /^(sherehe\s+ya|celebration)/i.test(resolvedEventName)
              ? resolvedEventName
              : (isEn ? `Confirmation Celebration of ${resolvedEventName}` : `Sherehe ya Pongezi ya ${resolvedEventName}`);
            metaEventName = kMentionPrior && kSvcDate
              ? `${base} (${isEn ? 'service on' : 'ibada tar'} ${fmtKDate(kSvcDate)})`
              : base;
          } else if (kMode === 'same_day' || kMode === 'separate_dates') {
            metaEventName = /^(ibada|confirmation)/i.test(resolvedEventName)
              ? resolvedEventName
              : (isEn ? `Confirmation Service & Celebration of ${resolvedEventName}` : `Ibada na Sherehe ya ${resolvedEventName}`);
          }
        }

        const baseVenueStr = event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
          ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
          : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe"));
        const metaVenueStr = (checkIsKipaimaraEvent(event) && messageType === 'invitation' && kMode !== 'celebration_only' && (kChurch || kSvcTime || kSvcDate))
          ? `${baseVenueStr} | ${isEn ? 'Service' : 'Ibada'}: ${[kMode === 'separate_dates' && kSvcDate ? fmtKDate(kSvcDate) : '', kSvcTime, kChurch].filter(Boolean).join(' ')}`
          : baseVenueStr;

        const replacements: { [key: string]: string } = {
          '{mgeni}': target.name,
          '{name}': target.name,
          '{{1}}': target.name,
          '{1}': target.name,
          '{{name}}': target.name,
          '{guestName}': target.name,
          '{jina_la_mgeni}': target.name,
          '(jina_la_mgeni)': target.name,
          '{mwenyeji}': resolvedHostName,
          '{hostName}': resolvedHostName,
          '{host_name}': resolvedHostName,
          '{{2}}': resolvedHostName,
          '{2}': resolvedHostName,
          '{{host_name}}': resolvedHostName,
          '{sherehe}': metaEventName,
          '{event_name}': metaEventName,
          '{eventName}': metaEventName,
          '{eventTitle}': metaEventName,
          '{title}': metaEventName,
          '{tukio}': metaEventName,
          '{Tukio}': metaEventName,
          '{{3}}': metaEventName,
          '{3}': metaEventName,
          '{{event_name}}': metaEventName,
          '{tarehe}': formatEventDate(event.date) || "26.11.2026",
          '{date}': formatEventDate(event.date) || "26.11.2026",
          '{eventDate}': formatEventDate(event.date) || "26.11.2026",
          '{{4}}': formatEventDate(event.date) || "26.11.2026",
          '{4}': formatEventDate(event.date) || "26.11.2026",
          '{{date}}': formatEventDate(event.date) || "26.11.2026",
          '{muda}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{time}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{eventTime}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{{5}}': metaVenueStr,
          '{5}': metaVenueStr,
          '{{venue}}': metaVenueStr,
          '{ukumbi}': metaVenueStr,
          '{venue}': metaVenueStr,
          '{eventHall}': metaVenueStr,
          '{mahali}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
          '{mahali_ukumbi}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
          '{location}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
          '{venueLocation}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
          '{{mahali}}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
          '{{6}}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{6}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{{time}}': formatEventTime(event.time || "12:00", formattedPeriod),
          '{vazi}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
          '{dressCode}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
          '{Link}': "",
          '{kiungo}': "",
          '{inviteUrl}': "",
          '{namba_mwaliko}': target.code || "[Code]",
          '{card_number}': target.code || "[Code]",
          '{inviteCode}': target.code || "[Code]",
          '{{7}}': target.code || "[Code]",
          '{7}': target.code || "[Code]",
          '{{card_number}}': target.code || "[Code]",
          '{aina}': (!target.cardType || target.cardType === 'UNCLASSIFIED') ? 'WAKWE' : target.cardType,
          '{card_type}': (!target.cardType || target.cardType === 'UNCLASSIFIED') ? 'WAKWE' : target.cardType,
          '{{8}}': (!target.cardType || target.cardType === 'UNCLASSIFIED') ? 'WAKWE' : target.cardType,
          '{8}': (!target.cardType || target.cardType === 'UNCLASSIFIED') ? 'WAKWE' : target.cardType,
          '{{card_type}}': (!target.cardType || target.cardType === 'UNCLASSIFIED') ? 'WAKWE' : target.cardType,
          '{mwasiliano}': contacts,
          '{{contacts}}': contacts,
          '{{9}}': event.contact1Name || "",
          '{9}': event.contact1Name || "",
          '{{10}}': event.contact1 || "",
          '{10}': event.contact1 || "",
          '{{11}}': event.contact2Name || "",
          '{11}': event.contact2Name || "",
          '{{12}}': event.contact2 || "",
          '{12}': event.contact2 || "",
          '{contact_1_name}': event.contact1Name || "",
          '{contact_1_phone}': event.contact1 || "",
          '{contact_2_name}': event.contact2Name || "",
          '{contact_2_phone}': event.contact2 || "",
          '{{13}}': event.contact3Name || "",
          '{13}': event.contact3Name || "",
          '{{14}}': event.contact3 || "",
          '{14}': event.contact3 || "",
          '{ukumbi_kikao}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
          '{meetingVenue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
          '{meeting_venue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
          '{siku_kikao}': (meetingDay || 'Jumapili').trim(),
          '{meetingDay}': (meetingDay || 'Jumapili').trim(),
          '{meeting_day}': (meetingDay || 'Jumapili').trim(),
          '{tarehe_kikao}': (meetingDate || '22/11/2026').trim(),
          '{meetingDate}': (meetingDate || '22/11/2026').trim(),
          '{meeting_date}': (meetingDate || '22/11/2026').trim(),
          '{muda_kikao}': (meetingTime || 'saa 10:00 jioni').trim(),
          '{meetingTime}': (meetingTime || 'saa 10:00 jioni').trim(),
          '{meeting_time}': (meetingTime || 'saa 10:00 jioni').trim(),
          '{contact_3_name}': event.contact3Name || "",
          '{contact_3_phone}': event.contact3 || ""
        };

        const regex = /\{\{[0-9]+\}\}|\{\{[a-zA-Z0-9_\-Hh]+\}\}|\{[a-zA-Z0-9_\-Hh]+\}/g;
        const matches = (rawTemplate.match(regex) || []).filter(match => {
          const lower = match.toLowerCase();
          return (
            !lower.includes('link') &&
            !lower.includes('kiungo') &&
            !lower.includes('url') &&
            !lower.includes('kipaimara_note') &&
            !lower.includes('ratiba_ibada') &&
            lower !== '{kanisa}' &&
            lower !== '{church}' &&
            lower !== '{tarehe_ibada}' &&
            lower !== '{muda_ibada}' &&
            lower !== '{mkipaimara}'
          );
        });
        templateParams = matches.map(match => {
          const val = replacements[match];
          return val !== undefined ? val : match;
        });
      }
      
      // Use the simulation or Gateway API
      let compatibleImageUrl = "";
      if (channel === 'whatsapp') {
        try {
          const qrCodeText = target.code || target.id;
          compatibleImageUrl = await generateGuestCardImage(
            event,
            settings,
            target.name,
            target.cardType || "DOUBLE",
            qrCodeText
          );
        } catch (err) {
          console.error("Failed to generate dynamic guest card image:", err);
          compatibleImageUrl = settings.imageUrl ? await convertWebPToJpeg(settings.imageUrl) : "";
        }
      }
      const res = await fetch('/api/send-sms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          guestId,
          eventId: event.id,
          phone: target.phone,
          text: mainText,
          channel,
          scheduleTime: formattedScheduleTime,
          templateParams,
          templateName: metaTemplateName || (messageType === 'thank-you' ? 'asante_kushiriki' : (messageType === 'meeting' ? 'kikao_cha_shughuli' : (messageType === 'reminder' ? 'ukumbusho' : 'mwaliko_wa_sherehe'))),
          imageUrl: channel === 'whatsapp' ? compatibleImageUrl : '',
          lang: language,
          msgType: messageType,
          messageType: messageType
        })
      });
      
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Utumaji kupitia gateway umeshindwa.");

      // Secondary link sending if explicitly requested
      if (channel === 'sms' && sendSmsLink) {
        const currentOrigin = typeof window !== 'undefined' ? window.location.origin : 'https://eventcard.co.tz';
        const appUrl = `${currentOrigin}/?invite=${target.code || target.id}&eventId=${event.id}&lang=${language}`;
        // Short delay between messages
        await new Promise(resolve => setTimeout(resolve, 800));
        await fetch('/api/send-sms', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            phone: target.phone,
            text: language === 'sw' ? `Pata kadi yako hapa: ${appUrl}` : `Get your card here: ${appUrl}`,
            channel: 'sms',
            scheduleTime: formattedScheduleTime
          })
        });
      }
      
      console.log(`[Diagnostic] API Success:`, data);

      // Update state
      const updated = guests.map(g => {
        if (g.id === guestId) {
          const actualChannel = data.usedChannel || channel;
          const currentSmsCount = typeof g.smsCount === 'number' ? g.smsCount : (isStatusSent(getGuestSmsStatus(g)) ? 1 : 0);
          const currentWhatsappCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (isStatusSent(getGuestWhatsappStatus(g)) ? 1 : 0);

          const isSmsSent = actualChannel === 'sms';
          const isWaSent = actualChannel === 'whatsapp';

          if (messageType === 'meeting') {
            const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
            if (isSmsSent) cf.meetingSmsStatus = 'Imetumia';
            if (isWaSent) cf.meetingWhatsappStatus = 'Imetumia';
            return {
              ...g,
              customFields: cf,
              meetingSmsStatus: isSmsSent ? ('Imetumia' as const) : ((g.meetingSmsStatus || g.customFields?.meetingSmsStatus || 'Sijatuma') as 'Sijatuma' | 'Inatuma' | 'Imetumia'),
              meetingWhatsappStatus: isWaSent ? ('Imetumia' as const) : ((g.meetingWhatsappStatus || g.customFields?.meetingWhatsappStatus || 'Sijatuma') as 'Sijatuma' | 'Inatuma' | 'Imetumia'),
              smsCount: isSmsSent ? currentSmsCount + 1 : currentSmsCount,
              whatsappCount: isWaSent ? currentWhatsappCount + 1 : currentWhatsappCount,
              lastSentChannel: actualChannel,
              lastSentLang: language
            };
          } else if (messageType === 'reminder') {
            return {
              ...g,
              reminderSmsStatus: isSmsSent ? ('Imetumia' as const) : (g.reminderSmsStatus || 'Sijatuma'),
              reminderWhatsappStatus: isWaSent ? ('Imetumia' as const) : (g.reminderWhatsappStatus || 'Sijatuma'),
              smsCount: isSmsSent ? currentSmsCount + 1 : currentSmsCount,
              whatsappCount: isWaSent ? currentWhatsappCount + 1 : currentWhatsappCount,
              lastSentChannel: actualChannel,
              lastSentLang: language
            };
          } else if (messageType === 'thank-you') {
            return {
              ...g,
              thankYouSmsStatus: isSmsSent ? ('Imetumia' as const) : (g.thankYouSmsStatus || 'Sijatuma'),
              thankYouWhatsappStatus: isWaSent ? ('Imetumia' as const) : (g.thankYouWhatsappStatus || 'Sijatuma'),
              smsCount: isSmsSent ? currentSmsCount + 1 : currentSmsCount,
              whatsappCount: isWaSent ? currentWhatsappCount + 1 : currentWhatsappCount,
              lastSentChannel: actualChannel,
              lastSentLang: language
            };
          } else {
            return {
              ...g,
              smsStatus: isSmsSent ? ('Imetumia' as const) : g.smsStatus,
              whatsappStatus: isWaSent ? ('Imetumia' as const) : g.whatsappStatus,
              invitationSmsStatus: isSmsSent ? ('Imetumia' as const) : (g.invitationSmsStatus || g.smsStatus),
              invitationWhatsappStatus: isWaSent ? ('Imetumia' as const) : (g.invitationWhatsappStatus || g.whatsappStatus),
              smsCount: isSmsSent ? currentSmsCount + 1 : currentSmsCount,
              whatsappCount: isWaSent ? currentWhatsappCount + 1 : currentWhatsappCount,
              lastSentChannel: actualChannel,
              lastSentLang: language
            };
          }
        }
        return g;
      });
      onUpdateGuests(updated);
      const dispChannel = data.usedChannel || channel;
      const failoverText = data.failoverAttempted ? ` (Failover to ${dispChannel.toUpperCase()})` : '';
      setSendLogs(prev => [
        `[${new Date().toLocaleTimeString()}] ✓ [${dispChannel.toUpperCase()}]${failoverText} Imekamilika kwa ${target.name}${formattedScheduleTime ? ' (Scheduled)' : ''}. ${data.batchId ? `Batch ID: ${data.batchId}` : `Gateway Info: ${data.log || 'Sawa'}`}`,
        ...prev
      ]);
      
      setActiveSendTarget(null);
    } catch (err: any) {
      console.error("[Diagnostic] Send Failure:", err);
      const errMsg = err.message || "Hitilafu katika utumaji wa ujumbe.";
      setModalError(errMsg);
      setToast({
        message: errMsg,
        type: 'error'
      });
      setSendLogs(prev => [
        `[${new Date().toLocaleTimeString()}] ✗ Imeshindwa kwa mgeni: ${target.name}. Sababu: ${errMsg}`,
        ...prev
      ]);
    } finally {
      setIsDispatching(false);
    }
  };

  const startBackgroundDispatch = async (channel: 'sms' | 'whatsapp', pendingGuests: Guest[]) => {
    setIsSendingAll(true);
    setSendingProgress(0);
    setSendLogs(prev => [`[INFO] Inatayarisha picha za kadi na mialiko ya kibinafsi kwa ajili ya wageni ${pendingGuests.length}...`, ...prev]);

    if (channel === 'whatsapp' && settings.imageUrl) {
      try {
        await preloadImage(settings.imageUrl);
      } catch (e) {
        console.warn("[SendMessages] Background image preload warning:", e);
      }
    }

    const tasks = [];
    let preparedCount = 0;

    for (const guest of pendingGuests) {
      const mainText = getGuestMessageText(guest, channel === 'sms');
      const currentOrigin = typeof window !== 'undefined' && !window.location.hostname.includes('europe-west2.run.app') && !window.location.hostname.includes('localhost') 
        ? window.location.origin 
        : 'https://eventcard.co.tz';
      const appUrl = `${currentOrigin}/?invite=${guest.code || guest.id}&eventId=${event.id}&lang=${language}`;

      let compatibleImageUrl = "";
      if (channel === 'whatsapp') {
        try {
          const qrCodeText = guest.code || guest.id;
          compatibleImageUrl = await generateGuestCardImage(
            event,
            settings,
            guest.name,
            guest.cardType || "DOUBLE",
            qrCodeText
          );
        } catch (err) {
          console.warn(`[SendMessages] Error generating dynamic card for guest ${guest.name}:`, err);
          compatibleImageUrl = "";
        }
      }

      let templateParams: string[] | undefined = undefined;
      const rawTemplate = messageType === 'thank-you' 
        ? (language === 'en' ? thankYouTemplateEn : thankYouTemplateSw)
        : messageType === 'meeting'
        ? (language === 'en' ? meetingTemplateEn : meetingTemplateSw)
        : (messageType === 'reminder'
            ? (language === 'en' ? reminderTemplateEn : reminderTemplateSw)
            : (language === 'en' ? invitationTemplateEn : invitationTemplateSw));
      const contacts = messageType === 'meeting'
        ? [event.contact1, event.contact2, event.contact3].filter(Boolean).join(', ')
        : [event.contact1, event.contact2, event.contact3].filter(Boolean).join('\n');

      const translatePeriod = (p: string | null | undefined, lang: string) => {
        if (!p) return lang === 'en' ? "Afternoon" : "Mchana";
        if (lang === 'en') {
          if (p === 'Asubuhi') return 'Morning';
          if (p === 'Mchana') return 'Afternoon';
          if (p === 'Jioni') return 'Evening';
          if (p === 'Usiku') return 'Night';
        }
        return p;
      };
      const formattedPeriod = translatePeriod(event.period, language);
      const isEn = language === 'en';
      const resolvedEventName = (event.title || event.name || (isEn ? "Our Event" : "Sherehe yetu")).trim();
      const resolvedHostName = (event.hostName || (isEn ? "Our Family" : "Familia yetu")).trim();
      const kModeBulk = getKipaimaraModeForEvent(event);
      const kChurchBulk = (event.smsTemplates?.kipaimaraChurchName || '').trim();
      const kSvcDateBulk = (event.smsTemplates?.kipaimaraServiceDate || '').trim();
      const kSvcTimeBulk = (event.smsTemplates?.kipaimaraServiceTime || '').trim();
      const kMentionPriorBulk = Boolean(event.smsTemplates?.kipaimaraMentionPriorService);
      const fmtKDateBulk = (d: string) => (/^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split('-').reverse().join('.') : d);

      let metaEventNameBulk = resolvedEventName;
      if (checkIsKipaimaraEvent(event) && messageType === 'invitation') {
        if (kModeBulk === 'celebration_only') {
          const base = /^(sherehe\s+ya|celebration)/i.test(resolvedEventName)
            ? resolvedEventName
            : (isEn ? `Confirmation Celebration of ${resolvedEventName}` : `Sherehe ya Pongezi ya ${resolvedEventName}`);
          metaEventNameBulk = kMentionPriorBulk && kSvcDateBulk
            ? `${base} (${isEn ? 'service on' : 'ibada tar'} ${fmtKDateBulk(kSvcDateBulk)})`
            : base;
        } else if (kModeBulk === 'same_day' || kModeBulk === 'separate_dates') {
          metaEventNameBulk = /^(ibada|confirmation)/i.test(resolvedEventName)
            ? resolvedEventName
            : (isEn ? `Confirmation Service & Celebration of ${resolvedEventName}` : `Ibada na Sherehe ya ${resolvedEventName}`);
        }
      }

      const baseVenueBulk = event.venueLocation && event.venueLocation.trim() && !event.eventHallName?.toLowerCase().includes(event.venueLocation.trim().toLowerCase())
        ? `${event.eventHallName || (isEn ? "Event Hall" : "Ukumbi wa Sherehe")} (${event.venueLocation.trim()})`
        : (event.eventHallName || event.venueLocation || (isEn ? "Event Hall" : "Ukumbi wa Sherehe"));
      const metaVenueBulk = (checkIsKipaimaraEvent(event) && messageType === 'invitation' && kModeBulk !== 'celebration_only' && (kChurchBulk || kSvcTimeBulk || kSvcDateBulk))
        ? `${baseVenueBulk} | ${isEn ? 'Service' : 'Ibada'}: ${[kModeBulk === 'separate_dates' && kSvcDateBulk ? fmtKDateBulk(kSvcDateBulk) : '', kSvcTimeBulk, kChurchBulk].filter(Boolean).join(' ')}`
        : baseVenueBulk;

      const replacements: { [key: string]: string } = {
        '{mgeni}': guest.name,
        '{name}': guest.name,
        '{{1}}': guest.name,
        '{1}': guest.name,
        '{{name}}': guest.name,
        '{guestName}': guest.name,
        '{jina_la_mgeni}': guest.name,
        '(jina_la_mgeni)': guest.name,
        '{mwenyeji}': resolvedHostName,
        '{hostName}': resolvedHostName,
        '{host_name}': resolvedHostName,
        '{{2}}': resolvedHostName,
        '{2}': resolvedHostName,
        '{{host_name}}': resolvedHostName,
        '{sherehe}': metaEventNameBulk,
        '{event_name}': metaEventNameBulk,
        '{eventName}': metaEventNameBulk,
        '{eventTitle}': metaEventNameBulk,
        '{title}': metaEventNameBulk,
        '{tukio}': metaEventNameBulk,
        '{Tukio}': metaEventNameBulk,
        '{{3}}': metaEventNameBulk,
        '{3}': metaEventNameBulk,
        '{{event_name}}': metaEventNameBulk,
        '{tarehe}': formatEventDate(event.date) || "26.11.2026",
        '{date}': formatEventDate(event.date) || "26.11.2026",
        '{eventDate}': formatEventDate(event.date) || "26.11.2026",
        '{{4}}': formatEventDate(event.date) || "26.11.2026",
        '{4}': formatEventDate(event.date) || "26.11.2026",
        '{{date}}': formatEventDate(event.date) || "26.11.2026",
        '{muda}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{time}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{eventTime}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{{5}}': metaVenueBulk,
        '{5}': metaVenueBulk,
        '{{venue}}': metaVenueBulk,
        '{ukumbi}': metaVenueBulk,
        '{venue}': metaVenueBulk,
        '{eventHall}': metaVenueBulk,
        '{mahali}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
        '{mahali_ukumbi}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
        '{location}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
        '{venueLocation}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
        '{{mahali}}': event.venueLocation || (isEn ? "Venue Location" : "Mahali pa Ukumbi"),
        '{{6}}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{6}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{{time}}': formatEventTime(event.time || "12:00", formattedPeriod),
        '{vazi}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
        '{dressCode}': event.dressCode || (isEn ? "Smart Casual" : "Vazi la Sherehe"),
        '{Link}': "",
        '{kiungo}': "",
        '{inviteUrl}': "",
        '{namba_mwaliko}': guest.code || "[Code]",
        '{card_number}': guest.code || "[Code]",
        '{inviteCode}': guest.code || "[Code]",
        '{{7}}': guest.code || "[Code]",
        '{7}': guest.code || "[Code]",
        '{{card_number}}': guest.code || "[Code]",
        '{aina}': (!guest.cardType || guest.cardType === 'UNCLASSIFIED') ? 'WAKWE' : guest.cardType,
        '{card_type}': (!guest.cardType || guest.cardType === 'UNCLASSIFIED') ? 'WAKWE' : guest.cardType,
        '{{8}}': (!guest.cardType || guest.cardType === 'UNCLASSIFIED') ? 'WAKWE' : guest.cardType,
        '{8}': (!guest.cardType || guest.cardType === 'UNCLASSIFIED') ? 'WAKWE' : guest.cardType,
        '{{card_type}}': (!guest.cardType || guest.cardType === 'UNCLASSIFIED') ? 'WAKWE' : guest.cardType,
        '{mwasiliano}': contacts,
        '{{contacts}}': contacts,
        '{{9}}': event.contact1Name || "",
        '{9}': event.contact1Name || "",
        '{{10}}': event.contact1 || "",
        '{10}': event.contact1 || "",
        '{{11}}': event.contact2Name || "",
        '{11}': event.contact2Name || "",
        '{{12}}': event.contact2 || "",
        '{12}': event.contact2 || "",
        '{contact_1_name}': event.contact1Name || "",
        '{contact_1_phone}': event.contact1 || "",
        '{contact_2_name}': event.contact2Name || "",
        '{contact_2_phone}': event.contact2 || "",
        '{{13}}': event.contact3Name || "",
        '{13}': event.contact3Name || "",
        '{{14}}': event.contact3 || "",
        '{14}': event.contact3 || "",
        '{ukumbi_kikao}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
        '{meetingVenue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
        '{meeting_venue}': (meetingVenue || 'Kimara Korogwe Resort Pub').trim(),
        '{siku_kikao}': (meetingDay || 'Jumapili').trim(),
        '{meetingDay}': (meetingDay || 'Jumapili').trim(),
        '{meeting_day}': (meetingDay || 'Jumapili').trim(),
        '{tarehe_kikao}': (meetingDate || '22/11/2026').trim(),
        '{meetingDate}': (meetingDate || '22/11/2026').trim(),
        '{meeting_date}': (meetingDate || '22/11/2026').trim(),
        '{muda_kikao}': (meetingTime || 'saa 10:00 jioni').trim(),
        '{meetingTime}': (meetingTime || 'saa 10:00 jioni').trim(),
        '{meeting_time}': (meetingTime || 'saa 10:00 jioni').trim(),
        '{contact_3_name}': event.contact3Name || "",
        '{contact_3_phone}': event.contact3 || ""
      };

      const regex = /\{\{[0-9]+\}\}|\{\{[a-zA-Z0-9_\-Hh]+\}\}|\{[a-zA-Z0-9_\-Hh]+\}/g;
      const matches = (rawTemplate.match(regex) || []).filter(match => {
        const lower = match.toLowerCase();
        return (
          !lower.includes('link') &&
          !lower.includes('kiungo') &&
          !lower.includes('url') &&
          !lower.includes('kipaimara_note') &&
          !lower.includes('ratiba_ibada') &&
          lower !== '{kanisa}' &&
          lower !== '{church}' &&
          lower !== '{tarehe_ibada}' &&
          lower !== '{muda_ibada}' &&
          lower !== '{mkipaimara}'
        );
      });
      templateParams = matches.map(match => {
        const val = replacements[match];
        return val !== undefined ? val : match;
      });

      tasks.push({
        guestId: guest.id,
        phone: guest.phone,
        text: mainText,
        templateParams: templateParams,
        templateName: metaTemplateName || (messageType === 'thank-you' ? 'asante_kushiriki' : (messageType === 'meeting' ? 'kikao_cha_shughuli' : (messageType === 'reminder' ? 'ukumbusho' : 'mwaliko_wa_sherehe'))),
        imageUrl: channel === 'whatsapp' ? compatibleImageUrl : '',
        lang: language,
        messageType: messageType
      });

      preparedCount++;
      setSendingProgress(Math.round((preparedCount / pendingGuests.length) * 35));
    }

    if (tasks.length === 0) {
      setIsSendingAll(false);
      setSendingProgress(100);
      showToast(isEn ? "No valid tasks to send." : "Hakuna kazi yoyote ya kutuma.", "info");
      return;
    }

    const BATCH_SIZE = channel === 'whatsapp' ? 5 : 20;

    if (sendMethod === 'direct') {
      const totalBatches = Math.ceil(tasks.length / BATCH_SIZE);
      setSendLogs(prev => [`[INFO] Inatuma mialiko ${tasks.length} kwa mafungu ${totalBatches} (Njia ya Moja kwa Moja)...`, ...prev]);
      
      let totalDelivered = 0;
      let totalFailed = 0;
      let latestUpdatedGuests: any[] | null = null;
      let anyErrorOccurred = false;

      try {
        for (let b = 0; b < tasks.length; b += BATCH_SIZE) {
          const batchNum = Math.floor(b / BATCH_SIZE) + 1;
          const chunk = tasks.slice(b, b + BATCH_SIZE);
          
          setSendLogs(prev => [`[INFO] Inatuma fungu ${batchNum}/${totalBatches} (Wageni ${chunk.length})...`, ...prev]);

          try {
            const directRes = await fetch('/api/queue/send-direct', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                eventId: event.id,
                channel: channel,
                tasks: chunk
              })
            });

            const responseText = await directRes.text();
            let responseData: any = {};
            try {
              responseData = JSON.parse(responseText);
            } catch (parseErr) {
              if (directRes.status === 413) {
                throw new Error(`Data ya fungu ${batchNum} imezidi ukubwa unaoruhusiwa (Status: 413 Payload Too Large).`);
              }
              throw new Error(`Mwitikio wa Server sio wa JSON (Status: ${directRes.status} ${directRes.statusText || 'Hitilafu'}).`);
            }

            if (!directRes.ok) {
              throw new Error(responseData.error || responseData.message || `Fungu ${batchNum} limeshindwa kutumwa.`);
            }

            totalDelivered += (typeof responseData.deliveredCount === 'number' ? responseData.deliveredCount : chunk.length);
            totalFailed += (typeof responseData.failedCount === 'number' ? responseData.failedCount : 0);

            if (responseData.logs && Array.isArray(responseData.logs)) {
              setSendLogs(prev => [...responseData.logs.slice().reverse(), ...prev]);
            }

            if (Array.isArray(responseData.updatedGuests)) {
              latestUpdatedGuests = responseData.updatedGuests;
            }

            const currentSent = Math.min(b + BATCH_SIZE, tasks.length);
            setSendingProgress(35 + Math.round((currentSent / tasks.length) * 65));
          } catch (batchErr: any) {
            anyErrorOccurred = true;
            console.error(`Direct Send Batch ${batchNum} Failed:`, batchErr);
            totalFailed += chunk.length;
            setSendLogs(prev => [`[ERROR] Fungu ${batchNum}/${totalBatches} limeshindwa: ${batchErr.message}`, ...prev]);
          }

          // Small delay between batches to ensure network buffer drain
          if (b + BATCH_SIZE < tasks.length) {
            await new Promise(r => setTimeout(r, 200));
          }
        }

        // Sync guest list from server's updatedGuests or /api/guests without regressing local state
        if (latestUpdatedGuests && onUpdateGuests) {
          onUpdateGuests(latestUpdatedGuests, "Marekebisho baada ya utumaji wa moja kwa moja", true);
        } else if (onUpdateGuests) {
          fetch('/api/guests')
            .then(r => r.json())
            .then(data => {
              if (Array.isArray(data)) {
                onUpdateGuests(data, "Marekebisho baada ya utumaji wa moja kwa moja", true);
              }
            })
            .catch(err => console.error("Error refreshing guests:", err));
        }

        showToast(
          isEn 
            ? `Successfully sent to ${totalDelivered} guests. Failed for ${totalFailed} guests.` 
            : `Ujumbe umetumwa: ${totalDelivered} wamepokea kikamilifu, ${totalFailed} wameshindikana.`, 
          totalDelivered > 0 ? 'success' : 'error'
        );
      } catch (err: any) {
        console.error("Direct Send Overall Failed:", err);
        showToast("Hitilafu wakati wa utumaji: " + err.message, "error");
        setSendLogs(prev => [`[ERROR] Hitilafu ya utumaji: ${err.message}`, ...prev]);
      } finally {
        setIsSendingAll(false);
        setSendingProgress(100);
      }
      return;
    }

    // Queue method: send in chunks of BATCH_SIZE
    const totalQueueBatches = Math.ceil(tasks.length / BATCH_SIZE);
    setSendLogs(prev => [`[INFO] Inatuma mialiko ${tasks.length} kwenye Foleni ya Server kwa mafungu ${totalQueueBatches}...`, ...prev]);

    let createdJobId = '';
    try {
      for (let b = 0; b < tasks.length; b += BATCH_SIZE) {
        const batchNum = Math.floor(b / BATCH_SIZE) + 1;
        const chunk = tasks.slice(b, b + BATCH_SIZE);

        const queueRes = await fetch('/api/queue/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            eventId: event.id,
            channel: channel,
            tasks: chunk,
            jobId: createdJobId || undefined
          })
        });

        const responseText = await queueRes.text();
        let responseData: any = {};
        try {
          responseData = JSON.parse(responseText);
        } catch (parseErr) {
          if (queueRes.status === 413) {
            throw new Error(`Data ya fungu ${batchNum} imezidi ukubwa wa seva (Status: 413 Payload Too Large).`);
          }
          throw new Error(`Mwitikio wa Server sio wa JSON (Status: ${queueRes.status} ${queueRes.statusText || 'Hitilafu'}).`);
        }

        if (!queueRes.ok) {
          throw new Error(responseData.error || responseData.message || `Mchakato wa kujiunga na foleni umeshindwa kwa fungu ${batchNum}.`);
        }

        if (responseData.job?.id) {
          createdJobId = responseData.job.id;
        }

        const currentEnqueued = Math.min(b + BATCH_SIZE, tasks.length);
        setSendingProgress(35 + Math.round((currentEnqueued / tasks.length) * 65));

        if (b + BATCH_SIZE < tasks.length) {
          await new Promise(r => setTimeout(r, 150));
        }
      }

      setSendLogs(prev => [
        `[SUCCESS] ✓ Kazi imeanza kutekelezwa background! ID ya kazi: ${createdJobId}`,
        `[INFO] Unaweza kuendelea kutumia mfumo au kufunga kivinjari na utumaji utaendelea background.`,
        ...prev
      ]);
      fetchQueueJobs();
      showToast(isEn ? `Dispatch started for ${tasks.length} guests!` : `Utumaji wa wageni ${tasks.length} umeanza kwenye foleni!`, 'success');
    } catch (err: any) {
      console.error("Queue Submission Failed:", err);
      showToast("Imeshindwa kutuma kazi ya foleni: " + err.message, "error");
      setSendLogs(prev => [`[ERROR] Hitilafu: ${err.message}`, ...prev]);
    } finally {
      setIsSendingAll(false);
      setSendingProgress(100);
    }
  };

  const handleSendAll = async (targetChannel?: 'sms' | 'whatsapp') => {
    if (isSendingAll || isBatchSending) return;
    const channel: 'sms' | 'whatsapp' = targetChannel || (gatewaySettings.provider === 'whatsapp' ? 'whatsapp' : 'sms');
    
    if (filteredGuests.length === 0) {
      showToast(isEn ? "No guests in current list to send messages to." : "Samahani, hakuna wageni katika orodha ya sasa wa kutumiwa ujumbe huu.", "info");
      return;
    }

    // Exclude guests who do not have WhatsApp when channel is WhatsApp
    const availableForChannel = channel === 'whatsapp'
      ? filteredGuests.filter(g => isEligibleWhatsAppNumber(g.phone, g))
      : filteredGuests;

    const excludedNoWaCount = channel === 'whatsapp'
      ? filteredGuests.length - availableForChannel.length
      : 0;

    if (channel === 'whatsapp' && availableForChannel.length === 0) {
      showToast(
        isEn
          ? `All ${filteredGuests.length} selected guests are marked as SMS-Only (No WhatsApp). Please select SMS channel instead.`
          : `Wageni wote ${filteredGuests.length} waliochaguliwa hawana WhatsApp (wamewekwa SMS Tu). Tafadhali chagua kutuma kwa SMS ya kawaida badala yake.`,
        "info"
      );
      return;
    }

    const pendingGuests = availableForChannel.filter(g => {
      if (channel === 'whatsapp') {
        return !isStatusSent(getGuestWhatsappStatus(g));
      } else {
        return !isStatusSent(getGuestSmsStatus(g));
      }
    });
    
    let targetGuests = pendingGuests;
    let isResendingAll = false;

    if (pendingGuests.length === 0) {
      targetGuests = availableForChannel;
      isResendingAll = true;
    }

    const formattedScheduleTime = isScheduling && scheduleTime ? scheduleTime.replace('T', ' ') + ':00' : undefined;

    const noWaNote = excludedNoWaCount > 0 
      ? (isEn 
          ? `\n\n⚠️ ${excludedNoWaCount} guest(s) without WhatsApp have been automatically excluded from this WhatsApp delivery.` 
          : `\n\n⚠️ Wageni ${excludedNoWaCount} ambao hawana WhatsApp wametengwa kiotomatiki na hawajawekwa kwenye foleni ya WhatsApp (wanahitaji SMS ya kawaida).`)
      : '';

    const confirmMsg = (isResendingAll
      ? (isEn
          ? `All ${targetGuests.length} guests in this list show messages already sent for this category. Do you want to resend ${channel.toUpperCase()} messages to ALL ${targetGuests.length} guests again?`
          : `Wageni wote ${targetGuests.length} walio kwenye orodha hii wanaonyesha wameshatumiwa ujumbe wa kundi hili (${messageType}) tayari. Je, unataka kuwatumia tena ujumbe wa ${channel.toUpperCase()} wageni wote ${targetGuests.length}?`)
      : (isEn
          ? `Are you sure you want to dispatch ${messageType} messages to ${targetGuests.length} guests via ${channel.toUpperCase()}${formattedScheduleTime ? ' scheduled for ' + formattedScheduleTime : ''}?`
          : `Je, una uhakika unataka kutuma mialiko/meseji za ${messageType} kwa wageni ${targetGuests.length} kupitia ${channel.toUpperCase()}${formattedScheduleTime ? ' kwa muda ' + formattedScheduleTime : ''}?`)) + noWaNote;

    setConfirmModalConfig({
      isOpen: true,
      title: isEn ? `Dispatch ${channel.toUpperCase()} Messages` : `Tuma Meseji za ${channel.toUpperCase()}`,
      message: confirmMsg,
      confirmText: isEn ? "Yes, Send Now" : "Ndiyo, Tuma Sasa",
      previewText: targetGuests[0] ? getGuestMessageText(targetGuests[0], channel === 'sms', channel === 'whatsapp' || sendSmsLink) : undefined,
      onConfirm: () => {
        setConfirmModalConfig(prev => ({ ...prev, isOpen: false }));
        startBackgroundDispatch(channel, targetGuests);
      }
    });
  };

  const handleResetSMS = () => {
    const listToReset = filteredGuests.length > 0 ? filteredGuests : guests;
    if (listToReset.length === 0) {
      showToast(isEn ? "No guests in current list to reset." : "Hakuna wageni katika orodha ya sasa wa kufanya reset.", "info");
      return;
    }
    
    const targetIds = new Set(listToReset.map(g => g.id));
    const reset = guests.map(g => {
      if (targetIds.has(g.id)) {
        if (messageType === 'meeting') {
          const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
          cf.meetingSmsStatus = 'Sijatuma';
          return { ...g, customFields: cf, meetingSmsStatus: 'Sijatuma' as const };
        } else if (messageType === 'reminder') {
          return { ...g, reminderSmsStatus: 'Sijatuma' as const };
        } else if (messageType === 'thank-you') {
          return { ...g, thankYouSmsStatus: 'Sijatuma' as const };
        } else {
          return { ...g, smsStatus: 'Sijatuma' as const, invitationSmsStatus: 'Sijatuma' as const, smsCount: 0 };
        }
      }
      return g;
    });
    
    onUpdateGuests(reset, `Amefuta hali ya SMS (${messageType}) kwa wageni ${listToReset.length}`);
    setSendLogs(prev => [`[${new Date().toLocaleTimeString()}] ↺ Hali ya SMS imefutwa (${messageType}) kwa wageni ${listToReset.length}`, ...prev]);
    
    showToast(
      isEn 
        ? `✓ SMS status reset to 'Pending' for ${listToReset.length} guests successfully!`
        : `✓ Hali ya SMS pekee imefutwa na kurudishwa kuwa 'Sijatuma' kwa wageni ${listToReset.length} kwa mafanikio!`,
      'success'
    );
  };

  const handleResetWhatsApp = () => {
    const listToReset = filteredGuests.length > 0 ? filteredGuests : guests;
    if (listToReset.length === 0) {
      showToast(isEn ? "No guests in current list to reset." : "Hakuna wageni katika orodha ya sasa wa kufanya reset.", "info");
      return;
    }
    
    const targetIds = new Set(listToReset.map(g => g.id));
    const reset = guests.map(g => {
      if (targetIds.has(g.id)) {
        if (messageType === 'meeting') {
          const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
          cf.meetingWhatsappStatus = 'Sijatuma';
          return { ...g, customFields: cf, meetingWhatsappStatus: 'Sijatuma' as const };
        } else if (messageType === 'reminder') {
          return { ...g, reminderWhatsappStatus: 'Sijatuma' as const };
        } else if (messageType === 'thank-you') {
          return { ...g, thankYouWhatsappStatus: 'Sijatuma' as const };
        } else {
          return { ...g, whatsappStatus: 'Sijatuma' as const, invitationWhatsappStatus: 'Sijatuma' as const, whatsappCount: 0 };
        }
      }
      return g;
    });
    
    onUpdateGuests(reset, `Amefuta hali ya WhatsApp (${messageType}) kwa wageni ${listToReset.length}`);
    setSendLogs(prev => [`[${new Date().toLocaleTimeString()}] ↺ Hali ya WhatsApp imefutwa (${messageType}) kwa wageni ${listToReset.length}`, ...prev]);
    
    showToast(
      isEn 
        ? `✓ WhatsApp status reset to 'Pending' for ${listToReset.length} guests successfully!`
        : `✓ Hali ya WhatsApp pekee imefutwa na kurudishwa kuwa 'Sijatuma' kwa wageni ${listToReset.length} kwa mafanikio!`,
      'success'
    );
  };

  const handleReset = () => {
    const listToReset = filteredGuests.length > 0 ? filteredGuests : guests;
    if (listToReset.length === 0) {
      showToast(isEn ? "No guests in current list to reset." : "Hakuna wageni katika orodha ya sasa wa kufanya reset.", "info");
      return;
    }
    
    const targetIds = new Set(listToReset.map(g => g.id));
    const reset = guests.map(g => {
      if (targetIds.has(g.id)) {
        if (messageType === 'meeting') {
          const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
          cf.meetingSmsStatus = 'Sijatuma';
          cf.meetingWhatsappStatus = 'Sijatuma';
          return { ...g, customFields: cf, meetingSmsStatus: 'Sijatuma' as const, meetingWhatsappStatus: 'Sijatuma' as const };
        } else if (messageType === 'reminder') {
          return { ...g, reminderSmsStatus: 'Sijatuma' as const, reminderWhatsappStatus: 'Sijatuma' as const };
        } else if (messageType === 'thank-you') {
          return { ...g, thankYouSmsStatus: 'Sijatuma' as const, thankYouWhatsappStatus: 'Sijatuma' as const };
        } else {
          return {
            ...g,
            smsStatus: 'Sijatuma' as const,
            whatsappStatus: 'Sijatuma' as const,
            invitationSmsStatus: 'Sijatuma' as const,
            invitationWhatsappStatus: 'Sijatuma' as const,
            smsCount: 0,
            whatsappCount: 0
          };
        }
      }
      return g;
    });
    
    onUpdateGuests(reset, `Amefuta hali zote za SMS na WhatsApp (${messageType}) kwa wageni ${listToReset.length}`);
    setSendLogs([]);
    setSendingProgress(0);
    
    showToast(
      isEn 
        ? `✓ SMS & WhatsApp statuses reset for ${listToReset.length} guests successfully!`
        : `✓ Hali za SMS na WhatsApp zimefutwa na kurudishwa kuwa 'Sijatuma' kwa wageni ${listToReset.length} kwa mafanikio!`,
      'success'
    );
  };

  const renderDeliveryIndicator = (g: Guest) => {
    // Collect what has been successfully delivered for active messageType
    const deliveries: { channel: 'whatsapp' | 'sms'; lang: string }[] = [];

    if (isStatusSent(getGuestWhatsappStatus(g))) {
      deliveries.push({
        channel: 'whatsapp',
        lang: g.lastSentLang || language || 'sw'
      });
    }
    if (isStatusSent(getGuestSmsStatus(g))) {
      deliveries.push({
        channel: 'sms',
        lang: g.lastSentLang || language || 'sw'
      });
    }

    if (deliveries.length === 0) return null;

    return (
      <div className="flex flex-wrap gap-1.5 mt-1.5">
        {deliveries.map((del, i) => {
          const isWa = del.channel === 'whatsapp';
          const langDisplay = String(del.lang).toUpperCase() === 'EN' ? 'EN' : 'SW';
          return (
            <span
              key={i}
              className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[9px] font-extrabold border ${
                isWa 
                  ? 'bg-teal-500/10 text-teal-400 border-teal-500/20' 
                  : 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
              }`}
              title={isWa ? `Iliyofanikiwa kupitia WhatsApp (${langDisplay})` : `Iliyofanikiwa kupitia SMS (${langDisplay})`}
            >
              {isWa ? (
                // WhatsApp Icon SVG (compact and matching lucide stroke size)
                <svg className="w-2.5 h-2.5 fill-current" viewBox="0 0 24 24">
                  <path d="M12.003 2c-5.522 0-9.997 4.477-9.997 9.997 0 1.764.459 3.483 1.332 5.017L2 22l5.127-1.345a9.96 9.96 0 0 0 4.877 1.28c5.522 0 9.997-4.477 9.997-9.997 0-5.52-4.475-9.938-9.998-9.938zm5.952 14.175c-.26.732-1.517 1.345-2.094 1.41-.577.065-1.127.276-3.615-.756-3.136-1.301-5.127-4.477-5.29-4.688-.163-.211-1.301-1.731-1.301-3.308 0-1.577.829-2.35 1.122-2.659.293-.309.65-.39.862-.39s.423.016.602.024c.187.008.439-.073.691.537.26.634.894 2.18.976 2.342.081.163.138.35.024.577-.114.228-.171.366-.341.569-.171.203-.358.455-.512.61-.171.171-.35.358-.154.699.195.341.87 1.431 1.862 2.31 1.277 1.127 2.35 1.477 2.684 1.639.333.163.529.138.724-.089.195-.228.837-.976 1.065-1.309.228-.333.455-.276.764-.163.309.114 1.959.927 2.293 1.097s.561.26.642.407c.082.146.082.846-.178 1.578z" />
                </svg>
              ) : (
                // SMS Mail/Message Icon SVG
                <svg className="w-2.5 h-2.5 stroke-current fill-none" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z" />
                  <polyline points="22,6 12,13 2,6" />
                </svg>
              )}
              <span className="capitalize">{del.channel}</span>
              <span className="text-slate-500 font-normal">|</span>
              <span className="text-[8px] font-bold tracking-wider">{langDisplay}</span>
            </span>
          );
        })}
      </div>
    );
  };

  return (
    <div className="backdrop-blur-xl bg-white/5 border border-white/10 rounded-[1.75rem] p-6 sm:p-8 space-y-6 font-sans text-xs text-white" id="send-messages-container">
      
      {/* Header Panel */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-white/10 pb-5">
        <div>
          <h2 className="text-lg font-bold text-white tracking-tight flex items-center gap-2">
            <Send className="w-5 h-5 text-blue-400 animate-pulse" />
            <span>{isEn ? "Dispatch Cards & Reminders (Messages)" : "Sambaza Kadi na Vikumbusho (Messages)"}</span>
          </h2>
          <p className="text-slate-350 mt-0.5">
            {isEn ? "Dispatch invitations or reminders to guests via SMS or WhatsApp." : "Tuma mialiko au vikumbusho kwa wageni kwa SMS au WhatsApp."}
          </p>
        </div>

        <div className="flex gap-2 self-start sm:self-auto font-semibold flex-wrap items-center">
          {gatewaySettings.provider !== 'simulation' && gatewaySettings.senderId && (
            <div className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-[10px] font-bold ${
              gatewaySettings.senderIdStatus === 'approved' 
                ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' 
                : gatewaySettings.senderIdStatus === 'pending'
                  ? 'bg-amber-500/10 text-amber-400 border-amber-500/20 animate-pulse'
                  : 'bg-rose-500/10 text-rose-400 border-rose-500/20'
            }`}>
              <span className="w-1.5 h-1.5 rounded-full bg-current" />
              <span>{gatewaySettings.senderId}: {
                gatewaySettings.senderIdStatus === 'approved' ? (isEn ? 'APPROVED' : 'IMETHIBITISHWA') :
                gatewaySettings.senderIdStatus === 'pending' ? (isEn ? 'PENDING...' : 'INAHAKIKIWA...') : (isEn ? 'REJECTED' : 'IMEKATALIWA')
              }</span>
            </div>
          )}

          {filteredGuests.length > 0 && (
            <div className="flex items-center space-x-1.5 bg-white/5 p-1 rounded-xl border border-white/10">
              <button
                onClick={handleResetSMS}
                className="text-blue-300 bg-blue-500/10 hover:bg-blue-500/20 border border-blue-500/20 px-2.5 py-1.5 rounded-lg transition flex items-center gap-1 font-bold text-xs cursor-pointer"
                title={isEn ? "Reset SMS status only for filtered guests" : "Futa hali ya SMS pekee na kurudisha Sijatuma"}
              >
                <RefreshCw className="w-3.5 h-3.5 text-blue-400" />
                <span>{isEn ? "Reset SMS" : "Reset SMS Pekee"}</span>
              </button>

              <button
                onClick={handleResetWhatsApp}
                className="text-emerald-300 bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/20 px-2.5 py-1.5 rounded-lg transition flex items-center gap-1 font-bold text-xs cursor-pointer"
                title={isEn ? "Reset WhatsApp status only for filtered guests" : "Futa hali ya WhatsApp pekee na kurudisha Sijatuma"}
              >
                <RefreshCw className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isEn ? "Reset WA" : "Reset WA Pekee"}</span>
              </button>

              <button
                onClick={handleReset}
                className="text-slate-400 hover:text-slate-200 hover:bg-white/10 px-2 py-1.5 rounded-lg transition flex items-center gap-1 font-bold text-xs cursor-pointer"
                title={isEn ? "Reset both SMS and WhatsApp" : "Futa hali zote mbili (SMS na WA)"}
              >
                <span>{isEn ? "Reset All" : "Reset Zote"}</span>
              </button>
            </div>
          )}

          {/* Choice of dispatching strategy: Direct (Uwalemi style) vs Queue (Background Queue) */}
          <div className="flex items-center space-x-1 border border-white/10 bg-white/5 rounded-xl p-0.5">
            <button
              onClick={() => setSendMethod('direct')}
              className={`px-2.5 py-1 text-[10px] rounded-lg transition-all font-bold cursor-pointer flex items-center gap-1 ${
                sendMethod === 'direct'
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm font-extrabold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title={isEn ? "Send directly (Uwalemi style, very reliable, real-time results)" : "Tuma Moja kwa Moja (Njia ya UWALEMI - thabiti na haraka)"}
            >
              <Zap className="w-3 h-3 text-amber-400" />
              <span>Njia ya UWALEMI</span>
            </button>
            <button
              onClick={() => setSendMethod('queue')}
              className={`px-2.5 py-1 text-[10px] rounded-lg transition-all font-bold cursor-pointer flex items-center gap-1 ${
                sendMethod === 'queue'
                  ? 'bg-gradient-to-r from-blue-600 to-indigo-600 text-white shadow-sm font-extrabold'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
              title={isEn ? "Queue in background (useful for hundreds of messages)" : "Tuma kwa Foleni (Njia ya Background)"}
            >
              <Clock className="w-3 h-3 text-blue-400" />
              <span>Njia ya Foleni</span>
            </button>
          </div>

          <div className="flex items-center space-x-2 border border-white/10 bg-white/5 rounded-xl px-2 py-1">
            <label className="text-[10px] text-slate-300 font-bold flex items-center gap-1 cursor-pointer">
              <input 
                type="checkbox" 
                checked={isScheduling} 
                onChange={(e) => setIsScheduling(e.target.checked)} 
                className="w-3 h-3 rounded"
              />
              Schedule
            </label>
            {isScheduling && (
              <input
                type="datetime-local"
                value={scheduleTime}
                onChange={(e) => setScheduleTime(e.target.value)}
                className="bg-[#070b13] border border-white/10 text-slate-200 text-[10px] rounded px-2 py-1 outline-none"
              />
            )}
          </div>

          {/* Preview Message Modal Button */}
          <button
            type="button"
            onClick={() => {
              const currentG = (guests.length > 0 ? guests[Math.min(Math.max(0, previewGuestIndex), guests.length - 1)] : null) || guests[0] || null;
              if (currentG) {
                setPreviewModalGuest(currentG);
                setPreviewModalChannel(previewChannel);
              } else {
                showToast(isEn ? "No guests registered yet to preview." : "Hakuna wageni waliosajiliwa bado kwa ajili ya kuhakiki.", "info");
              }
            }}
            disabled={guests.length === 0}
            className="bg-slate-800/90 hover:bg-slate-700/90 text-blue-200 border border-blue-500/30 hover:border-blue-400/60 px-3.5 py-2 rounded-xl transition flex items-center gap-1.5 font-bold shadow-md text-xs cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
            title={isEn ? "Preview formatted SMS or WhatsApp message for any guest before sending" : "Hakiki muundo halisi wa SMS au WhatsApp kwa mgeni kabla ya kutuma"}
          >
            <Eye className="w-3.5 h-3.5 text-blue-400" />
            <span>{isEn ? "Preview Message" : "Hakiki Ujumbe (Preview)"}</span>
          </button>

          {/* Bulk SMS Button */}
          <button
            onClick={() => handleSendAll('sms')}
            disabled={isSendingAll || filteredGuests.length === 0}
            className="bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white px-3.5 py-2 rounded-xl transition flex items-center gap-1.5 font-bold shadow-md hover:shadow-blue-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs cursor-pointer"
            title={isEn ? `Send SMS ${messageType} to all guests` : `Tuma SMS za ${messageType === 'meeting' ? 'Kikao cha Shughuli' : messageType === 'reminder' ? 'Ukumbusho' : messageType === 'thank-you' ? 'Shukrani' : 'Mialiko'} kwa wageni wote`}
          >
            <Smartphone className="w-3.5 h-3.5 text-blue-200" />
            <span>
              {isSendingAll 
                ? (isEn ? 'Sending...' : 'Inatuma...') 
                : messageType === 'meeting'
                ? (isEn ? 'Send Meeting Reminder (SMS)' : 'Tuma Kikao kwa Wote (SMS)')
                : messageType === 'reminder'
                ? (isEn ? 'Send All Reminders (SMS)' : 'Tuma Ukumbusho kwa Wote (SMS)')
                : messageType === 'thank-you'
                ? (isEn ? 'Send All Thank You (SMS)' : 'Tuma Shukrani kwa Wote (SMS)')
                : (isEn ? 'Send All SMS' : 'Tuma SMS kwa Wote')}
            </span>
            {filteredGuests.filter(g => !isStatusSent(getGuestSmsStatus(g))).length > 0 && (
              <span className="ml-1 bg-white/20 text-white text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold">
                {filteredGuests.filter(g => !isStatusSent(getGuestSmsStatus(g))).length}
              </span>
            )}
          </button>

          {/* Bulk WhatsApp Button */}
          <button
            onClick={() => handleSendAll('whatsapp')}
            disabled={isSendingAll || filteredGuests.length === 0}
            className="bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white px-3.5 py-2 rounded-xl transition flex items-center gap-1.5 font-bold shadow-md hover:shadow-emerald-500/20 disabled:opacity-40 disabled:cursor-not-allowed text-xs cursor-pointer"
            title={isEn ? `Send WhatsApp ${messageType} to all guests` : `Tuma WhatsApp za ${messageType === 'meeting' ? 'Kikao cha Shughuli' : messageType === 'reminder' ? 'Ukumbusho' : messageType === 'thank-you' ? 'Shukrani' : 'Mialiko'} kwa wageni wote`}
          >
            <MessageSquare className="w-3.5 h-3.5 text-emerald-200" />
            <span>
              {isSendingAll 
                ? (isEn ? 'Sending...' : 'Inatuma...') 
                : messageType === 'meeting'
                ? (isEn ? 'Send Meeting Reminder (WA)' : 'Tuma Kikao kwa Wote (WA)')
                : messageType === 'reminder'
                ? (isEn ? 'Send All Reminders (WA)' : 'Tuma Ukumbusho kwa Wote (WA)')
                : messageType === 'thank-you'
                ? (isEn ? 'Send All Thank You (WA)' : 'Tuma Shukrani kwa Wote (WA)')
                : (isEn ? 'Send All WhatsApp' : 'Tuma WhatsApp kwa Wote')}
            </span>
            {filteredGuests.filter(g => !isStatusSent(getGuestWhatsappStatus(g))).length > 0 && (
              <span className="ml-1 bg-white/20 text-white text-[10px] font-mono px-1.5 py-0.2 rounded-full font-bold">
                {filteredGuests.filter(g => !isStatusSent(getGuestWhatsappStatus(g))).length}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Message Type Selector */}
      <div className="flex flex-col space-y-3 border-b border-white/10 pb-4">
        <div className="flex flex-wrap items-center gap-2">
          {[
            { id: 'invitation', label: language === 'en' ? 'Invitations' : 'Mialiko' },
            { id: 'meeting', label: language === 'en' ? 'Activity Meeting' : 'Kikao cha Shughuli' },
            { id: 'reminder', label: language === 'en' ? 'Day of Event Reminder' : 'Ukumbusho (Siku ya Sherehe)' },
            { id: 'thank-you', label: language === 'en' ? 'Thank You' : 'Shukrani' }
          ].map(tab => (
            <button
              key={tab.id}
              onClick={() => setMessageType(tab.id as any)}
              className={`px-4 py-2 rounded-xl text-xs font-bold transition flex items-center space-x-2 cursor-pointer ${
                messageType === tab.id 
                  ? (tab.id === 'meeting' ? 'bg-indigo-600 text-white shadow-lg' : 'bg-blue-600 text-white shadow-lg')
                  : 'text-slate-400 hover:bg-white/5 border border-transparent'
              }`}
            >
              <span>{tab.label}</span>
            </button>
          ))}
        </div>

        {messageType === 'meeting' && (
          <div className="flex items-center justify-between gap-2 bg-indigo-500/10 px-3 py-2 rounded-xl border border-indigo-500/20 text-[11px] text-indigo-200">
            <span>
              {language === 'en'
                ? `Target Audience: All ${filteredGuests.length} invited guests. Meeting variables update all previews automatically.`
                : `Walengwa: Wageni Wote Waalikwa (${filteredGuests.length}). Badilisha Ukumbi, Siku, Tarehe au Muda hapa chini kwa kila kikao kipya.`}
            </span>
          </div>
        )}

        {messageType === 'thank-you' && (
          <div className="flex items-center space-x-2 bg-white/5 p-2 rounded-xl border border-white/10 w-full sm:w-auto overflow-x-auto">
            <span className="text-xs text-slate-400 font-medium px-2 whitespace-nowrap">
              {language === 'en' ? 'Filter by:' : 'Chuja kwa:'}
            </span>
            {[
              { id: 'attended', label: language === 'en' ? 'Attended Guests' : 'Walioshiriki Kwenye Kadi' },
              { id: 'confirmed', label: language === 'en' ? 'Confirmed RSVP' : 'Waliothibitisha (Atahudhuria)' },
              { id: 'all', label: language === 'en' ? 'All Invited' : 'Wote Walioalikwa' }
            ].map(filter => (
              <button
                key={filter.id}
                onClick={() => setThankYouAudience(filter.id as any)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition whitespace-nowrap cursor-pointer ${
                  thankYouAudience === filter.id
                    ? 'bg-blue-500/20 text-blue-400 border border-blue-500/30'
                    : 'text-slate-400 hover:bg-white/5 border border-transparent'
                }`}
              >
                {filter.label}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Numerical Sending Metrics cards wrapper */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        
        <div className="backdrop-blur-md bg-white/5 border border-white/10 rounded-2xl p-4 text-center">
          <p className="text-[9px] uppercase font-mono tracking-wider text-slate-400 font-bold">Wageni Waliobakia</p>
          <p className="text-2xl font-extrabold text-white mt-1">{countPending}</p>
        </div>

        <div className="backdrop-blur-md bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 text-center">
          <p className="text-[9px] uppercase font-mono tracking-wider text-emerald-300 font-bold">Imetuma SMS</p>
          <p className="text-2xl font-extrabold text-emerald-400 mt-1">{countSmsSent}</p>
        </div>

        <div className="backdrop-blur-md bg-teal-500/10 border border-teal-500/20 rounded-2xl p-4 text-center">
          <p className="text-[9px] uppercase font-mono tracking-wider text-teal-300 font-bold">Imetuma WhatsApp</p>
          <p className="text-2xl font-extrabold text-teal-400 mt-1">{countWhatsappSent}</p>
        </div>

        <div className="backdrop-blur-md bg-blue-500/10 border border-blue-500/20 rounded-2xl p-4 text-center">
          <p className="text-[9px] uppercase font-mono tracking-wider text-blue-300 font-bold">Jumla Iliyotekelezwa</p>
          <p className="text-2xl font-extrabold text-blue-400 mt-1">
            {guests.length > 0 ? Math.round(((guests.length - countPending) / guests.length) * 100) : 0}%
          </p>
        </div>

      </div>

      {/* Background Queue Jobs Monitor */}
      {queueJobs.length > 0 && (
        <div className="backdrop-blur-md bg-slate-900/60 border border-white/10 rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between border-b border-white/5 pb-2.5">
            <div className="flex items-center gap-2">
              <RefreshCw className={`w-4 h-4 text-blue-400 ${activeJob ? 'animate-spin' : ''}`} />
              <h3 className="text-sm font-bold text-white">Mchakato wa Kutuma Background (Queue)</h3>
            </div>
            <span className="text-[10px] bg-blue-500/20 text-blue-300 font-bold px-2 py-0.5 rounded font-mono">
              Foleni: {queueJobs.filter(j => j.status === 'pending' || j.status === 'running').length} Active
            </span>
          </div>

          <div className="space-y-3">
            {queueJobs.slice(0, 3).map((job) => {
              const pct = job.total > 0 ? Math.round((job.processed / job.total) * 100) : 0;
              const isJobRunning = job.status === 'running';
              const isJobPending = job.status === 'pending';
              const isJobPaused = job.status === 'paused';
              const isJobFailed = job.status === 'failed';
              const isJobCompleted = job.status === 'completed';

              let statusColor = 'text-slate-400';
              let statusBg = 'bg-slate-500/10 border-slate-500/20';
              let statusText = job.status;

              if (isJobRunning) {
                statusColor = 'text-blue-400';
                statusBg = 'bg-blue-500/10 border-blue-500/20';
                statusText = 'Inatuma...';
              } else if (isJobPending) {
                statusColor = 'text-amber-400';
                statusBg = 'bg-amber-500/10 border-amber-500/20';
                statusText = 'Inasubiri...';
              } else if (isJobPaused) {
                statusColor = 'text-zinc-400 animate-pulse';
                statusBg = 'bg-zinc-500/15 border-zinc-500/20';
                statusText = 'Imesitishwa';
              } else if (isJobFailed) {
                statusColor = 'text-rose-400';
                statusBg = 'bg-rose-500/10 border-rose-500/20';
                statusText = 'Iliyoshindikana';
              } else if (isJobCompleted) {
                statusColor = 'text-emerald-400';
                statusBg = 'bg-emerald-500/10 border-emerald-500/20';
                statusText = 'Imekamilika';
              }

              return (
                <div key={job.id} className="p-3.5 rounded-xl border border-white/5 bg-slate-950/40 space-y-2.5">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[10px] text-slate-500 select-all font-bold">#{job.id.substring(0, 8)}</span>
                      <span className="text-slate-400 capitalize font-medium">{job.channel.toUpperCase()} Dispatch</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`text-[10px] px-2 py-0.5 rounded-full border ${statusBg} ${statusColor} font-bold font-mono`}>
                        {statusText}
                      </span>
                      <span className="font-mono text-slate-300 font-bold">{job.processed}/{job.total} ({pct}%)</span>
                    </div>
                  </div>

                  <div className="w-full bg-white/5 h-2 rounded-full overflow-hidden relative border border-white/5">
                    <div 
                      className={`h-full transition-all duration-500 ${
                        isJobCompleted ? 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.4)]' :
                        isJobFailed ? 'bg-rose-500' :
                        isJobPaused ? 'bg-zinc-400' : 'bg-gradient-to-r from-blue-500 to-purple-500 shadow-[0_0_8px_rgba(59,130,246,0.4)]'
                      }`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>

                  {/* Job Logs Preview if Running */}
                  {isJobRunning && job.logs && job.logs.length > 0 && (
                    <div className="bg-black/40 rounded-lg p-2.5 font-mono text-[9.5px] text-slate-300 h-16 overflow-y-auto space-y-0.5 border border-white/5 scrollbar-thin">
                      {job.logs.slice(-3).reverse().map((log: string, lIdx: number) => (
                        <div key={lIdx} className={log.includes('✓') ? 'text-emerald-400' : log.includes('✗') ? 'text-rose-400 animate-pulse' : 'text-slate-300'}>
                          {log}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Actions Bar */}
                  <div className="flex items-center justify-between gap-2 border-t border-white/5 pt-2 text-[10.5px]">
                    <div className="text-slate-500 font-mono text-[9px]">
                      {new Date(job.created_at).toLocaleTimeString()}
                    </div>
                    <div className="flex items-center gap-1.5">
                      {(isJobRunning || isJobPending) && (
                        <button
                          onClick={() => handleControlQueue(job.id, 'pause')}
                          className="px-2.5 py-1 bg-zinc-500/10 hover:bg-zinc-500/20 text-zinc-300 border border-zinc-500/20 rounded-md transition font-medium cursor-pointer text-[10px]"
                        >
                          Sitisha
                        </button>
                      )}
                      {isJobPaused && (
                        <button
                          onClick={() => handleControlQueue(job.id, 'resume')}
                          className="px-2.5 py-1 bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 border border-blue-500/20 rounded-md transition font-medium cursor-pointer text-[10px]"
                        >
                          Endeleza
                        </button>
                      )}
                      {(isJobRunning || isJobPending || isJobPaused) && (
                        <button
                          onClick={() => handleControlQueue(job.id, 'cancel')}
                          className="px-2.5 py-1 bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 border border-rose-500/20 rounded-md transition font-medium cursor-pointer text-[10px]"
                        >
                          Futa/Sitisha
                        </button>
                      )}
                      {(isJobCompleted || isJobFailed) && (
                        <button
                          onClick={() => handleControlQueue(job.id, 'clear')}
                          className="px-2.5 py-1 bg-white/5 hover:bg-white/10 text-slate-400 hover:text-white rounded-md transition font-medium cursor-pointer text-[10px]"
                        >
                          Safi
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Progress tracker inside sending state */}
      {(isSendingAll || isBatchSending) && (
        <div className="bg-white/5 border border-white/10 rounded-2xl p-5 space-y-3.5 text-xs">
          <div className="flex justify-between items-center font-semibold text-white">
            <div className="flex items-center gap-2">
              <RefreshCw className={`w-4 h-4 text-blue-400 ${isBatchSending ? 'animate-spin' : ''}`} />
              <span>{isBatchSending ? 'Inatuma Batch ya Meseji API...' : 'Inasambaza Kadi za Mialiko kwa Wingi...'}</span>
            </div>
            {!isBatchSending && (
              <span className="font-mono text-blue-400">{sendingProgress}% ({currentSendingIndex}/{guests.length})</span>
            )}
            {isBatchSending && (
              <span className="font-mono text-amber-400 animate-pulse italic">Processing Batch...</span>
            )}
          </div>
          
          <div className="w-full bg-white/10 h-2.5 rounded-full overflow-hidden relative">
            {isBatchSending ? (
              <motion.div 
                className="absolute inset-0 bg-gradient-to-r from-transparent via-blue-500 to-transparent w-1/2 h-full opacity-70"
                animate={{ x: ['-100%', '200%'] }}
                transition={{ duration: 1.5, repeat: Infinity, ease: 'linear' }}
              />
            ) : (
              <div 
                className="bg-gradient-to-r from-blue-500 to-purple-500 h-full transition-all duration-300 shadow-[0_0_10px_rgba(59,130,246,0.5)]"
                style={{ width: `${sendingProgress}%` }}
              />
            )}
          </div>
          
          {isBatchSending && (
            <div className="flex items-center gap-2 text-[10px] text-slate-400">
              <AlertCircle className="w-3 h-3 text-amber-500" />
              <span>Tafadhali usifunge dirisha hili hadi mwitikio wa Batch ID upatikane kutoka kwa Meseji API.</span>
            </div>
          )}
          
          {!isBatchSending && (
            <p className="text-[10px] text-slate-400 italic">Mchakato unatumia simulation ya API kufikisha mialiko yenye picha binafsi ya kadi na nambari ya siri ya QR.</p>
          )}
        </div>
      )}

      {/* Success Feedback for Batch */}
      {lastBatchId && !isBatchSending && (
        <motion.div 
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className="bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-4 flex items-center justify-between"
        >
          <div className="flex items-center gap-3">
            <div className="p-2 bg-emerald-500/20 rounded-xl text-emerald-400">
              <CheckCircle className="w-5 h-5" />
            </div>
            <div>
              <p className="text-sm font-bold text-emerald-400">Batch Imewasilishwa kwa Mafanikio!</p>
              <p className="text-[10px] text-emerald-300/70 font-mono">BATCH ID: <span className="bg-emerald-500/20 px-1.5 py-0.5 rounded select-all font-bold">{lastBatchId}</span></p>
            </div>
          </div>
          <button 
            onClick={() => setLastBatchId(null)}
            className="p-1 hover:bg-white/5 rounded-lg text-slate-400"
          >
            <X className="w-4 h-4" />
          </button>
        </motion.div>
      )}

      {/* Template Editor Section */}
      <div className="backdrop-blur-md bg-white/5 border border-white/10 rounded-2xl p-5 sm:p-6 space-y-4" id="template-editor-box">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-white/5 pb-3">
          <div className="flex items-center space-x-2">
            <MessageCircle className="w-5 h-5 text-blue-400" />
            <div>
              <h3 className="text-sm font-bold text-white">
                {messageType === 'thank-you' 
                  ? 'Hariri Muundo wa Shukrani (Edit Thank You Template)' 
                  : messageType === 'meeting'
                  ? 'Hariri Ukumbusho wa Kikao cha Shughuli (Activity Meeting Reminder)'
                  : messageType === 'reminder'
                  ? 'Hariri Ukumbusho wa Siku ya Sherehe (Day of Event Reminder)'
                  : 'Hariri Muundo wa Mwaliko (Edit Invitation Template)'}
              </h3>
              <p className="text-[10px] text-slate-400">
                {messageType === 'thank-you'
                  ? 'Badilisha maandishi ya shukrani yatakayotumwa kwa kila mgeni.'
                  : messageType === 'meeting'
                  ? 'Weka taarifa za kikao (Ukumbi, Siku, Tarehe, Muda) na ujumbe utajazwa kiotomatiki kwa wageni wote waalikwa.'
                  : messageType === 'reminder'
                  ? 'Badilisha ujumbe wa kukumbusha wageni siku ya sherehe kutohau kadi zao.'
                  : 'Badilisha maandishi ya mwaliko yatakayotumwa kwa kila mgeni kwa kutumia mifano ya mabano dynamic.'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 self-start sm:self-auto">
            <button
              type="button"
              onClick={() => handleSaveTemplate()}
              disabled={isTemplateSaving}
              className={`text-[10px] border px-2.5 py-1.5 rounded-lg transition font-mono flex items-center gap-1 cursor-pointer font-bold ${
                templateSavedSuccess 
                  ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' 
                  : 'bg-blue-600 hover:bg-blue-700 text-white border-transparent'
              }`}
            >
              <CheckCircle className={`w-3 h-3 ${isTemplateSaving ? 'animate-spin' : ''}`} />
              {isTemplateSaving ? 'Inahifadhi...' : templateSavedSuccess ? 'Imehifadhiwa!' : 'Hifadhi Muundo (Save)'}
            </button>
            <button
              type="button"
              onClick={handleResetTemplate}
              className="text-[10px] text-slate-400 hover:text-white border border-white/10 hover:bg-white/5 px-2.5 py-1.5 rounded-lg transition font-mono flex items-center gap-1 cursor-pointer"
            >
              <RefreshCw className="w-3 text-slate-400" />
              Rudisha ya Msingi (Default)
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Editor Area */}
          <div className="space-y-3">
            {/* Quick Mode Indicator & Banner */}
            {messageType === 'thank-you' ? (
              <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-emerald-300">
                  <CheckCircle className="w-4 h-4 shrink-0 text-emerald-400" />
                  <span className="font-semibold text-[11.5px]">Ujumbe Rasmi wa Shukrani & Tangazo la Kadi za Kidijitali (0653578184)</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setThankYouTemplateSw(defaultThankYouSwText);
                    setThankYouTemplateEn(defaultThankYouEnText);
                    if (event?.id) {
                      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_sw`, defaultThankYouSwText);
                      safeLocalStorage.setItem(`kadi_thanks_template_${event.id}_en`, defaultThankYouEnText);
                    }
                    safeLocalStorage.setItem('kadi_thanks_template_sw', defaultThankYouSwText);
                    safeLocalStorage.setItem('kadi_thanks_template_en', defaultThankYouEnText);
                    if (onUpdateEvent && event) {
                      onUpdateEvent({
                        ...event,
                        smsTemplates: {
                          ...(event.smsTemplates || {}),
                          generalThanksSw: defaultThankYouSwText,
                          generalThanksEn: defaultThankYouEnText,
                          thanks1Sw: defaultThankYouSwText,
                          thanks2Sw: defaultThankYouSwText
                        }
                      });
                    }
                    setTemplateSavedSuccess(true);
                    setTimeout(() => setTemplateSavedSuccess(false), 2000);
                  }}
                  className="text-[10px] px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-lg transition shrink-0 cursor-pointer shadow-sm"
                >
                  Weka Upya Ujumbe Huu
                </button>
              </div>
            ) : messageType === 'meeting' ? (
              <div className="space-y-3">
                <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 text-indigo-300">
                    <Clock className="w-4 h-4 shrink-0 text-indigo-400" />
                    <span className="font-semibold text-[11.5px]">SMS ya Kukumbusha Vikao vya Shughuli (Variables za Kikao)</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setMeetingTemplateSw(defaultMeetingSwText);
                      setMeetingTemplateEn(defaultMeetingEnText);
                      handleSaveTemplate({
                        meetingTemplateSw: defaultMeetingSwText,
                        meetingTemplateEn: defaultMeetingEnText
                      });
                    }}
                    className="text-[10px] px-2.5 py-1 bg-indigo-600 hover:bg-indigo-700 text-white font-bold rounded-lg transition shrink-0 cursor-pointer shadow-sm"
                  >
                    Weka Ujumbe Rasmi wa Kikao
                  </button>
                </div>

                {/* Editable Meeting Variables */}
                <div className="bg-slate-950/60 border border-indigo-500/20 rounded-xl p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono uppercase tracking-wider font-bold text-indigo-300">
                      Taarifa za Kikao (Meeting Variables)
                    </span>
                    <span className="text-[9.5px] text-slate-400">
                      Hubadilisha {'{ukumbi_kikao}'}, {'{siku_kikao}'}, {'{tarehe_kikao}'}, {'{muda_kikao}'}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div className="space-y-1">
                      <label htmlFor="inp-meeting-venue" className="text-[10px] text-slate-400 font-semibold block">
                        Ukumbi wa Kikao (<span className="text-indigo-400 font-mono">{'{ukumbi_kikao}'}</span>)
                      </label>
                      <input
                        id="inp-meeting-venue"
                        type="text"
                        value={meetingVenue}
                        onChange={(e) => setMeetingVenue(e.target.value)}
                        onBlur={() => handleSaveTemplate()}
                        placeholder="Mf. Kimara Korogwe Resort Pub"
                        className="w-full bg-[#070b13] border border-white/10 focus:border-indigo-500 rounded-lg px-2.5 py-1.5 text-white text-[11px] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="inp-meeting-day" className="text-[10px] text-slate-400 font-semibold block">
                        Siku ya Kikao (<span className="text-indigo-400 font-mono">{'{siku_kikao}'}</span>)
                      </label>
                      <input
                        id="inp-meeting-day"
                        type="text"
                        value={meetingDay}
                        onChange={(e) => setMeetingDay(e.target.value)}
                        onBlur={() => handleSaveTemplate()}
                        placeholder="Mf. Jumapili"
                        className="w-full bg-[#070b13] border border-white/10 focus:border-indigo-500 rounded-lg px-2.5 py-1.5 text-white text-[11px] focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="inp-meeting-date" className="text-[10px] text-slate-400 font-semibold block">
                        Tarehe ya Kikao (<span className="text-indigo-400 font-mono">{'{tarehe_kikao}'}</span>)
                      </label>
                      <input
                        id="inp-meeting-date"
                        type="text"
                        value={meetingDate}
                        onChange={(e) => setMeetingDate(e.target.value)}
                        onBlur={() => handleSaveTemplate()}
                        placeholder="Mf. 22/11/2026"
                        className="w-full bg-[#070b13] border border-white/10 focus:border-indigo-500 rounded-lg px-2.5 py-1.5 text-white text-[11px] font-mono focus:outline-none"
                      />
                    </div>
                    <div className="space-y-1">
                      <label htmlFor="inp-meeting-time" className="text-[10px] text-slate-400 font-semibold block">
                        Muda wa Kikao (<span className="text-indigo-400 font-mono">{'{muda_kikao}'}</span>)
                      </label>
                      <input
                        id="inp-meeting-time"
                        type="text"
                        value={meetingTime}
                        onChange={(e) => setMeetingTime(e.target.value)}
                        onBlur={() => handleSaveTemplate()}
                        placeholder="Mf. saa 10:00 jioni"
                        className="w-full bg-[#070b13] border border-white/10 focus:border-indigo-500 rounded-lg px-2.5 py-1.5 text-white text-[11px] focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              </div>
            ) : messageType === 'reminder' ? (
              <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-amber-300">
                  <Clock className="w-4 h-4 shrink-0 text-amber-400" />
                  <span className="font-semibold text-[11.5px]">SMS ya Ukumbusho Siku ya Sherehe (Event Day Reminder)</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    const exactUserSms = `Habari ndugu {name},

Tunapenda kukukumbusha kuhusu kuhudhuria katika {event_name} itakayofanyika LEO tarehe {date}. Tafadhali usisahau kadi yako ya mwaliko! Ukipata changamoto yoyote kuhusu kadi usisite kuwasiliana nasi.

Asante - EVENT CARD`;
                    setReminderTemplateSw(exactUserSms);
                    setReminderTemplateEn(exactUserSms);
                    safeLocalStorage.setItem('kadi_reminder_template_sw', exactUserSms);
                    safeLocalStorage.setItem('kadi_reminder_template_en', exactUserSms);
                    if (event?.id) {
                      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_sw`, exactUserSms);
                      safeLocalStorage.setItem(`kadi_reminder_template_${event.id}_en`, exactUserSms);
                    }
                    setTemplateSavedSuccess(true);
                    setTimeout(() => setTemplateSavedSuccess(false), 2000);
                  }}
                  className="text-[10px] px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white font-bold rounded-lg transition shrink-0 cursor-pointer shadow-sm"
                >
                  Weka Ujumbe Huu Rasmi
                </button>
              </div>
            ) : (
              <div className="bg-blue-500/10 border border-blue-500/30 rounded-xl p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-blue-300">
                  <MessageSquare className="w-4 h-4 shrink-0 text-blue-400" />
                  <span className="text-[11px]">Ujumbe wa Mwaliko unajaza majina na taarifa za tukio kiotomatiki.</span>
                </div>
                <button
                  type="button"
                  onClick={() => setMessageType('reminder')}
                  className="text-[10px] px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded-lg transition shrink-0 cursor-pointer"
                >
                  Badili kwenda Ukumbusho →
                </button>
              </div>
            )}

            <div className="flex flex-wrap justify-between items-center gap-2">
              <label htmlFor="message-template-textarea" className="text-[10px] uppercase font-mono tracking-wider font-bold text-slate-400">
                {messageType === 'thank-you' ? 'Ujumbe wa Shukrani (Andika hapa)' : messageType === 'meeting' ? 'Ujumbe wa Kikao cha Shughuli (Andika hapa)' : messageType === 'reminder' ? 'Ujumbe wa Ukumbusho Siku ya Sherehe (Andika hapa)' : 'Ujumbe wa Mwaliko (Andika hapa)'}
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const cleaned = convertHardcodedNamesToPlaceholders(activeTemplateValue);
                    setActiveTemplateValue(cleaned);
                    setTemplateSavedSuccess(true);
                    setTimeout(() => setTemplateSavedSuccess(false), 2000);
                  }}
                  className="text-[9.5px] px-2 py-0.5 bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 rounded-lg font-mono flex items-center gap-1 transition cursor-pointer"
                  title="Badilisha majina halisi (k.m. Manase na Winfrida, Samuel Mlay) kuwa vigezo vya {hostName} na {eventName} ili viweze kujazwa kiotomatiki kwa sherehe yoyote"
                >
                  <span>✨</span> Geuza Majina Kuwa Vigezo ({'{hostName}'}, {'{eventName}'})
                </button>
                <span className="text-[9px] text-[#10b981] font-bold font-mono">● Auto-saves to storage</span>
              </div>
            </div>
            
            <textarea
              id="message-template-textarea"
              value={activeTemplateValue}
              onChange={(e) => setActiveTemplateValue(e.target.value)}
              onBlur={() => handleSaveTemplate()}
              rows={7}
              className={`w-full bg-[#070b13] border rounded-xl p-3 text-white font-mono text-[11px] focus:outline-none focus:ring-2 leading-relaxed resize-y scrollbar-thin select-all ${
                activeTemplateValue.length > 1600 
                  ? 'border-amber-500/60 focus:ring-amber-500/40 focus:border-amber-500' 
                  : 'border-white/10 focus:ring-blue-500/40 focus:border-blue-500/60'
              }`}
              placeholder={messageType === 'thank-you' ? "Andika ujumbe wa shukrani..." : messageType === 'meeting' ? "Andika ujumbe wa kukumbusha kikao..." : "Andika mwaliko wako wa mgeni..."}
            />

            {/* SMS Length & 3-SMS Sender ID Limit Counter Indicator */}
            {(() => {
              const { charLen, smsParts, isWithin3Parts } = getSmsStats(activeTemplateValue);
              const isOverLimit = !isWithin3Parts;
              return (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between text-[10px] font-mono gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`px-2 py-0.5 rounded-md font-bold ${
                        isOverLimit
                          ? 'bg-amber-500/20 text-amber-300 border border-amber-500/30'
                          : 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30'
                      }`}>
                        {charLen} / {MAX_SMS_3_PARTS_CHARS} Herufi
                      </span>
                      <span className={`font-bold ${smsParts <= 3 ? 'text-emerald-400' : 'text-amber-400'}`}>
                        (SMS {smsParts} / 3 Max Sender ID)
                      </span>
                      {isOverLimit && (
                        <button
                          type="button"
                          onClick={() => setActiveTemplateValue(compactSmsToMax3Parts(activeTemplateValue, MAX_SMS_3_PARTS_CHARS))}
                          className="px-2 py-0.5 rounded-md bg-blue-600 hover:bg-blue-500 text-white text-[9.5px] font-bold transition cursor-pointer"
                        >
                          {isEn ? 'Shorten to 3 SMS' : 'Fupisha ziwe 3 SMS'}
                        </button>
                      )}
                    </div>
                    {isOverLimit ? (
                      <span className="text-amber-400 font-bold flex items-center gap-1">
                        Ujumbe utafupishwa hadi SMS 3 ukipotumwa kwa SMS Sender ID
                      </span>
                    ) : (
                      <span className="text-emerald-400/90 text-[9px] font-bold">
                        Inatosha kwenye SMS {smsParts} (Max 3 SMS Sender ID)
                      </span>
                    )}
                  </div>
                </div>
              );
            })()}

            {/* Custom Option: Conserve SMS Credits Toggle */}
            <div className="p-3.5 rounded-xl border border-white/5 bg-slate-950/40 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-2">
                  <input
                    id="toggle-sms-link"
                    type="checkbox"
                    checked={sendSmsLink}
                    onChange={(e) => setSendSmsLink(e.target.checked)}
                    className="w-4 h-4 rounded text-blue-600 focus:ring-blue-500/30 bg-slate-900 border-white/10 cursor-pointer"
                  />
                  <label htmlFor="toggle-sms-link" className="text-[10.5px] font-bold text-slate-200 cursor-pointer select-none">
                    {isEn ? "Include Card Link in a second SMS?" : "Tuma Kiungo cha Kadi (Link) katika SMS ya pili?"}
                  </label>
                </div>
                <span className={`text-[9px] px-1.5 py-0.5 rounded font-mono font-bold ${
                  sendSmsLink ? 'bg-amber-500/15 text-amber-400' : 'bg-emerald-500/15 text-emerald-400'
                }`}>
                  {sendSmsLink ? (isEn ? '2 SMS + LINK' : 'SMS 2 + LINK') : (isEn ? '1 SMS TEXT ONLY' : 'SMS 1 YA MANENO PEKEE')}
                </span>
              </div>
              <p className="text-[10px] text-slate-400 leading-relaxed pl-6">
                {sendSmsLink 
                  ? (isEn ? "SENT AS TWO SMS: First is invitation text, second is guest-specific card link. Consumes more credits." : "ITAFIKA KWA SMS MBILI: Moja ni ujumbe wa maneno ya mialiko, na ya pili ni kiungo cha mtandaoni cha kadi. Inatumia salio zaidi ya SMS.")
                  : (isEn ? "SENT AS SINGLE SMS: Text-only message without the visual image link. Saves credits." : "ITAFIKA KWA SMS MOJA TU: Inatuma ujumbe wako wa maandishi pekee bila kadi/kiungo ya picha. Inapunguza nusu ya gharama na inalinda salio lako la SMS 31!")
                }
              </p>
            </div>

            {/* Clickable Placeholders */}
            <div className="space-y-1.5 pt-1">
              <span className="text-[9px] uppercase font-mono tracking-wider text-slate-500 block font-bold">
                {isEn ? "Click placeholders to insert dynamic template fields:" : "Bofya vibandiko hivi kuweka taarifa zinazobadilika (Dynamic Placeholders):"}
              </span>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { tag: '{name}', label: 'Jina la Mgeni' },
                  { tag: '{hostName}', label: 'Mwenyeji' },
                  { tag: '{eventName}', label: 'Sherehe/Tukio' },
                  ...(messageType === 'meeting' ? [
                    { tag: '{ukumbi_kikao}', label: 'Ukumbi wa Kikao' },
                    { tag: '{siku_kikao}', label: 'Siku ya Kikao' },
                    { tag: '{tarehe_kikao}', label: 'Tarehe ya Kikao' },
                    { tag: '{muda_kikao}', label: 'Muda wa Kikao' },
                    { tag: '{mwasiliano}', label: 'Namba za Mawasiliano' },
                  ] : []),
                  { tag: '{kiungo}', label: 'Kiungo cha Kadi' },
                  { tag: '{date}', label: 'Tarehe' },
                  { tag: '{venue}', label: 'Ukumbi' },
                  { tag: '{mahali}', label: 'Mahali pa Ukumbi (Physical Location)' },
                  { tag: '{link_ramani}', label: 'Link ya Ramani (Google Maps)' },
                  { tag: '{time}', label: 'Muda' },
                  { tag: '{card_number}', label: 'Namba ya Kadi' },
                  { tag: '{card_type}', label: 'Aina ya Kadi' },
                  { tag: '{contact_1_name}', label: 'Mwasiliano 1' },
                  { tag: '{contact_2_name}', label: 'Mwasiliano 2' }
                ].map((item) => (
                  <button
                    key={item.tag}
                    type="button"
                    onClick={() => insertPlaceholder(item.tag)}
                    className="px-2 py-1 bg-white/5 hover:bg-blue-500/20 hover:text-blue-200 text-[10px] text-slate-300 border border-white/10 hover:border-blue-500/30 rounded-lg transition font-mono font-medium cursor-pointer"
                    title={`Click to insert ${item.tag}`}
                  >
                    <span className="text-blue-400 font-extrabold font-mono">{item.tag}</span> <span className="text-slate-500 italic">({item.label})</span>
                  </button>
                ))}
              </div>
            </div>
          </div>

          {/* Dynamic Interactive Preview Area */}
          <div className="flex flex-col h-full bg-[#070b13]/60 rounded-xl border border-white/10 p-4 space-y-3">
            {/* Header with Channel Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/5 pb-2.5">
              <div className="flex items-center space-x-2">
                <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
                <span className="text-[11px] uppercase font-mono tracking-wider text-slate-200 font-bold">
                  {isEn ? "Live Message Preview" : "Uhakiki Halisi wa Ujumbe"}
                </span>
              </div>

              {/* Channel Tabs: SMS vs WhatsApp */}
              <div className="flex items-center bg-slate-900/90 p-0.5 rounded-lg border border-white/10">
                <button
                  type="button"
                  onClick={() => setPreviewChannel('sms')}
                  className={`px-2.5 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 transition cursor-pointer ${
                    previewChannel === 'sms'
                      ? 'bg-blue-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title={isEn ? "Preview as SMS" : "Hakiki kama SMS"}
                >
                  <Smartphone className="w-3 h-3" />
                  <span>SMS</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPreviewChannel('whatsapp')}
                  className={`px-2.5 py-1 rounded-md text-[10px] font-bold flex items-center gap-1 transition cursor-pointer ${
                    previewChannel === 'whatsapp'
                      ? 'bg-emerald-600 text-white shadow-sm'
                      : 'text-slate-400 hover:text-slate-200'
                  }`}
                  title={isEn ? "Preview as WhatsApp" : "Hakiki kama WhatsApp"}
                >
                  <MessageSquare className="w-3 h-3" />
                  <span>WhatsApp</span>
                </button>
              </div>
            </div>

            {/* Guest Selector Control */}
            {guests.length > 0 ? (
              <div className="flex items-center gap-1.5 bg-slate-900/60 p-1.5 rounded-lg border border-white/5">
                <button
                  type="button"
                  onClick={() => setPreviewGuestIndex(prev => (prev > 0 ? prev - 1 : guests.length - 1))}
                  className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
                  title={isEn ? "Previous guest" : "Mgeni aliyetangulia"}
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>

                <div className="flex-1 min-w-0">
                  <select
                    value={Math.min(Math.max(0, previewGuestIndex), guests.length - 1)}
                    onChange={(e) => setPreviewGuestIndex(Number(e.target.value))}
                    className="w-full bg-transparent text-slate-200 text-[10.5px] font-sans font-medium outline-none truncate cursor-pointer"
                  >
                    {guests.map((g, idx) => (
                      <option key={g.id} value={idx} className="bg-slate-900 text-slate-200">
                        {idx + 1}. {g.name} ({g.phone || 'Bila Namba'}) - {g.cardType || 'DOUBLE'}
                      </option>
                    ))}
                  </select>
                </div>

                <button
                  type="button"
                  onClick={() => setPreviewGuestIndex(prev => (prev < guests.length - 1 ? prev + 1 : 0))}
                  className="p-1 rounded hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
                  title={isEn ? "Next guest" : "Mgeni anayefuata"}
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
            ) : (
              <div className="text-[10px] text-amber-400/80 bg-amber-500/10 p-2 rounded-lg border border-amber-500/20">
                {isEn ? "Register guests to see dynamic personalized message previews." : "Sajili wageni kwenye orodha ili kuona muundo halisi wa ujumbe wao."}
              </div>
            )}

            {/* Formatted Message Bubble Display */}
            {guests.length > 0 ? (
              (() => {
                const targetGuest = guests[Math.min(Math.max(0, previewGuestIndex), guests.length - 1)] || guests[0];
                const formattedText = getGuestMessageText(
                  targetGuest,
                  previewChannel === 'sms',
                  previewChannel === 'whatsapp' || sendSmsLink
                );
                const { charLen, smsParts } = getSmsStats(formattedText);

                return (
                  <div className="space-y-2 flex-grow flex flex-col">
                    {/* Channel Specific Metas */}
                    <div className="flex items-center justify-between text-[10px] font-mono text-slate-400 px-1">
                      {previewChannel === 'sms' ? (
                        <>
                          <span className="flex items-center gap-1 text-blue-300">
                            <Smartphone className="w-3 h-3" />
                            <span>{isEn ? "Recipient:" : "Mpokeaji:"} {targetGuest.phone}</span>
                          </span>
                          <span className="bg-emerald-500/10 text-emerald-300 px-1.5 py-0.5 rounded border border-emerald-500/20">
                            {charLen}/{MAX_SMS_3_PARTS_CHARS} herufi • {smsParts}/3 SMS
                          </span>
                        </>
                      ) : (
                        <>
                          <span className="flex items-center gap-1 text-emerald-400">
                            <span className="w-2 h-2 rounded-full bg-emerald-500" />
                            <span>WhatsApp • {targetGuest.phone}</span>
                          </span>
                          <span className="bg-emerald-500/10 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-500/20">
                            {isEn ? "Rich formatting + Link" : "Muundo Maalum + Kiungo"}
                          </span>
                        </>
                      )}
                    </div>

                    {/* Preview Bubble */}
                    <div
                      className={`flex-grow p-3.5 rounded-xl border text-[11px] leading-relaxed whitespace-pre-wrap max-h-[190px] overflow-y-auto select-all scrollbar-thin transition-colors ${
                        previewChannel === 'whatsapp'
                          ? 'bg-[#0b141a] border-emerald-500/20 text-[#e9edef] font-sans shadow-inner'
                          : 'bg-[#04080e] border-blue-500/20 text-slate-200 font-mono shadow-inner'
                      }`}
                    >
                      {formattedText}
                    </div>

                    {/* Quick Preview Actions */}
                    <div className="flex items-center justify-between pt-1 gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(formattedText);
                          setCopyPreviewSuccess(true);
                          setTimeout(() => setCopyPreviewSuccess(false), 2000);
                        }}
                        className="px-2.5 py-1.5 bg-white/5 hover:bg-white/10 text-slate-300 hover:text-white text-[10px] font-medium rounded-lg border border-white/10 transition flex items-center gap-1 cursor-pointer"
                        title={isEn ? "Copy formatted message to clipboard" : "Nakili ujumbe huu kwenye clipboard"}
                      >
                        {copyPreviewSuccess ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copyPreviewSuccess ? (isEn ? "Copied!" : "Imenakiliwa!") : (isEn ? "Copy Text" : "Nakili Ujumbe")}</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            setPreviewModalGuest(targetGuest);
                            setPreviewModalChannel(previewChannel);
                          }}
                          className="px-2.5 py-1.5 bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 text-[10px] font-bold rounded-lg border border-blue-500/30 transition flex items-center gap-1 cursor-pointer"
                          title={isEn ? "Open full dedicated preview modal" : "Fungua dirisha kamili la uhakiki wa ujumbe"}
                        >
                          <Eye className="w-3 h-3 text-blue-400" />
                          <span>{isEn ? "Full Preview" : "Hakiki Kamili"}</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleSendSingle(targetGuest.id, previewChannel)}
                          className={`px-2.5 py-1.5 text-white text-[10px] font-bold rounded-lg transition flex items-center gap-1 cursor-pointer shadow-sm ${
                            previewChannel === 'whatsapp'
                              ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-900/30'
                              : 'bg-blue-600 hover:bg-blue-500 shadow-blue-900/30'
                          }`}
                          title={isEn ? `Send via ${previewChannel.toUpperCase()}` : `Tuma kwa ${previewChannel.toUpperCase()}`}
                        >
                          <Send className="w-3 h-3" />
                          <span>{isEn ? `Send ${previewChannel.toUpperCase()}` : `Tuma ${previewChannel.toUpperCase()}`}</span>
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div className="flex-grow bg-[#04080e] p-4 rounded-lg border border-white/5 font-mono text-[10.5px] text-slate-400 flex items-center justify-center text-center">
                {isEn ? "Please register guests under 'Guests' first to preview custom messages here." : "Tafadhali kwanza ingiza wageni katika sehemu ya 'Wageni' ili kuona preview hapa."}
              </div>
            )}

            <div className="text-[9.5px] text-slate-400 flex items-start space-x-1.5 leading-normal pt-1 border-t border-white/5">
              <span className="text-amber-500 text-[11px] font-bold">ℹ</span>
              <p>{isEn ? "Variables like {name}, {date}, {venue} and {kiungo} are replaced automatically in real time." : "Vigezo kama {name}, {date}, {venue} na {kiungo} vinabadilishwa moja kwa moja kwa kila mgeni kwa uhalisia."}</p>
            </div>
          </div>
        </div>
      </div>

      {/* Split visual: Left list of guests, Right terminal log summary */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        
        {/* Left Guest List and Actions (8 Cols) */}
        <div className="lg:col-span-8 border border-white/10 rounded-2xl overflow-hidden bg-white/5 text-xs flex flex-col">
          {/* Guest Search & Filter Bar */}
          <div className="p-3.5 sm:p-4 bg-white/[0.03] border-b border-white/10 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
            {/* Search Input Box */}
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                id="inp-search-guest-cards"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={isEn ? "Search guest by name, phone or card number..." : "Tafuta jina la mgeni, simu au kadi..."}
                className="w-full bg-[#050b18] border border-white/15 focus:border-blue-400/80 rounded-xl pl-9 pr-8 py-2 text-white placeholder:text-slate-500 text-xs focus:outline-none focus:ring-1 focus:ring-blue-400/30 transition-all"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-0.5 rounded cursor-pointer"
                  title="Futa utafutaji"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Quick Status Filter & Counter */}
            <div className="flex items-center gap-2 flex-wrap justify-between sm:justify-end">
              <div className="flex items-center bg-black/30 border border-white/10 rounded-xl p-0.5 text-[10px] font-semibold">
                <button
                  type="button"
                  onClick={() => setStatusFilter('all')}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'all' 
                      ? 'bg-blue-600 text-white font-bold shadow-sm' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {isEn ? "All" : "Wote"} ({guests.length})
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('pending-sms')}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'pending-sms' 
                      ? 'bg-blue-600 text-white font-bold shadow-sm' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {isEn ? "Pending SMS" : "Bado SMS"}
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('pending-wa')}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'pending-wa' 
                      ? 'bg-emerald-600 text-white font-bold shadow-sm' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {isEn ? "Pending WA" : "Bado WA"}
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('wa-only')}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'wa-only' 
                      ? 'bg-teal-600 text-white font-bold shadow-sm' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title={isEn ? "Filter only guests with WhatsApp" : "Chuja wageni wenye namba ya WhatsApp pekee"}
                >
                  {isEn ? "WhatsApp" : "WhatsApp Pekee"}
                </button>
                <button
                  type="button"
                  onClick={() => setStatusFilter('sms-only')}
                  className={`px-2.5 py-1 rounded-lg transition-all cursor-pointer ${
                    statusFilter === 'sms-only' 
                      ? 'bg-amber-600 text-white font-bold shadow-sm' 
                      : 'text-slate-400 hover:text-white'
                  }`}
                  title={isEn ? "Filter guests without WhatsApp (SMS Only)" : "Chuja wageni wasio na WhatsApp (SMS Pekee)"}
                >
                  {isEn ? "SMS Only" : "SMS Pekee"}
                </button>
              </div>

              {/* Match Counter Badge */}
              <div className="text-[10px] text-slate-400 font-mono px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 whitespace-nowrap">
                {isEn ? (
                  <span>Showing <strong className="text-white font-bold">{filteredGuests.length}</strong> / {guests.length}</span>
                ) : (
                  <span>Wageni <strong className="text-white font-bold">{filteredGuests.length}</strong> / {guests.length}</span>
                )}
              </div>
            </div>
          </div>

          {/* Mobile Dispatch Cards (Zero Horizontal Scroll) */}
          <div className="md:hidden divide-y divide-white/10">
            {filteredGuests.length === 0 ? (
              <div className="px-4 py-10 text-center text-slate-400">
                {searchQuery ? (
                  <div className="flex flex-col items-center justify-center space-y-2">
                    <Search className="w-7 h-7 text-slate-500 opacity-60" />
                    <p className="font-semibold text-slate-300 text-xs">
                      {isEn ? `No guests found matching "${searchQuery}"` : `Hakuna mgeni aliyepatikana kwa utafutaji wa "${searchQuery}"`}
                    </p>
                    <button
                      type="button"
                      onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}
                      className="text-xs text-blue-400 hover:text-blue-300 underline font-semibold cursor-pointer pt-1"
                    >
                      {isEn ? "Clear search filter" : "Futa utafutaji & onyesha wageni wote"}
                    </button>
                  </div>
                ) : messageType === 'save_the_date' ? (
                  <span className="italic text-slate-500">
                    {isEn ? 'No guests confirmed attendance yet. Save the Date is sent to attending guests only.' : 'Hakuna wageni waliothibitisha kuhudhuria bado. Save the Date inatumwa kwa wale walioweka "Atahudhuria" pekee.'}
                  </span>
                ) : (
                  <span className="italic text-slate-500">
                    {isEn ? 'No guests found.' : 'Hakuna wageni waliopatikana.'}
                  </span>
                )}
              </div>
            ) : (
              filteredGuests.map((guest) => {
                const smsStatus = getGuestSmsStatus(guest);
                const waStatus = getGuestWhatsappStatus(guest);
                const isSmsSent = isStatusSent(smsStatus);
                const isWaSent = isStatusSent(waStatus);
                const hasWa = isEligibleWhatsAppNumber(guest.phone, guest);

                return (
                  <div key={guest.id} className="p-3.5 space-y-2.5 hover:bg-white/5 transition">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-bold text-white text-xs truncate">{guest.name}</p>
                        {renderDeliveryIndicator(guest)}
                        <div className="flex items-center gap-2 mt-1 flex-wrap">
                          <span className="text-[10.5px] font-mono text-slate-300">{guest.phone}</span>
                          <button
                            type="button"
                            onClick={(e) => handleToggleWhatsAppStatus(guest.id, e)}
                            className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[8.5px] font-bold border cursor-pointer ${
                              hasWa
                                ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
                                : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                            }`}
                          >
                            <span>{hasWa ? 'WhatsApp ✓' : '🚫 SMS Tu'}</span>
                          </button>
                        </div>
                      </div>
                      <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border shrink-0 ${
                        guest.rsvpStatus === 'Atahudhuria'
                          ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                          : guest.rsvpStatus === 'Hatahudhuria'
                            ? 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                            : 'bg-white/5 text-slate-400 border-white/10'
                      }`}>
                        {guest.rsvpStatus}
                      </span>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => handleToggleSingleStatus(guest.id, 'sms')}
                        className={`px-2 py-0.5 rounded-full text-[9px] font-bold border cursor-pointer ${
                          isSmsSent
                            ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
                            : 'bg-white/5 text-slate-400 border-white/10'
                        }`}
                      >
                        SMS: {smsStatus} {isSmsSent ? `(${guest.smsCount || 1})` : ''}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleToggleSingleStatus(guest.id, 'whatsapp')}
                        className={`px-2 py-0.5 rounded-full text-[9px] font-bold border cursor-pointer ${
                          isWaSent
                            ? 'bg-blue-500/10 text-blue-400 border-blue-500/20'
                            : 'bg-white/5 text-slate-400 border-white/10'
                        }`}
                      >
                        WA: {waStatus} {isWaSent ? `(${guest.whatsappCount || 1})` : ''}
                      </button>
                    </div>

                    <div className="flex items-center flex-wrap gap-1.5 pt-1 border-t border-white/5 font-bold">
                      <button
                        type="button"
                        onClick={() => {
                          setPreviewModalGuest(guest);
                          setPreviewModalChannel('sms');
                        }}
                        className="px-2.5 py-1.5 bg-indigo-500/15 text-indigo-300 border border-indigo-500/30 rounded-lg text-[10px] flex items-center gap-1 cursor-pointer"
                      >
                        <Eye className="w-3 h-3" />
                        <span>{isEn ? 'Preview' : 'Hakiki'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleStartEdit(guest)}
                        className="px-2.5 py-1.5 bg-blue-500/10 text-blue-300 rounded-lg text-[10px] cursor-pointer"
                      >
                        {isEn ? 'Edit' : 'Hariri'}
                      </button>
                      {isSmsSent && (
                        <button
                          type="button"
                          onClick={() => handleResetSingleGuest(guest.id, 'sms')}
                          className="px-2 py-1.5 bg-blue-500/10 text-blue-300 border border-blue-500/20 rounded-lg text-[10px] cursor-pointer"
                        >
                          Reset SMS
                        </button>
                      )}
                      {isWaSent && (
                        <button
                          type="button"
                          onClick={() => handleResetSingleGuest(guest.id, 'whatsapp')}
                          className="px-2 py-1.5 bg-emerald-500/10 text-emerald-300 border border-emerald-500/20 rounded-lg text-[10px] cursor-pointer"
                        >
                          Reset WA
                        </button>
                      )}
                      <div className="flex items-center gap-1.5 ml-auto">
                        <button
                          type="button"
                          onClick={() => handleSendSingle(guest.id, 'sms')}
                          disabled={isSendingAll}
                          className={`px-3 py-1.5 border rounded-lg font-bold text-[10.5px] cursor-pointer ${
                            isSmsSent
                              ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                              : 'bg-white/5 text-emerald-400 border-white/10'
                          }`}
                        >
                          {isSmsSent ? 'SMS ↺' : 'SMS'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSendSingle(guest.id, 'whatsapp')}
                          disabled={isSendingAll}
                          className={`px-3 py-1.5 border rounded-lg font-bold text-[10.5px] cursor-pointer ${
                            !hasWa
                              ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                              : isWaSent
                                ? 'bg-blue-500/15 text-blue-300 border-blue-500/30'
                                : 'bg-white/5 text-blue-400 border-white/10'
                          }`}
                        >
                          {!hasWa ? 'WA 🚫' : isWaSent ? 'WA ↺' : 'WA'}
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-white/5 text-slate-400 font-mono uppercase text-[9px] border-b border-white/10">
                  <th className="px-5 py-3">{isEn ? 'Guest Name' : 'Jina la Mgeni'}</th>
                  <th className="px-5 py-3">{isEn ? 'Phone' : 'Phone'}</th>
                  <th className="px-5 py-3 text-center">RSVP</th>
                  <th className="px-5 py-3 text-center">{isEn ? 'SMS Status' : 'Hali SMS'}</th>
                  <th className="px-5 py-3 text-center">{isEn ? 'WhatsApp Status' : 'Hali WhatsApp'}</th>
                  <th className="px-5 py-3 text-right">{isEn ? 'Action' : 'Zoezi la Kutuma'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5 text-white">
                {filteredGuests.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-5 py-12 text-center text-slate-400">
                      {searchQuery ? (
                        <div className="flex flex-col items-center justify-center space-y-2">
                          <Search className="w-7 h-7 text-slate-500 opacity-60" />
                          <p className="font-semibold text-slate-300 text-xs">
                            {isEn ? `No guests found matching "${searchQuery}"` : `Hakuna mgeni aliyepatikana kwa utafutaji wa "${searchQuery}"`}
                          </p>
                          <button
                            type="button"
                            onClick={() => { setSearchQuery(''); setStatusFilter('all'); }}
                            className="text-xs text-blue-400 hover:text-blue-300 underline font-semibold cursor-pointer pt-1"
                          >
                            {isEn ? "Clear search filter" : "Futa utafutaji & onyesha wageni wote"}
                          </button>
                        </div>
                      ) : messageType === 'save_the_date' ? (
                        <span className="italic text-slate-500">
                          {isEn ? 'No guests confirmed attendance yet. Save the Date is sent to attending guests only.' : 'Hakuna wageni waliothibitisha kuhudhuria bado. Save the Date inatumwa kwa wale walioweka "Atahudhuria" pekee.'}
                        </span>
                      ) : (
                        <span className="italic text-slate-500">
                          {isEn ? 'No guests found.' : 'Hakuna wageni waliopatikana.'}
                        </span>
                      )}
                    </td>
                  </tr>
                ) : (
                  filteredGuests.map((guest) => {
                    const smsStatus = getGuestSmsStatus(guest);
                    const waStatus = getGuestWhatsappStatus(guest);
                    const isSmsSent = isStatusSent(smsStatus);
                    const isWaSent = isStatusSent(waStatus);

                    return (
                      <tr key={guest.id} className="hover:bg-white/5 transition border-b border-white/5">
                        <td className="px-5 py-4 font-bold text-white">
                          <div>{guest.name}</div>
                          {renderDeliveryIndicator(guest)}
                        </td>
                        <td className="px-5 py-4 font-mono text-slate-300">
                          <div>{guest.phone}</div>
                          {isEligibleWhatsAppNumber(guest.phone, guest) ? (
                            <button
                              type="button"
                              onClick={(e) => handleToggleWhatsAppStatus(guest.id, e)}
                              title={isEn ? "Has WhatsApp. Click to toggle to SMS-Only" : "Namba hii ipo WhatsApp. Bofya hapa kuibadili kuwa 'SMS Tu'"}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 mt-1 rounded text-[8px] font-bold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/30 font-sans cursor-pointer transition"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                              <span>WhatsApp ✓</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={(e) => handleToggleWhatsAppStatus(guest.id, e)}
                              title={isEn ? "No WhatsApp (Excluded from WhatsApp dispatches). Click to enable WhatsApp" : "Haipo WhatsApp (Inatengwa kwenye WhatsApp kiotomatiki). Bofya kubadili kuwa 'WhatsApp'"}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 mt-1 rounded text-[8px] font-bold bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 border border-amber-500/30 font-sans cursor-pointer transition"
                            >
                              <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                              <span>🚫 SMS Tu (Haina WA)</span>
                            </button>
                          )}
                        </td>
                        
                        {/* RSVP STATUS */}
                        <td className="px-5 py-3 text-center">
                          <span className={`px-2 py-0.5 rounded-full text-[9px] font-bold border ${
                            guest.rsvpStatus === 'Atahudhuria' 
                              ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20' 
                              : guest.rsvpStatus === 'Hatahudhuria'
                                ? 'bg-rose-500/10 text-rose-400 border-rose-500/20'
                                : 'bg-white/5 text-slate-400 border-white/10'
                          }`}>
                            {guest.rsvpStatus}
                          </span>
                        </td>

                        {/* SMS STATUS BADGE */}
                        <td className="px-5 py-3 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleToggleSingleStatus(guest.id, 'sms')}
                              className={`px-2 py-0.5 rounded-full text-[9px] font-bold border transition cursor-pointer hover:scale-105 ${
                                isSmsSent 
                                  ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20 hover:bg-emerald-500/20' 
                                  : 'bg-white/5 text-slate-400 border-white/10 hover:bg-white/10'
                              }`}
                              title={isEn ? "Click to toggle SMS status between Sent and Pending" : "Bonyeza hapa kubadilisha hali ya SMS (Imetumia / Sijatuma)"}
                            >
                              {smsStatus}
                            </button>
                            {isSmsSent && (
                              <span className="text-[10px] text-slate-400 font-mono font-normal">
                                {isEn ? "Sent:" : "Zilizotumwa:"} <strong className="text-emerald-400 font-bold">{guest.smsCount || 1}</strong>
                              </span>
                            )}
                          </div>
                        </td>

                        {/* WHATSAPP STATUS BADGE */}
                        <td className="px-5 py-3 text-center">
                          <div className="flex flex-col items-center gap-1">
                            <button
                              type="button"
                              onClick={() => handleToggleSingleStatus(guest.id, 'whatsapp')}
                              className={`px-2 py-0.5 rounded-full text-[9px] font-bold border transition cursor-pointer hover:scale-105 ${
                                isWaSent 
                                  ? 'bg-blue-500/10 text-blue-400 border-blue-500/20 hover:bg-blue-500/20' 
                                  : 'bg-white/5 text-slate-400 border-white/10 hover:bg-white/10'
                              }`}
                              title={isEn ? "Click to toggle WhatsApp status between Sent and Pending" : "Bonyeza hapa kubadilisha hali ya WhatsApp (Imetumia / Sijatuma)"}
                            >
                              {waStatus}
                            </button>
                            {isWaSent && (
                              <span className="text-[10px] text-slate-400 font-mono font-normal">
                                {isEn ? "Sent:" : "Zilizotumwa:"} <strong className="text-blue-400 font-bold">{guest.whatsappCount || 1}</strong>
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Actions */}
                        <td className="px-5 py-3 text-right space-x-1.5 flex justify-end items-center font-bold">
                          {/* Preview message button */}
                          <button
                            type="button"
                            onClick={() => {
                              setPreviewModalGuest(guest);
                              setPreviewModalChannel('sms');
                            }}
                            className="p-1 px-2 bg-indigo-500/15 hover:bg-indigo-500/30 text-indigo-300 border border-indigo-500/30 rounded-lg transition cursor-pointer text-[10px] font-bold flex items-center gap-1"
                            title={isEn ? `Preview formatted message for ${guest.name}` : `Hakiki muundo wa ujumbe wa ${guest.name} kabla ya kutuma`}
                          >
                            <Eye className="w-3 h-3 text-indigo-400" />
                            <span>{isEn ? "Preview" : "Hakiki"}</span>
                          </button>

                          {/* Edit information button */}
                          <button
                            onClick={() => handleStartEdit(guest)}
                            className={`p-1 px-2 border transition rounded-lg text-[10px] cursor-pointer ${
                              editingGuest?.id === guest.id 
                                ? 'bg-blue-500 text-white border-blue-400' 
                                : 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 border-transparent'
                            }`}
                            title="Hariri Taarifa za Mgeni"
                          >
                            {isEn ? "Edit" : "Hariri (Edit)"}
                          </button>

                          {/* Reset SMS button */}
                          {isSmsSent && (
                            <button
                              onClick={() => handleResetSingleGuest(guest.id, 'sms')}
                              className="p-1 px-2 bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 border border-blue-500/20 rounded-lg transition cursor-pointer text-[10px] font-bold"
                              title="Futa Hali ya SMS Pekee"
                            >
                              Reset SMS
                            </button>
                          )}

                          {/* Reset WA button */}
                          {isWaSent && (
                            <button
                              onClick={() => handleResetSingleGuest(guest.id, 'whatsapp')}
                              className="p-1 px-2 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border border-emerald-500/20 rounded-lg transition cursor-pointer text-[10px] font-bold"
                              title="Futa Hali ya WhatsApp Pekee"
                            >
                              Reset WA
                            </button>
                          )}

                          <button
                            onClick={() => handleSendSingle(guest.id, 'sms')}
                            disabled={isSendingAll}
                            className={`px-2 py-1.5 border rounded-lg font-bold transition text-[11px] cursor-pointer ${
                              activeSendTarget?.guest.id === guest.id && activeSendTarget.channel === 'sms'
                                ? 'bg-emerald-500 text-white border-emerald-400'
                                : isSmsSent
                                ? 'bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-300 border-emerald-500/30'
                                : 'bg-white/5 hover:bg-white/10 text-emerald-400 hover:text-emerald-300 border-white/10 disabled:bg-white/5 disabled:text-slate-600 disabled:border-transparent'
                            }`}
                            title={isSmsSent ? "Tuma tena SMS kwa mgeni huyu" : "Tuma SMS kwa mgeni huyu"}
                          >
                            {isSmsSent ? "SMS ↺" : "SMS"}
                          </button>
                          <button
                            onClick={() => handleSendSingle(guest.id, 'whatsapp')}
                            disabled={isSendingAll}
                            className={`px-2 py-1.5 border rounded-lg font-bold transition text-[11px] cursor-pointer ${
                              !isEligibleWhatsAppNumber(guest.phone, guest)
                                ? 'bg-amber-500/10 hover:bg-amber-500/20 text-amber-300 border-amber-500/30'
                                : activeSendTarget?.guest.id === guest.id && activeSendTarget.channel === 'whatsapp'
                                ? 'bg-blue-500 text-white border-blue-400'
                                : isWaSent
                                ? 'bg-blue-500/10 hover:bg-blue-500/20 text-blue-300 border-blue-500/30'
                                : 'bg-white/5 hover:bg-white/10 text-blue-450 hover:text-blue-305 border-white/10 disabled:bg-white/5 disabled:text-slate-600 disabled:border-transparent'
                            }`}
                            title={!isEligibleWhatsAppNumber(guest.phone, guest) 
                              ? "Namba hii haiko WhatsApp (SMS Tu - Imetengwa kwenye WhatsApp). Bofya kuituma kwa SMS ya kawaida badala yake." 
                              : isWaSent ? "Tuma tena WhatsApp kwa mgeni huyu" : "Tuma WhatsApp kwa mgeni huyu"}
                          >
                            {!isEligibleWhatsAppNumber(guest.phone, guest) ? "WA 🚫" : isWaSent ? "WA ↺" : "WA"}
                          </button>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Right simulated cloud logger (4 Cols) */}
        <div className="lg:col-span-4 flex flex-col space-y-3">
          <h4 className="font-bold text-slate-300 text-[10px] uppercase font-mono tracking-wider">{isEn ? "Transaction & Dispatch Logs" : "Miamala na Kumbukumbu ya Kutuma (Logs)"}</h4>
          <div className="flex-grow bg-slate-950/60 rounded-2xl p-4 font-mono text-[9px] h-[300px] overflow-y-auto border border-white/10 space-y-1.5 leading-relaxed antialiased">
            {sendLogs.length === 0 ? (
              <p className="text-slate-600 italic">{isEn ? "Click 'Dispatch All' or send individually to stream real-time logs here..." : "Kubonyeza \"Vuta na Tuma zote\" au kutuma kadi moja mmoja kutaorodhesha taarifa za kadi hapa..."}</p>
            ) : (
              sendLogs.map((log, i) => {
                const isError = log.includes('✗') || log.includes('Imeshindwa') || log.includes('Hitilafu');
                return (
                  <div key={i} className={`animate-fade-in ${isError ? 'text-rose-400 font-semibold' : 'text-emerald-400'}`}>
                    {log}
                  </div>
                );
              })
            )}
          </div>
        </div>

      </div>

      {/* Navigation section */}
      <div className="flex justify-end pt-4 border-t border-white/10">
        <button
          onClick={onNext}
          className="px-6 py-3.5 bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.30)] text-white font-bold rounded-xl transition shadow flex items-center space-x-2 text-xs"
        >
          <span>Fuatilia Majibu ya Wageni (RSVP Responses)</span>
          <ArrowRight className="w-4 h-4" />
        </button>
      </div>

      {/* Reset Confirmation Modal */}
      <AnimatePresence>
        {showResetConfirm && (
          <PortalModal key="reset-confirm-portal">
            <div className="fixed inset-0 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md z-[9999]" id="reset-template-modal">
              <motion.div 
                initial={{ scale: 0.95, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ scale: 0.95, opacity: 0 }}
                transition={{ duration: 0.2 }}
                className="bg-[#0f172a] border border-white/10 rounded-2xl p-6 max-w-sm w-full shadow-2xl text-center space-y-4 font-sans text-xs text-white animate-fade-in"
              >
                <div className="w-12 h-12 rounded-full bg-amber-500/10 border border-amber-500/35 flex items-center justify-center text-amber-500 mx-auto">
                  <svg className="w-6 h-6 animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M4 4v5h.582m15.356 2A8.001 8.001 0 1121.21 15H19" />
                  </svg>
                </div>
                <div className="space-y-2">
                  <h3 className="text-base font-bold text-white">
                    Kurudisha Kiolezo Msingi?
                  </h3>
                  <p className="text-xs text-slate-400 leading-normal">
                    Je, una uhakika unataka kurudisha muundo wa ujumbe wa msingi (Default Template)? Kitendo hiki kitafuta mabadiliko yoyote uliyofanya kwenye ujumbe huu kwa sasa.
                  </p>
                </div>
                <div className="flex space-x-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setShowResetConfirm(false)}
                    className="flex-grow py-2.5 rounded-xl border border-white/10 hover:bg-white/5 text-xs font-bold text-slate-355 transition cursor-pointer"
                  >
                    Ghairi
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      executeResetTemplate();
                      setShowResetConfirm(false);
                    }}
                    className="flex-grow py-2.5 rounded-xl bg-amber-600 hover:bg-amber-500 hover:shadow-[0_0_15px_rgba(245,158,11,0.30)] text-xs font-bold text-white transition cursor-pointer"
                  >
                    Ndiyo, Rudisha
                  </button>
                </div>
              </motion.div>
            </div>
          </PortalModal>
        )}
      </AnimatePresence>

      {/* 2. Modal: Edit Guest */}
      <AnimatePresence>
        {editingGuest && (
          <PortalModal key="edit-guest-portal">
            <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center p-4 z-50">
              <motion.div 
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                transition={{ type: "spring", damping: 25, stiffness: 300 }}
                className="backdrop-blur-xl bg-[#090f1d] rounded-3xl p-6 sm:p-8 max-w-md w-full border border-white/15 shadow-2xl space-y-5 text-xs font-sans relative text-white text-left"
              >
                <button 
                  onClick={() => setEditingGuest(null)}
                  className="absolute top-4 right-4 text-slate-400 hover:text-white transition cursor-pointer"
                  type="button"
                >
                  <X className="w-5 h-5" />
                </button>

                <h3 className="text-base font-bold text-white pr-8">
                  {isEn ? 'Edit Guest Information' : 'Hariri Taarifa za Mgeni'}
                </h3>
                
                <form onSubmit={handleSaveEditGuest} className="space-y-4 text-xs font-sans">
                  <div className="space-y-1">
                    <label className="font-semibold text-slate-355 block" htmlFor="edit-send-mgeni-name">
                      {isEn ? 'GUEST NAME *' : 'JINA LA MGENI *'}
                    </label>
                    <input 
                      id="edit-send-mgeni-name"
                      type="text" 
                      required 
                      placeholder="Weka jina la mgeni..."
                      value={editGuestName}
                      onChange={(e) => setEditGuestName(e.target.value)}
                      className="w-full bg-white/5 border border-white/10 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 font-bold"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-355 block" htmlFor="edit-send-mgeni-phone">
                      {isEn ? 'PHONE NUMBER *' : 'NAMBA YA SIMU *'}
                    </label>
                    <input 
                      id="edit-send-mgeni-phone"
                      type="tel" 
                      required 
                      placeholder="e.g. 0714786751"
                      value={editGuestPhone}
                      onChange={(e) => setEditGuestPhone(e.target.value)}
                      className="w-full bg-white/5 border border-white/10 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40"
                    />
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-355 block" htmlFor="edit-send-mgeni-type">
                      {isEn ? 'CARD / TABLE TYPE *' : 'KUNDI / AINA YA KADI *'}
                    </label>
                    <select
                      id="edit-send-mgeni-type"
                      value={editGuestType}
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditGuestType(val);
                        if (val === 'SINGLE') setEditGuestMaxGuests(1);
                        else if (val === 'DOUBLE') setEditGuestMaxGuests(2);
                        else if (val === 'WAKWE') setEditGuestMaxGuests(prev => prev || 2);
                      }}
                      className="w-full bg-[#050b18] border border-white/15 rounded-xl px-3.5 py-2.5 text-white focus:outline-none focus:ring-2 focus:ring-blue-500/40 font-bold cursor-pointer"
                    >
                      <option value="SINGLE">SINGLE</option>
                      <option value="DOUBLE">DOUBLE</option>
                      <option value="WAKWE">WAKWE</option>
                    </select>
                  </div>

                  <div className="space-y-1">
                    <label className="font-semibold text-slate-355 block" htmlFor="edit-send-mgeni-max">
                      {isEn ? 'MAX GUESTS (UPEO) *' : 'UPEO WA WAGENI (MAX) *'}
                    </label>
                    <input
                      id="edit-send-mgeni-max"
                      type="number"
                      min="1"
                      max="1000"
                      value={editGuestMaxGuests}
                      onChange={(e) => setEditGuestMaxGuests(e.target.value === '' ? '' : parseInt(e.target.value, 10) || 1)}
                      placeholder="Andika upeo wa wageni (mfano 30)..."
                      className="w-full bg-[#050b18] border border-white/15 rounded-xl px-3.5 py-2.5 text-white font-mono focus:outline-none focus:ring-2 focus:ring-blue-500/40 font-bold"
                    />
                  </div>

                  <div className="flex space-x-2 pt-2 border-t border-white/5">
                    <button 
                      type="button"
                      onClick={() => setEditingGuest(null)}
                      className="flex-grow py-3 bg-white/10 hover:bg-white/15 text-white font-bold rounded-xl transition cursor-pointer text-center"
                    >
                      {isEn ? 'Cancel' : 'Ghairi'}
                    </button>
                    <button 
                      type="submit"
                      className="flex-grow py-3 bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.3)] text-white font-bold rounded-xl transition shadow-md cursor-pointer text-center"
                    >
                      {isEn ? 'Save Changes ✓' : 'Hifadhi ✓'}
                    </button>
                  </div>
                </form>
              </motion.div>
            </div>
          </PortalModal>
        )}
      </AnimatePresence>

      {/* 3. Modal: Active Send Target / Card Dispatch Modals */}
      <AnimatePresence>
        {activeSendTarget && (
          <PortalModal key="active-send-portal">
            <div className="fixed inset-0 bg-black/80 backdrop-blur-md flex items-center justify-center p-4 z-50 animate-fade-in" id="send-dispatch-overlay-modal">
              <motion.div
                initial={{ opacity: 0, scale: 0.9, y: 20 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.9, y: 20 }}
                transition={{ type: "spring", damping: 25, stiffness: 300 }}
                className="bg-[#0f172a] border border-white/10 rounded-3xl p-5 sm:p-7 max-w-lg w-full shadow-2xl space-y-4 text-left font-sans text-white relative"
              >
                {/* Header */}
                <div className="flex items-center justify-between border-b border-white/5 pb-3">
                <div className="flex items-center space-x-2">
                  <div className={`p-2 rounded-xl ${activeSendTarget.channel === 'whatsapp' ? 'bg-teal-500/10 text-teal-400' : 'bg-emerald-500/10 text-emerald-400'}`}>
                    <MessageCircle className="w-5 h-5" />
                  </div>
                  <div>
                    <h3 className="text-sm font-extrabold text-white">
                      {isEn 
                        ? `Send via ${activeSendTarget.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'}` 
                        : `Tuma kwa ${activeSendTarget.channel === 'whatsapp' ? 'WhatsApp' : 'SMS'}`}
                    </h3>
                    <p className="text-[10px] text-slate-455 font-medium font-sans">
                      {isEn ? 'Guest:' : 'Mgeni:'} <span className="text-white font-bold">{activeSendTarget.guest.name}</span> ({activeSendTarget.guest.phone})
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setActiveSendTarget(null)}
                  className="p-1 rounded-lg hover:bg-white/5 text-slate-400 hover:text-white transition cursor-pointer absolute top-4 right-4"
                  type="button"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              {/* Warning for non-WhatsApp numbers */}
              {activeSendTarget.channel === 'whatsapp' && !isEligibleWhatsAppNumber(activeSendTarget.guest.phone, activeSendTarget.guest) && (
                <div className="p-3 bg-amber-500/15 border border-amber-500/30 rounded-xl text-amber-300 text-xs flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-amber-400" />
                  <span className="text-[11px] leading-tight">
                    {isEn 
                      ? `Notice: ${activeSendTarget.guest.name}'s phone (${activeSendTarget.guest.phone}) is detected as SMS-Only (No WhatsApp). Message should be sent via SMS.` 
                      : `Angalizo: Namba ya ${activeSendTarget.guest.name} (${activeSendTarget.guest.phone}) haiko WhatsApp (SMS Tu). Mfumo umeizuia WhatsApp na kupendekeza kutumia SMS ya kawaida.`}
                  </span>
                </div>
              )}

              {/* Message Body Box */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold text-slate-400 font-mono tracking-wider">
                    {isEn ? 'MESSAGE CONTENT' : 'MAUDHUI YA UJUMBE'}
                  </span>
                  <button
                    onClick={() => {
                      navigator.clipboard.writeText(getGuestMessageText(activeSendTarget.guest, activeSendTarget.channel === 'sms', activeSendTarget.channel === 'whatsapp'));
                      setCopySuccess(true);
                      setTimeout(() => setCopySuccess(false), 2000);
                    }}
                    className="flex items-center space-x-1 text-[10px] font-bold text-blue-400 hover:text-blue-300 transition cursor-pointer"
                    type="button"
                  >
                    {copySuccess ? <Check className="w-3 h-3 text-emerald-400" /> : <Clipboard className="w-3.5 h-3.5" />}
                    <span>{copySuccess ? (isEn ? 'Copied!' : 'Imenakiliwa!') : (isEn ? 'Copy Ujumbe' : 'Copy Ujumbe')}</span>
                  </button>
                </div>
                
                <div className="bg-slate-950 p-4 rounded-xl border border-white/5 font-mono text-[10.5px] text-slate-200 leading-relaxed whitespace-pre-wrap max-h-[140px] overflow-y-auto select-all scrollbar-thin">
                  {getGuestMessageText(activeSendTarget.guest, activeSendTarget.channel === 'sms', activeSendTarget.channel === 'whatsapp')}
                </div>
              </div>

              {/* Visual Card Preview and Secure Local Downloader */}
              <div className="flex flex-col items-center justify-center p-3.5 bg-slate-950/60 rounded-xl border border-white/5 space-y-2.5">
                <span className="text-[10px] font-bold text-slate-400 self-start font-mono uppercase tracking-wider">
                  {isEn ? 'INVITATION CARD PREVIEW' : 'MUONEKANO WA KADI YA MWALIKO (INVITATION CARD)'}
                </span>
                
                <div className="relative group overflow-hidden rounded-lg border border-white/10 shadow-lg min-h-[150px] w-full flex items-center justify-center bg-[#070b13]">
                  {!modalImageLoaded ? (
                    <div className="flex flex-col items-center justify-center p-6 space-y-2 text-slate-400">
                      <div className="w-6 h-6 border-2 border-blue-400 border-t-transparent rounded-full animate-spin" />
                      <p className="text-[10px]">{isEn ? 'Generating card preview...' : 'Inatengeneza muonekano wa kadi...'}</p>
                    </div>
                  ) : (
                    <img 
                      src={modalCardUrl} 
                      alt="Muonekano wa Kadi" 
                      className="w-40 sm:w-44 h-auto rounded-lg transition duration-200 group-hover:scale-[1.01]" 
                      referrerPolicy="no-referrer"
                    />
                  )}
                </div>

                {modalImageLoaded && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 w-full pt-1">
                    <button
                      type="button"
                      onClick={handleCopyImageToClipboard}
                      className="py-2.5 px-3 bg-blue-600/20 hover:bg-blue-600/30 border border-blue-500/20 rounded-xl text-xs font-bold text-blue-300 transition flex items-center justify-center space-x-1.5 cursor-pointer hover:text-blue-200 text-center"
                      title={isEn ? 'Copy invitation card image directly to clipboard' : 'Nakili picha hii moja kwa moja ili uweze kubandika (Paste) kwenye soga'}
                    >
                      {copyImageSuccess ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>{isEn ? 'Copied!' : 'Picha Imenakiliwa!'}</span>
                        </>
                      ) : (
                        <>
                          <Clipboard className="w-3.5 h-3.5 text-blue-400" />
                          <span>📋 {isEn ? 'COPY CARD IMAGE' : 'COPY PICHA YA KADI'}</span>
                        </>
                      )}
                    </button>

                    <a
                      href={modalCardUrl}
                      download={`Mwaliko_${activeSendTarget.guest.name.trim().replace(/\s+/g, '_')}.jpg`}
                      className="py-2.5 px-3 bg-emerald-600/20 hover:bg-emerald-600/30 border border-emerald-500/20 rounded-xl text-xs font-bold text-emerald-300 transition flex items-center justify-center space-x-1.5 cursor-pointer hover:text-emerald-200 text-center"
                    >
                      <span>📥 {isEn ? 'DOWNLOAD CARD' : 'PAKUA PICHA YA KADI'}</span>
                    </a>
                  </div>
                )}
              </div>

              {/* Guide/Instruction section */}
              <div className="bg-white/[0.01]/10 border border-white/5 p-4 rounded-xl text-[10.5px] text-slate-300 leading-normal space-y-1">
                <p className="font-bold text-white flex items-center space-x-1 text-[11px]">
                  <AlertCircle className="w-3.5 h-3.5 text-amber-500 shrink-0" />
                  <span>{isEn ? 'Quick Messaging Guide (Copy-Paste) :' : 'Mbinu wepesi ya Kutuma Ujumbe (Copy-Paste) :'}</span>
                </p>
                {activeSendTarget.channel === 'whatsapp' ? (
                  isMetaWhatsApp ? (
                    <div className="text-slate-400 text-left space-y-1.5">
                      <p className="border-l-2 border-emerald-500 pl-2">
                         <span className="text-emerald-400 font-bold block">🚀 META CLOUD API IMESETIWA:</span>
                         Bonyeza kitufe cha <b>"Tuma Ujumbe (Send)"</b> hapa chini na mfumo utatuma kadi yako moja kwa moja kupitia WhatsApp Business API bila kufungua App ya WhatsApp! ✓
                      </p>
                    </div>
                  ) : (
                    <div className="text-slate-400 text-left space-y-1.5">
                      <p className="border-l-2 border-emerald-500 pl-2">
                         <span className="text-emerald-400 font-bold block">🚀 NJIA RAHISI (Bila Kupakua):</span>
                         1. Bonyeza kitufe cha bluu cha <b>"📋 COPY PICHA YA KADI"</b> hapo juu. <br />
                         2. Bonyeza kitufe cha <b>"Copy Ujumbe"</b> upande wa juu wa ujumbe. <br />
                         3. Bonyeza <b>"Fungua WhatsApp"</b> chini. Soga ikifunguka, <b>Bandika (Paste / Ctrl+V)</b> picha, kisha bandika yale maandishi kama maelezo ya picha (caption) na utume! ✓
                      </p>
                      <p className="border-l-2 border-blue-500 pl-2 mt-1">
                         <span className="text-blue-400 font-bold block">💾 NJIA MBADALA (Kwa Kupakua):</span>
                         Kama kitufe cha copy kisizae katika kivinjari chako: Pakua picha kwa kubonyeza <b>"📥 PAKUA PICHA YA KADI"</b>, kisha pakia kama faili la picha kwenye soga ya mgeni na uweke ujumbe uliounakili kama caption.
                      </p>
                    </div>
                  )
                ) : (
                  <p className="text-slate-400">
                    {isEn 
                      ? 'Copy the invitation message and download the card, then send to your guest via SMS/MMS.'
                      : 'Soma maelekezo ya kadi, kisha kabla ya kutuma mwaliko nakili ujumbe na uutumie pamoja na picha uliyopakua kwa njia ya SMS ili kuruhusu mratibu kuendelea naye.'}
                  </p>
                )}
              </div>

              {/* Error Notice if Gateway Failed */}
              {modalError && (
                <div className="p-3.5 bg-rose-500/15 border border-rose-500/30 rounded-xl text-rose-300 text-xs flex flex-col gap-2.5">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
                    <div>
                      <div className="font-bold text-[13px] text-rose-200">{isEn ? 'Gateway Dispatch Notice:' : 'Hitilafu ya Lango la Ujumbe:'}</div>
                      <div className="text-[11px] text-slate-300 mt-1 leading-relaxed">{modalError}</div>
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-rose-500/20">
                    <button
                      type="button"
                      onClick={() => {
                        setModalError(null);
                        handleConfirmSent(activeSendTarget.guest.id, 'whatsapp');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-[11px] flex items-center gap-1.5 cursor-pointer transition shadow"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      {isEn ? 'Send via WhatsApp (Meta API)' : 'Tuma kwa WhatsApp (Meta API)'}
                    </button>
                    <a
                      href={`https://wa.me/${cleanPhoneForWhatsapp(activeSendTarget.guest.phone)}?text=${encodeURIComponent(getGuestMessageText(activeSendTarget.guest, false, true))}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={() => {
                        setModalError(null);
                        handleMarkManualSent(activeSendTarget.guest.id, 'whatsapp');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-[11px] font-semibold flex items-center gap-1.5 cursor-pointer border border-slate-700 transition"
                    >
                      <ExternalLink className="w-3.5 h-3.5 text-emerald-400" />
                      {isEn ? 'Open Direct WhatsApp Web' : 'Fungua WhatsApp ya Mgeni'}
                    </a>
                  </div>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex flex-col space-y-3 pt-2">
                <div className="flex space-x-3">
                  <button
                    type="button"
                    onClick={() => setActiveSendTarget(null)}
                    className="flex-1 py-3 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-xs font-bold text-slate-300 transition cursor-pointer"
                  >
                    {isEn ? 'Cancel' : 'Ghairi'}
                  </button>
                  
                  {activeSendTarget.channel === 'whatsapp' ? (
                    !isEligibleWhatsAppNumber(activeSendTarget.guest.phone, activeSendTarget.guest) ? (
                      <button
                        type="button"
                        disabled={isDispatching}
                        onClick={() => {
                          setActiveSendTarget({ guest: activeSendTarget.guest, channel: 'sms' });
                          handleConfirmSent(activeSendTarget.guest.id, 'sms');
                        }}
                        className={`flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.30)] text-xs font-extrabold text-white transition flex items-center justify-center space-x-1.5 cursor-pointer text-center ${isDispatching ? 'opacity-70 grayscale' : ''}`}
                      >
                        <Smartphone className="w-4 h-4" />
                        <span>{isEn ? 'Send via SMS (No WhatsApp)' : 'Tuma kwa SMS (Haina WhatsApp)'}</span>
                      </button>
                    ) : isMetaWhatsApp ? (
                      <button
                        type="button"
                        disabled={isDispatching}
                        onClick={() => handleConfirmSent(activeSendTarget.guest.id, 'whatsapp')}
                        className={`flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 hover:shadow-[0_0_15px_rgba(16,185,129,0.30)] text-xs font-extrabold text-white transition flex items-center justify-center space-x-1.5 cursor-pointer text-center ${isDispatching ? 'opacity-50 pointer-events-none' : ''}`}
                      >
                        <span>{isDispatching ? (isEn ? 'Sending...' : 'Inatuma...') : (isEn ? 'Send via WhatsApp' : 'Tuma Ujumbe (Send)')}</span>
                      </button>
                    ) : (
                      <a
                        href={`https://wa.me/${cleanPhoneForWhatsapp(activeSendTarget.guest.phone)}?text=${encodeURIComponent(getGuestMessageText(activeSendTarget.guest, false, true))}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => handleConfirmSent(activeSendTarget.guest.id, 'whatsapp')}
                        className={`flex-1 py-3 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 hover:shadow-[0_0_15px_rgba(16,185,129,0.30)] text-xs font-extrabold text-white transition flex items-center justify-center space-x-1.5 cursor-pointer text-center ${isDispatching ? 'opacity-50 pointer-events-none' : ''}`}
                      >
                        <ExternalLink className="w-4 h-4" />
                        <span>{isDispatching ? (isEn ? 'Processing...' : 'Inachakata...') : (isEn ? 'Open WhatsApp' : 'Fungua WhatsApp')}</span>
                      </a>
                    )
                  ) : (
                    <button
                      type="button"
                      disabled={isDispatching}
                      onClick={() => handleConfirmSent(activeSendTarget.guest.id, 'sms')}
                      className={`flex-1 py-3 rounded-xl bg-gradient-to-r from-blue-600 to-purple-600 hover:shadow-[0_0_15px_rgba(59,130,246,0.30)] text-xs font-extrabold text-white transition cursor-pointer text-center ${isDispatching ? 'opacity-70 grayscale' : ''}`}
                    >
                      <span>{isDispatching ? (isEn ? 'Sending...' : 'Inatuma...') : (isEn ? 'Send via SMS' : 'Tuma kwa SMS')}</span>
                    </button>
                  )}
                </div>
                
                {/* Manual Marking fallback */}
                <button
                  type="button"
                  onClick={() => handleMarkManualSent(activeSendTarget.guest.id, activeSendTarget.channel)}
                  className="w-full py-2 bg-transparent hover:bg-white/5 border border-dashed border-white/20 rounded-xl text-[10px] font-bold text-slate-400 transition cursor-pointer"
                >
                  {isEn ? 'Wait, I sent it manually. Mark as Sent without using system API.' : 'Tayari nimeshatuma kwa mkono. Kamilisha bila kutumia Mfumo.'}
                </button>
              </div>
            </motion.div>
          </div>
          </PortalModal>
        )}
      </AnimatePresence>

      {/* Global Toast Notification */}
      <AnimatePresence>
        {toast && (
          <PortalModal>
            <motion.div
              initial={{ opacity: 0, y: -20, scale: 0.95 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -20, scale: 0.95 }}
              className={`fixed top-6 right-6 z-[9999] max-w-md px-5 py-4 rounded-2xl shadow-2xl border flex items-center gap-3 backdrop-blur-xl font-medium text-xs sm:text-sm ${
                toast.type === 'error'
                  ? 'bg-slate-900/95 border-rose-500/50 text-rose-300 shadow-rose-950/40'
                  : toast.type === 'info'
                  ? 'bg-slate-900/95 border-blue-500/50 text-blue-300 shadow-blue-950/40'
                  : 'bg-slate-900/95 border-emerald-500/50 text-emerald-300 shadow-emerald-950/40'
              }`}
            >
              {toast.type === 'error' ? (
                <AlertCircle className="w-5 h-5 text-rose-400 shrink-0" />
              ) : toast.type === 'info' ? (
                <AlertCircle className="w-5 h-5 text-blue-400 shrink-0" />
              ) : (
                <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0" />
              )}
              <span className="leading-snug">{toast.message}</span>
              <button onClick={() => setToast(null)} className="ml-auto p-1 hover:bg-white/10 rounded-lg text-slate-400 hover:text-white transition cursor-pointer">
                <X className="w-4 h-4" />
              </button>
            </motion.div>
          </PortalModal>
        )}
      </AnimatePresence>

      {/* Dedicated Message Preview Modal */}
      <AnimatePresence>
        {previewModalGuest && (
          <PortalModal key="preview-modal-portal">
            <div className="fixed inset-0 bg-black/85 backdrop-blur-md flex items-center justify-center p-4 z-[9998] animate-fade-in" id="message-preview-modal-overlay">
              <motion.div
                initial={{ opacity: 0, scale: 0.92, y: 15 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.92, y: 15 }}
                transition={{ type: "spring", damping: 25, stiffness: 300 }}
                className="bg-[#0f172a] border border-white/10 rounded-3xl p-5 sm:p-7 max-w-xl w-full shadow-2xl space-y-4 text-left font-sans text-white relative max-h-[92vh] overflow-y-auto scrollbar-thin"
              >
                {/* Modal Header */}
                <div className="flex items-center justify-between border-b border-white/10 pb-3">
                  <div className="flex items-center space-x-2.5">
                    <div className="p-2.5 rounded-xl bg-blue-500/15 text-blue-400 border border-blue-500/30">
                      <Eye className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-extrabold text-white">
                        {isEn ? 'Formatted Message Preview' : 'Uhakiki wa Ujumbe Ulioumbwa'}
                      </h3>
                      <p className="text-[10.5px] text-slate-400">
                        {isEn ? 'Generated text with personalized guest variables' : 'Maandishi halisi yatakayofika kwa mgeni baada ya vigezo kujazwa'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPreviewModalGuest(null)}
                    className="p-1.5 rounded-xl hover:bg-white/10 text-slate-400 hover:text-white transition cursor-pointer"
                  >
                    <X className="w-5 h-5" />
                  </button>
                </div>

                {/* Guest Navigation / Selector Toolbar */}
                <div className="flex items-center justify-between bg-slate-900/90 p-2 rounded-xl border border-white/10 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const idx = guests.findIndex(g => g.id === previewModalGuest.id);
                      const prevG = idx > 0 ? guests[idx - 1] : guests[guests.length - 1];
                      if (prevG) setPreviewModalGuest(prevG);
                    }}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 transition cursor-pointer flex items-center gap-1 text-[11px] font-bold"
                    title={isEn ? "Previous guest" : "Mgeni aliyetangulia"}
                  >
                    <ChevronLeft className="w-4 h-4" />
                    <span className="hidden sm:inline">{isEn ? "Prev" : "Kabla"}</span>
                  </button>

                  <div className="flex-1 min-w-0 text-center">
                    <select
                      value={previewModalGuest.id}
                      onChange={(e) => {
                        const selected = guests.find(g => g.id === e.target.value);
                        if (selected) setPreviewModalGuest(selected);
                      }}
                      className="w-full bg-slate-950 text-white font-bold text-xs p-1.5 rounded-lg border border-white/10 outline-none truncate cursor-pointer text-center"
                    >
                      {guests.map((g, idx) => (
                        <option key={g.id} value={g.id} className="bg-slate-900 text-white">
                          {idx + 1}. {g.name} ({g.phone || 'Bila Namba'})
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      const idx = guests.findIndex(g => g.id === previewModalGuest.id);
                      const nextG = idx >= 0 && idx < guests.length - 1 ? guests[idx + 1] : guests[0];
                      if (nextG) setPreviewModalGuest(nextG);
                    }}
                    className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-slate-300 transition cursor-pointer flex items-center gap-1 text-[11px] font-bold"
                    title={isEn ? "Next guest" : "Mgeni anayefuata"}
                  >
                    <span className="hidden sm:inline">{isEn ? "Next" : "Fuata"}</span>
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>

                {/* Channel Selector Tabs inside Modal */}
                <div className="flex items-center justify-between border-b border-white/10 pb-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setPreviewModalChannel('sms')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                        previewModalChannel === 'sms'
                          ? 'bg-blue-600 text-white shadow-md'
                          : 'bg-white/5 text-slate-400 hover:text-white'
                      }`}
                    >
                      <Smartphone className="w-3.5 h-3.5" />
                      <span>SMS Format</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setPreviewModalChannel('whatsapp')}
                      className={`px-3 py-1.5 rounded-xl text-xs font-bold transition flex items-center gap-1.5 cursor-pointer ${
                        previewModalChannel === 'whatsapp'
                          ? 'bg-emerald-600 text-white shadow-md'
                          : 'bg-white/5 text-slate-400 hover:text-white'
                      }`}
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      <span>WhatsApp Format</span>
                    </button>
                  </div>

                  <span className="text-[10px] font-mono text-slate-400">
                    RSVP: <strong className="text-white">{previewModalGuest.rsvpStatus}</strong>
                  </span>
                </div>

                {/* Main Preview Container */}
                {(() => {
                  const modalText = getGuestMessageText(
                    previewModalGuest,
                    previewModalChannel === 'sms',
                    previewModalChannel === 'whatsapp' || sendSmsLink
                  );
                  const { charLen, smsParts } = getSmsStats(modalText);

                  return (
                    <div className="space-y-3">
                      {/* Metas / Diagnostics Bar */}
                      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[10px] font-mono">
                        <div className="p-2 rounded-xl bg-slate-900 border border-white/5 space-y-0.5">
                          <span className="text-slate-400 block">{isEn ? "Target Guest:" : "Mgeni Mlengwa:"}</span>
                          <span className="text-white font-bold truncate block">{previewModalGuest.name}</span>
                        </div>
                        <div className="p-2 rounded-xl bg-slate-900 border border-white/5 space-y-0.5">
                          <span className="text-slate-400 block">{isEn ? "Phone Number:" : "Namba ya Simu:"}</span>
                          <span className="text-blue-300 font-bold font-mono block">{previewModalGuest.phone || 'N/A'}</span>
                        </div>
                        <div className="p-2 rounded-xl bg-slate-900 border border-white/5 space-y-0.5 col-span-2 sm:col-span-1">
                          <span className="text-slate-400 block">{isEn ? "Card Code:" : "Kadi / Namba:"}</span>
                          <span className="text-emerald-400 font-bold block">{previewModalGuest.code || 'DOUBLE'}</span>
                        </div>
                      </div>

                      {/* Character Count & Cost Breakdown */}
                      {previewModalChannel === 'sms' ? (
                        <div className="p-2.5 rounded-xl bg-blue-500/10 border border-blue-500/20 text-blue-200 text-[10.5px] flex items-center justify-between font-mono">
                          <span>
                            Herufi: <strong>{charLen}</strong> / {MAX_SMS_3_PARTS_CHARS}
                          </span>
                          <span>
                            Gharama: <strong>{smsParts} / 3 SMS</strong>
                          </span>
                          <span className="text-emerald-300 font-bold">
                            {sendSmsLink ? "SMS 2 (Link Ipo)" : "Sender ID Ready"}
                          </span>
                        </div>
                      ) : (
                        <div className="p-2.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-200 text-[10.5px] flex items-center justify-between font-mono">
                          <span>
                            Njia: <strong>WhatsApp Cloud / Web</strong>
                          </span>
                          <span className="text-emerald-300 font-bold">
                            Link Active & Formatted
                          </span>
                        </div>
                      )}

                      {/* Realistic Visual Message Box */}
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between">
                          <span className="text-[10px] font-bold text-slate-400 font-mono tracking-wider">
                            {isEn ? 'MESSAGE CONTENT PREVIEW' : 'MAUDHUI YA UJUMBE YATAKAYOTUMWA'}
                          </span>
                          <button
                            type="button"
                            onClick={() => {
                              navigator.clipboard.writeText(modalText);
                              setCopyPreviewSuccess(true);
                              setTimeout(() => setCopyPreviewSuccess(false), 2000);
                            }}
                            className="flex items-center space-x-1 text-[10.5px] font-bold text-blue-400 hover:text-blue-300 transition cursor-pointer"
                          >
                            {copyPreviewSuccess ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Clipboard className="w-3.5 h-3.5" />}
                            <span>{copyPreviewSuccess ? (isEn ? 'Copied!' : 'Imenakiliwa!') : (isEn ? 'Copy Text' : 'Nakili Maandishi')}</span>
                          </button>
                        </div>

                        <div
                          className={`p-4 rounded-2xl border text-xs sm:text-[12.5px] leading-relaxed whitespace-pre-wrap max-h-[220px] overflow-y-auto select-all scrollbar-thin shadow-inner ${
                            previewModalChannel === 'whatsapp'
                              ? 'bg-[#0b141a] border-emerald-500/30 text-[#e9edef] font-sans'
                              : 'bg-[#04080e] border-blue-500/30 text-slate-100 font-mono'
                          }`}
                        >
                          {modalText}
                        </div>
                      </div>

                      {/* Modal Footer Actions */}
                      <div className="flex flex-wrap items-center space-x-2 pt-2 border-t border-white/10">
                        <button
                          type="button"
                          onClick={() => setPreviewModalGuest(null)}
                          className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-bold text-slate-300 transition cursor-pointer text-center"
                        >
                          {isEn ? 'Close' : 'Funga'}
                        </button>

                        <button
                          type="button"
                          onClick={() => {
                            const target = previewModalGuest;
                            const channel = previewModalChannel;
                            setPreviewModalGuest(null);
                            handleSendSingle(target.id, channel);
                          }}
                          className={`flex-1 py-2.5 px-4 rounded-xl text-xs font-extrabold text-white transition flex items-center justify-center space-x-1.5 cursor-pointer text-center shadow-lg ${
                            previewModalChannel === 'whatsapp'
                              ? 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-950/40'
                              : 'bg-blue-600 hover:bg-blue-500 shadow-blue-950/40'
                          }`}
                        >
                          <Send className="w-4 h-4" />
                          <span>{isEn ? `Send via ${previewModalChannel.toUpperCase()}` : `Tuma kwa ${previewModalChannel.toUpperCase()}`}</span>
                        </button>
                      </div>
                    </div>
                  );
                })()}
              </motion.div>
            </div>
          </PortalModal>
        )}
      </AnimatePresence>

      {/* Confirmation Modal */}
      <AnimatePresence>
        {confirmModalConfig.isOpen && (
          <PortalModal>
            <div className="fixed inset-0 z-[9999] bg-slate-950/80 backdrop-blur-md flex items-center justify-center p-4">
              <motion.div
                initial={{ opacity: 0, scale: 0.95, y: 10 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95, y: 0 }}
                className="bg-slate-900 border border-slate-700/80 rounded-2xl p-6 max-w-md w-full shadow-2xl space-y-4 text-left"
              >
                <div className="flex items-center space-x-3">
                  <div className="p-3 bg-blue-500/10 text-blue-400 rounded-xl border border-blue-500/20">
                    <RefreshCw className="w-6 h-6" />
                  </div>
                  <h3 className="text-base font-bold text-white">{confirmModalConfig.title}</h3>
                </div>
                
                <p className="text-xs sm:text-sm text-slate-300 leading-relaxed">
                  {confirmModalConfig.message}
                </p>

                {confirmModalConfig.previewText && (
                  <div className="space-y-1.5 pt-1 border-t border-white/10">
                    <span className="text-[10px] font-mono uppercase tracking-wider text-slate-400 font-bold block">
                      {isEn ? "Sample Formatted Message Preview:" : "Mwonjo wa Ujumbe Utakaotumwa:"}
                    </span>
                    <div className="bg-slate-950 p-3 rounded-xl border border-white/10 font-mono text-[10.5px] text-slate-200 leading-relaxed whitespace-pre-wrap max-h-28 overflow-y-auto select-all scrollbar-thin">
                      {confirmModalConfig.previewText}
                    </div>
                  </div>
                )}

                <div className="flex space-x-3 pt-2">
                  <button
                    type="button"
                    onClick={() => setConfirmModalConfig(prev => ({ ...prev, isOpen: false }))}
                    className="flex-1 py-2.5 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-xl text-xs font-bold text-slate-300 transition cursor-pointer"
                  >
                    {isEn ? 'Cancel' : 'Ghairi'}
                  </button>
                  <button
                    type="button"
                    onClick={confirmModalConfig.onConfirm}
                    className="flex-1 py-2.5 bg-blue-600 hover:bg-blue-500 shadow-lg shadow-blue-600/30 rounded-xl text-xs font-bold text-white transition cursor-pointer"
                  >
                    {confirmModalConfig.confirmText}
                  </button>
                </div>
              </motion.div>
            </div>
          </PortalModal>
        )}
      </AnimatePresence>

    </div>
  );
}
