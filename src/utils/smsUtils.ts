// GSM-7 SMS sanitization and 3-SMS-part (459 characters) compaction utilities

export const MAX_SMS_3_PARTS_CHARS = 459;

/**
 * Normalizes punctuation and strips non-GSM Unicode characters (emojis, box drawings, etc.)
 * so SMS gateways stay on GSM 7-bit encoding (160/153 chars per part) instead of UCS-2 (70/67 chars).
 */
export function sanitizeSmsGsm(text: string): string {
  if (!text) return '';
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[\u2500-\u257F\u2010-\u2015]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/[•●▪]/g, '*')
    .replace(/✨/g, '*')
    .replace(/📞/g, 'Piga:')
    .replace(/🗺️|🗺/g, '[Ramani]')
    .replace(/📍/g, '[Mahali]')
    .replace(/🎉/g, '!')
    .replace(/[👋🙏💖⚡✅✔⚠❤⏰📱💳🏦]/g, '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '')
    // Keep standard GSM-7 printable ASCII + newlines + basic Latin-1 GSM chars
    .replace(/[^\n\x20-\x7E£¥èéùìòÇØøÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ¤¡ÄÖÑÜ§¿äöñüà]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();
}

export function getSmsStats(text: string): { charLen: number; smsParts: number; isWithin3Parts: boolean } {
  const clean = sanitizeSmsGsm(text);
  const charLen = clean.length;
  const smsParts =
    charLen === 0
      ? 0
      : charLen <= 160
      ? 1
      : charLen <= 306
      ? 2
      : charLen <= 459
      ? 3
      : Math.ceil(charLen / 153);
  return {
    charLen,
    smsParts,
    isWithin3Parts: charLen <= MAX_SMS_3_PARTS_CHARS
  };
}

/**
 * Compacts an SMS message cleanly to fit within 3 SMS parts (<= 459 GSM-7 chars)
 * for SMS Sender ID delivery while preserving essential guest, date, venue, card, and payment details.
 */
export function compactSmsToMax3Parts(text: string, maxChars: number = MAX_SMS_3_PARTS_CHARS): string {
  let res = sanitizeSmsGsm(text);
  if (res.length <= maxChars) return res;

  // 1. Collapse blank lines & multiple spaces
  res = res
    .replace(/\n\s*\n+/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
  if (res.length <= maxChars) return res;

  // 2. Remove decorative separator lines and redundant uppercase section headers
  res = res
    .replace(/^[-=*_]{3,}\s*$/gm, '')
    .replace(/^(TAARIFA ZA SHEREHE|EVENT DETAILS|CELEBRATION DETAILS|RATIBA YA TUKIO|RATIBA YA MATUKIO|EVENT SCHEDULE)\s*$/gim, '')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  if (res.length <= maxChars) return res;

  // 3. Compact verbose labels and multi-line contact bullets onto concise lines
  res = res
    .replace(/Aina ya Kadi:\s*/gi, 'Aina: ')
    .replace(/Kadi Na:\s*/gi, 'Kadi: ')
    .replace(/Card No:\s*/gi, 'Card: ')
    .replace(/Card Type:\s*/gi, 'Type: ')
    .replace(/Taarifa za mchango:\s*\n?/gi, '')
    .replace(/Your contribution status:\s*\n?/gi, '')
    .replace(/Tayari Umelipa:\s*/gi, 'Umelipa: ')
    .replace(/Already Paid:\s*/gi, 'Paid: ')
    .replace(/Salio linalobaki:\s*/gi, 'Salio: ')
    .replace(/Outstanding Balance:\s*/gi, 'Bal: ')
    .replace(/Unaweza kutuma kupitia:\s*/gi, 'Kupitia: ')
    .replace(/You can send your contribution via:\s*/gi, 'Via: ')
    .replace(/Tafadhali kamilisha mchango wako kabla ya tarehe\s*/gi, 'Kamilisha kabla ')
    .replace(/Please complete your contribution by\s*/gi, 'Complete by ')
    .replace(/Piga \/ WhatsApp:\s*/gi, 'Piga/WA ')
    .replace(/Call \/ WhatsApp:\s*/gi, 'Call/WA ')
    .replace(/(Mawasiliano|Contacts):\s*\n((?:-\s*[^\n]+\n?)+)/gi, (_m, lbl, block) => {
      const items = String(block)
        .split('\n')
        .map(s => s.replace(/^-\s*/, '').trim())
        .filter(Boolean);
      return `${lbl}: ${items.join(', ')}\n`;
    })
    .replace(/\n\s*\n+/g, '\n')
    .trim();
  if (res.length <= maxChars) return res;

  // 4. Trim any trailing verbose ad footer line first if still over 459 chars
  res = res
    .replace(/\n?\*?\s*(HUDUMA YA KADI ZA KIDIJITALI|DIGITAL INVITATION CARDS)[^\n]*(\n[^\n]*0653578184)?/gi, '')
    .trim();
  if (res.length <= maxChars) return res;

  // 5. Final clean word-boundary cap to strictly stay <= maxChars (459 chars = 3 SMS)
  const slice = res.slice(0, maxChars - 3);
  const lastBreak = Math.max(slice.lastIndexOf('\n'), slice.lastIndexOf(' '));
  const cleanSlice = lastBreak > maxChars * 0.7 ? slice.slice(0, lastBreak) : slice;
  return cleanSlice.trimEnd() + '...';
}
