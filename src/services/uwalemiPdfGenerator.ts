import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { 
  UwalemiState, 
  UwalemiMember, 
  UwalemiEmergencyFund, 
  UwalemiMeeting, 
  UwalemiMonthlyPayment,
  UwalemiElection
} from '../types/uwalemi';
import { 
  sortMembersByLeadership, 
  getDefaultFeeForMonth, 
  calculateMemberFeeDebt, 
  calculateLateFeePenalty,
  calculateMemberOtherFines,
  classifyFinePaymentType,
  decomposeFinePaymentAmounts,
  normalizePaymentMethod,
  calculateElectionTally
} from './uwalemiService';

const MONTH_NAMES_SW = [
  'Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni',
  'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'
];

/**
 * Format currency with TZS prefix
 */
export const formatTZS = (amount: number): string => {
  return `TZS ${Number(amount || 0).toLocaleString()}`;
};

/**
 * Universal PDF downloader with robust Blob anchor download + fallback
 */
export const downloadPdfDocument = (doc: jsPDF, fileName: string): string => {
  const safeName = fileName.endsWith('.pdf') ? fileName : `${fileName}.pdf`;
  try {
    const blob = doc.output('blob');
    const blobUrl = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = safeName;
    link.target = '_blank';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
      if (document.body.contains(link)) {
        document.body.removeChild(link);
      }
    }, 500);
    return blobUrl;
  } catch (err) {
    console.warn('Blob download failed, using doc.save()', err);
    doc.save(safeName);
    return '';
  }
};

/**
 * Helper to get formatted member display name with status for reports
 */
export const getMemberDisplayName = (m: any): string => {
  if (m.status === 'suspended') {
    return `${m.fullName} (Amesitishwa)`;
  }
  if (m.status === 'resigned') {
    return `${m.fullName} (Amejitoa)`;
  }
  return m.fullName;
};

/**
 * Get PDF as object URL for preview/iframe rendering
 */
export const getPdfBlobUrl = (doc: jsPDF): string => {
  const blob = doc.output('blob');
  return URL.createObjectURL(blob);
};

// In-memory cache for official UWALEMI logo base64
let cachedUwalemiLogoBase64: string | null = null;

export const getCachedUwalemiLogo = (): string | null => cachedUwalemiLogoBase64;
export const setCachedUwalemiLogo = (b64: string) => { cachedUwalemiLogoBase64 = b64; };

/**
 * Load official UWALEMI logo as base64 string
 */
export const loadUwalemiLogoAsBase64 = async (targetUrl?: string): Promise<string> => {
  if (cachedUwalemiLogoBase64 && !targetUrl) return cachedUwalemiLogoBase64;
  const url = targetUrl || '/uwalemi_logo.png';
  try {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const blob = await res.blob();
    return new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = (reader.result as string) || '';
        if (!targetUrl || targetUrl === '/uwalemi_logo.png') {
          cachedUwalemiLogoBase64 = result;
        }
        resolve(result);
      };
      reader.onerror = () => resolve('');
      reader.readAsDataURL(blob);
    });
  } catch (e) {
    console.warn('[UWALEMI PDF Generator] Could not load logo as base64:', e);
    return cachedUwalemiLogoBase64 || '';
  }
};

// Immediate browser pre-load
if (typeof window !== 'undefined') {
  loadUwalemiLogoAsBase64().catch(() => {});
}

/**
 * Add subtle background watermark of UWALEMI official logo across all pages of a report or receipt.
 * Creates a quincunx 5-point security watermark on every page:
 * - 1 large faint logo in the center ("kati kati, kubwa kidogo")
 * - 2 smaller faint logos at the top corners/sides ("pembeni juu pande mbili")
 * - 2 smaller faint logos at the bottom corners/sides ("pembeni chini pande mbili")
 */
export const addUwalemiReportWatermark = (doc: jsPDF, logoBase64?: string) => {
  const logoB64 = logoBase64 || cachedUwalemiLogoBase64;
  if (!logoB64) return;

  const pageCount = typeof (doc as any).getNumberOfPages === 'function' 
    ? (doc as any).getNumberOfPages() 
    : (doc as any).internal?.pages?.length - 1 || 1;

  const format = logoB64.includes('image/png') || logoB64.startsWith('data:image/png') ? 'PNG' : 'JPEG';

  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();

    if (typeof doc.saveGraphicsState === 'function') doc.saveGraphicsState();
    if (typeof doc.setGState === 'function') {
      try {
        const GStateClass = (doc.constructor as any)?.GState || (doc as any)?.GState;
        // Opacity set to exactly 12% (0.12) as requested
        const stateObj = { opacity: 0.12, 'fill-opacity': 0.12, 'stroke-opacity': 0.12 };
        if (GStateClass) {
          doc.setGState(new GStateClass(stateObj));
        } else {
          doc.setGState(stateObj as any);
        }
      } catch (e) {}
    }

    try {
      // 1. Katikati: Nembo kubwa kidogo (Center Watermark)
      const centerSize = Math.min(92, Math.min(pageWidth, pageHeight) * 0.44);
      const centerX = (pageWidth - centerSize) / 2;
      const centerY = (pageHeight - centerSize) / 2;
      doc.addImage(logoB64, format, centerX, centerY, centerSize, centerSize, 'UWALEMI_WM_CTR', 'FAST');

      // 2, 3, 4, 5. Pembeni Juu na Chini (4 Corner / Side Watermarks - Ndogo kidogo)
      const cornerSize = centerSize * 0.54; // around 45-50mm on A4, ~32-35mm on A5
      const marginX = Math.max(12, pageWidth * 0.06);
      const marginYTop = Math.max(28, pageHeight * 0.10);
      const marginYBottom = Math.max(20, pageHeight * 0.08);

      // (a) Juu Kushoto (Top-Left)
      const tlX = marginX;
      const tlY = marginYTop;
      doc.addImage(logoB64, format, tlX, tlY, cornerSize, cornerSize, 'UWALEMI_WM_TL', 'FAST');

      // (b) Juu Kulia (Top-Right)
      const trX = pageWidth - cornerSize - marginX;
      const trY = marginYTop;
      doc.addImage(logoB64, format, trX, trY, cornerSize, cornerSize, 'UWALEMI_WM_TR', 'FAST');

      // (c) Chini Kushoto (Bottom-Left)
      const blX = marginX;
      const blY = pageHeight - cornerSize - marginYBottom;
      doc.addImage(logoB64, format, blX, blY, cornerSize, cornerSize, 'UWALEMI_WM_BL', 'FAST');

      // (d) Chini Kulia (Bottom-Right)
      const brX = pageWidth - cornerSize - marginX;
      const brY = pageHeight - cornerSize - marginYBottom;
      doc.addImage(logoB64, format, brX, brY, cornerSize, cornerSize, 'UWALEMI_WM_BR', 'FAST');
    } catch (err) {
      console.warn('Could not draw 5-logo watermark on page', i, err);
    }

    if (typeof doc.restoreGraphicsState === 'function') doc.restoreGraphicsState();
  }
};

/**
 * Draw UWALEMI Official Letterhead with Emblem Logo on jsPDF document
 */
const drawOfficialHeader = (
  doc: jsPDF, 
  state: UwalemiState, 
  reportTitle: string, 
  subTitle?: string,
  logoBase64Override?: string
) => {
  const groupName = state.groupSettings?.groupName || 'UWALEMI';
  const slogan = state.groupSettings?.slogan && !state.groupSettings.slogan.includes('Shida na Raha')
    ? state.groupSettings.slogan
    : 'Lema, Nguvu Moja.';
  
  const logoB64 = logoBase64Override || cachedUwalemiLogoBase64;
  const pageWidth = doc.internal.pageSize.getWidth();
  const centerX = pageWidth / 2;
  const rightMargin = pageWidth - 14;

  // Top decorative emerald stripe
  doc.setFillColor(5, 150, 105); // emerald-600
  doc.rect(0, 0, pageWidth, 6, 'F');

  let textStartX = 14;

  // Draw Emblem Logo if available
  if (logoB64) {
    try {
      const format = logoB64.includes('image/png') || logoB64.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      doc.addImage(logoB64, format, 14, 9, 21, 21, 'UWALEMI_HEADER_LOGO', 'FAST');
      textStartX = 39;
    } catch (e) {
      console.warn('Could not add logo to PDF header:', e);
    }
  }

  if (logoB64) {
    // Group Name Header
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(16);
    doc.setTextColor(15, 23, 42); // slate-900
    doc.text(groupName.toUpperCase(), textStartX, 17);

    // Slogan / Motto
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(71, 85, 105); // slate-600
    doc.text(`"${slogan}"`, textStartX, 22.5);

    // Subtitle
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7);
    doc.setTextColor(5, 150, 105); // emerald-600
    doc.text('CHAMA CHA KIJAMII CHA KUSAIDIANA NA KUSTAWISHANA', textStartX, 27.5);
  } else {
    // Group Name Header (Centered fallback)
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(18);
    doc.setTextColor(0, 0, 0);
    doc.text(groupName.toUpperCase(), centerX, 18, { align: 'center' });

    // Slogan / Motto
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(9);
    doc.setTextColor(0, 0, 0);
    doc.text(slogan, centerX, 23, { align: 'center' });
  }

  // Divider Line
  doc.setDrawColor(203, 213, 225); // slate-300
  doc.setLineWidth(0.5);
  doc.line(14, 32, rightMargin, 32);

  // Report Title Badge
  doc.setFillColor(241, 245, 249); // slate-100
  doc.roundedRect(14, 35, pageWidth - 28, 14, 2, 2, 'F');
  
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(5, 150, 105); // emerald-600
  doc.text(reportTitle.toUpperCase(), centerX, 42, { align: 'center' });

  if (subTitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    doc.text(subTitle, centerX, 46.5, { align: 'center' });
  }

  // Meta info (Date generated)
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  const nowStr = new Date().toLocaleString('sw-TZ', { dateStyle: 'medium', timeStyle: 'short' });
  doc.text(`Tarehe ya Kuchapishwa: ${nowStr}`, 14, 53);
  doc.text(`Mfumo Rasmi wa UWALEMI`, rightMargin, 53, { align: 'right' });

  return 57; // Next Y coordinate
};

/**
 * Draw Official Signatures block at bottom
 */
const drawSignatures = (doc: jsPDF, startY: number, members: UwalemiMember[] = []) => {
  const pageHeight = doc.internal.pageSize.height;
  const pageWidth = doc.internal.pageSize.width;
  const isLandscape = pageWidth > 250;

  let y = startY;
  if (y + 35 > pageHeight) {
    doc.addPage();
    y = 20;
  }

  // Find leaders
  const mwenyekiti = members.find(m => m.role === 'Mwenyekiti') || members.find(m => m.role === 'Makamu Mwenyekiti');
  const katibu = members.find(m => m.role === 'Katibu') || members.find(m => m.role === 'Katibu Msaidizi');
  const mwekaHazina = members.find(m => m.role === 'Mweka Hazina') || members.find(m => m.role === 'Mweka Hazina Msaidizi');

  const mwenyekitiName = mwenyekiti?.fullName || 'Jimson Lema';
  const mwenyekitiTitle = mwenyekiti ? (mwenyekiti.role === 'Makamu Mwenyekiti' ? 'Makamu Mwenyekiti' : 'Mwenyekiti wa Kikundi') : 'Mwenyekiti wa Kikundi';

  const katibuName = katibu?.fullName || '....................................';
  const katibuTitle = katibu ? (katibu.role === 'Katibu Msaidizi' ? 'Katibu Msaidizi' : 'Katibu Mkuu') : 'Katibu Mkuu';

  const hazinaName = mwekaHazina?.fullName || '....................................';
  const hazinaTitle = mwekaHazina ? (mwekaHazina.role === 'Mweka Hazina Msaidizi' ? 'Mweka Hazina Msaidizi' : 'Mweka Hazina') : 'Mweka Hazina';

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(0, 0, 0);
  doc.text('UTHIBITISHO NA SAHIHI ZA UONGOZI WA UWALEMI:', 14, y);

  y += 12;

  if (isLandscape) {
    // Landscape 3 Columns
    doc.setDrawColor(148, 163, 184);
    // Col 1: Mwenyekiti
    doc.line(14, y, 84, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(mwenyekitiName, 14, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(0, 0, 0);
    doc.text(mwenyekitiTitle, 14, y + 8);

    // Col 2: Katibu
    doc.line(105, y, 175, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 0, 0);
    doc.text(katibuName, 105, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(0, 0, 0);
    doc.text(`${katibuTitle} • Uthibitisho wa Kumbukumbu`, 105, y + 8);

    // Col 3: Mweka Hazina
    doc.line(200, y, 270, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 0, 0);
    doc.text(hazinaName, 200, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(0, 0, 0);
    doc.text(`${hazinaTitle} • Hesabu na Fedha`, 200, y + 8);
  } else {
    // Portrait 3 Columns
    // Mwenyekiti
    doc.setDrawColor(148, 163, 184);
    doc.line(14, y, 64, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text(mwenyekitiName, 14, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(0, 0, 0);
    doc.text(mwenyekitiTitle, 14, y + 8);

    // Katibu
    doc.line(80, y, 130, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    doc.text(katibuName, 80, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(0, 0, 0);
    doc.text(`${katibuTitle} • Kumbukumbu`, 80, y + 8);

    // Mweka Hazina
    doc.line(146, y, 196, y);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(0, 0, 0);
    doc.text(hazinaName, 146, y + 4);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(0, 0, 0);
    doc.text(`${hazinaTitle} • Hesabu & Fedha`, 146, y + 8);
  }

  // Footer page numbers
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.setTextColor(0, 0, 0);
    doc.text(
      `Ukurasa ${i} kati ya ${totalPages} • Taarifa Rasmi ya UWALEMI • Siri na Salama`,
      pageWidth / 2,
      pageHeight - 6,
      { align: 'center' }
    );
  }
};

export interface ReportPeriodFilter {
  mode?: 'month' | 'year' | 'multi_year' | 'custom_dates';
  year?: number;
  month?: number | 'all';
  startYear?: number;
  endYear?: number;
  startDate?: string;
  endDate?: string;
  periodLabel?: string;
}

export function normalizeDateToISO(dateStr?: string, year?: number, month?: number): string {
  if (dateStr && typeof dateStr === 'string' && dateStr.trim()) {
    const s = dateStr.trim();
    // Case 1: YYYY-MM-DD or YYYY/MM/DD
    const isoMatch = s.match(/^(\d{4})[\/\-](\d{1,2})[\/\-](\d{1,2})/);
    if (isoMatch) {
      const y = isoMatch[1];
      const m = isoMatch[2].padStart(2, '0');
      const d = isoMatch[3].padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    // Case 2: DD/MM/YYYY or DD-MM-YYYY
    const ddmmyyyy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
    if (ddmmyyyy) {
      const d = ddmmyyyy[1].padStart(2, '0');
      const m = ddmmyyyy[2].padStart(2, '0');
      const y = ddmmyyyy[3];
      return `${y}-${m}-${d}`;
    }
    // Try native Date parsing
    const parsed = new Date(s);
    if (!isNaN(parsed.getTime())) {
      const y = parsed.getFullYear();
      const m = String(parsed.getMonth() + 1).padStart(2, '0');
      const d = String(parsed.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
  }

  // Fallback: construct date from year and month if available
  if (year && month) {
    const y = year;
    const m = String(month).padStart(2, '0');
    return `${y}-${m}-15`;
  }
  if (year) {
    return `${year}-06-15`;
  }
  return '';
}

export const GROUP_START_YEAR = 2023;
export const GROUP_START_MONTH = 11; // November 2023

export function calculateExpectedFeeMonths(
  periodFilter: ReportPeriodFilter,
  groupStartYear = GROUP_START_YEAR,
  groupStartMonth = GROUP_START_MONTH
): number {
  if (!periodFilter) return 12;

  // 1. Single Year Mode (e.g. 2023 or 2024)
  if (periodFilter.mode === 'year' || !periodFilter.mode) {
    const y = periodFilter.year || new Date().getFullYear();
    if (y < groupStartYear) return 0;
    if (y === groupStartYear) {
      return Math.max(0, 12 - groupStartMonth + 1); // 12 - 11 + 1 = 2 months
    }
    return 12;
  }

  // 2. Single Month Mode
  if (periodFilter.mode === 'month') {
    const y = periodFilter.year || new Date().getFullYear();
    const m = periodFilter.month;
    if (m === 'all' || !m) {
      if (y < groupStartYear) return 0;
      if (y === groupStartYear) return Math.max(0, 12 - groupStartMonth + 1);
      return 12;
    }
    const numM = Number(m);
    if (y < groupStartYear || (y === groupStartYear && numM < groupStartMonth)) return 0;
    return 1;
  }

  // 3. Multi-Year Mode (e.g. 2023 to 2026)
  if (periodFilter.mode === 'multi_year') {
    const sY = Math.min(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    const eY = Math.max(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    let totalMonths = 0;
    for (let y = sY; y <= eY; y++) {
      if (y < groupStartYear) continue;
      if (y === groupStartYear) {
        totalMonths += Math.max(0, 12 - groupStartMonth + 1);
      } else {
        totalMonths += 12;
      }
    }
    return totalMonths;
  }

  // 4. Custom Dates Mode (e.g. 2023-01-01 to 2023-12-31 or 2023-11-01 to 2024-12-31)
  if (periodFilter.mode === 'custom_dates') {
    const startDate = periodFilter.startDate || '2023-01-01';
    const endDate = periodFilter.endDate || '2026-12-31';
    const sY = Number(startDate.substring(0, 4)) || 2023;
    const sM = Number(startDate.substring(5, 7)) || 1;
    const eY = Number(endDate.substring(0, 4)) || 2026;
    const eM = Number(endDate.substring(5, 7)) || 12;

    const startYM = sY * 12 + sM;
    const endYM = eY * 12 + eM;
    const groupStartYM = groupStartYear * 12 + groupStartMonth;

    let validMonths = 0;
    for (let ym = startYM; ym <= endYM; ym++) {
      if (ym >= groupStartYM) {
        validMonths++;
      }
    }
    return validMonths;
  }

  return 12;
}

export interface ActiveMonthItem {
  year: number;
  month: number;
  label: string;
}

export function getActiveMonthsForPeriod(
  periodFilter: ReportPeriodFilter,
  groupStartYear = GROUP_START_YEAR,
  groupStartMonth = GROUP_START_MONTH
): ActiveMonthItem[] {
  const result: ActiveMonthItem[] = [];
  const shortYear = (y: number) => String(y).substring(2);
  const monthName = (m: number) => MONTH_NAMES_SW[m - 1] ? MONTH_NAMES_SW[m - 1].substring(0, 3) : `M${m}`;

  if (periodFilter.mode === 'month') {
    const y = periodFilter.year || new Date().getFullYear();
    if (periodFilter.month === 'all' || !periodFilter.month) {
      for (let m = 1; m <= 12; m++) {
        const isBeforeStart = y < groupStartYear || (y === groupStartYear && m < groupStartMonth);
        if (!isBeforeStart) {
          result.push({ year: y, month: m, label: `${shortYear(y)}-${monthName(m)}` });
        }
      }
    } else {
      const m = Number(periodFilter.month);
      const isBeforeStart = y < groupStartYear || (y === groupStartYear && m < groupStartMonth);
      if (!isBeforeStart) {
        result.push({ year: y, month: m, label: `${shortYear(y)}-${monthName(m)}` });
      }
    }
  } else if (periodFilter.mode === 'year') {
    const y = periodFilter.year || new Date().getFullYear();
    for (let m = 1; m <= 12; m++) {
      const isBeforeStart = y < groupStartYear || (y === groupStartYear && m < groupStartMonth);
      if (!isBeforeStart) {
        result.push({ year: y, month: m, label: `${shortYear(y)}-${monthName(m)}` });
      }
    }
  } else if (periodFilter.mode === 'multi_year') {
    const startY = periodFilter.startYear || groupStartYear;
    const endY = periodFilter.endYear || new Date().getFullYear();
    for (let y = startY; y <= endY; y++) {
      for (let m = 1; m <= 12; m++) {
        const isBeforeStart = y < groupStartYear || (y === groupStartYear && m < groupStartMonth);
        if (!isBeforeStart) {
          result.push({ year: y, month: m, label: `${shortYear(y)}-${monthName(m)}` });
        }
      }
    }
  } else if (periodFilter.mode === 'custom_dates') {
    const startIso = periodFilter.startDate ? normalizeDateToISO(periodFilter.startDate) : null;
    const endIso = periodFilter.endDate ? normalizeDateToISO(periodFilter.endDate) : null;

    let startY = startIso ? Number(startIso.substring(0, 4)) : groupStartYear;
    let startM = startIso ? Number(startIso.substring(5, 7)) : groupStartMonth;
    let endY = endIso ? Number(endIso.substring(0, 4)) : new Date().getFullYear();
    let endM = endIso ? Number(endIso.substring(5, 7)) : 12;

    let currY = startY;
    let currM = startM;

    while (currY < endY || (currY === endY && currM <= endM)) {
      const isBeforeStart = currY < groupStartYear || (currY === groupStartYear && currM < groupStartMonth);
      if (!isBeforeStart) {
        result.push({ year: currY, month: currM, label: `${shortYear(currY)}-${monthName(currM)}` });
      }
      currM++;
      if (currM > 12) {
        currM = 1;
        currY++;
      }
    }
  }

  if (result.length === 0) {
    result.push({ year: 2023, month: 11, label: '23-Nov' });
    result.push({ year: 2023, month: 12, label: '23-Dec' });
  }

  return result;
}

export function getMonthlyBreakdownString(
  memberId: string,
  monthlyPayments: UwalemiMonthlyPayment[],
  periodFilter: ReportPeriodFilter,
  groupStartYear = GROUP_START_YEAR,
  groupStartMonth = GROUP_START_MONTH,
  memberNo?: string
): string {
  const recs = monthlyPayments.filter(
    p => (p.memberId === memberId || (memberNo && p.memberNo === memberNo)) && isPeriodMatch(periodFilter, p.year, p.month, p.paymentDate)
  );

  if (recs.length === 0) {
    return 'Bado hajalipa';
  }

  // Sort payments chronologically
  recs.sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));

  return recs
    .map(p => {
      const mName = MONTH_NAMES_SW[p.month - 1] ? MONTH_NAMES_SW[p.month - 1].substring(0, 3) : `M${p.month}`;
      const amountFormatted = (p.paidAmount || 0).toLocaleString();
      return `${mName}: ${amountFormatted}`;
    })
    .join(' | ');
}

export function getYearlyMonthMatrixRow(
  memberId: string,
  year: number,
  monthlyPayments: UwalemiMonthlyPayment[],
  groupStartYear = GROUP_START_YEAR,
  groupStartMonth = GROUP_START_MONTH,
  memberNo?: string
) {
  const cells: string[] = [];
  let totalPaidInYear = 0;

  for (let m = 1; m <= 12; m++) {
    const isBeforeStart = year < groupStartYear || (year === groupStartYear && m < groupStartMonth);
    if (isBeforeStart) {
      cells.push('-');
      continue;
    }

    const rec = monthlyPayments.find(p => (p.memberId === memberId || (memberNo && p.memberNo === memberNo)) && Number(p.year) === Number(year) && Number(p.month) === Number(m));
    if (rec && Number(rec.paidAmount) > 0) {
      const paid = Number(rec.paidAmount);
      totalPaidInYear += paid;
      const formattedAmt = paid.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
      cells.push(formattedAmt);
    } else {
      cells.push('0');
    }
  }

  return { cells, totalPaidInYear };
}

export function isPeriodMatch(
  periodFilter: ReportPeriodFilter,
  itemYear: number,
  itemMonth: number,
  dateStr?: string
): boolean {
  if (!periodFilter) return true;

  // 1. Multi-Year Mode (e.g. 2023 to 2026)
  if (periodFilter.mode === 'multi_year') {
    const startY = Math.min(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    const endY = Math.max(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    
    let effYear = itemYear;
    if (!effYear && dateStr) {
      const iso = normalizeDateToISO(dateStr);
      if (iso) effYear = Number(iso.substring(0, 4));
    }
    if (!effYear) return true;
    return effYear >= startY && effYear <= endY;
  }

  // 2. Custom Dates Mode (e.g. 2023-11-01 to 2024-12-31)
  if (periodFilter.mode === 'custom_dates') {
    const startDate = periodFilter.startDate || '2023-01-01';
    const endDate = periodFilter.endDate || '2026-12-31';
    
    // Check by ISO date string if valid dateStr exists
    const isoDate = normalizeDateToISO(dateStr, itemYear, itemMonth);
    const matchesIso = isoDate ? (isoDate >= startDate && isoDate <= endDate) : false;

    // Check by year/month if itemYear and itemMonth exist (e.g. Nov 2023 = 2023*12 + 11)
    let matchesYM = false;
    if (itemYear && itemMonth) {
      const sY = Number(startDate.substring(0, 4)) || 2023;
      const sM = Number(startDate.substring(5, 7)) || 1;
      const eY = Number(endDate.substring(0, 4)) || 2026;
      const eM = Number(endDate.substring(5, 7)) || 12;

      const startYM = sY * 12 + sM;
      const endYM = eY * 12 + eM;
      const itemYM = itemYear * 12 + Number(itemMonth);

      matchesYM = itemYM >= startYM && itemYM <= endYM;
    }

    return matchesIso || matchesYM;
  }

  // 3. Single Month Mode
  if (periodFilter.mode === 'month') {
    const targetYear = periodFilter.year;
    const targetMonth = periodFilter.month;
    if (targetMonth === 'all' || !targetMonth) {
      return Number(itemYear) === Number(targetYear);
    }
    return Number(itemYear) === Number(targetYear) && Number(itemMonth) === Number(targetMonth);
  }

  // 4. Single Year Mode (Default)
  const targetYear = periodFilter.year || new Date().getFullYear();
  if (periodFilter.month && periodFilter.month !== 'all') {
    return Number(itemYear) === Number(targetYear) && Number(itemMonth) === Number(periodFilter.month);
  }
  return Number(itemYear) === Number(targetYear);
}

/**
 * Helper to determine if registration fee (kiingilio cha uanzilishi wa kikundi)
 * should be included in the report.
 * Kiingilio belongs strictly to the inception/founding year (2023).
 * It should NOT appear in reports for subsequent years (2024, 2025, 2026...).
 * For multi-year reports, it only appears if the period range covers the founding year 2023.
 */
export function shouldIncludeRegistrationFee(periodFilter?: ReportPeriodFilter): boolean {
  if (!periodFilter) return false;
  if (periodFilter.mode === 'month') {
    return false; // Monthly reports focus solely on that month's operations
  }
  if (periodFilter.mode === 'year') {
    return Number(periodFilter.year) === 2023;
  }
  if (periodFilter.mode === 'multi_year') {
    const startY = Math.min(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    const endY = Math.max(periodFilter.startYear || 2023, periodFilter.endYear || 2026);
    return startY <= 2023 && endY >= 2023;
  }
  if (periodFilter.mode === 'custom_dates') {
    const sY = Number((periodFilter.startDate || '2023').substring(0, 4)) || 2023;
    const eY = Number((periodFilter.endDate || '2026').substring(0, 4)) || 2026;
    return sY <= 2023 && eY >= 2023;
  }
  return false;
}

/**
 * 1. RIPOTI YA KIFEDHA & HAZINA (Financial & Treasury PDF Report)
 */
export const generateFinancialReportPDF = (
  state: UwalemiState,
  yearOrFilter: number | ReportPeriodFilter,
  monthParam?: number
): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const members = sortMembersByLeadership(state.members || []);

  let periodFilter: ReportPeriodFilter;
  if (typeof yearOrFilter === 'number') {
    periodFilter = {
      mode: monthParam ? 'month' : 'year',
      year: yearOrFilter,
      month: monthParam || 'all',
      periodLabel: monthParam ? `Mwezi wa ${MONTH_NAMES_SW[monthParam - 1]} ${yearOrFilter}` : `Mwaka Mzima wa ${yearOrFilter}`
    };
  } else {
    periodFilter = yearOrFilter;
  }

  const monthlyPayments = (state.monthlyPayments || []).filter(p => isPeriodMatch(periodFilter, p.year, p.month, p.paymentDate));
  const emergencyFunds = state.emergencyFunds || [];
  const expenses = (state.expenses || []).filter(e => {
    const iso = normalizeDateToISO(e.date);
    const y = iso ? Number(iso.substring(0, 4)) : 0;
    const m = iso ? Number(iso.substring(5, 7)) : 0;
    return isPeriodMatch(periodFilter, y, m, e.date);
  });

  const periodTitle = periodFilter.periodLabel || (periodFilter.month && periodFilter.month !== 'all'
    ? `Mwezi wa ${MONTH_NAMES_SW[Number(periodFilter.month) - 1]} ${periodFilter.year}`
    : periodFilter.mode === 'multi_year'
    ? `Kipindi cha Miaka ${periodFilter.startYear} - ${periodFilter.endYear}`
    : periodFilter.mode === 'custom_dates'
    ? `Kipindi cha ${periodFilter.startDate} hadi ${periodFilter.endDate}`
    : `Mwaka Mzima wa ${periodFilter.year}`);

  let currentY = drawOfficialHeader(
    doc,
    state,
    'TAARIFA YA MAPATO, MATUMIZI NA SALIO LA HAZINA',
    `Kipindi cha Taarifa: ${periodTitle}`
  );

  // Registration Fee inclusion rule: ONLY 2023 or periods covering 2023
  const includeRegFee = shouldIncludeRegistrationFee(periodFilter);

  // Financial Inflows Calculation
  const totalMonthlyCollected = monthlyPayments.reduce((sum, p) => sum + (Number(p.paidAmount) || 0), 0);
  const totalRegFees = includeRegFee ? members.reduce((sum, m) => {
    if (m.registrationFeePaidAmount !== undefined) return sum + m.registrationFeePaidAmount;
    return sum + (m.registrationFeePaid ? (Number(m.registrationFeeAmount) || 0) : 0);
  }, 0) : 0;
  const totalRegFeesUnpaid = includeRegFee ? members.reduce((sum, m) => {
    const expected = Number(m.registrationFeeAmount) || 0;
    const paid = m.registrationFeePaidAmount !== undefined ? m.registrationFeePaidAmount : (m.registrationFeePaid ? expected : 0);
    return sum + Math.max(0, expected - paid);
  }, 0) : 0;

  // Meeting Fines Calculation (separated into late arrival and absence/utoro)
  let totalMeetingLateCollected = 0;
  let totalMeetingLateUnpaid = 0;
  let totalMeetingAbsentCollected = 0;
  let totalMeetingAbsentUnpaid = 0;
  let fineTransactionsCount = 0;

  const defaultAbsentFine = state.groupSettings?.meetingFineDefault || 10000;
  const defaultLateFine = state.groupSettings?.meetingFineLateDefault || 2000;

  (state.meetings || []).forEach(mtg => {
    const iso = normalizeDateToISO(mtg.date);
    const mYear = iso ? Number(iso.substring(0, 4)) : 0;
    const mMonth = iso ? Number(iso.substring(5, 7)) : 0;

    if (isPeriodMatch(periodFilter, mYear, mMonth, mtg.date)) {
      (mtg.attendees || []).forEach(att => {
        let fine = Number(att.fineAmount) || 0;
        if (fine === 0) {
          if (att.status === 'absent') fine = defaultAbsentFine;
          else if (att.status === 'late') fine = defaultLateFine;
        }
        if (fine > 0) {
          fineTransactionsCount++;
          if (att.status === 'late') {
            if (att.finePaid) totalMeetingLateCollected += fine;
            else totalMeetingLateUnpaid += fine;
          } else if (att.status === 'absent') {
            if (att.finePaid) totalMeetingAbsentCollected += fine;
            else totalMeetingAbsentUnpaid += fine;
          } else {
            if (att.finePaid) totalMeetingLateCollected += fine;
            else totalMeetingLateUnpaid += fine;
          }
        }
      });
    }
  });

  let emergencyCollectedInPeriod = 0;
  emergencyFunds.forEach(ef => {
    (ef.payments || []).forEach(p => {
      const iso = normalizeDateToISO(p.paymentDate);
      const pYear = iso ? Number(iso.substring(0, 4)) : 0;
      const pMonth = iso ? Number(iso.substring(5, 7)) : 0;
      if (isPeriodMatch(periodFilter, pYear, pMonth, p.paymentDate)) {
        emergencyCollectedInPeriod += Number(p.amount) || 0;
      }
    });
  });

  // Late Fee Penalty Calculation (>Miezi 3)
  let totalLateFeePenalty = 0;
  members.forEach(m => {
    const debtInfo = calculateMemberFeeDebt(m, state);
    totalLateFeePenalty += (debtInfo.lateFeePenalty || 0);
  });

  // Fines Collected in Period (from finePayments and meeting attendance)
  const finePaymentsInPeriod = (state.finePayments || []).filter(fp => {
    const iso = normalizeDateToISO(fp.paymentDate);
    const y = iso ? Number(iso.substring(0, 4)) : 0;
    const m = iso ? Number(iso.substring(5, 7)) : 0;
    return isPeriodMatch(periodFilter, y, m, fp.paymentDate);
  });

  let totalLateFeePaidInPeriod = 0;
  let totalMeetingLateReceiptsInPeriod = 0;
  let totalMeetingAbsentReceiptsInPeriod = 0;
  let totalOtherFinesReceiptsInPeriod = 0;

  finePaymentsInPeriod.forEach(fp => {
    const decomp = decomposeFinePaymentAmounts(fp, state);
    totalLateFeePaidInPeriod += decomp.adaLateFee;
    totalMeetingLateReceiptsInPeriod += decomp.meetingLate;
    totalMeetingAbsentReceiptsInPeriod += decomp.meetingAbsent;
    totalOtherFinesReceiptsInPeriod += decomp.other;
  });

  const totalMeetingLatePaid = totalMeetingLateReceiptsInPeriod > 0 ? totalMeetingLateReceiptsInPeriod : totalMeetingLateCollected;
  const totalMeetingAbsentPaid = totalMeetingAbsentReceiptsInPeriod > 0 ? totalMeetingAbsentReceiptsInPeriod : totalMeetingAbsentCollected;
  const totalMeetingFinesPaid = totalMeetingLatePaid + totalMeetingAbsentPaid + totalOtherFinesReceiptsInPeriod;
  const totalMeetingFinesUnpaid = totalMeetingLateUnpaid + totalMeetingAbsentUnpaid;
  const totalFinesCollected = totalLateFeePaidInPeriod + totalMeetingFinesPaid;

  const totalInflows = totalMonthlyCollected + totalRegFees + totalFinesCollected + emergencyCollectedInPeriod;
  const totalExpenses = expenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
  const netSurplus = totalInflows - totalExpenses;

  // 1. Summary Cards in Table format with itemized fines above Total Inflows
  const summaryBody: any[] = [
    ['Ada za Kila Mwezi Zilizokusanywa', formatTZS(totalMonthlyCollected), `${monthlyPayments.length} miamala ya ada iliyokusanywa`],
  ];

  if (includeRegFee) {
    summaryBody.push([
      'Ada za Kiingilio / Usajili (2023)',
      formatTZS(totalRegFees),
      `${members.filter(m => m.registrationFeePaid).length} wanachama wamelipa kiingilio (Mwaka 2023)`
    ]);
  }

  summaryBody.push(
    ['Faini ya Kuchelewesha Ada (Zilizolipwa)', formatTZS(totalLateFeePaidInPeriod), 'Faini ya ucheleweshaji wa ada (>miezi 3) iliyolipwa na kuingia hazina'],
    ['Faini ya Kuchelewa Kwenye Kikao (Zilizolipwa)', formatTZS(totalMeetingLatePaid), 'Faini za kuchelewa kufika mkutanoni zilizolipwa na kuingia hazina'],
    ['Faini ya Kutokuhudhuria Kikao / Utoro (Zilizolipwa)', formatTZS(totalMeetingAbsentPaid), 'Faini za utoro/kutofika vikao bila ruhusa zilizolipwa hazina'],
    ['Michango ya Dharura & Misiba', formatTZS(emergencyCollectedInPeriod), 'Michango iliyokusanywa kipindi hiki kwa ajili ya dharura'],
    ['JUMLA KUU YA MAPATO (INFLOWS)', formatTZS(totalInflows), 'Jumla ya fedha zote zilizopokelewa hazina (Ada + Faini zote + Dharura)'],
    ['JUMLA KUU YA MATUMIZI (OUTFLOWS)', formatTZS(totalExpenses), `${expenses.length} miamala ya matumizi yaliyoidhinishwa`],
    ['SALIO HALISI LA HAZINA (NET BALANCE)', formatTZS(netSurplus), netSurplus >= 0 ? 'FAIDA / SALIO CHANYA' : 'UPUNGUFU']
  );

  autoTable(doc, {
    startY: currentY,
    head: [['MUHTASARI WA FEDHA & MAPATO', 'KIASI (TZS)', 'MAELEZO']],
    body: summaryBody,
    theme: 'grid',
    headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 9 },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 8.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 80, textColor: [0, 0, 0] },
      1: { fontStyle: 'bold', halign: 'right', cellWidth: 45, textColor: [0, 0, 0] },
      2: { textColor: [0, 0, 0] }
    },
    didParseCell: (data) => {
      const lastIdx = summaryBody.length - 1;
      if (data.row.index === lastIdx - 2 || data.row.index === lastIdx - 1) {
        data.cell.styles.fillColor = [248, 250, 252];
      }
      if (data.row.index === lastIdx) {
        data.cell.styles.fillColor = [236, 253, 245];
        data.cell.styles.textColor = [4, 120, 87];
      }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 6;

  // Outstanding Debts Table
  const debtRows: any[] = [];
  if (includeRegFee && totalRegFeesUnpaid > 0) {
    debtRows.push([
      'Madeni ya Kiingilio (Wanachama Wote 2023)',
      formatTZS(totalRegFeesUnpaid),
      `${members.filter(m => !m.registrationFeePaid).length} wanachama hawajalipa kiingilio cha 2023`
    ]);
  }
  debtRows.push(
    [
      'Madeni ya Faini za Ada (>Miezi 3 kuanzia Juni 2026)',
      formatTZS(totalLateFeePenalty),
      'Faini ya TZS 5,000 kwa kila mwezi unaozidi miezi 3 ya kwanza kuanzia Mwezi wa 6 (Juni 2026)'
    ],
    [
      'Madeni ya Faini ya Kuchelewa Kwenye Vikao',
      formatTZS(totalMeetingLateUnpaid),
      'Faini za TZS 2,000 kwa kila kikao kilichochelewa na bado haijalipwa'
    ],
    [
      'Madeni ya Faini ya Kutokuhudhuria Vikao (Utoro)',
      formatTZS(totalMeetingAbsentUnpaid),
      'Faini za TZS 10,000 kwa kila kikao cha utoro kisicholipwa'
    ],
    [
      'JUMLA YA MADENI YA FAINI ZOTE BADO KULIPWA (KIKUNDI KIZIMA)',
      formatTZS(totalLateFeePenalty + totalMeetingFinesUnpaid),
      'Jumla ya madeni ya faini za wanachama wote wa kikundi'
    ]
  );

  autoTable(doc, {
    startY: currentY,
    head: [['MUHTASARI WA MADENI YA KIKUNDI KWA UJUMLA (OVERALL GROUP DEBTS)', 'KIASI (TZS)', 'HALI YA MADENI']],
    body: debtRows,
    theme: 'grid',
    headStyles: { fillColor: [180, 83, 9], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 8 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 85, textColor: [0, 0, 0] },
      1: { fontStyle: 'bold', halign: 'right', cellWidth: 40, textColor: [180, 83, 9] },
      2: { textColor: [0, 0, 0] }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // 2. Expenses Breakdown Table
  if (expenses.length > 0) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.text('ORODHA YA MATUMIZI YALIYOFANYIKA (EXPENSES):', 14, currentY);
    currentY += 3;

    const expenseRows = expenses.map((exp, idx) => [
      idx + 1,
      exp.date,
      exp.title,
      exp.category.toUpperCase(),
      exp.paidTo || '-',
      exp.approvedBy || '-',
      formatTZS(exp.amount)
    ]);

    autoTable(doc, {
      startY: currentY,
      head: [['#', 'Tarehe', 'Aina ya Matumizi', 'Kundi', 'Mlipwaji', 'Mwidhinishaji', 'Kiasi']],
      body: expenseRows,
      theme: 'striped',
      headStyles: { fillColor: [225, 29, 72], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
      bodyStyles: { textColor: [0, 0, 0], fontSize: 7.5 },
      columnStyles: {
        0: { cellWidth: 8, halign: 'center', textColor: [0, 0, 0] },
        1: { cellWidth: 22, textColor: [0, 0, 0] },
        2: { cellWidth: 45, fontStyle: 'bold', textColor: [0, 0, 0] },
        3: { cellWidth: 25, textColor: [0, 0, 0] },
        4: { cellWidth: 30, textColor: [0, 0, 0] },
        5: { cellWidth: 30, textColor: [0, 0, 0] },
        6: { cellWidth: 25, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] }
      }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 10;
  } else {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.5);
    doc.setTextColor(0, 0, 0);
    doc.text('Hakuna rekodi za matumizi katika kipindi hiki.', 14, currentY + 5);
    currentY += 15;
  }

  // 2B. Meeting Fines Detailed Breakdown Table
  const periodMeetingFinesPdfRows: any[] = [];
  (state.meetings || []).forEach(mtg => {
    const iso = normalizeDateToISO(mtg.date);
    const mYear = iso ? Number(iso.substring(0, 4)) : 0;
    const mMonth = iso ? Number(iso.substring(5, 7)) : 0;
    if (isPeriodMatch(periodFilter, mYear, mMonth, mtg.date)) {
      (mtg.attendees || []).forEach(att => {
        let fine = Number(att.fineAmount) || 0;
        if (fine === 0) {
          if (att.status === 'absent') fine = defaultAbsentFine;
          else if (att.status === 'late') fine = defaultLateFine;
        }
        if (fine > 0) {
          const mMember = members.find(m => m.id === att.memberId || m.memberNo === att.memberNo);
          periodMeetingFinesPdfRows.push([
            periodMeetingFinesPdfRows.length + 1,
            mtg.date,
            mtg.title || 'Mkutano',
            mMember ? `${mMember.fullName} (${mMember.memberNo})` : (att.memberName || att.memberNo || 'Mjumbe'),
            att.status === 'absent' ? 'Kutohudhuria Kikao (Utoro)' : 'Kuchelewa Kikao',
            formatTZS(fine),
            att.finePaid ? 'IMELIPWA' : 'HAIJALIPWA'
          ]);
        }
      });
    }
  });

  if (periodMeetingFinesPdfRows.length > 0) {
    if (currentY + 35 > doc.internal.pageSize.height) {
      doc.addPage();
      currentY = 20;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(0, 0, 0);
    doc.text('ORODHA NA MCHANGANUO WA FAINI ZA VIKAO (UTORO & KUCHELEWA):', 14, currentY);
    currentY += 3;

    autoTable(doc, {
      startY: currentY,
      head: [['#', 'Tarehe', 'Kikao', 'Mjumbe', 'Sababu / Aina ya Faini', 'Kiasi', 'Hali']],
      body: periodMeetingFinesPdfRows,
      theme: 'striped',
      headStyles: { fillColor: [126, 34, 206], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
      bodyStyles: { textColor: [0, 0, 0], fontSize: 7.5 },
      columnStyles: {
        0: { cellWidth: 8, halign: 'center', textColor: [0, 0, 0] },
        1: { cellWidth: 20, textColor: [0, 0, 0] },
        2: { cellWidth: 35, fontStyle: 'bold', textColor: [0, 0, 0] },
        3: { cellWidth: 45, textColor: [0, 0, 0] },
        4: { cellWidth: 32, textColor: [0, 0, 0] },
        5: { cellWidth: 22, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] },
        6: { cellWidth: 23, halign: 'center', fontStyle: 'bold', textColor: [0, 0, 0] }
      },
      didParseCell: (data) => {
        if (data.section === 'body' && data.column.index === 6) {
          if (data.cell.raw === 'IMELIPWA') {
            data.cell.styles.textColor = [5, 150, 105];
          } else {
            data.cell.styles.textColor = [220, 38, 38];
          }
        }
      }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 10;
  }

  // 3. ORODHA YA WANACHAMA NA MCHANGANUO WA FEDHA (MEMBERS FINANCIAL BREAKDOWN)
  if (currentY + 45 > doc.internal.pageSize.height) {
    doc.addPage();
    currentY = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text('ORODHA YA WANACHAMA NA MCHANGANUO WA FEDHA ZA KILA MJUMBE:', 14, currentY);
  currentY += 4;

  const activeMonths = getActiveMonthsForPeriod(periodFilter);

  const headRows: any[] = includeRegFee ? [[
    '#',
    'Namba',
    'Jina Kamili la Mjumbe',
    'KIINGILIO',
    'ADA MWEZI',
    'FAINI ADA',
    'FAINI VIKAO',
    'DHARURA',
    'JUMLA KUU',
    'DENI & FAINI',
    'HALI'
  ]] : [[
    '#',
    'Namba',
    'Jina Kamili la Mjumbe',
    'ADA MWEZI',
    'FAINI ADA',
    'FAINI VIKAO',
    'DHARURA',
    'JUMLA KUU',
    'DENI & FAINI',
    'HALI'
  ]];

  const defaultMonthlyFee = Number(state.groupSettings?.monthlyFeeDefault) || 0;
  const expectedFeeMonths = calculateExpectedFeeMonths(periodFilter);

  const memberRows = members.map((m, idx) => {
    // 1. Registration Fee (Kiingilio - Only applicable in founding year 2023 or periods covering 2023)
    const regFeeAmount = includeRegFee ? (Number(m.registrationFeeAmount) || 0) : 0;
    const regPaid = includeRegFee ? (m.registrationFeePaidAmount !== undefined ? m.registrationFeePaidAmount : (m.registrationFeePaid ? regFeeAmount : 0)) : 0;
    const regDebt = includeRegFee ? Math.max(0, regFeeAmount - regPaid) : 0;

    const feeExpected = activeMonths.reduce((sum, am) => sum + getDefaultFeeForMonth(am.year, am.month, m.monthlyFeeAmount), 0);
    const recs = monthlyPayments.filter(p => p.memberId === m.id && isPeriodMatch(periodFilter, p.year, p.month, p.paymentDate));
    const feePaid = recs.reduce((sum, p) => sum + (Number(p.paidAmount) || 0), 0);
    const feeDebt = Math.max(0, feeExpected - feePaid);

    // Calculate late fee penalty for arrears > 3 months (5,000 TZS per month)
    const memberDebtInfo = calculateMemberFeeDebt(m, state);
    const lateFeePenalty = memberDebtInfo.lateFeePenalty || 0;

    // 3. Meeting Fines in Period
    let meetingFinesPaid = 0;
    let meetingFinesDebt = 0;
    (state.meetings || []).forEach(mtg => {
      const iso = normalizeDateToISO(mtg.date);
      const mYear = iso ? Number(iso.substring(0, 4)) : 0;
      const mMonth = iso ? Number(iso.substring(5, 7)) : 0;
      if (isPeriodMatch(periodFilter, mYear, mMonth, mtg.date)) {
        const att = (mtg.attendees || []).find(a => a.memberId === m.id || a.memberNo === m.memberNo);
        if (att) {
          let fAmt = Number(att.fineAmount) || 0;
          if (fAmt === 0) {
            if (att.status === 'absent') fAmt = defaultAbsentFine;
            else if (att.status === 'late') fAmt = defaultLateFine;
          }
          if (fAmt > 0) {
            if (att.finePaid) meetingFinesPaid += fAmt;
            else meetingFinesDebt += fAmt;
          }
        }
      }
    });

    // 4. Emergency Contributions in Period
    let emergencyPaid = 0;
    (state.emergencyFunds || []).forEach(ef => {
      (ef.payments || []).forEach(p => {
        if (p.memberId === m.id) {
          const iso = normalizeDateToISO(p.paymentDate);
          const pYear = iso ? Number(iso.substring(0, 4)) : 0;
          const pMonth = iso ? Number(iso.substring(5, 7)) : 0;
          if (isPeriodMatch(periodFilter, pYear, pMonth, p.paymentDate)) {
            emergencyPaid += Number(p.amount) || 0;
          }
        }
      });
    });

    const totalFinesDebt = lateFeePenalty + meetingFinesDebt;
    // Grand total paid across all streams including Kiingilio (when active in 2023)
    const grandTotalPaid = regPaid + feePaid + meetingFinesPaid + emergencyPaid;
    const totalDebt = regDebt + feeDebt + totalFinesDebt;
    const statusText = totalDebt === 0 ? 'AMELIPA' : (feePaid > 0 || regPaid > 0) ? 'PUNGUFU' : 'ANA DENI';

    const formatMeetingFinesPdfCell = (paid: number, debt: number) => {
      if (paid > 0 && debt > 0) return `${formatTZS(paid)}\nDeni: ${formatTZS(debt)}`;
      if (debt > 0) return `Deni: ${formatTZS(debt)}`;
      if (paid > 0) return formatTZS(paid);
      return 'TZS 0';
    };

    if (includeRegFee) {
      return [
        idx + 1,
        m.memberNo,
        getMemberDisplayName(m),
        regPaid > 0 ? formatTZS(regPaid) : '0.00',
        formatTZS(feePaid),
        lateFeePenalty > 0 ? formatTZS(lateFeePenalty) : '0.00',
        formatMeetingFinesPdfCell(meetingFinesPaid, meetingFinesDebt),
        formatTZS(emergencyPaid),
        formatTZS(grandTotalPaid),
        formatTZS(totalDebt),
        statusText
      ];
    } else {
      return [
        idx + 1,
        m.memberNo,
        getMemberDisplayName(m),
        formatTZS(feePaid),
        lateFeePenalty > 0 ? formatTZS(lateFeePenalty) : '0.00',
        formatMeetingFinesPdfCell(meetingFinesPaid, meetingFinesDebt),
        formatTZS(emergencyPaid),
        formatTZS(grandTotalPaid),
        formatTZS(totalDebt),
        statusText
      ];
    }
  });

  const statusColIdx = includeRegFee ? 10 : 9;

  autoTable(doc, {
    startY: currentY,
    head: headRows,
    body: memberRows,
    theme: 'grid',
    styles: { textColor: [0, 0, 0], cellPadding: 1, overflow: 'linebreak' },
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 6.5, fontStyle: 'bold', halign: 'center', cellPadding: 1 },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 6, halign: 'right', cellPadding: 1 },
    columnStyles: includeRegFee ? {
      0: { cellWidth: 6, halign: 'center', textColor: [0, 0, 0] },
      1: { cellWidth: 12, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      2: { cellWidth: 30, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      3: { cellWidth: 15, halign: 'right', textColor: [0, 0, 0] },
      4: { cellWidth: 16, halign: 'right', textColor: [0, 0, 0] },
      5: { cellWidth: 15, halign: 'right', textColor: [225, 29, 72] },
      6: { cellWidth: 15, halign: 'right', textColor: [0, 0, 0] },
      7: { cellWidth: 15, halign: 'right', textColor: [0, 0, 0] },
      8: { cellWidth: 19, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] },
      9: { cellWidth: 20, halign: 'right', fontStyle: 'bold', textColor: [225, 29, 72] },
      10: { cellWidth: 16, halign: 'center', fontStyle: 'bold' }
    } : {
      0: { cellWidth: 6, halign: 'center', textColor: [0, 0, 0] },
      1: { cellWidth: 13, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      2: { cellWidth: 35, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      3: { cellWidth: 18, halign: 'right', textColor: [0, 0, 0] },
      4: { cellWidth: 16, halign: 'right', textColor: [225, 29, 72] },
      5: { cellWidth: 16, halign: 'right', textColor: [0, 0, 0] },
      6: { cellWidth: 16, halign: 'right', textColor: [0, 0, 0] },
      7: { cellWidth: 21, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] },
      8: { cellWidth: 22, halign: 'right', fontStyle: 'bold', textColor: [225, 29, 72] },
      9: { cellWidth: 16, halign: 'center', fontStyle: 'bold' }
    },
    didParseCell: (data) => {
      if (data.column.index === statusColIdx) {
        if (data.cell.raw === 'AMELIPA') {
          data.cell.styles.textColor = [4, 120, 87];
        } else if (data.cell.raw === 'ANA DENI') {
          data.cell.styles.textColor = [225, 29, 72];
        } else {
          data.cell.styles.textColor = [217, 119, 6];
        }
      }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 10;

  // 4. JEDWALI LA MCHANGANUO WA ADA KILA MWEZI (12-MONTH MATRIX GRID)
  const targetYear = periodFilter.year || new Date().getFullYear();
  if (currentY + 40 > doc.internal.pageSize.height) {
    doc.addPage();
    currentY = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text(`JEDWALI LA MCHANGANUO WA ADA KILA MWEZI (MIAKA / MIEZI YA ${targetYear}):`, 14, currentY);
  currentY += 4;

  const monthShorts = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const matrixRows = members.map((m, idx) => {
    const { cells, totalPaidInYear } = getYearlyMonthMatrixRow(m.id, targetYear, monthlyPayments);
    return [
      idx + 1,
      m.memberNo,
      getMemberDisplayName(m),
      ...cells,
      totalPaidInYear.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    ];
  });

  autoTable(doc, {
    startY: currentY,
    head: [[
      '#',
      'Namba',
      'Jina la Mjumbe',
      ...monthShorts,
      'JUMLA'
    ]],
    body: matrixRows,
    theme: 'grid',
    styles: { cellPadding: 1.2, textColor: [0, 0, 0] },
    headStyles: { fillColor: [189, 215, 238], textColor: [0, 0, 0], fontSize: 6.5, fontStyle: 'bold', halign: 'center', lineWidth: 0.3, lineColor: [100, 116, 139] },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 5.5, halign: 'center', lineWidth: 0.3, lineColor: [148, 163, 184] },
    columnStyles: {
      0: { cellWidth: 6, halign: 'center' },
      1: { cellWidth: 14, fontStyle: 'bold', halign: 'left' },
      2: { cellWidth: 32, fontStyle: 'bold', halign: 'left' },
      // months 3 to 14
      3: { cellWidth: 9.5 }, 4: { cellWidth: 9.5 }, 5: { cellWidth: 9.5 }, 6: { cellWidth: 9.5 },
      7: { cellWidth: 9.5 }, 8: { cellWidth: 9.5 }, 9: { cellWidth: 9.5 }, 10: { cellWidth: 9.5 },
      11: { cellWidth: 9.5 }, 12: { cellWidth: 9.5 }, 13: { cellWidth: 9.5 }, 14: { cellWidth: 9.5 },
      15: { cellWidth: 16, halign: 'right', fontStyle: 'bold', textColor: [4, 120, 87] }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // 3. Payment Methods Accounts Summary
  const pMethods = state.groupSettings?.paymentMethods || [];
  if (pMethods.length > 0) {
    if (currentY + 30 > 270) {
      doc.addPage();
      currentY = 20;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(0, 0, 0);
    doc.text('AKAUNTI ZA MAPOKEZI YA FEDHA (OFFICIAL CHANNELS):', 14, currentY);
    currentY += 3;

    const pmRows = pMethods.map(pm => [
      normalizePaymentMethod(pm.provider),
      pm.type,
      pm.number,
      pm.accountName
    ]);

    autoTable(doc, {
      startY: currentY,
      head: [['Mtoa Huduma', 'Aina', 'Namba ya Akaunti / Lipa Namba', 'Jina la Usajili']],
      body: pmRows,
      theme: 'grid',
      styles: { textColor: [0, 0, 0] },
      headStyles: { fillColor: [71, 85, 105], textColor: [255, 255, 255], fontSize: 8 },
      bodyStyles: { textColor: [0, 0, 0], fontSize: 7.5 }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 12;
  }

  drawSignatures(doc, currentY, state.members || []);
  addUwalemiReportWatermark(doc);
  return doc;
};

/**
 * 2. RIPOTI YA HALI YA WANACHAMA NA ADA (Members Ledger & Debts PDF)

 */
export const generateMembersLedgerPDF = (
  state: UwalemiState,
  yearOrFilter: number | ReportPeriodFilter,
  monthParam?: number
): jsPDF => {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const members = sortMembersByLeadership(state.members || []);
  const monthlyPayments = state.monthlyPayments || [];
  const defaultMonthlyFee = Number(state.groupSettings?.monthlyFeeDefault) || 0;

  let periodFilter: ReportPeriodFilter;
  if (typeof yearOrFilter === 'number') {
    periodFilter = {
      mode: monthParam ? 'month' : 'year',
      year: yearOrFilter,
      month: monthParam || 'all',
      periodLabel: monthParam ? `Mwezi wa ${MONTH_NAMES_SW[monthParam - 1]} ${yearOrFilter}` : `Mwaka wa ${yearOrFilter}`
    };
  } else {
    periodFilter = yearOrFilter;
  }

  const periodTitle = periodFilter.periodLabel || (periodFilter.month && periodFilter.month !== 'all'
    ? `Mwezi wa ${MONTH_NAMES_SW[Number(periodFilter.month) - 1]} ${periodFilter.year}`
    : periodFilter.mode === 'multi_year'
    ? `Kipindi cha Miaka ${periodFilter.startYear} - ${periodFilter.endYear}`
    : periodFilter.mode === 'custom_dates'
    ? `Kipindi cha ${periodFilter.startDate} hadi ${periodFilter.endDate}`
    : `Mwaka Mzima wa ${periodFilter.year}`);

  let currentY = drawOfficialHeader(
    doc,
    state,
    'DAFTARI LA WANACHAMA NA HALI YA MALIPO YA ADA',
    `Kipindi: ${periodTitle} • Jumla ya Wanachama: ${members.length}`
  );

  const meetings = state.meetings || [];
  const emergencyFunds = state.emergencyFunds || [];

  const includeRegFee = shouldIncludeRegistrationFee(periodFilter);
  const activeMonths = getActiveMonthsForPeriod(periodFilter);

  const headRows: any[] = includeRegFee ? [[
    '#',
    'Namba',
    'Jina Kamili la Mjumbe',
    'Simu',
    'KIINGILIO',
    'ADA MWEZI',
    'FAINI ADA',
    'FAINI VIKAO',
    'DHARURA',
    'JUMLA KUU',
    'DENI & FAINI',
    'HALI'
  ]] : [[
    '#',
    'Namba',
    'Jina Kamili la Mjumbe',
    'Simu',
    'ADA MWEZI',
    'FAINI ADA',
    'FAINI VIKAO',
    'DHARURA',
    'JUMLA KUU',
    'DENI & FAINI',
    'HALI'
  ]];

  let grandTotalPaidAll = 0;
  let grandTotalDebtAll = 0;

  const rows = members.map((m, idx) => {
    // 1. Registration Fee (Kiingilio - Only applicable in founding year 2023 or periods covering 2023)
    const regFeeAmount = includeRegFee ? (Number(m.registrationFeeAmount) || 0) : 0;
    const regPaid = includeRegFee ? (m.registrationFeePaidAmount !== undefined ? m.registrationFeePaidAmount : (m.registrationFeePaid ? regFeeAmount : 0)) : 0;
    const regDebt = includeRegFee ? Math.max(0, regFeeAmount - regPaid) : 0;

    const feeExpected = activeMonths.reduce((sum, am) => sum + getDefaultFeeForMonth(am.year, am.month, m.monthlyFeeAmount), 0);
    const recs = monthlyPayments.filter(p => p.memberId === m.id && isPeriodMatch(periodFilter, p.year, p.month, p.paymentDate));
    const feePaid = recs.reduce((sum, p) => sum + (Number(p.paidAmount) || 0), 0);
    const feeDebt = Math.max(0, feeExpected - feePaid);

    // Calculate late fee penalty for arrears > 3 months
    const memberDebtInfo = calculateMemberFeeDebt(m, state);
    const lateFeePenalty = memberDebtInfo.lateFeePenalty || 0;

    // 3. Meeting Fines in Period
    let meetingFinesPaid = 0;
    let meetingFinesDebt = 0;
    const defaultAbsentFine = state.groupSettings?.meetingFineDefault || 10000;
    const defaultLateFine = state.groupSettings?.meetingFineLateDefault || 2000;
    meetings.forEach(mtg => {
      const iso = normalizeDateToISO(mtg.date);
      const mYear = iso ? Number(iso.substring(0, 4)) : 0;
      const mMonth = iso ? Number(iso.substring(5, 7)) : 0;
      if (isPeriodMatch(periodFilter, mYear, mMonth, mtg.date)) {
        const att = (mtg.attendees || []).find(a => a.memberId === m.id || a.memberNo === m.memberNo);
        if (att) {
          let fAmt = Number(att.fineAmount) || 0;
          if (fAmt === 0) {
            if (att.status === 'absent') fAmt = defaultAbsentFine;
            else if (att.status === 'late') fAmt = defaultLateFine;
          }
          if (fAmt > 0) {
            if (att.finePaid) meetingFinesPaid += fAmt;
            else meetingFinesDebt += fAmt;
          }
        }
      }
    });

    // 4. Emergency Contributions in Period
    let emergencyPaid = 0;
    emergencyFunds.forEach(ef => {
      (ef.payments || []).forEach(p => {
        if (p.memberId === m.id) {
          const iso = normalizeDateToISO(p.paymentDate);
          const pYear = iso ? Number(iso.substring(0, 4)) : 0;
          const pMonth = iso ? Number(iso.substring(5, 7)) : 0;
          if (isPeriodMatch(periodFilter, pYear, pMonth, p.paymentDate)) {
            emergencyPaid += Number(p.amount) || 0;
          }
        }
      });
    });

    const totalFinesDebt = lateFeePenalty + meetingFinesDebt;
    // Grand total paid across all streams including Kiingilio (when active in 2023)
    const grandTotalPaid = regPaid + feePaid + meetingFinesPaid + emergencyPaid;
    const totalDebt = regDebt + feeDebt + totalFinesDebt;

    grandTotalPaidAll += grandTotalPaid;
    grandTotalDebtAll += totalDebt;

    const statusText = totalDebt === 0 ? 'AMELIPA' : (feePaid > 0 || regPaid > 0) ? 'PUNGUFU' : 'ANA DENI';

    const formatMeetingFinesPdfCell = (paid: number, debt: number) => {
      if (paid > 0 && debt > 0) return `${formatTZS(paid)}\nDeni: ${formatTZS(debt)}`;
      if (debt > 0) return `Deni: ${formatTZS(debt)}`;
      if (paid > 0) return formatTZS(paid);
      return 'TZS 0';
    };

    if (includeRegFee) {
      return [
        idx + 1,
        m.memberNo,
        getMemberDisplayName(m),
        m.phone,
        regPaid > 0 ? formatTZS(regPaid) : '0.00',
        formatTZS(feePaid),
        lateFeePenalty > 0 ? formatTZS(lateFeePenalty) : '0.00',
        formatMeetingFinesPdfCell(meetingFinesPaid, meetingFinesDebt),
        formatTZS(emergencyPaid),
        formatTZS(grandTotalPaid),
        formatTZS(totalDebt),
        statusText
      ];
    } else {
      return [
        idx + 1,
        m.memberNo,
        getMemberDisplayName(m),
        m.phone,
        formatTZS(feePaid),
        lateFeePenalty > 0 ? formatTZS(lateFeePenalty) : '0.00',
        formatMeetingFinesPdfCell(meetingFinesPaid, meetingFinesDebt),
        formatTZS(emergencyPaid),
        formatTZS(grandTotalPaid),
        formatTZS(totalDebt),
        statusText
      ];
    }
  });

  const statusColIdx = includeRegFee ? 11 : 10;

  autoTable(doc, {
    startY: currentY,
    head: headRows,
    body: rows,
    theme: 'grid',
    styles: { textColor: [0, 0, 0] },
    headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold', halign: 'center' },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 6.5, halign: 'right' },
    columnStyles: includeRegFee ? {
      0: { cellWidth: 6, halign: 'center', textColor: [0, 0, 0] },
      1: { cellWidth: 14, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      2: { cellWidth: 34, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      3: { cellWidth: 20, halign: 'left', textColor: [0, 0, 0] },
      4: { cellWidth: 18, halign: 'right', textColor: [0, 0, 0] },
      5: { cellWidth: 18, halign: 'right', textColor: [0, 0, 0] },
      6: { cellWidth: 16, halign: 'right', textColor: [225, 29, 72] },
      7: { cellWidth: 16, halign: 'right', textColor: [0, 0, 0] },
      8: { cellWidth: 16, halign: 'right', textColor: [0, 0, 0] },
      9: { cellWidth: 20, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] },
      10: { cellWidth: 20, halign: 'right', fontStyle: 'bold', textColor: [225, 29, 72] },
      11: { cellWidth: 16, halign: 'center', fontStyle: 'bold' }
    } : {
      0: { cellWidth: 6, halign: 'center', textColor: [0, 0, 0] },
      1: { cellWidth: 15, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      2: { cellWidth: 40, fontStyle: 'bold', halign: 'left', textColor: [0, 0, 0] },
      3: { cellWidth: 22, halign: 'left', textColor: [0, 0, 0] },
      4: { cellWidth: 20, halign: 'right', textColor: [0, 0, 0] },
      5: { cellWidth: 18, halign: 'right', textColor: [225, 29, 72] },
      6: { cellWidth: 18, halign: 'right', textColor: [0, 0, 0] },
      7: { cellWidth: 18, halign: 'right', textColor: [0, 0, 0] },
      8: { cellWidth: 22, halign: 'right', fontStyle: 'bold', textColor: [0, 0, 0] },
      9: { cellWidth: 22, halign: 'right', fontStyle: 'bold', textColor: [225, 29, 72] },
      10: { cellWidth: 18, halign: 'center', fontStyle: 'bold' }
    },
    didParseCell: (data) => {
      if (data.column.index === statusColIdx) {
        if (data.cell.raw === 'AMELIPA') {
          data.cell.styles.textColor = [4, 120, 87];
        } else if (data.cell.raw === 'ANA DENI') {
          data.cell.styles.textColor = [225, 29, 72];
        } else {
          data.cell.styles.textColor = [217, 119, 6];
        }
      }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 10;

  // 12-MONTH MATRIX GRID IN MEMBERS LEDGER PDF
  const targetYear = periodFilter.year || new Date().getFullYear();
  if (currentY + 40 > doc.internal.pageSize.height) {
    doc.addPage();
    currentY = 20;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text(`JEDWALI LA MCHANGANUO WA ADA KILA MWEZI (MIAKA / MIEZI YA ${targetYear}):`, 14, currentY);
  currentY += 4;

  const monthShorts = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const matrixRows = members.map((m, idx) => {
    const { cells, totalPaidInYear } = getYearlyMonthMatrixRow(m.id, targetYear, monthlyPayments);
    return [
      idx + 1,
      m.memberNo,
      getMemberDisplayName(m),
      ...cells,
      totalPaidInYear.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    ];
  });

  autoTable(doc, {
    startY: currentY,
    head: [[
      '#',
      'Namba',
      'Jina la Mjumbe',
      ...monthShorts,
      'JUMLA'
    ]],
    body: matrixRows,
    theme: 'grid',
    styles: { cellPadding: 1.2, textColor: [0, 0, 0] },
    headStyles: { fillColor: [189, 215, 238], textColor: [0, 0, 0], fontSize: 6.5, fontStyle: 'bold', halign: 'center', lineWidth: 0.3, lineColor: [100, 116, 139] },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 5.5, halign: 'center', lineWidth: 0.3, lineColor: [148, 163, 184] },
    columnStyles: {
      0: { cellWidth: 6, halign: 'center' },
      1: { cellWidth: 14, fontStyle: 'bold', halign: 'left' },
      2: { cellWidth: 32, fontStyle: 'bold', halign: 'left' },
      3: { cellWidth: 9.5 }, 4: { cellWidth: 9.5 }, 5: { cellWidth: 9.5 }, 6: { cellWidth: 9.5 },
      7: { cellWidth: 9.5 }, 8: { cellWidth: 9.5 }, 9: { cellWidth: 9.5 }, 10: { cellWidth: 9.5 },
      11: { cellWidth: 9.5 }, 12: { cellWidth: 9.5 }, 13: { cellWidth: 9.5 }, 14: { cellWidth: 9.5 },
      15: { cellWidth: 16, halign: 'right', fontStyle: 'bold', textColor: [4, 120, 87] }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // Summary footer in document
  if (currentY + 35 > doc.internal.pageSize.height) {
    doc.addPage();
    currentY = 20;
  }

  autoTable(doc, {
    startY: currentY,
    head: [['JUMLA YA TARATIBU ZA KIPINDI HIKI', 'JUMLA YA FEDHA ZILIZOKUSANYWA', 'JUMLA YA MADENI YOTE YA WANACHAMA']],
    body: [[
      `Wanachama Wote: ${members.length}`,
      formatTZS(grandTotalPaidAll),
      formatTZS(grandTotalDebtAll)
    ]],
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontStyle: 'bold', fontSize: 8.5, halign: 'center' }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 10;
  drawSignatures(doc, currentY, state.members || []);

  addUwalemiReportWatermark(doc);
  return doc;
};

/**
 * 2b. JEDWALI LA MCHANGANUO WA ADA KILA MWEZI PEKEE (12-Month Matrix PDF Only)
 * Hutoa PDF yenye jedwali la Jan–Des, saini za uongozi, watermark na footer pekee.
 */
export const generateMonthlyFeeMatrixReportPDF = (
  state: UwalemiState,
  periodFilter: ReportPeriodFilter
): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const members = sortMembersByLeadership(state.members || []);
  const monthlyPayments = state.monthlyPayments || [];
  const targetYear = periodFilter.year || new Date().getFullYear();

  let currentY = 18;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text(`JEDWALI LA MCHANGANUO WA ADA KILA MWEZI (MIAKA / MIEZI YA ${targetYear}):`, 14, currentY);
  currentY += 4;

  const monthShorts = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const matrixRows = members.map((m, idx) => {
    const { cells, totalPaidInYear } = getYearlyMonthMatrixRow(m.id, targetYear, monthlyPayments);
    return [
      idx + 1,
      m.memberNo,
      getMemberDisplayName(m),
      ...cells,
      totalPaidInYear.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })
    ];
  });

  autoTable(doc, {
    startY: currentY,
    head: [[
      '#',
      'Namba',
      'Jina la Mjumbe',
      ...monthShorts,
      'JUMLA'
    ]],
    body: matrixRows,
    theme: 'grid',
    styles: { cellPadding: 1.2, textColor: [0, 0, 0] },
    headStyles: { fillColor: [189, 215, 238], textColor: [0, 0, 0], fontSize: 6.5, fontStyle: 'bold', halign: 'center', lineWidth: 0.3, lineColor: [100, 116, 139] },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 5.5, halign: 'center', lineWidth: 0.3, lineColor: [148, 163, 184] },
    columnStyles: {
      0: { cellWidth: 6, halign: 'center' },
      1: { cellWidth: 14, fontStyle: 'bold', halign: 'left' },
      2: { cellWidth: 32, fontStyle: 'bold', halign: 'left' },
      3: { cellWidth: 9.5 }, 4: { cellWidth: 9.5 }, 5: { cellWidth: 9.5 }, 6: { cellWidth: 9.5 },
      7: { cellWidth: 9.5 }, 8: { cellWidth: 9.5 }, 9: { cellWidth: 9.5 }, 10: { cellWidth: 9.5 },
      11: { cellWidth: 9.5 }, 12: { cellWidth: 9.5 }, 13: { cellWidth: 9.5 }, 14: { cellWidth: 9.5 },
      15: { cellWidth: 16, halign: 'right', fontStyle: 'bold', textColor: [4, 120, 87] }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 12;
  drawSignatures(doc, currentY, state.members || []);

  addUwalemiReportWatermark(doc);
  return doc;
};

/**
 * 3. RIPOTI YA MCHANGO WA DHARURA & MISIBA (Emergency Fund PDF)

 */
export const generateEmergencyFundReportPDF = (
  state: UwalemiState,
  fundId: string
): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const fund = (state.emergencyFunds || []).find(f => f.id === fundId);
  const members = sortMembersByLeadership(state.members || []);

  if (!fund) {
    throw new Error('Mchango wa dharura haukupatikana.');
  }

  const payments = fund.payments || [];
  const totalCollected = payments.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const target = fund.targetAmount || 1;
  const progressPercent = Math.min(100, Math.round((totalCollected / target) * 100));

  let currentY = drawOfficialHeader(
    doc,
    state,
    `RIPOTI YA MCHANGO WA DHARURA: ${fund.title}`,
    `Mfaidikaji: ${fund.beneficiaryName} (${fund.beneficiaryRelation || 'Mwanachama'}) • Tarehe ya Mwisho: ${fund.deadline}`
  );

  // Fund Metrics Table
  autoTable(doc, {
    startY: currentY,
    head: [['MAELEZO YA MFUKO WA DHARURA', 'TAARIFA / VIWANGO']],
    body: [
      ['Aina ya Mchango', fund.type.toUpperCase()],
      ['Jina la Mfaidikaji', `${fund.beneficiaryName} (${fund.beneficiaryRelation || 'Mwanachama'})`],
      ['Simu ya Mfaidikaji', fund.beneficiaryPhone || '-'],
      ['Kiwango Kinacholengwa (Target)', formatTZS(fund.targetAmount)],
      ['Lengo kwa Kila Mjumbe', formatTZS(fund.perMemberTarget || 20000)],
      ['Jumla Iliyokusanywa', `${formatTZS(totalCollected)} (${progressPercent}%)`],
      ['Hali ya Mchango', fund.status === 'disbursed' ? 'UMEKABIDHIWA KWA MFAIDIKAJI' : fund.status === 'closed' ? 'UMEFUNGWA' : 'UNAENDELEA'],
      ['Tarehe ya Kuanza & Mwisho', `${fund.startDate} hadi ${fund.deadline}`],
      ['Maelezo ya Ziada', fund.description || 'Mchango wa mshikamano wa kijamii']
    ],
    theme: 'grid',
    headStyles: { fillColor: [225, 29, 72], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 65 },
      1: { cellWidth: 115 }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // Payments List
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(0, 0, 0);
  doc.text(`ORODHA YA WALIOCHANGA (${payments.length} MICHANGO):`, 14, currentY);
  currentY += 3;

  const paymentRows = payments.map((p, idx) => [
    idx + 1,
    p.memberNo,
    p.memberName,
    p.paymentDate,
    normalizePaymentMethod(p.paymentMethod),
    p.referenceNo || p.receiptNo || '-',
    formatTZS(p.amount)
  ]);

  if (paymentRows.length > 0) {
    autoTable(doc, {
      startY: currentY,
      head: [['#', 'Namba', 'Jina la Mchangiaji', 'Tarehe', 'Njia ya Malipo', 'Kumbukumbu', 'Kiasi']],
      body: paymentRows,
      theme: 'striped',
      headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
      bodyStyles: { fontSize: 7.5 },
      columnStyles: {
        0: { cellWidth: 8, halign: 'center' },
        1: { cellWidth: 20, fontStyle: 'bold' },
        2: { cellWidth: 50, fontStyle: 'bold' },
        3: { cellWidth: 22 },
        4: { cellWidth: 30 },
        5: { cellWidth: 25 },
        6: { cellWidth: 27, halign: 'right', fontStyle: 'bold', textColor: [4, 120, 87] }
      }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 8;
  }

  // Unpaid Members list
  const paidMemberIds = new Set(payments.map(p => p.memberId));
  const unpaidMembers = members.filter(m => m.status === 'active' && !paidMemberIds.has(m.id));

  if (unpaidMembers.length > 0) {
    if (currentY + 40 > 270) {
      doc.addPage();
      currentY = 20;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(225, 29, 72);
    doc.text(`ORODHA YA WANACHAMA AMBAO BADO HAWAJACHANGA (${unpaidMembers.length}):`, 14, currentY);
    currentY += 3;

    const unpaidRows = unpaidMembers.map((m, idx) => [
      idx + 1,
      m.memberNo,
      m.fullName,
      m.phone,
      m.role || 'Mjumbe',
      formatTZS(fund.perMemberTarget || 20000)
    ]);

    autoTable(doc, {
      startY: currentY,
      head: [['#', 'Namba', 'Jina Kamili', 'Simu', 'Wadhifa', 'Kiasi Kinachodaiwa']],
      body: unpaidRows,
      theme: 'grid',
      headStyles: { fillColor: [225, 29, 72], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
      bodyStyles: { fontSize: 7.5 },
      columnStyles: {
        0: { cellWidth: 8, halign: 'center' },
        1: { cellWidth: 22, fontStyle: 'bold' },
        2: { cellWidth: 60, fontStyle: 'bold' },
        3: { cellWidth: 35 },
        4: { cellWidth: 25 },
        5: { cellWidth: 32, halign: 'right', fontStyle: 'bold', textColor: [225, 29, 72] }
      }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 10;
  }

  drawSignatures(doc, currentY, state.members || []);
  addUwalemiReportWatermark(doc);
  return doc;
};

/**
 * 4. RIPOTI MAALUM YA FAINI NA ADHABU ZA WANACHAMA (Official Fines & Penalties PDF Report)

 */
export const generateFinesReportPDF = (
  state: UwalemiState,
  periodFilter: ReportPeriodFilter
): jsPDF => {
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const members = sortMembersByLeadership(state.members || []);
  const meetings = state.meetings || [];

  const periodLabel = periodFilter.periodLabel || 'Kipindi Chote';
  let currentY = drawOfficialHeader(
    doc,
    state,
    'RIPOTI MAALUM YA FAINI NA ADHABU ZA WANACHAMA',
    `Kipindi: ${periodLabel} • Kanuni ya Faini ya Ada: TZS 5,000 kila mwezi unaozidi miezi 3 ya deni`
  );

  // 1. Gather all fines metrics categorized:
  // (a) Faini ya Kuchelewesha Ada (>miezi 3)
  // (b) Faini ya Kuchelewa Kwenye Kikao
  // (c) Faini ya Kutokuhudhuria Kikao / Utoro
  let totalMembersWithFineDebt = 0;
  let totalMembersWithFinePaid = 0;

  let totalLateFeeDebt = 0;
  let totalLateFeePaid = 0;

  let totalMeetingLateDebt = 0;
  let totalMeetingLatePaid = 0;

  let totalMeetingAbsentDebt = 0;
  let totalMeetingAbsentPaid = 0;

  const memberRowsData: any[] = [];
  const detailedMeetingFines: any[] = [];

  members.forEach(m => {
    // Late fee penalty
    const debtInfo = calculateMemberFeeDebt(m, state);
    const lateFee = debtInfo.lateFeePenalty || 0;
    const unpaidMonthsCount = debtInfo.unpaidCount || 0;
    const penaltyMonths = debtInfo.penaltyMonthsCount || 0;

    // Meeting fines in period
    let meetingLateDebt = 0;
    let meetingLatePaid = 0;
    let meetingAbsentDebt = 0;
    let meetingAbsentPaid = 0;

    const defaultAbsentFine = state.groupSettings?.meetingFineDefault || 10000;
    const defaultLateFine = state.groupSettings?.meetingFineLateDefault || 2000;

    meetings.forEach(mtg => {
      const iso = normalizeDateToISO(mtg.date);
      const mYear = iso ? Number(iso.substring(0, 4)) : 0;
      const mMonth = iso ? Number(iso.substring(5, 7)) : 0;
      if (isPeriodMatch(periodFilter, mYear, mMonth, mtg.date)) {
        const att = (mtg.attendees || []).find(a => a.memberId === m.id || a.memberNo === m.memberNo);
        if (att) {
          let fAmt = Number(att.fineAmount) || 0;
          if (fAmt === 0) {
            if (att.status === 'absent') fAmt = defaultAbsentFine;
            else if (att.status === 'late') fAmt = defaultLateFine;
          }
          if (fAmt > 0) {
            if (att.status === 'absent') {
              if (att.finePaid) meetingAbsentPaid += fAmt;
              else meetingAbsentDebt += fAmt;
            } else {
              if (att.finePaid) meetingLatePaid += fAmt;
              else meetingLateDebt += fAmt;
            }

            detailedMeetingFines.push({
              date: mtg.date,
              title: mtg.title || 'Mkutano wa UWALEMI',
              memberNo: m.memberNo,
              memberName: getMemberDisplayName(m),
              amount: fAmt,
              paid: !!att.finePaid,
              reason: att.fineReason || (att.status === 'absent' ? 'Kutohudhuria Kikao / Utoro' : 'Kuchelewa Kwenye Kikao')
            });
          }
        }
      }
    });

    const memberFinePayments = (state.finePayments || []).filter(fp => {
      const isMem = fp.memberId === m.id || fp.memberNo === m.memberNo;
      if (!isMem) return false;
      const iso = normalizeDateToISO(fp.paymentDate);
      const pYear = iso ? Number(iso.substring(0, 4)) : 0;
      const pMonth = iso ? Number(iso.substring(5, 7)) : 0;
      return isPeriodMatch(periodFilter, pYear, pMonth, fp.paymentDate);
    });

    let lateFeePaid = 0;
    let receiptsMeetingLatePaid = 0;
    let receiptsMeetingAbsentPaid = 0;
    let receiptsOtherPaid = 0;

    memberFinePayments.forEach(fp => {
      const decomp = decomposeFinePaymentAmounts(fp, state);
      lateFeePaid += decomp.adaLateFee;
      receiptsMeetingLatePaid += decomp.meetingLate;
      receiptsMeetingAbsentPaid += decomp.meetingAbsent;
      receiptsOtherPaid += decomp.other;
    });

    meetingLatePaid = Math.max(meetingLatePaid, receiptsMeetingLatePaid);
    meetingAbsentPaid = Math.max(meetingAbsentPaid, receiptsMeetingAbsentPaid);

    if (meetingLatePaid > 0 && meetingLateDebt > 0) {
      meetingLateDebt = Math.max(0, meetingLateDebt - receiptsMeetingLatePaid);
    }
    if (meetingAbsentPaid > 0 && meetingAbsentDebt > 0) {
      meetingAbsentDebt = Math.max(0, meetingAbsentDebt - receiptsMeetingAbsentPaid);
    }

    const totalMemberFineDebt = lateFee + meetingLateDebt + meetingAbsentDebt;
    const totalMemberFinePaid = lateFeePaid + meetingLatePaid + meetingAbsentPaid + receiptsOtherPaid;
    const totalMemberFines = totalMemberFineDebt + totalMemberFinePaid;

    if (totalMemberFineDebt > 0) {
      totalMembersWithFineDebt++;
    }
    if (totalMemberFinePaid > 0 && totalMemberFineDebt === 0) {
      totalMembersWithFinePaid++;
    }

    totalLateFeeDebt += lateFee;
    totalLateFeePaid += lateFeePaid;
    totalMeetingLateDebt += meetingLateDebt;
    totalMeetingLatePaid += meetingLatePaid;
    totalMeetingAbsentDebt += meetingAbsentDebt;
    totalMeetingAbsentPaid += meetingAbsentPaid;

    let feeDebtNote = 'Hakuna deni';
    if (unpaidMonthsCount > 0) {
      if (penaltyMonths > 0) {
        feeDebtNote = `${unpaidMonthsCount}M (${penaltyMonths} ya faini Mz 6+)`;
      } else {
        feeDebtNote = `${unpaidMonthsCount}M (Ada)`;
      }
    }

    let statusText = 'Hakuna Faini';
    if (totalMemberFineDebt > 0) {
      statusText = 'Inadaiwa';
    } else if (totalMemberFinePaid > 0) {
      statusText = 'Imelipwa';
    }

    memberRowsData.push({
      member: m,
      unpaidMonthsCount,
      penaltyMonths,
      feeDebtNote,
      lateFee,
      meetingLateDebt,
      meetingAbsentDebt,
      totalMemberFinePaid,
      totalMemberFineDebt,
      totalMemberFines,
      statusText
    });
  });

  const grandTotalFinesDebt = totalLateFeeDebt + totalMeetingLateDebt + totalMeetingAbsentDebt;
  const grandTotalFinesPaid = totalLateFeePaid + totalMeetingLatePaid + totalMeetingAbsentPaid;
  const grandTotalFines = grandTotalFinesDebt + grandTotalFinesPaid;

  // Render Summary KPI autoTable
  autoTable(doc, {
    startY: currentY,
    head: [['MUHTASARI WA FAINI & ADHABU', 'IDADI / KIASI (TZS)', 'MAELEZO YA KANUNI & HALI']],
    body: [
      [
        'Wanachama Wenye Deni la Faini',
        `${totalMembersWithFineDebt} kati ya ${members.length}`,
        `Wanachama ${totalMembersWithFineDebt} wana madeni ya faini (${totalMembersWithFinePaid} wamekamilisha kulipa faini zote, na ${members.length - totalMembersWithFineDebt - totalMembersWithFinePaid} hawana faini yoyote).`
      ],
      [
        '1. Faini ya Kuchelewesha Ada (Kuanzia Mwezi wa 6 / Juni 2026)',
        `Deni: ${formatTZS(totalLateFeeDebt)} | Imelipwa: ${formatTZS(totalLateFeePaid)}`,
        'TZS 5,000 kwa kila mwezi unaodaiwa ada kuanzia Mwezi wa 6 (Juni 2026)'
      ],
      [
        '2. Faini ya Kuchelewa Kwenye Kikao',
        `Deni: ${formatTZS(totalMeetingLateDebt)} | Imelipwa: ${formatTZS(totalMeetingLatePaid)}`,
        'TZS 2,000 kwa kuchelewa kufika kwenye kikao au mkutano wa kikundi'
      ],
      [
        '3. Faini ya Kutokuhudhuria Kikao / Utoro',
        `Deni: ${formatTZS(totalMeetingAbsentDebt)} | Imelipwa: ${formatTZS(totalMeetingAbsentPaid)}`,
        'TZS 10,000 kwa kutofika kwenye kikao bila ruhusa au taarifa ya udhuru'
      ],
      [
        'JUMLA YA FAINI ZINAZODAIWA (MADENI)',
        formatTZS(grandTotalFinesDebt),
        'Jumla ya madeni yote ya faini za wanachama ambazo bado hazijalipwa'
      ],
      [
        'JUMLA YA FAINI ZILIZOLIPWA (HAZINA)',
        formatTZS(grandTotalFinesPaid),
        'Jumla ya faini zote zilizokusanywa na kuingia hazina ya UWALEMI'
      ],
      [
        'JUMLA KUU YA FAINI ZOTE',
        formatTZS(grandTotalFines),
        'Jumla kuu ya faini zote zilizotozwa (Madeni Yanayodaiwa + Faini Zilizolipwa)'
      ]
    ],
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8 },
    bodyStyles: { fontSize: 7.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 72 },
      1: { fontStyle: 'bold', halign: 'right', cellWidth: 65, textColor: [225, 29, 72] },
      2: { cellWidth: 133, textColor: [71, 85, 105] }
    },
    didParseCell: (data) => {
      if (data.row.index === 4) {
        data.cell.styles.fillColor = [254, 242, 242];
        data.cell.styles.textColor = [185, 28, 28];
        data.cell.styles.fontStyle = 'bold';
      }
      if (data.row.index === 5) {
        data.cell.styles.fillColor = [236, 253, 245];
        data.cell.styles.textColor = [4, 120, 87];
        data.cell.styles.fontStyle = 'bold';
      }
      if (data.row.index === 6) {
        data.cell.styles.fillColor = [241, 245, 249];
        data.cell.styles.textColor = [15, 23, 42];
        data.cell.styles.fontStyle = 'bold';
      }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // Main Members Fines Table
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text('1. ORODHA YA WANACHAMA NA MCHANGANUO WA FAINI ZAO:', 14, currentY);
  currentY += 3;

  const tableRows = memberRowsData.map((d, idx) => [
    idx + 1,
    d.member.memberNo,
    getMemberDisplayName(d.member),
    d.feeDebtNote,
    d.lateFee > 0 ? formatTZS(d.lateFee) : '0.00',
    d.meetingLateDebt > 0 ? formatTZS(d.meetingLateDebt) : '0.00',
    d.meetingAbsentDebt > 0 ? formatTZS(d.meetingAbsentDebt) : '0.00',
    d.totalMemberFinePaid > 0 ? formatTZS(d.totalMemberFinePaid) : '0.00',
    formatTZS(d.totalMemberFineDebt),
    d.statusText
  ]);

  autoTable(doc, {
    startY: currentY,
    head: [[
      '#',
      'Namba',
      'Jina Kamili la Mjumbe',
      'Deni Ada (Miezi)',
      'Faini Ada (>3M)',
      'Faini Kuchelewa',
      'Faini Utoro',
      'Zilizolipwa',
      'Jumla Deni',
      'Hali'
    ]],
    body: tableRows,
    theme: 'grid',
    headStyles: { fillColor: [185, 28, 28], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold', halign: 'center' },
    bodyStyles: { textColor: [0, 0, 0], fontSize: 7, halign: 'right' },
    columnStyles: {
      0: { cellWidth: 8, halign: 'center' },
      1: { cellWidth: 18, fontStyle: 'bold', halign: 'left' },
      2: { cellWidth: 50, fontStyle: 'bold', halign: 'left' },
      3: { cellWidth: 32, halign: 'left' },
      4: { cellWidth: 26, halign: 'right', textColor: [185, 28, 28] },
      5: { cellWidth: 26, halign: 'right', textColor: [185, 28, 28] },
      6: { cellWidth: 26, halign: 'right', textColor: [185, 28, 28] },
      7: { cellWidth: 26, halign: 'right', textColor: [4, 120, 87] },
      8: { cellWidth: 28, halign: 'right', fontStyle: 'bold', textColor: [185, 28, 28] },
      9: { cellWidth: 20, halign: 'center', fontStyle: 'bold' }
    },
    didParseCell: (data) => {
      if (data.column.index === 9 && data.section === 'body') {
        const txt = String(data.cell.raw);
        if (txt === 'Inadaiwa') {
          data.cell.styles.textColor = [185, 28, 28];
          data.cell.styles.fillColor = [254, 242, 242];
        } else if (txt === 'Imelipwa') {
          data.cell.styles.textColor = [4, 120, 87];
          data.cell.styles.fillColor = [236, 253, 245];
        } else {
          data.cell.styles.textColor = [100, 116, 139];
        }
      }
    }
  });

  // @ts-ignore
  currentY = doc.lastAutoTable.finalY + 8;

  // Table 2: Detailed Meeting Fines (if any exist)
  if (detailedMeetingFines.length > 0) {
    if (currentY + 40 > 185) {
      doc.addPage();
      currentY = 20;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(0, 0, 0);
    doc.text(`2. KUMBUKUMBU ZA FAINI ZA VIKAO VYA UWALEMI (${detailedMeetingFines.length}):`, 14, currentY);
    currentY += 3;

    const mtgRows = detailedMeetingFines.map((f, i) => [
      i + 1,
      f.date,
      f.title,
      f.memberNo,
      f.memberName,
      f.reason,
      formatTZS(f.amount),
      f.paid ? 'Imelipwa' : 'Haijalipwa'
    ]);

    autoTable(doc, {
      startY: currentY,
      head: [['#', 'Tarehe', 'Kikao', 'Namba', 'Jina la Mjumbe', 'Sababu ya Faini', 'Kiasi', 'Hali']],
      body: mtgRows,
      theme: 'grid',
      headStyles: { fillColor: [71, 85, 105], textColor: [255, 255, 255], fontSize: 7.5, fontStyle: 'bold' },
      bodyStyles: { fontSize: 7 },
      columnStyles: {
        0: { cellWidth: 7, halign: 'center' },
        1: { cellWidth: 20 },
        2: { cellWidth: 50 },
        3: { cellWidth: 16, fontStyle: 'bold' },
        4: { cellWidth: 50, fontStyle: 'bold' },
        5: { cellWidth: 60 },
        6: { cellWidth: 25, halign: 'right', fontStyle: 'bold' },
        7: { cellWidth: 22, halign: 'center', fontStyle: 'bold' }
      },
      didParseCell: (data) => {
        if (data.column.index === 7 && data.section === 'body') {
          if (String(data.cell.raw) === 'Imelipwa') {
            data.cell.styles.textColor = [4, 120, 87];
          } else {
            data.cell.styles.textColor = [185, 28, 28];
          }
        }
      }
    });

    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 8;
  }

  // Draw Signatures
  if (currentY + 30 > 185) {
    doc.addPage();
    currentY = 20;
  }
  drawSignatures(doc, currentY, state.members || []);
  addUwalemiReportWatermark(doc);
  return doc;
};

/**
 * 5. RISITI RASMI YA MALIPO YA MWANACHAMA (Official Payment Receipt PDF)
 */
export const generatePaymentReceiptPDF = (receiptData: {
  receiptNo: string;
  groupName: string;
  slogan?: string;
  logoUrl?: string;
  logoDataUrl?: string;
  memberNo: string;
  memberName: string;
  memberPhone?: string;
  paymentType: string;
  periodOrTitle: string;
  amount: number;
  paymentDate: string;
  paymentMethod: string;
  referenceNo?: string;
  receivedBy?: string;
  note?: string;
  statusType?: 'paid' | 'partial';
  balanceRemaining?: number;
  breakdownItems?: { label: string; amount: string; status: string }[];
}): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [148, 210] }); // A5 size portrait
  const isPartial = receiptData.statusType === 'partial';
  const logoB64 = receiptData.logoDataUrl || receiptData.logoUrl || cachedUwalemiLogoBase64;
  const cleanSlogan = receiptData.slogan && !receiptData.slogan.includes('Shida na Raha')
    ? receiptData.slogan
    : 'Lema, Nguvu Moja.';

  // Border Frame
  doc.setDrawColor(isPartial ? 217 : 5, isPartial ? 119 : 150, isPartial ? 6 : 105);
  doc.setLineWidth(1);
  doc.roundedRect(6, 6, 136, 198, 4, 4, 'S');

  // Top header block (Emerald or Amber if partial)
  doc.setFillColor(isPartial ? 180 : 5, isPartial ? 83 : 150, isPartial ? 9 : 105);
  doc.rect(6, 6, 136, 28, 'F');

  // Draw Logo Emblem if available
  if (logoB64) {
    try {
      const format = logoB64.includes('image/png') || logoB64.startsWith('data:image/png') ? 'PNG' : 'JPEG';
      doc.addImage(logoB64, format, 10, 8, 24, 24, 'UWALEMI_RECEIPT_LOGO', 'FAST');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(255, 255, 255);
      doc.text(receiptData.groupName.toUpperCase(), 38, 16);

      doc.setFont('helvetica', 'italic');
      doc.setFontSize(8);
      doc.setTextColor(230, 255, 240);
      doc.text(`"${cleanSlogan}"`, 38, 22);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7);
      doc.setTextColor(200, 245, 225);
      doc.text('Kikundi Rasmi cha Kijamii • Mfumo wa Fedha na Stakabadhi', 38, 27);
    } catch (e) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(14);
      doc.setTextColor(255, 255, 255);
      doc.text(receiptData.groupName.toUpperCase(), 74, 15, { align: 'center' });

      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.5);
      doc.text(cleanSlogan, 74, 21, { align: 'center' });
    }
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(14);
    doc.setTextColor(255, 255, 255);
    doc.text(receiptData.groupName.toUpperCase(), 74, 15, { align: 'center' });

    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.5);
    doc.text(cleanSlogan, 74, 21, { align: 'center' });
  }

  // Receipt Badge
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(12, 38, 124, 10, 2, 2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(0, 0, 0);
  doc.text(isPartial ? 'RISITI YA MALIPO YA NUSU / SEHEMU' : 'RISITI RASMI YA MALIPO (PAYMENT RECEIPT)', 74, 44.5, { align: 'center' });

  // Receipt Meta
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(isPartial ? 180 : 5, isPartial ? 83 : 150, isPartial ? 9 : 105);
  doc.text(`Na. ya Risiti: ${receiptData.receiptNo}`, 14, 54);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(0, 0, 0);
  doc.text(`Tarehe: ${receiptData.paymentDate}`, 134, 54, { align: 'right' });

  const tableBody: any[] = [
    ['Namba ya Mjumbe', receiptData.memberNo],
    ['Jina la Mjumbe', receiptData.memberName],
    ['Simu ya Mjumbe', receiptData.memberPhone || '-'],
    ['Aina ya Malipo', receiptData.paymentType],
    ['Madhumuni / Kipindi', receiptData.periodOrTitle],
    ['Njia ya Malipo', normalizePaymentMethod(receiptData.paymentMethod)],
    ['Namba ya Kumbukumbu', receiptData.referenceNo || 'KUTOKA MFUMONI'],
    ['Kiasi Kilicholipwa', formatTZS(receiptData.amount)]
  ];

  if (typeof receiptData.balanceRemaining === 'number') {
    tableBody.push(['Salio Linalobaki', receiptData.balanceRemaining > 0 ? formatTZS(receiptData.balanceRemaining) : 'TZS 0 (Hakuna Deni)']);
  }

  tableBody.push(['Mpokeaji / Mweka Hazina', receiptData.receivedBy || 'Uongozi wa UWALEMI']);

  // Details Table
  autoTable(doc, {
    startY: 58,
    head: [['MAELEZO YA MALIPO', 'TAARIFA KAMILI']],
    body: tableBody,
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
    bodyStyles: { fontSize: 7.5 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 45 },
      1: { cellWidth: 75 }
    },
    didParseCell: (data) => {
      if (data.row.index === 7) {
        data.cell.styles.fontStyle = 'bold';
        data.cell.styles.fillColor = isPartial ? [254, 243, 199] : [236, 253, 245];
        data.cell.styles.textColor = isPartial ? [180, 83, 9] : [4, 120, 87];
        data.cell.styles.fontSize = 9;
      }
    }
  });

  // If breakdown items exist
  // @ts-ignore
  let currentY = doc.lastAutoTable.finalY + 4;
  if (receiptData.breakdownItems && receiptData.breakdownItems.length > 0) {
    autoTable(doc, {
      startY: currentY,
      head: [['MWEZI / KIPINDI', 'KIASI', 'HALI']],
      body: receiptData.breakdownItems.map(b => [b.label, b.amount, b.status]),
      theme: 'plain',
      headStyles: { fillColor: [241, 245, 249], textColor: [15, 23, 42], fontSize: 7, fontStyle: 'bold' },
      bodyStyles: { fontSize: 7 },
      columnStyles: {
        0: { cellWidth: 55 },
        1: { cellWidth: 35, fontStyle: 'bold' },
        2: { cellWidth: 30 }
      }
    });
    // @ts-ignore
    currentY = doc.lastAutoTable.finalY + 4;
  }

  // Stamp Badge (PAID / NUSU)
  const stampY = currentY + 3;
  doc.setDrawColor(isPartial ? 217 : 5, isPartial ? 119 : 150, isPartial ? 6 : 105);
  doc.setLineWidth(1.5);
  doc.roundedRect(44, stampY, 60, 16, 3, 3, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(isPartial ? 180 : 5, isPartial ? 83 : 150, isPartial ? 9 : 105);
  doc.text(isPartial ? 'MALIPO YA NUSU • PARTIAL' : 'IMELIPWA • PAID', 74, stampY + 7.5, { align: 'center' });
  doc.setFontSize(6.5);
  doc.text('IMETHIBITISHWA NA MFUMO WA UWALEMI', 74, stampY + 12.5, { align: 'center' });

  // Signatures
  const sigY = Math.min(stampY + 22, 185);
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.5);
  doc.line(18, sigY, 58, sigY);
  doc.line(90, sigY, 130, sigY);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7);
  doc.setTextColor(0, 0, 0);
  doc.text('Sahihi ya Mweka Hazina', 38, sigY + 4, { align: 'center' });
  doc.text('Sahihi ya Mlipaji', 110, sigY + 4, { align: 'center' });

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(6.5);
  doc.setTextColor(0, 0, 0);
  doc.text('Risiti hii imetolewa kielektroniki kupitia Mfumo wa UWALEMI.', 74, 198, { align: 'center' });

  addUwalemiReportWatermark(doc, logoB64);
  return doc;
};

/**
 * Generate Official Election Results Report PDF with Letterhead Logo & Security Watermark
 */
export const generateElectionResultsPDF = (
  state: UwalemiState,
  electionId?: string,
  logoBase64Override?: string
): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const election = electionId 
    ? (state.elections || []).find(e => e.id === electionId)
    : (state.elections || []).find(e => e.status === 'active') || (state.elections || [])[0];

  if (!election) {
    throw new Error('Hakuna taarifa za uchaguzi zilizopatikana kwa sasa.');
  }

  const tallyData = calculateElectionTally(election);
  const term = election.termYears ? `${election.termYears} (Miaka ${election.termYears})` : '-';

  const currentY = drawOfficialHeader(
    doc,
    state,
    'TAARIFA RASMI YA MATOKEO YA UCHAGUZI WA VIONGOZI',
    `Uchaguzi: ${election.title || 'Uchaguzi wa Viongozi'} • Kipindi cha Uongozi: ${term}`,
    logoBase64Override
  );

  let nextY = currentY;

  // Turnout & General Statistics Table
  autoTable(doc, {
    startY: nextY,
    head: [['TAKWIMU ZA UCHAGUZI WA VIONGOZI', 'TAARIFA / IDADI']],
    body: [
      ['Daftari la Wapiga Kura Wenye Sifa (Eligible Voters)', `${tallyData.totalEligibleVoters} Wanachama`],
      ['Jumla ya Kura Zilizopigwa (Ballots Cast)', `${tallyData.totalBallotsCast} Kura`],
      ['Asilimia ya Ushiriki (Voter Turnout)', `${tallyData.turnoutPercentage}%`],
      ['Hali ya Zoezi la Uchaguzi', election.status === 'completed' ? 'UMEKAMILIKA RASMI' : election.status === 'active' ? 'ZOEZI LINAENDELEA' : 'RATIBA ILIYOPITA']
    ],
    theme: 'grid',
    headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 100 },
      1: { cellWidth: 80, halign: 'right', fontStyle: 'bold', textColor: [15, 23, 42] }
    }
  });

  // @ts-ignore
  nextY = doc.lastAutoTable.finalY + 8;

  // Breakdown for each position
  tallyData.positionsTally.forEach((pos) => {
    if (nextY + 40 > 270) {
      doc.addPage();
      nextY = 20;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(15, 23, 42);
    doc.text(`${pos.positionTitle.toUpperCase()} (Wanaohitajika: ${pos.maxWinners} | Jumla ya Kura: ${pos.totalVotesForPosition})`, 14, nextY);
    nextY += 3;

    const candRows = pos.results.map((c, idx) => [
      idx + 1,
      `${c.candidateName} (${c.candidateNo})`,
      c.votesCount,
      `${c.percentage}%`,
      c.isWinner ? 'Mshindi ✓' : c.isTie ? 'Sare ya Kura ⚠' : '-'
    ]);

    autoTable(doc, {
      startY: nextY,
      head: [['#', 'Jina la Mgombea', 'Jumla ya Kura', 'Asilimia', 'Hali ya Matokeo']],
      body: candRows.length > 0 ? candRows : [['-', 'Hakuna wagombea walioteuliwa', '-', '-', '-']],
      theme: 'grid',
      headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8, fontStyle: 'bold' },
      bodyStyles: { fontSize: 8 },
      columnStyles: {
        0: { cellWidth: 10, halign: 'center' },
        1: { cellWidth: 80, fontStyle: 'bold' },
        2: { cellWidth: 25, halign: 'center', fontStyle: 'bold' },
        3: { cellWidth: 25, halign: 'right', fontStyle: 'bold', textColor: [5, 150, 105] },
        4: { cellWidth: 40, halign: 'center', fontStyle: 'bold' }
      }
    });

    // @ts-ignore
    nextY = doc.lastAutoTable.finalY + 7;
  });

  // Election Committee Verification & Sign-off Block
  if (nextY + 45 > 270) {
    doc.addPage();
    nextY = 20;
  }

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(8);
  doc.setTextColor(71, 85, 105);
  const nowSw = new Date().toLocaleString('sw-TZ', { dateStyle: 'long', timeStyle: 'short' });
  doc.text(
    `Taarifa hii imethibitishwa na kutolewa rasmi na Kamati ya Uchaguzi ya ${state.groupSettings?.groupName || 'UWALEMI'} tarehe ${nowSw}.`,
    14,
    nextY
  );
  nextY += 8;

  // Two signature lines: Msimamizi wa Uchaguzi & Katibu wa Kamati
  const leftSigX = 25;
  const rightSigX = 125;
  const sigLineWidth = 60;

  doc.setDrawColor(148, 163, 184);
  doc.line(leftSigX, nextY + 14, leftSigX + sigLineWidth, nextY + 14);
  doc.line(rightSigX, nextY + 14, rightSigX + sigLineWidth, nextY + 14);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text('Msimamizi Mkuu wa Uchaguzi', leftSigX + (sigLineWidth / 2), nextY + 19, { align: 'center' });
  doc.text('Katibu wa Kamati ya Uchaguzi', rightSigX + (sigLineWidth / 2), nextY + 19, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  doc.text('Sahihi & Tarehe', leftSigX + (sigLineWidth / 2), nextY + 23, { align: 'center' });
  doc.text('Sahihi & Tarehe', rightSigX + (sigLineWidth / 2), nextY + 23, { align: 'center' });

  addUwalemiReportWatermark(doc, logoBase64Override);
  return doc;
};

/**
 * Generate Official Voter Receipt PDF with Letterhead Logo & Security Watermark
 */
export const generateVoterReceiptPDF = (
  state: UwalemiState,
  voterInfo: {
    fullName: string;
    memberNo: string;
    receiptCode: string;
    votedAt: string;
    electionTitle: string;
  },
  logoBase64Override?: string
): jsPDF => {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });

  const currentY = drawOfficialHeader(
    doc,
    state,
    'STAKABADHI RASMI YA KURA YA USHIRIKI',
    `Uchaguzi: ${voterInfo.electionTitle}`,
    logoBase64Override
  );

  let nextY = currentY + 4;

  autoTable(doc, {
    startY: nextY,
    head: [['TAARIFA ZA MPIGA KURA', 'MAELEZO']],
    body: [
      ['Jina la Mwanachama', voterInfo.fullName],
      ['Namba ya Uanachama', voterInfo.memberNo],
      ['Namba ya Stakabadhi', voterInfo.receiptCode],
      ['Tarehe na Saa ya Kupiga Kura', new Date(voterInfo.votedAt).toLocaleString('sw-TZ', { dateStyle: 'medium', timeStyle: 'short' })],
      ['Hali ya Usiri', 'Imelindwa 100% (Anonymous Secret Ballot)']
    ],
    theme: 'grid',
    headStyles: { fillColor: [5, 150, 105], textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 8.5 },
    bodyStyles: { fontSize: 8 },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 55 },
      1: { cellWidth: 75, fontStyle: 'bold', textColor: [15, 23, 42] }
    }
  });

  // @ts-ignore
  nextY = doc.lastAutoTable.finalY + 10;

  // Stamp Badge
  doc.setDrawColor(5, 150, 105);
  doc.setLineWidth(1.5);
  doc.roundedRect(30, nextY, 88, 16, 3, 3, 'S');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(5, 150, 105);
  doc.text('KURA IMEPOKELEWA • VOTED', 74, nextY + 7, { align: 'center' });
  doc.setFontSize(6.5);
  doc.text('IMETHIBITISHWA NA MFUMO WA ELEKTRONIKI WA UWALEMI', 74, nextY + 12, { align: 'center' });

  nextY += 22;

  doc.setFont('helvetica', 'italic');
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text('"Kura yako imehifadhiwa kwa siri bila kuambatanishwa na jina lako."', 74, nextY, { align: 'center' });

  addUwalemiReportWatermark(doc, logoBase64Override);
  return doc;
};


