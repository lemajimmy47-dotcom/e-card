import React, { useState, useMemo, useEffect } from 'react';
import { UwalemiState, UwalemiSmsConfig, UwalemiMessageLog, UwalemiMember, UwalemiEmergencyFund } from '../../types/uwalemi';
import { 
  sendUwalemiSms, 
  sortMembersByLeadership, 
  calculateAllMembersFeeDebts, 
  calculateMemberFeeDebt,
  formatPersonalizedUwalemiSms,
  getSwahiliDayAndDate,
  formatSwahiliDate,
  triggerMonthlyAutoRemindersApi,
  UwalemiMemberFeeDebtInfo,
  UWALEMI_THREE_MONTHS_ALERT_TEMPLATE,
  UWALEMI_DEFAULT_DEBT_REMINDER_TEMPLATE
} from '../../services/uwalemiService';
import { 
  Send, 
  MessageSquare, 
  Settings, 
  CheckCircle2, 
  XCircle, 
  Clock, 
  Users, 
  Key, 
  ShieldAlert, 
  Smartphone, 
  Share2, 
  RefreshCw,
  Sliders,
  History,
  Sparkles,
  AlertTriangle,
  AlertCircle,
  Check,
  Search,
  Calendar,
  DollarSign,
  Tag,
  Scale,
  CreditCard,
  Layers,
  ShieldCheck,
  Zap,
  Eye,
  Copy,
  HeartHandshake,
  MapPin,
  Building2,
  Info,
  Lock,
  Trash2
} from 'lucide-react';

interface Props {
  state: UwalemiState;
  onSaveState: (state: UwalemiState) => Promise<boolean>;
  initialRecipients?: { name: string; phone: string; memberNo: string; memberId?: string }[];
  initialTemplate?: string;
  readOnly?: boolean;
}

export const UwalemiSmsCenter: React.FC<Props> = ({
  state,
  onSaveState,
  initialRecipients,
  initialTemplate,
  readOnly = false
}) => {
  const [activeSubTab, setActiveSubTab] = useState<'compose' | 'gateway' | 'logs'>('compose');
  
  // Default smart template with clear itemized breakdown of monthly fees, fines, and grand total
  const defaultSmartTemplate = UWALEMI_DEFAULT_DEBT_REMINDER_TEMPLATE;
  const defaultFinesOnlyTemplate = `Habari {name}, Taarifa ya UWALEMI: Unakumbushwa kulipa faini zako: {fainiSummary}. Jumla ya faini unayodaiwa ni {faini}. Tafadhali lipa kupitia {lipaNamba}. Ahsante, Lema, Nguvu Moja!`;
  const defaultThreeMonthsAlertTemplate = UWALEMI_THREE_MONTHS_ALERT_TEMPLATE;

  // Compose State
  const [recipientFilter, setRecipientFilter] = useState<'all' | 'all_debtors' | 'three_months_debt' | 'fee_debt_only' | 'fines_only' | 'meeting_fines_only' | 'late_fee_fines_only' | 'unpaid_month' | 'custom'>(
    initialTemplate
      ? (initialTemplate.toLowerCase().includes('miezi mitatu') || initialTemplate.toLowerCase().includes('zaidi ya miezi')
          ? (initialRecipients && initialRecipients.length > 0 ? 'custom' : 'three_months_debt')
          : (initialTemplate.toLowerCase().includes('faini')
              ? (initialRecipients && initialRecipients.length > 0 ? 'custom' : 'fines_only')
              : (initialRecipients && initialRecipients.length > 0 ? 'custom' : 'all_debtors')))
      : 'all_debtors'
  );
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>(
    initialRecipients && initialRecipients.length > 0
      ? initialRecipients.map(r => r.memberId || '').filter(Boolean)
      : []
  );
  const [memberSearchTerm, setMemberSearchTerm] = useState<string>('');
  
  const [messageText, setMessageText] = useState<string>(
    initialTemplate || defaultSmartTemplate
  );
  const [messageType, setMessageType] = useState<'broadcast' | 'reminder' | 'emergency' | 'meeting' | 'receipt'>(
    'reminder'
  );
  const [isSending, setIsSending] = useState(false);
  const [sendResult, setSendResult] = useState<{ success: boolean; message: string } | null>(null);
  const [previewMemberIndex, setPreviewMemberIndex] = useState<number>(0);
  const [resendingLogId, setResendingLogId] = useState<string | null>(null);
  const [resendLogFeedback, setResendLogFeedback] = useState<{ id: string; success: boolean; message: string } | null>(null);
  const [selectedLogForModal, setSelectedLogForModal] = useState<UwalemiMessageLog | any | null>(null);
  const [copiedLogId, setCopiedLogId] = useState<string | null>(null);
  const [logSearchTerm, setLogSearchTerm] = useState<string>('');
  const [logStatusFilter, setLogStatusFilter] = useState<'all' | 'failed' | 'delivered'>('all');

  // Sync props when user triggers SMS from external tabs (like Fines report or Meetings)
  useEffect(() => {
    if (initialTemplate) {
      setMessageText(initialTemplate);
      if (initialTemplate.toLowerCase().includes('miezi mitatu') || initialTemplate.toLowerCase().includes('zaidi ya miezi')) {
        if (initialRecipients && initialRecipients.length > 0) {
          setRecipientFilter('custom');
          setSelectedMemberIds(initialRecipients.map(r => r.memberId || '').filter(Boolean));
        } else {
          setRecipientFilter('three_months_debt');
        }
      } else if (initialTemplate.toLowerCase().includes('faini')) {
        if (initialRecipients && initialRecipients.length > 0) {
          setRecipientFilter('custom');
          setSelectedMemberIds(initialRecipients.map(r => r.memberId || '').filter(Boolean));
        } else {
          setRecipientFilter('fines_only');
        }
      } else if (initialRecipients && initialRecipients.length > 0) {
        setRecipientFilter('custom');
        setSelectedMemberIds(initialRecipients.map(r => r.memberId || '').filter(Boolean));
      }
    } else if (initialRecipients && initialRecipients.length > 0) {
      setRecipientFilter('custom');
      setSelectedMemberIds(initialRecipients.map(r => r.memberId || '').filter(Boolean));
    }
  }, [initialTemplate, initialRecipients]);

  // Strict Gateway Profile Isolation Helpers
  const hydrateUwalemiSmsConfig = (existing?: Partial<UwalemiSmsConfig> | null): UwalemiSmsConfig => {
    const rawProv = String(existing?.provider || 'simulation').toLowerCase();
    const provider: 'swalasms' | 'meseji' | 'simulation' =
      rawProv === 'meseji' ? 'meseji' : (rawProv === 'swalasms' ? 'swalasms' : 'simulation');

    const swalaSenderRaw = existing?.swalasmsConfig?.senderId || (rawProv === 'swalasms' ? existing?.senderId : '') || 'UWALEMI';
    const swalaSender = (swalaSenderRaw && !swalaSenderRaw.includes('-') && swalaSenderRaw !== 'EVENT CARD' && swalaSenderRaw !== 'MESEJI')
      ? swalaSenderRaw
      : 'UWALEMI';

    const mesejiSenderRaw = existing?.mesejiConfig?.senderId || (rawProv === 'meseji' ? existing?.senderId : '') || 'UWALEMI';
    const mesejiSender = (mesejiSenderRaw && !mesejiSenderRaw.includes('-') && mesejiSenderRaw !== 'EVENT CARD')
      ? mesejiSenderRaw
      : 'UWALEMI';

    const swalasmsConfig = {
      apiKey: (existing?.swalasmsConfig?.apiKey ?? (rawProv === 'swalasms' ? existing?.apiKey : '') ?? '').trim(),
      senderId: swalaSender,
      baseUrl: existing?.swalasmsConfig?.baseUrl && existing.swalasmsConfig.baseUrl.includes('swalasms.com')
        ? existing.swalasmsConfig.baseUrl
        : 'https://swalasms.com/api/v1/sms/quick-message'
    };

    const mesejiConfig = {
      apiKey: (existing?.mesejiConfig?.apiKey ?? (rawProv === 'meseji' ? existing?.apiKey : '') ?? '').trim(),
      senderId: mesejiSender,
      baseUrl: existing?.mesejiConfig?.baseUrl && existing.mesejiConfig.baseUrl.includes('meseji.co.tz')
        ? existing.mesejiConfig.baseUrl
        : 'https://meseji.co.tz/api/v1/sms/send'
    };

    const activeProfile = provider === 'meseji'
      ? mesejiConfig
      : (provider === 'swalasms' ? swalasmsConfig : { apiKey: '', senderId: 'UWALEMI', baseUrl: '' });

    return {
      provider,
      apiKey: activeProfile.apiKey,
      secretKey: '',
      senderId: activeProfile.senderId,
      baseUrl: activeProfile.baseUrl,
      swalasmsConfig,
      mesejiConfig,
      autoSendReceipts: existing?.autoSendReceipts ?? true,
      autoSendMeetingAlerts: existing?.autoSendMeetingAlerts ?? true,
      autoSendMonthlyReminder: existing?.autoSendMonthlyReminder ?? true
    };
  };

  const switchIsolatedGateway = (current: UwalemiSmsConfig, targetProvider: 'swalasms' | 'meseji' | 'simulation'): UwalemiSmsConfig => {
    const swalasmsProfile = current.swalasmsConfig || {
      apiKey: current.provider === 'swalasms' ? (current.apiKey || '').trim() : '',
      senderId: current.provider === 'swalasms' ? (current.senderId || 'UWALEMI') : 'UWALEMI',
      baseUrl: 'https://swalasms.com/api/v1/sms/quick-message'
    };
    const mesejiProfile = current.mesejiConfig || {
      apiKey: current.provider === 'meseji' ? (current.apiKey || '').trim() : '',
      senderId: current.provider === 'meseji' ? (current.senderId || 'UWALEMI') : 'UWALEMI',
      baseUrl: 'https://meseji.co.tz/api/v1/sms/send'
    };

    if (current.provider === 'swalasms') {
      swalasmsProfile.apiKey = (current.apiKey || '').trim();
      swalasmsProfile.senderId = (current.senderId && current.senderId !== 'EVENT CARD' && current.senderId !== 'MESEJI') ? current.senderId : 'UWALEMI';
      swalasmsProfile.baseUrl = 'https://swalasms.com/api/v1/sms/quick-message';
    } else if (current.provider === 'meseji') {
      mesejiProfile.apiKey = (current.apiKey || '').trim();
      mesejiProfile.senderId = (current.senderId && current.senderId !== 'EVENT CARD') ? current.senderId : 'UWALEMI';
      mesejiProfile.baseUrl = 'https://meseji.co.tz/api/v1/sms/send';
    }

    const nextActive = targetProvider === 'meseji'
      ? mesejiProfile
      : (targetProvider === 'swalasms' ? swalasmsProfile : { apiKey: '', senderId: 'UWALEMI', baseUrl: '' });

    return {
      ...current,
      provider: targetProvider,
      apiKey: nextActive.apiKey,
      secretKey: '',
      senderId: nextActive.senderId,
      baseUrl: nextActive.baseUrl,
      swalasmsConfig: { ...swalasmsProfile },
      mesejiConfig: { ...mesejiProfile }
    };
  };

  // Gateway Config State (preserves exact provider without coercion)
  const [gatewayConfig, setGatewayConfig] = useState<UwalemiSmsConfig>(() => hydrateUwalemiSmsConfig(state.groupSettings?.smsConfig));

  // Keep gatewayConfig synced with state.groupSettings.smsConfig if updated externally
  useEffect(() => {
    if (state.groupSettings?.smsConfig) {
      setGatewayConfig(hydrateUwalemiSmsConfig(state.groupSettings.smsConfig));
    }
  }, [state.groupSettings?.smsConfig]);

  const [gatewaySaveFeedback, setGatewaySaveFeedback] = useState<{ success: boolean; message: string } | null>(null);
  const [providerSenderIds, setProviderSenderIds] = useState<{ sender_id: string; status: string }[]>([]);
  const [senderIdsFetchError, setSenderIdsFetchError] = useState<string | null>(null);
  const [isFetchingSenderIds, setIsFetchingSenderIds] = useState(false);

  const [isTestingReminders, setIsTestingReminders] = useState(false);
  const [reminderTestResult, setReminderTestResult] = useState<{
    message: string;
    success: boolean;
    deliveredCount: number;
    recipientsCount: number;
    list?: string[];
  } | null>(null);

  const [isCheckingBalance, setIsCheckingBalance] = useState(false);
  const [balanceInfo, setBalanceInfo] = useState<{
    balance?: number | null;
    provider?: string;
    isSimulation?: boolean;
    error?: string;
    raw?: any;
    status?: number;
    globalHasEhub?: boolean;
  } | null>(null);

  // Quick Test SMS state in Gateway sub-tab
  const [testSmsPhone, setTestSmsPhone] = useState('');
  const [testSmsStatus, setTestSmsStatus] = useState<{ loading: boolean; success?: boolean; message?: string } | null>(null);

  const activeProviderDisplay = gatewayConfig.provider === 'meseji'
    ? 'Meseji.co.tz'
    : (gatewayConfig.provider === 'swalasms' ? 'SwalaSMS' : 'Simulation Mode');

  const updateActiveGatewayField = (patch: Partial<{ apiKey: string; senderId: string; baseUrl: string }>) => {
    setGatewayConfig(prev => {
      const next = { ...prev, ...patch };
      if (prev.provider === 'meseji') {
        next.mesejiConfig = {
          apiKey: patch.apiKey !== undefined ? patch.apiKey : (prev.mesejiConfig?.apiKey ?? prev.apiKey ?? ''),
          senderId: patch.senderId !== undefined ? patch.senderId : (prev.mesejiConfig?.senderId ?? prev.senderId ?? 'UWALEMI'),
          baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : (prev.mesejiConfig?.baseUrl ?? 'https://meseji.co.tz/api/v1/sms/send')
        };
      } else if (prev.provider === 'swalasms') {
        next.swalasmsConfig = {
          apiKey: patch.apiKey !== undefined ? patch.apiKey : (prev.swalasmsConfig?.apiKey ?? prev.apiKey ?? ''),
          senderId: patch.senderId !== undefined ? patch.senderId : (prev.swalasmsConfig?.senderId ?? prev.senderId ?? 'UWALEMI'),
          baseUrl: patch.baseUrl !== undefined ? patch.baseUrl : (prev.swalasmsConfig?.baseUrl ?? 'https://swalasms.com/api/v1/sms/quick-message')
        };
      }
      return next;
    });
  };

  const handleSendQuickTestSms = async () => {
    if (readOnly) return;
    if (!testSmsPhone.trim()) {
      setTestSmsStatus({
        loading: false,
        success: false,
        message: 'Tafadhali weka namba ya simu ya kupokea SMS ya majaribio (mf. 07XXXXXXXX au 2557XXXXXXXX).'
      });
      return;
    }
    setTestSmsStatus({ loading: true });
    try {
      // Save current isolated gateway settings first so test dispatches through the exact selected gateway
      const updatedState = {
        ...state,
        groupSettings: {
          ...state.groupSettings,
          smsConfig: gatewayConfig
        }
      };
      await onSaveState(updatedState);

      const result = await sendUwalemiSms({
        recipients: [
          {
            phone: testSmsPhone.trim(),
            name: 'Majaribio ya SMS',
            customMessage: `Habari! Hii ni SMS ya majaribio kutoka UWALEMI kupitia ${activeProviderDisplay} (${gatewayConfig.senderId || 'UWALEMI'}). Muunganisho uko salama.`
          }
        ],
        message: `Habari! Hii ni SMS ya majaribio kutoka UWALEMI kupitia ${activeProviderDisplay}.`,
        messageType: 'receipt'
      });
      setTestSmsStatus({
        loading: false,
        success: result.success,
        message: result.message || result.error || (result.success
          ? `[${activeProviderDisplay.toUpperCase()}] SMS ya majaribio imetumwa kikamilifu!`
          : `[${activeProviderDisplay.toUpperCase()}] Imeshindwa kutuma SMS ya majaribio.`)
      });
    } catch (e: any) {
      setTestSmsStatus({
        loading: false,
        success: false,
        message: e.message || `[${activeProviderDisplay.toUpperCase()}] Hitilafu ya mtandao wakati wa kutuma SMS ya majaribio`
      });
    }
  };

  const handleCheckBalance = async () => {
    setIsCheckingBalance(true);
    setBalanceInfo(null);
    try {
      const q = new URLSearchParams({
        source: 'uwalemi',
        provider: gatewayConfig.provider || 'simulation',
        apiKey: gatewayConfig.apiKey || '',
        senderId: gatewayConfig.senderId || 'UWALEMI'
      });
      const res = await fetch(`/api/sms-balance?${q.toString()}`);
      const data = await res.json();
      if (res.ok) {
        setBalanceInfo(data);
      } else {
        setBalanceInfo({ 
          error: data.error || 'Imeshindwa kupata salio', 
          status: res.status, 
          provider: data.provider || gatewayConfig.provider
        });
      }
    } catch (e: any) {
      setBalanceInfo({ error: e.message || 'Hitilafu ya mtandao', provider: gatewayConfig.provider });
    } finally {
      setIsCheckingBalance(false);
    }
  };

  const handleFetchProviderSenderIds = async () => {
    if (gatewayConfig.provider === 'simulation') return;
    setIsFetchingSenderIds(true);
    setSenderIdsFetchError(null);
    setProviderSenderIds([]);
    try {
      const endpoint = gatewayConfig.provider === 'meseji'
        ? '/api/fetch-meseji-sender-ids'
        : '/api/fetch-swalasms-sender-ids';
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiKey: gatewayConfig.apiKey || '' })
      });
      const data = await res.json();
      if (!res.ok || data.success === false) {
        setSenderIdsFetchError(data.error || `Imeshindwa kukagua Sender IDs (HTTP ${res.status})`);
        return;
      }
      const items = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
      const normalized = items
        .map((it: any) => ({
          sender_id: String(it.sender_id || it.id || '').trim(),
          status: String(it.status || 'approved')
        }))
        .filter((it: any) => it.sender_id && it.sender_id.toUpperCase() !== 'EVENT CARD');
      setProviderSenderIds(normalized);
      if (normalized.length === 0) {
        setSenderIdsFetchError(`Hakuna Sender ID zilizopatikana kwenye akaunti yako ya ${activeProviderDisplay}.`);
      }
    } catch (e: any) {
      setSenderIdsFetchError(e.message || `Hitilafu ya mtandao wakati wa kukagua Sender IDs za ${activeProviderDisplay}.`);
    } finally {
      setIsFetchingSenderIds(false);
    }
  };

  const persistGatewaySelection = async (nextProvider: 'swalasms' | 'meseji' | 'simulation', noticeText: string) => {
    if (readOnly) return;
    const nextConfig = switchIsolatedGateway(gatewayConfig, nextProvider);
    setGatewayConfig(nextConfig);
    setBalanceInfo(null);
    setTestSmsStatus(null);
    setProviderSenderIds([]);
    setSenderIdsFetchError(null);
    setSendResult(null);
    const updatedState = {
      ...state,
      groupSettings: {
        ...state.groupSettings,
        smsConfig: nextConfig
      }
    };
    await onSaveState(updatedState);
    setGatewaySaveFeedback({ success: true, message: noticeText });
  };

  const handleSyncMesejiSms = async () => {
    await persistGatewaySelection(
      'meseji',
      'Meseji.co.tz imechaguliwa na kujitegemea (SwalaSMS haiwezi kutumika badala yake).'
    );
  };

  const handleSyncSwalaSms = async () => {
    await persistGatewaySelection(
      'swalasms',
      'SwalaSMS imechaguliwa na kujitegemea (Meseji.co.tz haiwezi kutumika badala yake).'
    );
  };

  const handleSwitchToSimulation = async () => {
    await persistGatewaySelection(
      'simulation',
      'Mfumo umewekwa kwenye Simulation Mode. Ujumbe utarekodiwa kwenye kumbukumbu bila kutumia Meseji.co.tz wala SwalaSMS.'
    );
  };

  const members = useMemo(() => sortMembersByLeadership(state.members || []), [state.members]);
  const messageLogs = state.messageLogs || [];

  // Calculate debts for all members
  const memberDebts = useMemo(() => {
    return calculateAllMembersFeeDebts(state);
  }, [state]);

  const memberDebtsMap = useMemo(() => {
    const map = new Map<string, UwalemiMemberFeeDebtInfo>();
    memberDebts.forEach(d => map.set(d.memberId, d));
    return map;
  }, [memberDebts]);

  // Current month unpaid member IDs
  const currentMonthUnpaidIds = useMemo(() => {
    const currentMonth = new Date().getMonth() + 1;
    const currentYear = new Date().getFullYear();
    const paidIds = new Set(
      (state.monthlyPayments || [])
        .filter(p => p.year === currentYear && p.month === currentMonth && p.status === 'paid')
        .map(p => p.memberId)
    );
    return new Set(members.filter(m => m.status === 'active' && !paidIds.has(m.id)).map(m => m.id));
  }, [state.monthlyPayments, members]);

  // Determine recipients
  const targetRecipients = useMemo(() => {
    if (initialRecipients && initialRecipients.length > 0 && recipientFilter === 'custom' && selectedMemberIds.length === 0) {
      return initialRecipients.map(r => {
        const debt = r.memberId ? memberDebtsMap.get(r.memberId) : memberDebts.find(d => d.memberNo === r.memberNo);
        return {
          name: r.name,
          phone: r.phone,
          memberNo: r.memberNo,
          memberId: r.memberId || debt?.memberId,
          debtAmount: debt?.totalDebt,
          startMonth: debt?.startMonthName,
          endMonth: debt?.endMonthName,
          unpaidMonths: debt?.unpaidMonthsText,
          periodSummary: debt?.periodSummary,
          monthsCount: debt?.unpaidCount
        };
      });
    }

    if (recipientFilter === 'all') {
      return members.filter(m => m.status === 'active').map(m => {
        const debt = memberDebtsMap.get(m.id);
        return {
          name: m.fullName,
          phone: m.phone,
          memberNo: m.memberNo,
          memberId: m.id,
          debtAmount: debt?.totalDebt,
          startMonth: debt?.startMonthName,
          endMonth: debt?.endMonthName,
          unpaidMonths: debt?.unpaidMonthsText,
          periodSummary: debt?.periodSummary,
          monthsCount: debt?.unpaidCount
        };
      });
    }

    if (recipientFilter === 'fee_debt_only') {
      return memberDebts
        .filter(d => (d.feeDebt || 0) > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.feeDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: 0,
          otherFinesDebt: 0,
          totalFinesDebt: 0,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'three_months_debt') {
      return memberDebts
        .filter(d => (d.totalDebt || 0) > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.totalDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: d.lateFeePenalty,
          otherFinesDebt: d.otherFinesDebt,
          totalFinesDebt: d.totalFinesDebt,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: (d.breakdown && d.breakdown.length > 0) ? d.breakdown.map(b => b.monthName).join(', ') : d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'all_debtors') {
      return memberDebts
        .filter(d => d.totalDebt > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.totalDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: d.lateFeePenalty,
          otherFinesDebt: d.otherFinesDebt,
          totalFinesDebt: d.totalFinesDebt,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'fines_only') {
      return memberDebts
        .filter(d => (d.totalFinesDebt || 0) > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.totalDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: d.lateFeePenalty,
          otherFinesDebt: d.otherFinesDebt,
          totalFinesDebt: d.totalFinesDebt,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'meeting_fines_only') {
      return memberDebts
        .filter(d => (d.otherFinesDebt || 0) > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.totalDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: d.lateFeePenalty,
          otherFinesDebt: d.otherFinesDebt,
          totalFinesDebt: d.totalFinesDebt,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'late_fee_fines_only') {
      return memberDebts
        .filter(d => (d.lateFeePenalty || 0) > 0 && d.status === 'active')
        .map(d => ({
          name: d.memberName,
          phone: d.phone,
          memberNo: d.memberNo,
          memberId: d.memberId,
          debtAmount: d.totalDebt,
          feeDebt: d.feeDebt,
          lateFeePenalty: d.lateFeePenalty,
          otherFinesDebt: d.otherFinesDebt,
          totalFinesDebt: d.totalFinesDebt,
          startMonth: d.startMonthName,
          endMonth: d.endMonthName,
          unpaidMonths: d.unpaidMonthsText,
          periodSummary: d.periodSummary,
          monthsCount: d.unpaidCount
        }));
    }

    if (recipientFilter === 'unpaid_month') {
      return members
        .filter(m => currentMonthUnpaidIds.has(m.id))
        .map(m => {
          const debt = memberDebtsMap.get(m.id);
          return {
            name: m.fullName,
            phone: m.phone,
            memberNo: m.memberNo,
            memberId: m.id,
            debtAmount: debt?.totalDebt,
            feeDebt: debt?.feeDebt,
            lateFeePenalty: debt?.lateFeePenalty,
            otherFinesDebt: debt?.otherFinesDebt,
            totalFinesDebt: debt?.totalFinesDebt,
            startMonth: debt?.startMonthName,
            endMonth: debt?.endMonthName,
            unpaidMonths: debt?.unpaidMonthsText,
            periodSummary: debt?.periodSummary,
            monthsCount: debt?.unpaidCount
          };
        });
    }

    // Custom
    return members
      .filter(m => selectedMemberIds.includes(m.id))
      .map(m => {
        const debt = memberDebtsMap.get(m.id);
        return {
          name: m.fullName,
          phone: m.phone,
          memberNo: m.memberNo,
          memberId: m.id,
          debtAmount: debt?.totalDebt,
          feeDebt: debt?.feeDebt,
          lateFeePenalty: debt?.lateFeePenalty,
          otherFinesDebt: debt?.otherFinesDebt,
          totalFinesDebt: debt?.totalFinesDebt,
          startMonth: debt?.startMonthName,
          endMonth: debt?.endMonthName,
          unpaidMonths: debt?.unpaidMonthsText,
          periodSummary: debt?.periodSummary,
          monthsCount: debt?.unpaidCount
        };
      });
  }, [recipientFilter, selectedMemberIds, initialRecipients, members, memberDebts, memberDebtsMap, currentMonthUnpaidIds]);

  const handleApplyTemplate = (type: string) => {
    if (type === 'three_months_debt_alert') {
      setMessageText(defaultThreeMonthsAlertTemplate);
      setMessageType('reminder');
    } else if (type === 'fee_debt_only_reminder' || type === 'smart_debt_reminder') {
      setMessageText(defaultSmartTemplate);
      setMessageType('reminder');
    } else if (type === 'fines_only_reminder') {
      setMessageText(`Habari {name}, Taarifa ya UWALEMI: Unakumbushwa kulipa faini zako: {fainiSummary}. Jumla ya faini unayodaiwa ni {faini}. Tafadhali lipa kupitia {lipaNamba}. Lema, Nguvu Moja!`);
      setMessageType('reminder');
    } else if (type === 'late_fee_fine_reminder') {
      setMessageText(`Habari {name}, Taarifa ya UWALEMI: Unakumbushwa kuwa una faini ya ucheleweshaji wa ada ya miezi {fainiMiezi} (zaidi ya miezi 3 ya neema) kiasi cha {fainiAda}. Tafadhali kamilisha malipo kupitia {lipaNamba}. Lema, Nguvu Moja!`);
      setMessageType('reminder');
    } else if (type === 'meeting_fine_reminder') {
      setMessageText(`Habari {name}, Taarifa ya UWALEMI: Unakumbushwa kulipa faini ya kikao: {fainiVikao}. Tafadhali kamilisha malipo kupitia {lipaNamba}. Lema, Nguvu Moja!`);
      setMessageType('reminder');
    } else if (type === 'single_month_reminder') {
      setMessageText(`Habari {name}, hii ni taarifa ya kukumbusha ada yako ya kikundi cha UWALEMI ya mwezi huu ({monthlyFee}). Tafadhali kamilisha malipo kupitia {lipaNamba}. Lema, Nguvu Moja!`);
      setMessageType('reminder');
    } else if (type === 'meeting_quick_reminder') {
      const upcomingMeeting = state.meetings?.find(m => m.status === 'upcoming') || state.meetings?.[0];
      const { dayName, formattedDate } = getSwahiliDayAndDate(upcomingMeeting?.date);
      const timeStr = upcomingMeeting?.time || '15:00 - 18:00';
      const locationStr = upcomingMeeting?.location || 'White House - Korogwe';
      const titleStr = upcomingMeeting?.title || 'Kikao cha Kawaida cha Mwezi';

      setMessageText(`KUMBUKIZI MUHIMU YA KIKAO - UWALEMI
Habari {name}, unakumbushwa kuhusu ${titleStr} siku ya ${dayName} tarehe ${formattedDate}, kuanzia saa ${timeStr}, eneo: ${locationStr}.

Tafadhali fika mapema bila kuchelewa ili kuepuka faini ya kuchelewa/utoro.

Lema, Nguvu Moja!`);
      setMessageType('meeting');
    } else if (type === 'meeting_notice') {
      const upcomingMeeting = state.meetings?.find(m => m.status === 'upcoming') || state.meetings?.[0];
      const { dayName, formattedDate } = getSwahiliDayAndDate(upcomingMeeting?.date);
      const timeStr = upcomingMeeting?.time || '14:00 - 17:00';
      const locationStr = upcomingMeeting?.location || 'Sinza, Dar es Salaam';

      setMessageText(`Ndugu {name}, unakumbushwa kuwa kutakuwa na kikao cha wanachama siku ya ${dayName} ${formattedDate}, saa ${timeStr}, mahali ${locationStr}.

Kikao hiki ni muhimu, kwani kuna mambo muhimu sana ya kujadili yanayohusu umoja na ustawi wa wanachama. Hivyo, tunasisitiza kila mwanachama kuhudhuria.

Pia, unasisitizwa kulipa ada yako kwa wakati ili kuepuka faini na kuwa nje ya umoja kwa mujibu wa Katiba.

Lipa ada yako kupitia M-Koba au kwa namba 0758219298 – Eva O. Lema.

Aidha, unasisitizwa kufika kwenye kikao kwa wakati bila kuchelewa, ili kuepuka faini.

Tunakuhitaji kwenye kikao. Ushiriki wako ni muhimu sana kwa maendeleo ya umoja wetu.

Karibu na asante kwa ushirikiano wako.

Lema, Nguvu Moja!`);
      setMessageType('meeting');
    } else if (type === 'general_broadcast') {
      setMessageText(`Habari {name}, hii ni taarifa kutoka uongozi wa kikundi cha UWALEMI. Tunaomba ushirikiano wako katika shughuli za kikundi. Lema, Nguvu Moja!`);
      setMessageType('broadcast');
    }
  };

  const insertTag = (tag: string) => {
    setMessageText(prev => prev + ` ${tag} `);
  };

  // Preview formatting
  const previewDebtInfo: UwalemiMemberFeeDebtInfo = useMemo(() => {
    if (targetRecipients.length > 0) {
      const idx = Math.min(previewMemberIndex, targetRecipients.length - 1);
      const rec = targetRecipients[idx];
      if (rec.memberId && memberDebtsMap.has(rec.memberId)) {
        return memberDebtsMap.get(rec.memberId)!;
      }
      const matched = memberDebts.find(d => d.memberNo === rec.memberNo || d.memberName === rec.name);
      if (matched) return matched;
      return {
        memberId: rec.memberId || 'temp',
        memberNo: rec.memberNo || 'UWL-001',
        memberName: rec.name || 'Mjumbe',
        phone: rec.phone || '',
        role: 'Mjumbe',
        status: 'active',
        monthlyFee: 15000,
        feeDebt: rec.feeDebt || rec.debtAmount || 40000,
        lateFeePenalty: rec.lateFeePenalty || 0,
        penaltyMonthsCount: 0,
        unpaidFromJuneCount: 0,
        otherFinesDebt: rec.otherFinesDebt || 0,
        otherFinesPaid: 0,
        totalFinesDebt: rec.totalFinesDebt || 0,
        totalDebt: rec.debtAmount || 40000,
        unpaidCount: rec.monthsCount || 4,
        startMonthName: rec.startMonth || 'Novemba 2023',
        endMonthName: rec.endMonth || 'Februari 2024',
        unpaidMonthsList: ['Nov 2023', 'Des 2023', 'Jan 2024', 'Feb 2024'],
        unpaidMonthsText: rec.unpaidMonths || 'Nov 2023, Des 2023, Jan 2024, Feb 2024',
        periodSummary: rec.periodSummary || 'kuanzia Novemba 2023 hadi Februari 2024 (miezi 4)',
        breakdown: []
      };
    }
    // Default sample preview
    const sample = memberDebts.find(d => d.totalDebt > 0) || memberDebts[0];
    if (sample) return sample;
    return {
      memberId: 'sample',
      memberNo: 'UWL-001',
      memberName: 'James Lema',
      phone: '0712345678',
      role: 'Mjumbe',
      status: 'active',
      monthlyFee: 15000,
      feeDebt: 40000,
      lateFeePenalty: 0,
      penaltyMonthsCount: 0,
      unpaidFromJuneCount: 0,
      otherFinesDebt: 0,
      otherFinesPaid: 0,
      totalFinesDebt: 0,
      totalDebt: 40000,
      unpaidCount: 4,
      startMonthName: 'Novemba 2023',
      endMonthName: 'Februari 2024',
      unpaidMonthsList: ['Nov 2023', 'Des 2023', 'Jan 2024', 'Feb 2024'],
      unpaidMonthsText: 'Nov 2023, Des 2023, Jan 2024, Feb 2024',
      periodSummary: 'kuanzia Novemba 2023 hadi Februari 2024 (miezi 4)',
      breakdown: []
    };
  }, [targetRecipients, previewMemberIndex, memberDebtsMap, memberDebts]);

  const renderedPreviewText = useMemo(() => {
    return formatPersonalizedUwalemiSms(messageText, previewDebtInfo);
  }, [messageText, previewDebtInfo]);

  const handleSendSms = async () => {
    if (readOnly) return;
    if (targetRecipients.length === 0) {
      alert('Tafadhali chagua angalau mpokeaji mmoja mwenye namba ya simu.');
      return;
    }
    if (!messageText.trim()) {
      alert('Tafadhali andika ujumbe wako kwanza.');
      return;
    }

    setIsSending(true);
    setSendResult(null);

    const personalizedRecipients = targetRecipients.map(rec => {
      let debtInfo: UwalemiMemberFeeDebtInfo | undefined;
      if (rec.memberId && memberDebtsMap.has(rec.memberId)) {
        debtInfo = memberDebtsMap.get(rec.memberId);
      } else {
        debtInfo = memberDebts.find(d => (rec.memberNo && d.memberNo === rec.memberNo) || (rec.name && d.memberName === rec.name) || (rec.phone && d.phone === rec.phone));
      }

      const effectiveDebtInfo: UwalemiMemberFeeDebtInfo = debtInfo || {
        memberId: rec.memberId || 'temp',
        memberNo: rec.memberNo || '',
        memberName: rec.name || 'Mjumbe',
        phone: rec.phone || '',
        role: 'Mjumbe',
        status: 'active',
        monthlyFee: 15000,
        feeDebt: rec.feeDebt ?? rec.debtAmount ?? 0,
        lateFeePenalty: rec.lateFeePenalty ?? 0,
        penaltyMonthsCount: Math.max(0, (rec.monthsCount ?? 0) - 3),
        unpaidFromJuneCount: 0,
        otherFinesDebt: rec.otherFinesDebt ?? 0,
        otherFinesPaid: 0,
        totalFinesDebt: rec.totalFinesDebt ?? ((rec.lateFeePenalty ?? 0) + (rec.otherFinesDebt ?? 0)),
        totalDebt: rec.debtAmount ?? 0,
        unpaidCount: rec.monthsCount ?? 0,
        startMonthName: rec.startMonth || '',
        endMonthName: rec.endMonth || '',
        unpaidMonthsList: rec.unpaidMonths ? rec.unpaidMonths.split(', ') : [],
        unpaidMonthsText: rec.unpaidMonths || '',
        periodSummary: rec.periodSummary || '',
        breakdown: []
      };

      const customMessage = formatPersonalizedUwalemiSms(messageText, effectiveDebtInfo);

      return {
        ...rec,
        customMessage
      };
    });

    const result = await sendUwalemiSms({
      recipients: personalizedRecipients,
      message: messageText,
      messageType
    });

    setIsSending(false);
    setSendResult({
      success: result.success,
      message: result.message
    });

    // Unconditionally update messageLogs in state so all sent and failed messages appear in Kumbukumbu immediately
    if (result.allLogs && Array.isArray(result.allLogs) && result.allLogs.length > 0) {
      await onSaveState({
        ...state,
        messageLogs: result.allLogs
      });
    } else if (result.logs && Array.isArray(result.logs) && result.logs.length > 0) {
      const merged = [...result.logs, ...(state.messageLogs || [])];
      await onSaveState({
        ...state,
        messageLogs: merged
      });
    }
  };

  const handleResendLog = async (log: any) => {
    if (readOnly) return;
    const phone = log.recipientPhone || '';
    if (!phone || phone === 'Bila Namba') {
      alert('Hakuna namba sahihi ya simu ya mpokeaji iliyopatikana kwenye kumbukumbu hii.');
      return;
    }
    const textToSend = log.message || log.content || '';
    if (!textToSend) {
      alert('Hakuna ujumbe uliopatikana kwenye kumbukumbu hii.');
      return;
    }

    setResendingLogId(log.id);
    setResendLogFeedback(null);
    try {
      const result = await sendUwalemiSms({
        recipients: [
          {
            memberId: log.memberId,
            phone,
            name: log.recipientName,
            customMessage: textToSend
          }
        ],
        message: textToSend,
        messageType: log.messageType || log.type || 'broadcast',
        resendLogId: log.id
      });

      if (result.success) {
        // Base list to update: prefer result.allLogs if provided, otherwise state.messageLogs
        const baseLogs = (result.allLogs && Array.isArray(result.allLogs) && result.allLogs.length > 0) 
          ? result.allLogs 
          : (state.messageLogs || []);

        let matched = false;
        const finalLogs = baseLogs.map(l => {
          if (String(l.id) === String(log.id) || (l.recipientPhone === phone && l.content === textToSend && l.status === 'failed')) {
            matched = true;
            return {
              ...l,
              status: 'delivered' as const,
              error: undefined,
              timestamp: new Date().toISOString(),
              resentAt: new Date().toISOString()
            };
          }
          return l;
        });

        if (!matched) {
          finalLogs.unshift({
            ...log,
            status: 'delivered' as const,
            error: undefined,
            timestamp: new Date().toISOString(),
            resentAt: new Date().toISOString()
          });
        }

        await onSaveState({
          ...state,
          messageLogs: finalLogs
        });

        setResendLogFeedback({
          id: log.id,
          success: true,
          message: `✓ SMS imetumwa tena kwa mafanikio kwenda kwa ${log.recipientName} (${phone})! Imeondolewa kwenye "Zilizofeli" na kuhamia "Zilizofika".`
        });
      } else {
        // Update error message on this log
        const baseLogs = (result.allLogs && Array.isArray(result.allLogs) && result.allLogs.length > 0) 
          ? result.allLogs 
          : (state.messageLogs || []);

        const finalLogs = baseLogs.map(l => {
          if (String(l.id) === String(log.id)) {
            return {
              ...l,
              status: 'failed' as const,
              error: result.message || result.error || 'Imeshindwa kutuma SMS'
            };
          }
          return l;
        });

        await onSaveState({
          ...state,
          messageLogs: finalLogs
        });

        setResendLogFeedback({
          id: log.id,
          success: false,
          message: `✕ ${result.message || 'Haikuweza kutuma SMS. Hakikisha salio lipo au jaribu tena.'}`
        });
      }
    } catch (e: any) {
      setResendLogFeedback({
        id: log.id,
        success: false,
        message: e.message || 'Hitilafu ya mtandao wakati wa kutuma SMS.'
      });
    } finally {
      setResendingLogId(null);
    }
  };

  const handleDeleteLog = async (logId: string) => {
    if (readOnly) return;
    if (!window.confirm('Je, una uhakika unataka kufuta kumbukumbu hii ya ujumbe uliotumwa?')) {
      return;
    }
    const updatedLogs = messageLogs.filter(l => l.id !== logId);
    await onSaveState({ ...state, messageLogs: updatedLogs });
  };

  const handleClearAllLogs = async () => {
    if (readOnly) return;
    if (!window.confirm(`Je, una uhakika unataka kufuta kumbukumbu zote ${messageLogs.length} za ujumbe? Hatua hii haiwezi kurudishwa.`)) {
      return;
    }
    await onSaveState({ ...state, messageLogs: [] });
  };

  const handleSaveGateway = async (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const syncedConfig = switchIsolatedGateway(gatewayConfig, gatewayConfig.provider);
    setGatewayConfig(syncedConfig);
    const updatedSettings = {
      ...state.groupSettings,
      smsConfig: syncedConfig
    };
    const updatedState = { ...state, groupSettings: updatedSettings };
    await onSaveState(updatedState);
    setGatewaySaveFeedback({
      success: true,
      message: `Mipangilio ya ${activeProviderDisplay} (${(syncedConfig.provider || 'simulation').toUpperCase()}) imehifadhiwa. Mfumo utatumia mtoa huduma huyu pekee bila kubadilisha kiotomatiki endapo hitilafu itatokea.`
    });
  };

  const handleTriggerTestReminders = async () => {
    if (readOnly) return;
    if (!confirm('Je, unataka kutuma/kujaribu vikumbusho vya ada ya mwezi huu sasa kwa wanachama wote ambao hawajalipa mwezi huu?')) {
      return;
    }
    setIsTestingReminders(true);
    setReminderTestResult(null);
    try {
      const res = await triggerMonthlyAutoRemindersApi(true); // forceNow = true
      setReminderTestResult(res);
    } catch (e: any) {
      setReminderTestResult({
        success: false,
        deliveredCount: 0,
        recipientsCount: 0,
        message: e.message || 'Hitilafu imetokea wakati wa kuanzisha vikumbusho'
      });
    } finally {
      setIsTestingReminders(false);
    }
  };

  const debtorsCount = memberDebts.filter(d => d.totalDebt > 0 && d.status === 'active').length;
  const totalDebtsAmount = memberDebts.reduce((sum, d) => sum + (d.status === 'active' ? d.totalDebt : 0), 0);

  return (
    <div className="space-y-6 animate-fadeIn pb-12" id="uwalemi-sms-center">
      {/* Header */}
      <div className="bg-slate-900/60 border border-slate-800 rounded-2xl p-5 backdrop-blur-md">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <MessageSquare className="w-5 h-5 text-emerald-400" />
              <h2 className="text-xl font-bold text-white">Kituo cha SMS & Vikumbusho vya Madeni ya Ada</h2>
              <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                Smart Debt Tracking
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-1">
              Hutambua mwanachama anayedaiwa ada kuanzia mwezi gani, idadi ya miezi, na kiasi halisi anachodaiwa kwa usahihi.
            </p>
          </div>

          {/* Sub-tabs switchers */}
          <div className="flex items-center gap-1.5 bg-slate-950 p-1 rounded-xl border border-slate-800 self-start md:self-auto">
            <button
              onClick={() => setActiveSubTab('compose')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                activeSubTab === 'compose' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Tuma Ujumbe (Compose)
            </button>
            <button
              onClick={() => setActiveSubTab('gateway')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                activeSubTab === 'gateway' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Mipangilio ya Gateway
            </button>
            <button
              onClick={() => setActiveSubTab('logs')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                activeSubTab === 'logs' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Kumbukumbu ({messageLogs.length})
            </button>
          </div>
        </div>
      </div>

      {/* VIEW 1: COMPOSE & SEND */}
      {activeSubTab === 'compose' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Left 2 Cols: Composer */}
          <div className="lg:col-span-2 bg-slate-900/70 border border-slate-800 rounded-2xl p-6 backdrop-blur-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Send className="w-4 h-4 text-emerald-400" />
                Andika Ujumbe kwa Wajumbe ({targetRecipients.length} Wateule)
              </h3>
              <span className="text-xs text-slate-400 font-mono">
                Sender ID: <strong className="text-emerald-400">{gatewayConfig.senderId || 'UWALEMI'}</strong>
              </span>
            </div>

            {/* Quick Templates Pills */}
            <div>
              <span className="text-[11px] text-slate-400 block mb-1.5 font-semibold">Violezo vya Haraka (Ada & Faini Pekee):</span>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRecipientFilter('three_months_debt');
                    handleApplyTemplate('three_months_debt_alert');
                  }}
                  className="px-3 py-1 rounded-lg bg-red-600/30 hover:bg-red-600/40 text-red-200 text-[11px] font-bold border border-red-500/50 cursor-pointer flex items-center gap-1.5 shadow-sm ring-1 ring-red-500/30"
                  title="Weka ujumbe wa Alert ya Katiba na onyo la faini ya tarehe 1 kwa wanachama wote wenye madeni yote (ada na faini)"
                >
                  <AlertCircle className="w-3.5 h-3.5 text-red-400" />
                  🚨 Alert ya Katiba (Wenye Madeni Yote)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecipientFilter('all_debtors');
                    handleApplyTemplate('smart_debt_reminder');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[11px] font-bold border border-amber-500/40 cursor-pointer flex items-center gap-1 shadow-sm"
                >
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  ⚡ Ada + Faini (Mchanganuo Kamili)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRecipientFilter('fee_debt_only');
                    handleApplyTemplate('fee_debt_only_reminder');
                  }}
                  className="px-2.5 py-1 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[11px] font-bold border border-emerald-500/40 cursor-pointer flex items-center gap-1 shadow-sm"
                >
                  <Sparkles className="w-3.5 h-3.5 text-emerald-400" />
                  💳 Madeni ya Ada Pekee (Bila Faini)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('fines_only_reminder')}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[11px] font-bold border border-rose-500/40 cursor-pointer flex items-center gap-1 shadow-sm"
                >
                  <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
                  🚨 Faini Zote Pekee (Vikao + Ucheleweshaji)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('meeting_fine_reminder')}
                  className="px-2.5 py-1 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 text-[11px] font-semibold border border-rose-500/30 cursor-pointer flex items-center gap-1"
                >
                  <Scale className="w-3 h-3 text-rose-400" />
                  🏛️ Faini ya Kikao Pekee
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('late_fee_fine_reminder')}
                  className="px-2.5 py-1 rounded-lg bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 text-[11px] font-semibold border border-amber-500/30 cursor-pointer"
                >
                  ⚠️ Faini ya Ada (&gt;Miezi 3)
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('single_month_reminder')}
                  className="px-2.5 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-[11px] font-semibold border border-slate-700 cursor-pointer"
                >
                  💳 Ada ya Mwezi Huu Pekee
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('meeting_quick_reminder')}
                  className="px-2.5 py-1 rounded-lg bg-blue-500/20 hover:bg-blue-500/30 text-blue-300 text-[11px] font-bold border border-blue-500/40 cursor-pointer flex items-center gap-1 shadow-sm"
                >
                  ⏰ Kumbukizi ya Kikao
                </button>
                <button
                  type="button"
                  onClick={() => handleApplyTemplate('meeting_notice')}
                  className="px-2.5 py-1 rounded-lg bg-blue-500/15 hover:bg-blue-500/25 text-blue-300 text-[11px] font-semibold border border-blue-500/30 cursor-pointer flex items-center gap-1"
                >
                  📜 Wito Rasmi wa Kikao
                </button>
              </div>
            </div>

            {/* Tag Badges Toolbar */}
            <div className="bg-slate-950/60 p-2.5 rounded-xl border border-slate-800">
              <span className="text-[10px] uppercase font-bold text-slate-400 tracking-wider block mb-1.5 flex items-center gap-1">
                <Tag className="w-3 h-3 text-emerald-400" />
                Bofya Kigezo Kuingiza Kwenye Ujumbe (Dynamic Tags):
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => insertTag('{name}')}
                  title="Jina la Mwanachama"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-emerald-400 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{name}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{feeDebt}')}
                  title="Deni la Ada Pekee (mf. TZS 45,000)"
                  className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10.5px] font-mono border border-amber-500/40 cursor-pointer font-bold"
                >
                  {"{feeDebt}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{faini}')}
                  title="Jumla ya Faini Yote (Ucheleweshaji + Vikao)"
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10.5px] font-mono border border-rose-500/40 cursor-pointer font-bold"
                >
                  {"{faini}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiAda}')}
                  title="Faini ya Ucheleweshaji Ada (Kuanzia Mwezi 6, TZS 5,000/mwezi baada ya miezi 3)"
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10.5px] font-mono border border-rose-500/40 cursor-pointer font-bold"
                >
                  {"{fainiAda}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiVikao}')}
                  title="Mchanganuo Kamili wa Faini za Vikao (Kutohudhuria/Kuchelewa, Jina la Kikao, Tarehe na Kiasi)"
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10.5px] font-mono border border-rose-500/40 cursor-pointer font-bold"
                >
                  {"{fainiVikao}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiVikaoTarehe}')}
                  title="Tarehe ya Kikao Chenye Faini (mf. 15/05/2026)"
                  className="px-2 py-0.5 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[10.5px] font-mono border border-rose-500/30 cursor-pointer"
                >
                  {"{fainiVikaoTarehe}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiVikaoJina}')}
                  title="Jina la Kikao Chenye Faini (mf. Kikao cha Mei)"
                  className="px-2 py-0.5 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[10.5px] font-mono border border-rose-500/30 cursor-pointer"
                >
                  {"{fainiVikaoJina}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiVikaoKiasi}')}
                  title="Kiasi cha Pesa cha Faini ya Kikao Pekee (mf. TZS 10,000)"
                  className="px-2 py-0.5 rounded bg-rose-500/10 hover:bg-rose-500/20 text-rose-300 text-[10.5px] font-mono border border-rose-500/30 cursor-pointer"
                >
                  {"{fainiVikaoKiasi}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiSummary}')}
                  title="Muhtasari wa Faini (Ada na Vikao)"
                  className="px-2 py-0.5 rounded bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 text-[10.5px] font-mono border border-rose-500/40 cursor-pointer"
                >
                  {"{fainiSummary}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{fainiMiezi}')}
                  title="Idadi ya Miezi ya Faini ya Ada"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{fainiMiezi}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{totalDebt}')}
                  title="Jumla ya Kiasi Chote Anachodaiwa (Ada + Faini Zote)"
                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10.5px] font-mono border border-emerald-500/40 cursor-pointer font-bold"
                >
                  {"{totalDebt}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{muhtasari_mfupi_madeni}')}
                  title="Muhtasari Mfupi wa Ada na Faini Zote"
                  className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300 text-[10.5px] font-mono border border-red-500/40 cursor-pointer font-bold"
                >
                  {"{muhtasari_mfupi_madeni}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{jumlaKuu}')}
                  title="Jumla Kuu (Ada + Faini Zote)"
                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10.5px] font-mono border border-emerald-500/40 cursor-pointer font-bold"
                >
                  {"{jumlaKuu}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{startMonth}')}
                  title="Mwezi Anaoanzia Kudaiwa (mf. Novemba 2023)"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{startMonth}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{endMonth}')}
                  title="Mwezi wa Mwisho Anaodaiwa (mf. Februari 2024)"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{endMonth}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{periodSummary}')}
                  title="Maelezo ya Kipindi (mf. kuanzia Novemba 2023 hadi Februari 2024 (miezi 4))"
                  className="px-2 py-0.5 rounded bg-purple-500/20 hover:bg-purple-500/30 text-purple-300 text-[10.5px] font-mono border border-purple-500/40 cursor-pointer font-bold"
                >
                  {"{periodSummary}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{mchanganuo}')}
                  title="Mchanganuo wa Kila Mwezi na Kiasi Chake (mf. Jan 2026: TZS 15,000, Feb 2026: TZS 15,000)"
                  className="px-2 py-0.5 rounded bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-300 text-[10.5px] font-mono border border-emerald-500/40 cursor-pointer font-bold"
                >
                  {"{mchanganuo}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{unpaidMonths}')}
                  title="Orodha ya Miezi Anayodaiwa (mf. Nov 2023, Des 2023, Jan 2024)"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{unpaidMonths}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{jumlaKuu}')}
                  title="Jumla Kuu ya Deni Lote (Ada + Faini)"
                  className="px-2 py-0.5 rounded bg-amber-500/20 hover:bg-amber-500/30 text-amber-300 text-[10.5px] font-mono border border-amber-500/40 cursor-pointer font-bold"
                >
                  {"{jumlaKuu}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{monthsCount}')}
                  title="Idadi ya Miezi (mf. 4)"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{monthsCount}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{unpaidMonthsCount}')}
                  title="Idadi ya Miezi Inayodaiwa (mf. 3)"
                  className="px-2 py-0.5 rounded bg-red-500/20 hover:bg-red-500/30 text-red-300 text-[10.5px] font-mono border border-red-500/40 cursor-pointer font-bold"
                >
                  {"{unpaidMonthsCount}"}
                </button>
                <button
                  type="button"
                  onClick={() => insertTag('{lipaNamba}')}
                  title="Njia ya Malipo (M Koba / 0758 219 298 Eva O Lema)"
                  className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-300 text-[10.5px] font-mono border border-slate-700 cursor-pointer"
                >
                  {"{lipaNamba}"}
                </button>
              </div>
            </div>

            {/* Message Area */}
            <div>
              <div className="flex justify-between items-center mb-1">
                <label className="text-xs text-slate-300 font-semibold">Ujumbe Wako (Template):</label>
                <span className="text-[10px] text-slate-400 font-mono">
                  Urefu: {messageText.length} herufi • ~{Math.ceil(messageText.length / 160) || 1} SMS
                </span>
              </div>
              <textarea
                rows={4}
                value={messageText}
                onChange={(e) => setMessageText(e.target.value)}
                placeholder="Andika ujumbe wako hapa..."
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-3.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500 leading-relaxed font-sans"
              />
            </div>

            {/* Preview Box with Recipient Selector */}
            <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 space-y-2.5">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b border-slate-800/80 pb-2">
                <div className="flex items-center gap-2">
                  <Smartphone className="w-4 h-4 text-emerald-400" />
                  <span className="text-xs font-bold text-white">Muonekano wa Ujumbe kwa Mjumbe:</span>
                </div>
                {targetRecipients.length > 1 && (
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] text-slate-400">Sampuli ya Mjumbe:</span>
                    <select
                      value={previewMemberIndex}
                      onChange={(e) => setPreviewMemberIndex(Number(e.target.value))}
                      className="bg-slate-900 border border-slate-700 rounded-lg px-2.5 py-1 text-[11px] text-white focus:outline-none focus:border-emerald-500"
                    >
                      {targetRecipients.map((rec, idx) => (
                        <option key={idx} value={idx}>
                          {rec.memberNo ? `${rec.memberNo} - ` : ''}{rec.name}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              {/* Recipient Debt Breakdown Badge */}
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-400 font-bold border border-emerald-500/20">
                  {previewDebtInfo.memberNo} {previewDebtInfo.memberName}
                </span>
                {previewDebtInfo.totalDebt > 0 ? (
                  <>
                    <span className="px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 font-bold border border-amber-500/30">
                      Ada: TZS {(previewDebtInfo.feeDebt ?? previewDebtInfo.totalDebt).toLocaleString()}
                    </span>
                    {(previewDebtInfo.lateFeePenalty || 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-rose-500/15 text-rose-300 font-bold border border-rose-500/30">
                        Faini Ada: TZS {previewDebtInfo.lateFeePenalty.toLocaleString()}
                      </span>
                    )}
                    {(previewDebtInfo.otherFinesDebt || 0) > 0 && (
                      <span className="px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-300 font-bold border border-indigo-500/30">
                        Faini Vikao: TZS {previewDebtInfo.otherFinesDebt.toLocaleString()}
                      </span>
                    )}
                    <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 font-bold border border-emerald-500/30">
                      Jumla Kuu: TZS {previewDebtInfo.totalDebt.toLocaleString()}
                    </span>
                  </>
                ) : (
                  <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 font-bold border border-emerald-500/30">
                    ✓ Hana deni
                  </span>
                )}
              </div>

              <div className="bg-slate-900/80 rounded-lg p-3 border border-slate-800">
                <p className="text-xs text-slate-200 whitespace-pre-wrap font-sans leading-relaxed">
                  {renderedPreviewText}
                </p>
              </div>
            </div>

            {/* Send Result Notification */}
            {sendResult && (
              <div className={`p-4 rounded-xl text-xs flex flex-col gap-3 border ${
                sendResult.success 
                  ? 'bg-emerald-950/30 border-emerald-500/30 text-emerald-300' 
                  : 'bg-rose-950/30 border-rose-500/30 text-rose-300'
              }`}>
                <div className="flex items-start gap-3">
                  {sendResult.success ? <CheckCircle2 className="w-5 h-5 shrink-0 text-emerald-400" /> : <XCircle className="w-5 h-5 shrink-0 text-rose-400" />}
                  <div>
                    <div className="font-bold text-sm">{sendResult.success ? 'Ujumbe Umetumwa Kikamilifu!' : 'Hitilafu ya Kutuma SMS'}</div>
                    <div className="mt-1 leading-relaxed text-slate-200">{sendResult.message}</div>
                  </div>
                </div>

                {!sendResult.success && (
                  <div className="mt-2 pt-3 border-t border-rose-900/40 flex flex-wrap items-center gap-2 text-xs">
                    <span className="text-slate-400 font-semibold">Ufumbuzi wa Haraka:</span>
                    <button
                      type="button"
                      onClick={handleSwitchToSimulation}
                      className="px-3 py-1.5 rounded-lg bg-amber-600/80 hover:bg-amber-500 text-white font-medium flex items-center gap-1.5 transition-all cursor-pointer shadow"
                    >
                      <Layers className="w-3.5 h-3.5" />
                      Badilisha kuwa Hali ya Majaribio (Simulation)
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveSubTab('gateway')}
                      className="px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium flex items-center gap-1.5 transition-all cursor-pointer border border-slate-700"
                    >
                      <Settings className="w-3.5 h-3.5 text-emerald-400" />
                      Fungua Mipangilio ya Gateway
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Action Buttons */}
            <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const cleanPhone = (previewDebtInfo.phone || '').replace(/[^0-9]/g, '');
                  const waUrl = cleanPhone 
                    ? `https://wa.me/${cleanPhone.startsWith('0') ? '255' + cleanPhone.substring(1) : cleanPhone}?text=${encodeURIComponent(renderedPreviewText)}`
                    : `https://wa.me/?text=${encodeURIComponent(renderedPreviewText)}`;
                  window.open(waUrl, '_blank');
                }}
                className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-700/80 hover:bg-emerald-600 text-white text-xs font-semibold transition-all cursor-pointer shadow-md"
              >
                <Share2 className="w-4 h-4" />
                Tuma kwa WhatsApp ({previewDebtInfo.memberName})
              </button>

              <button
                type="button"
                disabled={isSending || targetRecipients.length === 0}
                onClick={handleSendSms}
                className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-bold shadow-lg shadow-emerald-900/40 transition-all cursor-pointer"
              >
                {isSending ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                {isSending ? 'Inatuma...' : `Tuma SMS kwa Wajumbe ${targetRecipients.length}`}
              </button>
            </div>
          </div>

          {/* Right 1 Col: Recipient Filter Picker & Debtor Stats */}
          <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-5 backdrop-blur-md space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300 flex items-center gap-2">
                <Users className="w-4 h-4 text-emerald-400" />
                Chagua Wapokeaji
              </h3>
              <span className="text-[11px] font-bold text-emerald-400 bg-emerald-500/10 px-2 py-0.5 rounded-full border border-emerald-500/20">
                {targetRecipients.length} Wateule
              </span>
            </div>

            {/* Quick Stats of Debts */}
            <div className="bg-slate-950/80 p-3 rounded-xl border border-slate-800 space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Wenye Madeni ya Ada:</span>
                <span className="font-bold text-amber-400">{debtorsCount} wajumbe</span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Wenye Faini (Ada/Vikao):</span>
                <span className="font-bold text-rose-400">
                  {memberDebts.filter(d => (d.totalFinesDebt || 0) > 0 && d.status === 'active').length} wajumbe
                </span>
              </div>
              <div className="flex items-center justify-between text-xs">
                <span className="text-slate-400">Jumla ya Madeni & Faini:</span>
                <span className="font-bold text-emerald-400">TZS {totalDebtsAmount.toLocaleString()}</span>
              </div>
            </div>

            <div className="space-y-2 text-xs">
              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'three_months_debt' ? 'bg-red-500/15 border-red-500/50 ring-1 ring-red-500/40 shadow-sm' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'three_months_debt'}
                  onChange={() => {
                    setRecipientFilter('three_months_debt');
                    handleApplyTemplate('three_months_debt_alert');
                  }}
                  className="text-red-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-red-300 flex items-center gap-1.5">
                    🚨 Alert ya Katiba (Wenye Madeni Yote: Ada & Faini)
                    <span className="px-1.5 py-0.2 rounded bg-red-500/20 text-red-300 text-[10px] font-mono">
                      {memberDebts.filter(d => (d.totalDebt || 0) > 0 && d.status === 'active').length}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wanachama wote wanaodaiwa deni la aina yoyote (ada za miezi, faini za vikao au faini za ada) kwa ajili ya kuwapa onyo la tarehe 1 na hatua za kikatiba.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'fee_debt_only' ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'fee_debt_only'}
                  onChange={() => {
                    setRecipientFilter('fee_debt_only');
                    handleApplyTemplate('fee_debt_only_reminder');
                  }}
                  className="text-emerald-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-emerald-300 flex items-center gap-1.5">
                    💳 Wenye Madeni ya Ada Pekee (Bila Faini)
                    <span className="px-1.5 py-0.2 rounded bg-emerald-500/20 text-emerald-300 text-[10px] font-mono">
                      {memberDebts.filter(d => (d.feeDebt || 0) > 0 && d.status === 'active').length}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wajumbe wanaodaiwa ada za miezi bila kujumuisha faini za aina yoyote.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'all_debtors' ? 'bg-amber-500/10 border-amber-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'all_debtors'}
                  onChange={() => {
                    setRecipientFilter('all_debtors');
                    handleApplyTemplate('smart_debt_reminder');
                  }}
                  className="text-emerald-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-white flex items-center gap-1.5">
                    ⚡ Wenye Madeni Yote ya Ada & Faini
                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px] font-mono">
                      {debtorsCount}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wote wanaodaiwa ada kuanzia mwezi walioanza kudaiwa pamoja na faini zao.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'fines_only' ? 'bg-rose-500/10 border-rose-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'fines_only'}
                  onChange={() => {
                    setRecipientFilter('fines_only');
                    handleApplyTemplate('fines_only_reminder');
                  }}
                  className="text-rose-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-rose-300 flex items-center gap-1.5">
                    🚨 Wenye Faini Zote (Vikao + Ucheleweshaji Ada)
                    <span className="px-1.5 py-0.2 rounded bg-rose-500/20 text-rose-300 text-[10px] font-mono">
                      {memberDebts.filter(d => (d.totalFinesDebt || 0) > 0 && d.status === 'active').length}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wote wenye faini za aina yoyote (faini za vikao au ucheleweshaji wa ada).
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'meeting_fines_only' ? 'bg-indigo-500/10 border-indigo-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'meeting_fines_only'}
                  onChange={() => {
                    setRecipientFilter('meeting_fines_only');
                    handleApplyTemplate('meeting_fine_reminder');
                  }}
                  className="text-indigo-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-indigo-300 flex items-center gap-1.5">
                    🏛️ Faini za Vikao Pekee (Utoro / Kuchelewa)
                    <span className="px-1.5 py-0.2 rounded bg-indigo-500/20 text-indigo-300 text-[10px] font-mono">
                      {memberDebts.filter(d => (d.otherFinesDebt || 0) > 0 && d.status === 'active').length}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wajumbe wanaodaiwa faini za kutokuhudhuria au kuchelewa vikao pekee.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'late_fee_fines_only' ? 'bg-amber-500/10 border-amber-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'late_fee_fines_only'}
                  onChange={() => {
                    setRecipientFilter('late_fee_fines_only');
                    handleApplyTemplate('late_fee_fine_reminder');
                  }}
                  className="text-amber-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-amber-300 flex items-center gap-1.5">
                    ⚠️ Faini za Ucheleweshaji Ada Pekee (&gt;Miezi 3)
                    <span className="px-1.5 py-0.2 rounded bg-amber-500/20 text-amber-300 text-[10px] font-mono">
                      {memberDebts.filter(d => (d.lateFeePenalty || 0) > 0 && d.status === 'active').length}
                    </span>
                  </span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Huchuja wajumbe wanaodaiwa faini ya kuchelewesha ada (wanaolundika zaidi ya miezi 3).
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'unpaid_month' ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'unpaid_month'}
                  onChange={() => {
                    setRecipientFilter('unpaid_month');
                    handleApplyTemplate('single_month_reminder');
                  }}
                  className="text-emerald-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-white block">Wasolipa Ada ya Mwezi Huu</span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Wajumbe {currentMonthUnpaidIds.size} ambao hawajakamilisha mwezi wa sasa.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'all' ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'all'}
                  onChange={() => setRecipientFilter('all')}
                  className="text-emerald-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-white block">Wajumbe Wote Hai ({members.filter(m => m.status === 'active').length})</span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Tuma tangazo au taarifa ya jumla kwa wajumbe wote.
                  </span>
                </div>
              </label>

              <label className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition-all ${
                recipientFilter === 'custom' ? 'bg-emerald-500/10 border-emerald-500/40' : 'bg-slate-950 border-slate-800 hover:border-slate-700'
              }`}>
                <input
                  type="radio"
                  name="recFilter"
                  checked={recipientFilter === 'custom'}
                  onChange={() => setRecipientFilter('custom')}
                  className="text-emerald-500 mt-0.5"
                />
                <div>
                  <span className="font-bold text-white block">Chagua Mjumbe Mmoja Mmoja</span>
                  <span className="text-[11px] text-slate-400 block mt-0.5">
                    Chagua wajumbe maalum kutoka kwenye orodha.
                  </span>
                </div>
              </label>
            </div>

            {recipientFilter === 'custom' && (
              <div className="space-y-2 pt-2 border-t border-slate-800">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    placeholder="Tafuta jina au UWL..."
                    value={memberSearchTerm}
                    onChange={(e) => setMemberSearchTerm(e.target.value)}
                    className="w-full bg-slate-950 border border-slate-800 rounded-lg pl-8 pr-3 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                  />
                </div>

                <div className="flex items-center justify-between text-[11px] px-1 text-slate-400">
                  <button
                    type="button"
                    onClick={() => setSelectedMemberIds(members.map(m => m.id))}
                    className="text-emerald-400 hover:underline cursor-pointer"
                  >
                    Chagua Wote
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedMemberIds([])}
                    className="text-slate-400 hover:underline cursor-pointer"
                  >
                    Futa Wote
                  </button>
                </div>

                <div className="max-h-64 overflow-y-auto space-y-1 p-2 bg-slate-950 rounded-xl border border-slate-800 text-xs">
                  {members
                    .filter(m => !memberSearchTerm || m.fullName.toLowerCase().includes(memberSearchTerm.toLowerCase()) || m.memberNo.toLowerCase().includes(memberSearchTerm.toLowerCase()))
                    .map(m => {
                      const debt = memberDebtsMap.get(m.id);
                      return (
                        <label key={m.id} className="flex items-center justify-between p-1.5 hover:bg-slate-900 rounded-lg cursor-pointer text-slate-300">
                          <div className="flex items-center gap-2 truncate">
                            <input
                              type="checkbox"
                              checked={selectedMemberIds.includes(m.id)}
                              onChange={(e) => {
                                if (e.target.checked) setSelectedMemberIds([...selectedMemberIds, m.id]);
                                else setSelectedMemberIds(selectedMemberIds.filter(id => id !== m.id));
                              }}
                            />
                            <span className="font-mono text-emerald-400 text-[11px] font-bold">{m.memberNo}</span>
                            <span className="truncate">{m.fullName}</span>
                          </div>
                          {debt && debt.totalDebt > 0 ? (
                            <span className="text-[10px] font-bold text-amber-400 shrink-0 ml-1">
                              TZS {debt.totalDebt.toLocaleString()}
                            </span>
                          ) : (
                            <span className="text-[10px] text-emerald-500 shrink-0 ml-1">✓ Safi</span>
                          )}
                        </label>
                      );
                    })}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* VIEW 2: GATEWAY CONFIG */}
      {activeSubTab === 'gateway' && (
        <div className="max-w-2xl bg-slate-900/70 border border-slate-800 rounded-2xl p-6 backdrop-blur-md space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Settings className="w-4 h-4 text-emerald-400" />
                Mipangilio ya Mtoa Huduma wa SMS (SMS Gateway)
              </h3>
              <p className="text-xs text-slate-400 mt-1">
                Chagua mtoa huduma (Meseji.co.tz au SwalaSMS) na uweke taarifa za API ili ujumbe wa kikundi cha UWALEMI uende moja kwa moja kwa simu za wajumbe.
              </p>
            </div>
          </div>

          {/* Quick Preset Selector Buttons (Strictly Isolated Gateways) */}
          <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3 space-y-2">
            <div className="text-[11px] font-bold text-slate-300 flex items-center justify-between gap-2 flex-wrap">
              <span>Chagua Mtoa Huduma Anayejitegemea (Strict Isolation):</span>
              <span className="text-[10px] text-emerald-400 font-normal">Kila mtoa huduma anajitegemea bila kubadilishana</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                onClick={handleSyncMesejiSms}
                className={`p-3 rounded-lg border text-left cursor-pointer transition-all ${
                  gatewayConfig.provider === 'meseji'
                    ? 'bg-emerald-950/80 border-emerald-500 text-white ring-1 ring-emerald-500 shadow-md shadow-emerald-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <div className="font-bold text-xs flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${gatewayConfig.provider === 'meseji' ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'}`} />
                  Meseji.co.tz
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {gatewayConfig.mesejiConfig?.apiKey ? `Key imewekwa (${gatewayConfig.mesejiConfig.senderId || 'UWALEMI'})` : 'Haina Key bado (zs_...)'}
                </div>
              </button>

              <button
                type="button"
                onClick={handleSyncSwalaSms}
                className={`p-3 rounded-lg border text-left cursor-pointer transition-all ${
                  gatewayConfig.provider === 'swalasms'
                    ? 'bg-emerald-950/80 border-emerald-500 text-white ring-1 ring-emerald-500 shadow-md shadow-emerald-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <div className="font-bold text-xs flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${gatewayConfig.provider === 'swalasms' ? 'bg-emerald-400 animate-pulse' : 'bg-slate-600'}`} />
                  SwalaSMS.com
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">
                  {gatewayConfig.swalasmsConfig?.apiKey ? `Key imewekwa (${gatewayConfig.swalasmsConfig.senderId || 'UWALEMI'})` : 'Haina Key bado (swl_live_...)'}
                </div>
              </button>

              <button
                type="button"
                onClick={handleSwitchToSimulation}
                className={`p-3 rounded-lg border text-left cursor-pointer transition-all ${
                  gatewayConfig.provider === 'simulation'
                    ? 'bg-amber-950/80 border-amber-500 text-white ring-1 ring-amber-500 shadow-md shadow-amber-950/50'
                    : 'bg-slate-900 border-slate-800 text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <div className="font-bold text-xs flex items-center gap-1.5">
                  <span className={`w-2 h-2 rounded-full ${gatewayConfig.provider === 'simulation' ? 'bg-amber-400' : 'bg-slate-600'}`} />
                  Simulation Mode
                </div>
                <div className="text-[10px] text-slate-400 mt-0.5">Majaribio (Bila Salio)</div>
              </button>
            </div>
          </div>

          {gatewaySaveFeedback && (
            <div className={`p-3 rounded-xl border text-xs flex items-center justify-between gap-2 ${
              gatewaySaveFeedback.success
                ? 'bg-emerald-950/60 border-emerald-700/70 text-emerald-200'
                : 'bg-rose-950/60 border-rose-700/70 text-rose-200'
            }`}>
              <div className="flex items-center gap-2">
                {gatewaySaveFeedback.success
                  ? <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                  : <XCircle className="w-4 h-4 text-rose-400 shrink-0" />}
                <span>{gatewaySaveFeedback.message}</span>
              </div>
              <button
                type="button"
                onClick={() => setGatewaySaveFeedback(null)}
                className="text-slate-400 hover:text-white text-[10px] px-1.5 py-0.5 cursor-pointer"
              >
                Funga
              </button>
            </div>
          )}

          {/* Status Banner */}
          <div className={`p-4 rounded-xl border flex items-start gap-3 ${
            gatewayConfig.provider !== 'simulation'
              ? 'bg-emerald-950/40 border-emerald-800/60 text-emerald-300'
              : 'bg-amber-950/40 border-amber-800/60 text-amber-300'
          }`}>
            <AlertCircle className="w-5 h-5 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <div className="font-bold flex items-center gap-2">
                Mtoa Huduma Aliyeidhinishwa Sasa: {gatewayConfig.provider === 'meseji'
                  ? 'MESEJI.CO.TZ Pekee (Inajitegemea 100%)'
                  : gatewayConfig.provider === 'swalasms'
                    ? 'SWALASMS Pekee (Inajitegemea 100%)'
                    : 'Simulation Mode (Majaribio Pekee)'}
              </div>
              <p className="text-slate-300 leading-relaxed">
                {gatewayConfig.provider !== 'simulation'
                  ? `SMS zitatumwa kupitia ${activeProviderDisplay} pekee (Sender ID: "${gatewayConfig.senderId || 'UWALEMI'}"). Endapo ${activeProviderDisplay} itashindwa, mfumo utakupa hitilafu na chanzo chake halisi bila kuhama kwenda gateway nyingine.`
                  : 'Kwa sasa mfumo unarekodi stakabadhi na jumbe zote kwenye tab ya "Kumbukumbu za Ujumbe (Logs)" bila kutuma nje.'}
              </p>
            </div>
          </div>

          <form onSubmit={handleSaveGateway} className="space-y-4 text-xs">
            <div>
              <label className="block text-slate-300 font-semibold mb-1">Mtoa Huduma (Provider):</label>
              <select
                value={gatewayConfig.provider || 'simulation'}
                onChange={(e) => {
                  const val = e.target.value as 'meseji' | 'swalasms' | 'simulation';
                  setGatewayConfig(prev => switchIsolatedGateway(prev, val));
                  setBalanceInfo(null);
                  setTestSmsStatus(null);
                  setProviderSenderIds([]);
                  setSenderIdsFetchError(null);
                  setGatewaySaveFeedback(null);
                }}
                className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white focus:outline-none focus:border-emerald-500"
              >
                <option value="meseji">Meseji.co.tz (Tanzania SMS Gateway - API Key: zs_...)</option>
                <option value="swalasms">SwalaSMS (SwalaSMS.com - API Key: swl_live_...)</option>
                <option value="simulation">Mwigizo wa Kujaribu (Simulation Mode)</option>
              </select>
            </div>

            {gatewayConfig.provider !== 'simulation' && (
              <>
                <div>
                  <div className="flex items-center justify-between mb-1 gap-2 flex-wrap">
                    <label className="block text-slate-300 font-semibold">
                      Jina la Mtumaji ({activeProviderDisplay} Sender ID):
                    </label>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => updateActiveGatewayField({ senderId: 'UWALEMI' })}
                        className={`text-[10px] px-2.5 py-0.5 rounded border cursor-pointer transition-colors font-bold ${
                          gatewayConfig.senderId === 'UWALEMI'
                            ? 'bg-emerald-600 text-white border-emerald-500'
                            : 'text-emerald-400 hover:text-emerald-300 bg-emerald-950/60 border-emerald-800/60'
                        }`}
                      >
                        UWALEMI
                      </button>
                      {gatewayConfig.provider === 'meseji' && (
                        <button
                          type="button"
                          onClick={() => updateActiveGatewayField({ senderId: 'MESEJI' })}
                          className={`text-[10px] px-2.5 py-0.5 rounded border cursor-pointer transition-colors font-bold ${
                            gatewayConfig.senderId === 'MESEJI'
                              ? 'bg-emerald-600 text-white border-emerald-500'
                              : 'text-cyan-300 hover:text-white bg-cyan-950/60 border-cyan-800/60'
                          }`}
                        >
                          MESEJI (Default)
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => updateActiveGatewayField({ senderId: 'TAARIFA' })}
                        className={`text-[10px] px-2 py-0.5 rounded border cursor-pointer transition-colors ${
                          gatewayConfig.senderId === 'TAARIFA'
                            ? 'bg-indigo-600 text-white border-indigo-500'
                            : 'text-indigo-300 hover:text-white bg-indigo-950/60 border-indigo-800/60'
                        }`}
                      >
                        TAARIFA
                      </button>
                      <button
                        type="button"
                        onClick={handleFetchProviderSenderIds}
                        disabled={isFetchingSenderIds}
                        className="text-[10px] text-indigo-300 hover:text-white bg-indigo-950/80 border border-indigo-700/70 px-2.5 py-0.5 rounded cursor-pointer transition-colors disabled:opacity-50"
                      >
                        {isFetchingSenderIds ? 'Inakagua...' : `Kagua Sender IDs za ${activeProviderDisplay}`}
                      </button>
                    </div>
                  </div>
                  <input
                    type="text"
                    value={gatewayConfig.senderId || 'UWALEMI'}
                    onChange={(e) => {
                      const clean = e.target.value.trim().toUpperCase();
                      updateActiveGatewayField({ senderId: clean === 'EVENT CARD' ? 'UWALEMI' : clean });
                    }}
                    placeholder={gatewayConfig.provider === 'meseji' ? 'mf. UWALEMI au MESEJI' : 'mf. UWALEMI au TAARIFA'}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                  {senderIdsFetchError && (
                    <div className="mt-1.5 p-2 rounded-lg bg-rose-950/60 border border-rose-800/70 text-[11px] text-rose-300">
                      {senderIdsFetchError}
                    </div>
                  )}
                  {providerSenderIds.length > 0 && (
                    <div className="mt-1.5 bg-slate-950 border border-slate-800 rounded-lg p-2 space-y-1 max-h-32 overflow-y-auto">
                      {providerSenderIds.map((it, idx) => (
                        <button
                          key={`${it.sender_id}-${idx}`}
                          type="button"
                          onClick={() => {
                            updateActiveGatewayField({ senderId: it.sender_id });
                            setProviderSenderIds([]);
                          }}
                          className="w-full flex items-center justify-between px-2 py-1 rounded hover:bg-slate-800 text-left cursor-pointer"
                        >
                          <span className="font-mono font-bold text-white">{it.sender_id}</span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">{it.status}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    {gatewayConfig.provider === 'meseji'
                      ? '💡 Tumia Sender ID iliyoidhinishwa kwenye akaunti yako ya Meseji.co.tz (mf. UWALEMI au MESEJI).'
                      : '💡 Tumia Sender ID iliyoidhinishwa kwenye akaunti yako ya SwalaSMS (mf. UWALEMI au TAARIFA).'}
                  </p>
                </div>

                <div>
                  <label className="block text-slate-300 font-semibold mb-1">
                    {gatewayConfig.provider === 'swalasms' ? 'SwalaSMS API Key (swl_live_...):' : 'Meseji.co.tz API Key (zs_...):'}
                  </label>
                  <input
                    type="password"
                    value={gatewayConfig.apiKey || ''}
                    onChange={(e) => updateActiveGatewayField({ apiKey: e.target.value.trim() })}
                    placeholder={gatewayConfig.provider === 'swalasms' ? 'Weka SwalaSMS API Key yako hapa (swl_live_...)' : 'Weka Meseji API Key yako hapa (zs_...)'}
                    className="w-full bg-slate-950 border border-slate-800 rounded-xl p-2.5 text-white font-mono focus:outline-none focus:border-emerald-500"
                  />
                  {((gatewayConfig.provider === 'meseji' && gatewayConfig.apiKey?.startsWith('swl_')) ||
                    (gatewayConfig.provider === 'swalasms' && gatewayConfig.apiKey?.startsWith('zs_'))) && (
                    <div className="mt-1.5 p-2.5 rounded-lg bg-rose-950/70 border border-rose-700 text-[11px] text-rose-200">
                      ⚠️ <strong>Mgongano wa API Key:</strong> Ufunguo huu ni wa{' '}
                      {gatewayConfig.provider === 'meseji' ? 'SwalaSMS (swl_...)' : 'Meseji.co.tz (zs_...)'}{' '}
                      wakati umeruhusu <strong>{activeProviderDisplay}</strong>. Tafadhali weka ufunguo sahihi wa {activeProviderDisplay} au badili mtoa huduma.
                    </div>
                  )}
                  <p className="text-[11px] text-slate-400 mt-1">
                    {gatewayConfig.provider === 'swalasms' ? (
                      <>🔑 API Key ya SwalaSMS inapatikana kwenye <a href="https://swalasms.com" target="_blank" rel="noopener noreferrer" className="underline text-emerald-400 font-semibold">swalasms.com</a> &gt; Developers / API Settings (inayoanza na <span className="font-mono text-emerald-400 font-bold">swl_live_...</span>).</>
                    ) : (
                      <>🔑 API Key ya Meseji inapatikana kwenye <a href="https://meseji.co.tz" target="_blank" rel="noopener noreferrer" className="underline text-emerald-400 font-semibold">meseji.co.tz</a> &gt; Developer Settings &gt; Generate API Key (inayoanza na <span className="font-mono text-emerald-400 font-bold">zs_...</span>).</>
                    )}
                  </p>
                </div>
              </>
            )}

            {/* Test Connection & Balance Checker */}
            <div className="bg-slate-950/80 border border-slate-800 rounded-xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                  <CreditCard className="w-3.5 h-3.5 text-indigo-400" />
                  Uhakiki wa Salio & Muunganisho ({activeProviderDisplay})
                </span>
                <button
                  type="button"
                  onClick={handleCheckBalance}
                  disabled={isCheckingBalance}
                  className="px-3 py-1 rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-white font-medium text-[11px] flex items-center gap-1.5 transition-all cursor-pointer shadow disabled:opacity-50"
                >
                  <RefreshCw className={`w-3 h-3 ${isCheckingBalance ? 'animate-spin' : ''}`} />
                  {isCheckingBalance ? 'Inahakiki...' : `Kagua Salio (${activeProviderDisplay})`}
                </button>
              </div>

              {balanceInfo && (
                <div className={`p-3.5 rounded-lg border text-xs ${
                  balanceInfo.error 
                    ? 'bg-rose-950/50 border-rose-800/80 text-rose-300' 
                    : 'bg-emerald-950/50 border-emerald-800/80 text-emerald-300'
                }`}>
                  {balanceInfo.error ? (
                    <div className="space-y-2">
                      <div className="font-bold flex items-center gap-1.5">
                        <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
                        <span>Hitilafu ya Muunganisho / Salio ({(balanceInfo.provider || gatewayConfig.provider)?.toUpperCase()}):</span>
                      </div>
                      <div className="text-[11px] text-slate-200 leading-relaxed bg-black/30 p-2.5 rounded-lg border border-rose-900/50">
                        {balanceInfo.error}
                      </div>

                      <div className="pt-2 flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleSwitchToSimulation}
                          className="px-2.5 py-1 rounded-md bg-slate-800 hover:bg-slate-700 text-slate-200 font-medium text-[11px] flex items-center gap-1.5 cursor-pointer transition-colors"
                        >
                          <ShieldCheck className="w-3.5 h-3.5 text-amber-400" />
                          Badili kuwa Simulation
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-bold flex items-center gap-1.5">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400" />
                        Muunganisho na {balanceInfo.provider?.toUpperCase()} Uko Sawa!
                      </div>
                      <div className="text-xs text-slate-200">
                        Salio la SMS (SMS Credits): <strong className="text-emerald-400 font-mono text-base">{balanceInfo.balance !== null && balanceInfo.balance !== undefined ? Number(balanceInfo.balance).toLocaleString() : 'Iko hewani'}</strong> SMS
                      </div>
                      {balanceInfo.balance === 0 && (
                        <div className="text-[11px] text-amber-300 mt-1">
                          ⚠️ Salio lako la SMS ni 0. Ili SMS zitumwe kwa wanachama, tafadhali ongeza salio kwenye akaunti yako ya {activeProviderDisplay}.
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Quick Test SMS Tool */}
            <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-3.5 space-y-2.5">
              <div className="font-semibold text-slate-200 flex items-center gap-1.5 text-xs">
                <Send className="w-3.5 h-3.5 text-emerald-400" />
                Jaribu Kutuma SMS ya Majaribio ({activeProviderDisplay})
              </div>
              <p className="text-[11px] text-slate-400">
                Weka namba ya simu kutuma SMS kupitia <strong>{activeProviderDisplay}</strong> pekee. Kama kutakuwa na changamoto yoyote, chanzo cha hitilafu kitaonekana wazi hapa bila kutumia gateway nyingine.
              </p>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="tel"
                  value={testSmsPhone}
                  onChange={(e) => setTestSmsPhone(e.target.value)}
                  placeholder="mf. 0712345678 au 255712345678"
                  className="flex-1 bg-slate-900 border border-slate-800 rounded-lg px-3 py-2 text-white font-mono text-xs focus:outline-none focus:border-emerald-500"
                />
                <button
                  type="button"
                  onClick={handleSendQuickTestSms}
                  disabled={testSmsStatus?.loading}
                  className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow disabled:opacity-50 shrink-0"
                >
                  <Send className={`w-3 h-3 ${testSmsStatus?.loading ? 'animate-spin' : ''}`} />
                  {testSmsStatus?.loading ? 'Inatuma...' : `Tuma Jaribio (${activeProviderDisplay})`}
                </button>
              </div>

              {testSmsStatus && !testSmsStatus.loading && (
                <div className={`p-2.5 rounded-lg border text-xs ${
                  testSmsStatus.success
                    ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300'
                    : 'bg-rose-950/60 border-rose-800 text-rose-300'
                }`}>
                  <div className="font-semibold">{testSmsStatus.message}</div>
                </div>
              )}
            </div>

            <div className="space-y-3 pt-3 border-t border-slate-800">
              <label className="flex items-start gap-3 cursor-pointer text-slate-300">
                <input
                  type="checkbox"
                  checked={gatewayConfig.autoSendReceipts}
                  onChange={(e) => setGatewayConfig({ ...gatewayConfig, autoSendReceipts: e.target.checked })}
                  className="rounded text-emerald-500 mt-0.5"
                />
                <div>
                  <div className="font-medium text-slate-200">Tuma SMS ya stakabadhi kiotomatiki mara tu ada au mchango unaporekodiwa</div>
                  <p className="text-[11px] text-slate-400">Mjumbe atapokea SMS ya stakabadhi yenye namba ya risiti mara tu unapobofya Hifadhi Malipo.</p>
                </div>
              </label>

              <div className="bg-slate-950/60 border border-slate-800/80 rounded-xl p-4 space-y-3">
                <label className="flex items-start gap-3 cursor-pointer text-slate-300">
                  <input
                    type="checkbox"
                    checked={gatewayConfig.autoSendMonthlyReminder}
                    onChange={(e) => setGatewayConfig({ ...gatewayConfig, autoSendMonthlyReminder: e.target.checked })}
                    className="rounded text-emerald-500 mt-0.5"
                  />
                  <div>
                    <div className="font-medium text-slate-200">Tuma vikumbusho vya ada ya kila mwezi kiotomatiki tarehe 25 ya kila mwezi</div>
                    <p className="text-[11px] text-slate-400">
                      Mfumo utawakagua wanachama wote hai ambao hawajalipa ada ya mwezi husika kila tarehe 25 saa 3:00 asubuhi na kuwatumia ujumbe wa kikumbusho cha kirafiki.
                    </p>
                  </div>
                </label>

                {/* Status and manual test trigger */}
                <div className="pt-2 border-t border-slate-900 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-[11px]">
                  <div className="text-slate-400 flex items-center gap-2">
                    <Clock className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span>
                      {state.lastMonthlyReminderYearMonth
                        ? `Mwezi wa mwisho kutumwa: ${state.lastMonthlyReminderYearMonth} (${state.lastMonthlyReminderDate ? new Date(state.lastMonthlyReminderDate).toLocaleDateString('sw-TZ') : 'Tarehe 25'})`
                        : 'Bado hakuna vikumbusho vya kiotomatiki vilivyotoka mwezi huu.'}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={handleTriggerTestReminders}
                    disabled={isTestingReminders}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600/80 hover:bg-indigo-500 text-white font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer shadow disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3 h-3 ${isTestingReminders ? 'animate-spin' : ''}`} />
                    {isTestingReminders ? 'Inatuma vikumbusho...' : 'Jaribu Kutuma Sasa (Test Run)'}
                  </button>
                </div>

                {reminderTestResult && (
                  <div className={`p-3 rounded-lg border text-xs ${
                    reminderTestResult.success 
                      ? 'bg-emerald-950/60 border-emerald-800 text-emerald-300' 
                      : 'bg-rose-950/60 border-rose-800 text-rose-300'
                  }`}>
                    <div className="font-semibold">{reminderTestResult.message}</div>
                    {reminderTestResult.list && reminderTestResult.list.length > 0 && (
                      <div className="mt-1 text-[11px] text-slate-300">
                        Waliopelekewa: {reminderTestResult.list.slice(0, 5).join(', ')}
                        {reminderTestResult.list.length > 5 ? ` na wengine ${reminderTestResult.list.length - 5}` : ''}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="pt-3">
              <button
                type="submit"
                className="px-6 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs shadow-lg shadow-emerald-900/30 transition-all cursor-pointer"
              >
                Hifadhi Mipangilio ya SMS
              </button>
            </div>
          </form>
        </div>
      )}

      {/* VIEW 3: MESSAGE LOGS */}
      {activeSubTab === 'logs' && (
        <div className="bg-slate-900/70 border border-slate-800 rounded-2xl p-6 backdrop-blur-md space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <History className="w-4 h-4 text-emerald-400" />
                Kumbukumbu za Ujumbe Uliotumwa (Message Logs)
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                Huonesha tarehe, muda halisi, namba ya simu, na ujumbe kamili uliotumwa kwa kila mwanachama.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs px-2.5 py-1 rounded-lg bg-slate-950 border border-slate-800 text-slate-300 font-mono">
                Jumla: {messageLogs.length}
              </span>
              <span className="text-xs px-2.5 py-1 rounded-lg bg-emerald-950/40 border border-emerald-800/60 text-emerald-300 font-mono">
                Zilizofika: {messageLogs.filter(l => l.status === 'delivered' || l.status === 'sent').length}
              </span>
              {messageLogs.some(l => l.status === 'failed' || (!['delivered', 'sent', 'simulated'].includes(l.status))) && (
                <span className="text-xs px-2.5 py-1 rounded-lg bg-rose-950/50 border border-rose-800/80 text-rose-300 font-bold font-mono animate-pulse">
                  Zilzofeli: {messageLogs.filter(l => l.status === 'failed' || (!['delivered', 'sent', 'simulated'].includes(l.status))).length}
                </span>
              )}
              {!readOnly && messageLogs.length > 0 && (
                <button
                  type="button"
                  onClick={handleClearAllLogs}
                  className="inline-flex items-center gap-1.5 px-3 py-1 rounded-lg bg-rose-950/40 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-800/60 text-xs font-semibold transition-all cursor-pointer ml-auto"
                  title="Futa Kumbukumbu Zote za Ujumbe"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Futa Zote
                </button>
              )}
            </div>
          </div>

          {/* Filter pills and Search bar for logs */}
          {messageLogs.length > 0 && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[11px] text-slate-400 font-medium">Chuja Hali:</span>
                <button
                  type="button"
                  onClick={() => setLogStatusFilter('all')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                    logStatusFilter === 'all'
                      ? 'bg-slate-700 text-white shadow'
                      : 'bg-slate-950 hover:bg-slate-800 text-slate-400 border border-slate-800'
                  }`}
                >
                  Zote ({messageLogs.length})
                </button>
                <button
                  type="button"
                  onClick={() => setLogStatusFilter('failed')}
                  className={`px-3 py-1 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center gap-1.5 ${
                    logStatusFilter === 'failed'
                      ? 'bg-rose-600 text-white shadow-lg shadow-rose-950/50'
                      : 'bg-rose-950/30 hover:bg-rose-900/40 text-rose-300 border border-rose-800/50'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse"></span>
                  Zilizofeli (Imeshindwa): {messageLogs.filter(l => l.status === 'failed' || (!['delivered', 'sent', 'simulated'].includes(l.status))).length}
                </button>
                <button
                  type="button"
                  onClick={() => setLogStatusFilter('delivered')}
                  className={`px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                    logStatusFilter === 'delivered'
                      ? 'bg-emerald-600 text-white shadow'
                      : 'bg-emerald-950/30 hover:bg-emerald-900/40 text-emerald-300 border border-emerald-800/50'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full bg-emerald-500"></span>
                  Zilizofika (Imefika): {messageLogs.filter(l => l.status === 'delivered' || l.status === 'sent' || l.status === 'simulated').length}
                </button>
              </div>

              <div className="relative">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={logSearchTerm}
                  onChange={(e) => setLogSearchTerm(e.target.value)}
                  placeholder="Tafuta kumbukumbu kwa jina la mwanachama, namba ya simu, au maneno ya ujumbe..."
                  className="w-full bg-slate-950 border border-slate-800 rounded-xl pl-9 pr-4 py-2 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
                />
                {logSearchTerm && (
                  <button
                    onClick={() => setLogSearchTerm('')}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white text-xs cursor-pointer"
                  >
                    ✕
                  </button>
                )}
              </div>
            </div>
          )}

          {resendLogFeedback && (
            <div className={`p-3 rounded-xl text-xs font-semibold flex items-center justify-between border ${
              resendLogFeedback.success ? 'bg-emerald-950/40 border-emerald-500/40 text-emerald-300' : 'bg-rose-950/40 border-rose-500/40 text-rose-300'
            }`}>
              <span>{resendLogFeedback.message}</span>
              <button onClick={() => setResendLogFeedback(null)} className="text-slate-400 hover:text-white text-xs cursor-pointer ml-2">✕</button>
            </div>
          )}

          {messageLogs.length === 0 ? (
            <div className="py-12 text-center text-slate-500 text-xs">
              Bado hakuna kumbukumbu za ujumbe uliotumwa.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs text-slate-300">
                <thead className="bg-slate-950 text-slate-400 uppercase text-[10px] tracking-wider border-b border-slate-800">
                  <tr>
                    <th className="py-2.5 px-3">Tarehe & Muda Halisi</th>
                    <th className="py-2.5 px-3">Aina</th>
                    <th className="py-2.5 px-3">Mpokeaji</th>
                    <th className="py-2.5 px-3">Simu</th>
                    <th className="py-2.5 px-3">Hali</th>
                    <th className="py-2.5 px-3 min-w-[240px]">Ujumbe Uliotumwa</th>
                    <th className="py-2.5 px-3 text-right">Hatua</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {messageLogs
                    .filter((log) => {
                      if (logStatusFilter === 'failed') {
                        if (log.status === 'delivered' || log.status === 'sent' || log.status === 'simulated') return false;
                      } else if (logStatusFilter === 'delivered') {
                        if (log.status !== 'delivered' && log.status !== 'sent' && log.status !== 'simulated') return false;
                      }
                      if (!logSearchTerm.trim()) return true;
                      const q = logSearchTerm.toLowerCase();
                      const name = (log.recipientName || '').toLowerCase();
                      const phone = (log.recipientPhone || '').toLowerCase();
                      const text = (log.content || log.message || log.text || '').toLowerCase();
                      const type = (log.messageType || log.type || '').toLowerCase();
                      return name.includes(q) || phone.includes(q) || text.includes(q) || type.includes(q);
                    })
                    .map((log) => {
                      const rawDate = log.timestamp || log.sentAt || log.createdAt || (log as any).date;
                      let formattedDate = '—';
                      if (rawDate) {
                        const d = new Date(rawDate);
                        if (!isNaN(d.getTime())) {
                          formattedDate = d.toLocaleString('sw-TZ', {
                            day: '2-digit',
                            month: '2-digit',
                            year: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                            second: '2-digit',
                            hour12: false
                          });
                        } else {
                          formattedDate = String(rawDate);
                        }
                      }

                      const rawType = (log.messageType || log.type || 'sms').toLowerCase();
                      let typeLabel = 'SMS';
                      if (rawType === 'receipt') typeLabel = 'Stakabadhi';
                      else if (rawType === 'reminder') typeLabel = 'Kikumbusho';
                      else if (rawType === 'emergency') typeLabel = 'Dharura';
                      else if (rawType === 'meeting') typeLabel = 'Kikao';
                      else if (rawType === 'broadcast') typeLabel = 'Matangazo';
                      else if (rawType) typeLabel = rawType.toUpperCase();

                      const messageText = log.content || log.message || log.text || '';
                      const recipientPhone = log.recipientPhone || (log as any).phone || '';
                      const recipientName = log.recipientName || (log as any).name || 'Mjumbe';
                      const isFailed = log.status === 'failed' || (!['delivered', 'sent', 'simulated'].includes(log.status));

                      return (
                        <tr key={log.id} className={`transition-colors ${isFailed ? 'bg-rose-950/15 hover:bg-rose-950/25' : 'hover:bg-slate-800/40'}`}>
                          <td className="py-2.5 px-3 font-mono text-slate-300 text-[11px] whitespace-nowrap">
                            <span className="flex items-center gap-1">
                              <Clock className="w-3 h-3 text-slate-500" />
                              {formattedDate}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                              {typeLabel}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-semibold text-white whitespace-nowrap">
                            {recipientName}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-slate-400 text-[11px] whitespace-nowrap">
                            <span className={recipientPhone === 'Bila Namba' ? 'text-amber-400 italic' : ''}>
                              {recipientPhone}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <div className="flex flex-col gap-0.5">
                              <span className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border inline-flex items-center gap-1 w-fit ${
                                log.status === 'delivered' ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30' :
                                log.status === 'sent' ? 'bg-blue-500/20 text-blue-300 border-blue-500/30' :
                                log.status === 'simulated' ? 'bg-amber-500/20 text-amber-300 border-amber-500/30' :
                                'bg-rose-500/25 text-rose-300 border-rose-500/40 shadow-sm shadow-rose-950'
                              }`}>
                                {log.status === 'delivered' ? '✓ Imefika' :
                                 log.status === 'sent' ? '✓ Imetumwa' :
                                 log.status === 'simulated' ? '⚡ Majaribio' :
                                 '✕ Imeshindwa'}
                              </span>
                              {isFailed && log.error && (
                                <span className="text-[10px] text-rose-400 font-mono block truncate max-w-[150px]" title={log.error}>
                                  {log.error}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-200">
                            <div className="flex items-start justify-between gap-2 max-w-md">
                              <p className="line-clamp-2 text-xs leading-relaxed text-slate-300" title={messageText}>
                                {messageText || <span className="text-slate-500 italic">Hakuna ujumbe</span>}
                              </p>
                              {messageText && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedLogForModal(log)}
                                  className="text-emerald-400 hover:text-emerald-300 text-[10px] font-semibold whitespace-nowrap underline cursor-pointer shrink-0 mt-0.5"
                                  title="Fungua na usome ujumbe mzima"
                                >
                                  Soma
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => setSelectedLogForModal(log)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-slate-800 hover:bg-slate-700 border border-slate-700 text-slate-300 hover:text-white text-[11px] font-medium transition-all cursor-pointer"
                                title="Tazama maelezo yote ya kumbukumbu hii"
                              >
                                <Eye className="w-3 h-3" />
                                Tazama
                              </button>
                              <button
                                type="button"
                                onClick={() => handleResendLog(log)}
                                disabled={resendingLogId === log.id}
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all cursor-pointer disabled:opacity-50 ${
                                  isFailed
                                    ? 'bg-rose-600/30 hover:bg-rose-600 border border-rose-500/50 text-rose-200 hover:text-white shadow-sm shadow-rose-950/40'
                                    : 'bg-blue-600/20 hover:bg-blue-600 border border-blue-500/40 text-blue-300 hover:text-white'
                                }`}
                                title="Tuma Tena Ujumbe Huu kwa SMS"
                              >
                                <RefreshCw className={`w-3 h-3 ${resendingLogId === log.id ? 'animate-spin' : ''}`} />
                                {resendingLogId === log.id ? 'Inatuma...' : 'Tuma Tena'}
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const text = messageText || '';
                                  const rawPhone = (recipientPhone || '').replace(/\D/g, '');
                                  const formattedPhone = rawPhone.startsWith('0') ? `255${rawPhone.slice(1)}` : rawPhone;
                                  window.open(`https://wa.me/${formattedPhone}?text=${encodeURIComponent(text)}`, '_blank');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-teal-600/20 hover:bg-teal-600 border border-teal-500/40 text-teal-300 hover:text-white text-[11px] font-bold transition-all cursor-pointer"
                                title="Tuma Ujumbe Huu kupitia WhatsApp"
                              >
                                <Share2 className="w-3 h-3" />
                                WhatsApp
                              </button>
                              {!readOnly && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteLog(log.id)}
                                  className="p-1 rounded-lg hover:bg-rose-500/20 text-slate-500 hover:text-rose-400 transition-colors cursor-pointer"
                                  title="Futa Kumbukumbu Hii"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* MODAL: TAZAMA UJUMBE KAMILI (FULL MESSAGE VIEWER) */}
      {selectedLogForModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-slate-800 rounded-2xl w-full max-w-lg overflow-hidden shadow-2xl animate-fadeIn">
            {/* Modal Header */}
            <div className="p-4 bg-slate-950 border-b border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <MessageSquare className="w-4 h-4 text-emerald-400" />
                <h4 className="text-sm font-bold text-white">Maelezo ya Ujumbe Uliotumwa</h4>
              </div>
              <button
                onClick={() => setSelectedLogForModal(null)}
                className="text-slate-400 hover:text-white p-1 rounded-lg hover:bg-slate-800 transition-colors cursor-pointer"
              >
                ✕
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 space-y-4 text-xs">
              {/* Meta Grid */}
              <div className="grid grid-cols-2 gap-3 bg-slate-950 p-3 rounded-xl border border-slate-800">
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Mpokeaji:</span>
                  <span className="font-semibold text-white text-xs">{selectedLogForModal.recipientName || 'Mwanachama'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Namba ya Simu:</span>
                  <span className="font-mono text-emerald-400 text-xs">{selectedLogForModal.recipientPhone || '—'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Tarehe na Muda:</span>
                  <span className="text-slate-300 font-mono text-[11px]">
                    {(() => {
                      const raw = selectedLogForModal.timestamp || selectedLogForModal.sentAt || selectedLogForModal.createdAt || selectedLogForModal.date;
                      if (!raw) return '—';
                      const d = new Date(raw);
                      return !isNaN(d.getTime()) ? d.toLocaleString('sw-TZ') : String(raw);
                    })()}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block text-[10px] uppercase font-bold">Hali ya Kutumwa:</span>
                  <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                    selectedLogForModal.status === 'delivered' ? 'bg-emerald-500/15 text-emerald-400 border-emerald-500/20' :
                    selectedLogForModal.status === 'sent' ? 'bg-blue-500/15 text-blue-400 border-blue-500/20' :
                    selectedLogForModal.status === 'simulated' ? 'bg-amber-500/15 text-amber-400 border-amber-500/20' :
                    'bg-rose-500/15 text-rose-400 border-rose-500/20'
                  }`}>
                    {selectedLogForModal.status === 'delivered' ? 'Imefika (Delivered)' :
                     selectedLogForModal.status === 'sent' ? 'Imetumwa (Sent)' :
                     selectedLogForModal.status === 'simulated' ? 'Majaribio (Simulated)' :
                     `Imeshindwa (${selectedLogForModal.status})`}
                  </span>
                </div>
              </div>

              {/* Error Reason Banner if failed */}
              {selectedLogForModal.error && (
                <div className="bg-rose-950/60 border border-rose-800/80 rounded-xl p-3 text-rose-300 text-xs flex items-start gap-2.5">
                  <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <span className="font-bold text-rose-200 block text-xs">Sababu ya Kufeli (Error Details):</span>
                    <span className="font-mono text-[11px] text-rose-300/90 leading-relaxed block">{selectedLogForModal.error}</span>
                    <span className="text-[10px] text-rose-400/80 block mt-1">Unaweza kubonyeza kitufe cha &quot;Tuma Tena SMS&quot; hapa chini ili kujaribu kutuma tena.</span>
                  </div>
                </div>
              )}

              {/* Message Box */}
              <div>
                <div className="flex items-center justify-between mb-1.5">
                  <span className="text-slate-400 text-[11px] font-bold uppercase tracking-wider">Maneno Kamili ya Ujumbe:</span>
                  <button
                    type="button"
                    onClick={() => {
                      const text = selectedLogForModal.content || selectedLogForModal.message || selectedLogForModal.text || '';
                      navigator.clipboard.writeText(text);
                      setCopiedLogId(selectedLogForModal.id);
                      setTimeout(() => setCopiedLogId(null), 2000);
                    }}
                    className="inline-flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 font-semibold cursor-pointer"
                  >
                    {copiedLogId === selectedLogForModal.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        Imenakiliwa!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        Nakili Ujumbe
                      </>
                    )}
                  </button>
                </div>
                <div className="bg-slate-950 border border-slate-800 rounded-xl p-4 text-slate-200 text-xs font-mono leading-relaxed whitespace-pre-wrap max-h-60 overflow-y-auto">
                  {selectedLogForModal.content || selectedLogForModal.message || selectedLogForModal.text || 'Hakuna ujumbe'}
                </div>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="p-4 bg-slate-950/80 border-t border-slate-800 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedLogForModal(null)}
                  className="px-4 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Funga
                </button>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => {
                      const id = selectedLogForModal.id;
                      setSelectedLogForModal(null);
                      handleDeleteLog(id);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-rose-950/40 hover:bg-rose-600 text-rose-300 hover:text-white border border-rose-800/60 text-xs font-semibold transition-all cursor-pointer"
                    title="Futa Kumbukumbu Hii"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Futa
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const text = selectedLogForModal.content || selectedLogForModal.message || selectedLogForModal.text || '';
                    const rawPhone = (selectedLogForModal.recipientPhone || '').replace(/\D/g, '');
                    const formattedPhone = rawPhone.startsWith('0') ? `255${rawPhone.slice(1)}` : rawPhone;
                    window.open(`https://wa.me/${formattedPhone}?text=${encodeURIComponent(text)}`, '_blank');
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-teal-600 hover:bg-teal-500 text-white text-xs font-bold transition-all cursor-pointer"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  Tuma WhatsApp
                </button>
                <button
                  type="button"
                  onClick={() => {
                    handleResendLog(selectedLogForModal);
                    setSelectedLogForModal(null);
                  }}
                  disabled={resendingLogId === selectedLogForModal.id}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold transition-all cursor-pointer disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  Tuma Tena SMS
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
