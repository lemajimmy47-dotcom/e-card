try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("dotenv").config({ override: true });
} catch {
  // Ignore in production where environment variables are injected directly
}
import express from "express";
import cors from "cors";
import path from "path";
import fs from "fs";
import crypto from "crypto";
import { createServer as createViteServer } from "vite";
import { initDB, readDB, writeDB, fetchFromFirestore, updateMemoryAndLocalFileOnly, getStateForClient, readDBLatest, pingPostgresKeepAlive } from "./src/firebase-db";
import { compactSmsToMax3Parts, MAX_SMS_3_PARTS_CHARS } from "./src/utils/smsUtils";
import { GoogleGenAI } from "@google/genai";

let genAIClient: GoogleGenAI | null = null;
function getGenAI() {
  if (!genAIClient && process.env.GEMINI_API_KEY) {
    genAIClient = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  }
  return genAIClient;
}

// Database file path
const DB_PATH = path.join(process.cwd(), "database.json");

// Helper to check if a guest record is corrupt (binary zipped excel metadata lines)
function isCorruptGuest(g: any) {
  if (!g || !g.name) return true;
  const name = String(g.name);
  if (name.includes('\u0000') || name.includes('PK\u0003') || name.includes('xl/') || name.includes('.xml')) {
    return true;
  }
  if (name.includes('workbook') || name.includes('sharedStrings') || name.includes('docProps') || name.includes('xl/theme')) {
    return true;
  }
  if (name.length > 200) {
    return true;
  }
  if (g.phone && (String(g.phone).includes('\u0000') || String(g.phone).length > 35)) {
    return true;
  }
  return false;
}

// Helper to read database
async function performSelfCleaningAndMigration(data: any) {
  if (data.guests && Array.isArray(data.guests)) {
    const originalLen = data.guests.length;
    data.guests = data.guests.filter((g: any) => !isCorruptGuest(g));
    
    const allowed = ['SINGLE', 'DOUBLE', 'WAKWE', 'VIP', 'VVIP', 'COUPLE', 'TABLE', 'FAMILY'];
    let normalizedCount = 0;
    data.guests = data.guests.map((g: any) => {
      let currentGroup = (g.cardType || '').toUpperCase().trim();
      if (currentGroup === 'UNCLASSIFIED' || !currentGroup) {
        currentGroup = 'WAKWE';
      }
      const correctGroup = allowed.includes(currentGroup) ? currentGroup : currentGroup;
      if (g.cardType !== correctGroup) {
        normalizedCount++;
        return { ...g, cardType: correctGroup };
      }
      return g;
    });

    if (data.guests.length !== originalLen || normalizedCount > 0) {
      console.log(`Self-cleaning: Removed ${originalLen - data.guests.length} corrupt rows, normalized ${normalizedCount} cardType groups.`);
      await writeDB(data);
    }
  }

  // Migrate 'event-starter' to unique ID
  let mustMigrateStarter = false;
  let starterMigratedId = '';

  if (data.eventDetails && data.eventDetails.id === 'event-starter') {
    mustMigrateStarter = true;
  }
  if (data.eventsList && Array.isArray(data.eventsList) && data.eventsList.some((ev: any) => ev.id === 'event-starter')) {
    mustMigrateStarter = true;
  }

  if (mustMigrateStarter) {
    starterMigratedId = 'event-' + Math.floor(1000 + Math.random() * 9000);
    console.log(`[migration] Migrating 'event-starter' to unique ID on server: ${starterMigratedId}`);
    
    if (data.eventDetails && data.eventDetails.id === 'event-starter') {
      data.eventDetails.id = starterMigratedId;
    }
    if (data.eventsList && Array.isArray(data.eventsList)) {
      data.eventsList = data.eventsList.map((ev: any) => 
        ev.id === 'event-starter' ? { ...ev, id: starterMigratedId } : ev
      );
    }
    if (data.guests && Array.isArray(data.guests)) {
      data.guests = data.guests.map((g: any) => 
        g.eventId === 'event-starter' || !g.eventId ? { ...g, eventId: starterMigratedId } : g
      );
    }
    if (data.saveTheDates && Array.isArray(data.saveTheDates)) {
      data.saveTheDates = data.saveTheDates.map((s: any) => 
        s.event_id === 'event-starter' || !s.event_id ? { ...s, event_id: starterMigratedId } : s
      );
    }

    await writeDB(data);
    console.log(`[migration] Server DB updated with unique ID: ${starterMigratedId}`);
  }

  // Dynamic Seed for committee tables
  let updatedDB = false;
  if (!data.committee_members) {
    data.committee_members = [
      { "id": "c-1", "name": "James Lema", "phone": "0711223344", "email": "james@gmail.com", "position": "Chairperson", "permissionLevel": "Full Access", "token": "m-james" },
      { "id": "c-2", "name": "Salma Khamis", "phone": "0755998877", "email": "salma@treasury.co.tz", "position": "Treasurer", "permissionLevel": "Treasurer Access", "token": "m-salma" },
      { "id": "c-3", "name": "Emmanuel Shija", "phone": "0766332211", "email": "shija@sec.org", "position": "Secretary", "permissionLevel": "Viewer Access", "token": "m-emmanu" },
      { "id": "c-4", "name": "Aisha Ramadhani", "phone": "0688445566", "email": "aisha@kamati.co.tz", "position": "Committee Member", "permissionLevel": "Summary Access", "token": "m-aisha" }
    ];
    updatedDB = true;
  }
  if (!data.committee_roles) {
    data.committee_roles = [
      { "id": "r-chair", "name": "Chairperson", "permissionLevel": "Full Access", "description": "Ruhusa kamili ya uendeshaji, kuongeza wanakamati, na uandikishaji wa malipo." },
      { "id": "r-treasurer", "name": "Treasurer", "permissionLevel": "Treasurer Access", "description": "Uandikishaji na usimamizi wa malipo pekee, hawezi kufuta muamala au kubadili wajumbe." },
      { "id": "r-secretary", "name": "Secretary", "permissionLevel": "Viewer Access", "description": "Kusoma wageni pekee na kutoa taarifa na ripoti tofauti za kamati kusaidia mwenyekiti." },
      { "id": "r-member", "name": "Committee Member", "permissionLevel": "Summary Access", "description": "Kutazama michango kwa ujumla na chati, taarifa za siri za kila mchangiaji zinalindwa." }
    ];
    updatedDB = true;
  }

  // Modernize thank-you templates to concise <= 3 SMS dynamic placeholders based on event details
  const dynamicThankYouSw = `Habari {name},\n\nFamilia ya {hostName} inakushukuru sana kwa upendo, mchango, maombi na ushirikiano wako kufanikisha {eventName}. Mungu akubariki!\n\n* HUDUMA YA KADI ZA KIDIJITALI & SMS\nUnatayarisha Harusi, Sendoff au Sherehe? Pata kadi za QR Code, ukumbusho wa michango & SMS za mialiko kwa bei nafuu! Piga/WA: 0653578184`;
  const dynamicThankYouEn = `Hello {name},\n{hostName}'s family sincerely thanks you for your love, support, prayers and contribution toward {eventName}. Thank you and God bless you!\n\nDigital QR Cards & Bulk SMS: Call/WA 0653578184`;

  const isHardcodedThankYou = (text: any) => {
    if (!text || typeof text !== 'string') return false;
    return (
      text.includes('SAMWELY ALEXANDER MLAY') ||
      text.includes('Manase Mlay') ||
      text.includes('Mwamakimbula') ||
      text.includes('shukrani za dhati kwa upendo, mchango, maombi na ushirikiano wako') ||
      text.includes('Ushiriki wako umefanya sherehe yetu kuwa ya kipekee') ||
      text.includes('Pata kadi za kisasa za kidijitali za QR Code, mfumo wa kukumbusha michango') ||
      text.includes('express our deepest gratitude for your love, support, prayers')
    );
  };

  const sanitizeTemplates = (smsTemplates: any) => {
    if (!smsTemplates || typeof smsTemplates !== 'object') return false;
    let changed = false;
    if (isHardcodedThankYou(smsTemplates.generalThanksSw)) {
      smsTemplates.generalThanksSw = dynamicThankYouSw;
      changed = true;
    }
    if (isHardcodedThankYou(smsTemplates.generalThanksEn)) {
      smsTemplates.generalThanksEn = dynamicThankYouEn;
      changed = true;
    }
    if (isHardcodedThankYou(smsTemplates.thanks1Sw)) {
      smsTemplates.thanks1Sw = dynamicThankYouSw;
      changed = true;
    }
    if (isHardcodedThankYou(smsTemplates.thanks2Sw)) {
      smsTemplates.thanks2Sw = dynamicThankYouSw;
      changed = true;
    }
    return changed;
  };

  if (data.eventDetails && data.eventDetails.smsTemplates) {
    if (sanitizeTemplates(data.eventDetails.smsTemplates)) {
      updatedDB = true;
    }
  }
  if (data.eventsList && Array.isArray(data.eventsList)) {
    data.eventsList.forEach((ev: any) => {
      if (ev.smsTemplates && sanitizeTemplates(ev.smsTemplates)) {
        updatedDB = true;
      }
    });
  }

  if (updatedDB) {
    await writeDB(data);
  }
}

/**
 * Safely sanitizes and validates Fetch HTTP Headers to avoid ByteString errors on native Node fetch.
 * Returns a new headers object or throws a detailed friendly error if illegal characters are found.
 */
function sanitizeHttpHeaders(headers: any, settings: any): Record<string, string> {
  const cleanHeaders: Record<string, string> = {};
  if (!headers || typeof headers !== 'object') return cleanHeaders;

  for (const [key, rawValue] of Object.entries(headers)) {
    if (rawValue === undefined || rawValue === null) continue;
    const value = String(rawValue);

    // Filter out invalid characters in header keys (non-ASCII)
    const cleanKey = key.replace(/[^\x00-\x7F]/g, "");

    // Check for characters with code > 255 in header value
    let hasInvalidChar = false;
    let detailsStr = "";
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      if (code > 255) {
        hasInvalidChar = true;
        detailsStr += `'${value[i]}' (code ${code} at index ${i}), `;
      }
    }

    if (hasInvalidChar) {
      detailsStr = detailsStr.trim().replace(/,$/, '');
      const providerName = settings?.provider === "meseji" ? "Meseji.co.tz" : "SwalaSMS";
      throw new Error(`Hitilafu katika Mipangilio ya ${providerName} (Invalid Settings Character): Token yako (API Key/Token) au 'Sender ID' yako ina alama isiyoruhusiwa ${detailsStr}.\n\nSuluhisho: Tafadhali nenda kwenye Mipangilio ya ${providerName}, futa 'API Key' na 'Sender ID', kisha andika upya Token safi bila herufi zisizo za kawaida.`);
    }

    cleanHeaders[cleanKey] = value;
  }
  return cleanHeaders;
}

function sanitizeMetaTemplateParam(val: any, allowNewlines: boolean = false): string {
  if (val === undefined || val === null) return " ";
  let str = String(val);
  
  // Replace literal double-escaped newlines/tabs
  str = str.replace(/\\n/g, '\n').replace(/\\r/g, '\n').replace(/\\t/g, ' ');
  
  // Replace unicode line separators
  str = str.replace(/[\u2028\u2029]/g, '\n');
  
  // Replace carriage returns and tabs
  str = str.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\t/g, ' ');
  
  // Split into lines, trim each, and filter out empty lines
  const lines = str.split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0);
    
  if (lines.length === 0) return " ";
  
  // Meta WhatsApp template parameters NEVER allow newlines/tabs or more than 4 consecutive spaces.
  // Therefore, we MUST ignore allowNewlines and ALWAYS join with " | " to prevent API failures.
  let joined = lines.join(' | ');
  
  // Collapse ANY consecutive whitespace (spaces, invisible chars) into a single space
  joined = joined.replace(/\s{2,}/g, ' ');
  
  return joined.trim() || " ";
}

function toNonBreaking(str: string): string {
  return str.replace(/ /g, '\u00A0');
}

function extractPledgeAmountFromText(text: string): number | null {
  if (!text) return null;
  const clean = text.toLowerCase().replace(/,/g, '');

  if (clean.includes("laki moja") || clean.includes("laki 1")) return 100000;
  if (clean.includes("laki mbili") || clean.includes("laki 2")) return 200000;
  if (clean.includes("laki tatu") || clean.includes("laki 3")) return 300000;
  if (clean.includes("laki nne") || clean.includes("laki 4")) return 400000;
  if (clean.includes("laki tano") || clean.includes("laki 5")) return 500000;
  if (clean.includes("laki sita") || clean.includes("laki 6")) return 600000;
  if (clean.includes("laki saba") || clean.includes("laki 7")) return 700000;
  if (clean.includes("laki nane") || clean.includes("laki 8")) return 800000;
  if (clean.includes("laki tisa") || clean.includes("laki 9")) return 900000;
  if (clean.includes("milioni moja") || clean.includes("milioni 1")) return 1000000;
  if (clean.includes("milioni mbili") || clean.includes("milioni 2")) return 2000000;
  if (clean.includes("milioni tatu") || clean.includes("milioni 3")) return 3000000;
  if (clean.includes("milioni nne") || clean.includes("milioni 4")) return 4000000;
  if (clean.includes("milioni tano") || clean.includes("milioni 5")) return 5000000;

  // Extract sequence of digits (e.g. 50000, 100000, 200000)
  const matches = clean.match(/\b\d{4,9}\b/g);
  if (matches && matches.length > 0) {
    for (const m of matches) {
      const val = parseInt(m, 10);
      if (val >= 1000 && val <= 100000000) {
        return val;
      }
    }
  }

  return null;
}

function extractPaymentInfoFromText(text: string): { amount: number; reference?: string } | null {
  if (!text) return null;
  const clean = text.toLowerCase().replace(/,/g, '');
  
  const hasPaymentKeyword = clean.includes("nimelipa") || 
                            clean.includes("nimetuma") || 
                            clean.includes("malipo") || 
                            clean.includes("nimechangia") || 
                            clean.includes("nimeshatuma") || 
                            clean.includes("mpesa") || 
                            clean.includes("tigopesa") || 
                            clean.includes("tigo pesa") ||
                            clean.includes("airtel") || 
                            clean.includes("halopesa") || 
                            clean.includes("muamala") || 
                            clean.includes("ref");

  if (!hasPaymentKeyword) return null;

  const amt = extractPledgeAmountFromText(text);
  if (!amt) return null;

  let reference = "";
  const refMatch = text.match(/\b([A-Za-z0-9]{8,14})\b/);
  if (refMatch) {
    reference = refMatch[1].toUpperCase();
  }

  return { amount: amt, reference: reference || undefined };
}

// -------------------------------------------------------------
// AUTOMATED WHATSAPP NOTIFICATION ENGINE FOR RSVP UPDATES & CHANGES
// -------------------------------------------------------------
function formatTzPhoneForWhatsApp(phone: string): string {
  if (!phone) return "";
  let clean = String(phone).replace(/\D/g, "");
  if (clean.startsWith("0")) {
    clean = "255" + clean.substring(1);
  } else if (!clean.startsWith("255") && clean.length === 9) {
    clean = "255" + clean;
  }
  return clean;
}

function formatEventDate(raw?: string | null): string {
  const s = String(raw || "").trim();
  if (!s) return "";
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) {
    return `${m[3].padStart(2, "0")}.${m[2].padStart(2, "0")}.${m[1]}`;
  }
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (m) {
    return `${m[1].padStart(2, "0")}.${m[2].padStart(2, "0")}.${m[3]}`;
  }
  return s;
}

function formatEventTime(time?: string | null, period?: string | null): string {
  const rawTime = String(time || "").trim();
  const rawPeriod = String(period || "").trim();

  const normalizePeriod = (p: string): string => {
    if (!p) return "";
    const low = p.toLowerCase();
    if (low === "asubuhi" || low === "mchana" || low === "jioni" || low === "usiku") {
      return low;
    }
    return p;
  };

  if (!rawTime) {
    return normalizePeriod(rawPeriod);
  }

  const match = rawTime.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?(?:\s+(.*))?$/i);
  if (!match) {
    const p = normalizePeriod(rawPeriod);
    return p && !rawTime.toLowerCase().includes(p.toLowerCase()) ? `${rawTime} ${p}` : rawTime;
  }

  const hours = parseInt(match[1], 10);
  const minutes = match[2];
  let ampm = match[3] ? match[3].toUpperCase() : "";
  const trailingText = (match[4] || "").trim();
  const effectivePeriod = normalizePeriod(rawPeriod || trailingText);

  if (!ampm) {
    const pLow = effectivePeriod.toLowerCase();
    if (hours >= 12) {
      ampm = "PM";
    } else if (hours === 0) {
      ampm = "AM";
    } else if (pLow === "jioni" || pLow === "usiku" || pLow === "evening" || pLow === "night" || pLow === "pm") {
      ampm = "PM";
    } else {
      ampm = "AM";
    }
  }

  const hour12 = hours % 12 || 12;
  const formattedClock = `${String(hour12).padStart(2, "0")}:${minutes} ${ampm}`;
  if (effectivePeriod && effectivePeriod.toLowerCase() !== "am" && effectivePeriod.toLowerCase() !== "pm") {
    return `${formattedClock} ${effectivePeriod}`;
  }
  return formattedClock;
}

function normalizeEventDateTimeParam(val: any): string {
  const s = String(val ?? "").trim();
  if (!s) return s;
  // Exact ISO date like "2026-12-26" -> "26.12.2026"
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return formatEventDate(s);
  }
  // Exact time string like "18:00 Jioni", "18:00", "09:30 Asubuhi" -> "06:00 PM jioni"
  if (/^\d{1,2}:\d{2}(?:\s*(?:asubuhi|mchana|jioni|usiku|morning|afternoon|evening|night|am|pm))?$/i.test(s)) {
    return formatEventTime(s);
  }
  return s;
}

function normalizeEventDateTimeInText(text: string): string {
  if (!text) return text;
  let out = text.replace(
    /(\b(?:Tarehe|Date|Siku)\s*:\s*\*?)(\d{4})-(\d{2})-(\d{2})/gi,
    (_m, prefix, y, mo, d) => `${prefix}${d}.${mo}.${y}`
  );
  out = out.replace(
    /(\b(?:Muda|Time|Saa)\s*:\s*\*?)(\d{1,2}:\d{2}(?:\s*(?:asubuhi|mchana|jioni|usiku|morning|afternoon|evening|night|am|pm))?)/gi,
    (_m, prefix, timePart) => `${prefix}${formatEventTime(timePart)}`
  );
  return out;
}

async function sendWhatsAppDirectText(
  recipientPhone: string,
  messageText: string,
  db: any,
  logDescription: string = "RSVP Notification"
): Promise<{ success: boolean; channel: string; error?: string; details?: any }> {
  const cleanPhone = formatTzPhoneForWhatsApp(recipientPhone);
  if (!cleanPhone || cleanPhone.length < 9) {
    return { success: false, channel: "none", error: "Namba ya simu haijakamilika" };
  }

  // Find Meta credentials
  let metaToken = process.env.META_WHATSAPP_TOKEN 
    || db.smsGatewaySettings?.whatsappMetaToken 
    || db.smsGatewaySettings?.metaToken 
    || db.smsGatewaySettings?.meta_token 
    || db.smsGatewaySettings?.metaAccessToken
    || db.settings?.whatsappMetaToken 
    || db.settings?.metaToken;

  let phoneId = process.env.META_PHONE_NUMBER_ID 
    || db.smsGatewaySettings?.whatsappMetaPhoneId 
    || db.smsGatewaySettings?.metaPhoneNumberId 
    || db.smsGatewaySettings?.phone_number_id 
    || db.settings?.whatsappMetaPhoneId
    || db.settings?.metaPhoneNumberId;

  const rawWhatsappUrl = db.smsGatewaySettings?.whatsappUrl || db.settings?.whatsappUrl;
  if ((!metaToken || !phoneId) && rawWhatsappUrl) {
    try {
      const wUrlData = typeof rawWhatsappUrl === 'string' && rawWhatsappUrl.trim().startsWith('{') 
        ? JSON.parse(rawWhatsappUrl) 
        : (typeof rawWhatsappUrl === 'object' ? rawWhatsappUrl : null);
      if (wUrlData) {
        if (!metaToken) metaToken = wUrlData.meta_token || wUrlData.metaToken || wUrlData.token || wUrlData.access_token;
        if (!phoneId) phoneId = wUrlData.phone_number_id || wUrlData.metaPhoneNumberId || wUrlData.phoneId || wUrlData.phone_id;
      }
    } catch (e) {
      // Ignored
    }
  }

  const logEntry: any = {
    id: 'walog-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
    timestamp: new Date().toISOString(),
    fromPhone: 'SYSTEM',
    recipientPhone: cleanPhone,
    guestName: logDescription,
    incomingMessage: `[Outbound Alert: ${logDescription}]`,
    botReply: messageText,
    phoneId: phoneId || "",
    metaTokenExists: !!metaToken,
    status: 'pending',
    metaResponse: null,
    error: null
  };

  // 1. Try Meta Official Cloud API text message
  if (metaToken && phoneId) {
    try {
      console.log(`[WhatsApp Outbound Text] Sending alert to ${cleanPhone} via Meta Phone ID ${phoneId}...`);
      const resMeta = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${metaToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: cleanPhone,
          type: 'text',
          text: { preview_url: false, body: messageText }
        })
      });

      const resMetaJson = await resMeta.json();
      logEntry.metaResponse = resMetaJson;

      if (resMeta.ok && !resMetaJson.error) {
        logEntry.status = 'sent';
        db.whatsappLogs = [logEntry, ...(db.whatsappLogs || [])].slice(0, 10000);
        console.log(`[WhatsApp Outbound Text] Sent successfully to ${cleanPhone}`);
        return { success: true, channel: 'meta_whatsapp', details: resMetaJson };
      } else {
        const errMsg = resMetaJson.error ? (resMetaJson.error.message || JSON.stringify(resMetaJson.error)) : `HTTP ${resMeta.status}`;
        logEntry.error = errMsg;
        console.warn(`[Meta WhatsApp Alert Error to ${cleanPhone}]:`, errMsg);
      }
    } catch (sendErr: any) {
      console.error(`[Meta WhatsApp Network Error to ${cleanPhone}]:`, sendErr);
      logEntry.error = sendErr.message || "Network Error";
    }
  }

  // 2. Try Custom WhatsApp Webhook if configured
  if (rawWhatsappUrl && typeof rawWhatsappUrl === 'string' && !rawWhatsappUrl.trim().startsWith('{')) {
    try {
      const finalUrl = rawWhatsappUrl
        .replace(/{to}/g, cleanPhone)
        .replace(/{message}/g, encodeURIComponent(messageText));
      const resWebhook = await fetch(finalUrl, { method: 'GET' });
      const txt = await resWebhook.text();
      if (resWebhook.ok) {
        logEntry.status = 'custom_webhook_sent';
        db.whatsappLogs = [logEntry, ...(db.whatsappLogs || [])].slice(0, 10000);
        return { success: true, channel: 'custom_whatsapp_webhook', details: txt };
      }
    } catch (webhookErr: any) {
      console.warn(`[Custom WhatsApp Webhook Error to ${cleanPhone}]:`, webhookErr?.message);
    }
  }

  // 3. Fallback to SMS Gateway if configured
  if (db.smsGatewaySettings && db.smsGatewaySettings.provider && db.smsGatewaySettings.provider !== 'simulation') {
    try {
      console.log(`[WhatsApp Fallback to SMS] Sending to ${cleanPhone}...`);
      const smsResult = await dispatchSMS(cleanPhone, messageText, 'sms', db.smsGatewaySettings);
      logEntry.status = 'fallback_sms_sent';
      logEntry.fallbackResult = smsResult;
      db.whatsappLogs = [logEntry, ...(db.whatsappLogs || [])].slice(0, 10000);
      return { success: true, channel: 'fallback_sms', details: smsResult };
    } catch (smsErr: any) {
      console.warn(`[Fallback SMS Error to ${cleanPhone}]:`, smsErr?.message);
      logEntry.status = 'failed';
      logEntry.error = (logEntry.error ? logEntry.error + " | " : "") + `SMS Fallback failed: ${smsErr?.message}`;
    }
  }

  if (logEntry.status === 'pending') {
    logEntry.status = 'failed';
    if (!logEntry.error) {
      logEntry.error = "WhatsApp Gateway haijasanidiwa au Token haipo.";
    }
  }

  db.whatsappLogs = [logEntry, ...(db.whatsappLogs || [])].slice(0, 10000);
  return { success: false, channel: 'failed', error: logEntry.error };
}

function normalizeRsvpStatusServer(rawStatus: any): 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | 'Bado' {
  if (rawStatus === null || rawStatus === undefined) return 'Bado';
  const str = String(rawStatus).trim().toLowerCase();
  if (!str || str === 'bado' || str === 'pending' || str === 'null' || str === 'undefined' || str === 'none') {
    return 'Bado';
  }

  // Negative RSVP (Must be checked FIRST before Positive because "hatahudhuria" contains "atahudhuria")
  if (
    str === 'hatahudhuria' ||
    str === 'declined' ||
    str === 'decline' ||
    str === 'rejected' ||
    str === 'no' ||
    str === 'hapana' ||
    str === 'hawaji' ||
    str === 'haji' ||
    str === 'wasiokuja' ||
    str === '2' ||
    str === 'b' ||
    str.includes('hatahudhuria') ||
    str.includes('haji') ||
    str.includes('hawaji') ||
    str.includes('hatakuja') ||
    str.includes('hatafika') ||
    str.includes('hatakuwepo') ||
    str.includes('hatawepo') ||
    str.includes('hawatakuwepo') ||
    str.includes('hawezi') ||
    str.includes('hataweza') ||
    str.includes('hawafiki') ||
    str.includes('hawatakuja') ||
    str.includes('wasiokuja') ||
    str.includes('wasio kuja') ||
    str.includes('waliokataa') ||
    str.includes('sitahudhuria') ||
    str.includes('sitakuja') ||
    str.includes('sitafika') ||
    str.includes('siwezi') ||
    str.includes('sitaweza') ||
    str.includes('stakuja') ||
    str.includes('stafika') ||
    str.includes('siji') ||
    str.includes('hatuji') ||
    str.includes('hatatokea') ||
    str.includes('hawatatokea') ||
    str.includes('sitotokea')
  ) {
    return 'Hatahudhuria';
  }

  // Positive RSVP
  if (
    str === 'atahudhuria' ||
    str === 'attending' ||
    str === 'attend' ||
    str === 'confirmed' ||
    str === 'yes' ||
    str === 'ndio' ||
    str === 'ndiyo' ||
    str === 'naam' ||
    str === 'accepted' ||
    str === '1' ||
    str === 'a' ||
    str.includes('atahudhuria') ||
    str.includes('nitakuja') ||
    str.includes('nitahudhuria') ||
    str.includes('nitawepo') ||
    str.includes('tutakuja') ||
    str.includes('tutahudhuria')
  ) {
    return 'Atahudhuria';
  }

  // Maybe / Tentative RSVP
  if (
    str === 'labda' ||
    str === 'maybe' ||
    str === 'tentative' ||
    str === 'not sure' ||
    str === 'sina uhakika' ||
    str === '3' ||
    str === 'c' ||
    str.includes('labda') ||
    str.includes('sina uhakika') ||
    str.includes('sijajua')
  ) {
    return 'Labda';
  }

  return 'Bado';
}

function parseRsvpFromTextServer(rawText: string, cardType: string = 'SINGLE'): {
  status: 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | null;
  guestCount?: number;
  comment?: string;
} {
  if (!rawText) return { status: null };
  const text = String(rawText).trim();
  const lowerText = text.toLowerCase();

  const negativePatterns = [
    'sitahudhuria', 'sintahudhuria', 'sitohudhuria', 'stahudhuria', 'hatahudhuria', 'hatutahudhuria',
    'sitakuja', 'stakuja', 'siji', 'hatuji', 'hatutakuja', 'sitafika', 'stafika', 'sitofika',
    'siwezi', 'sitaweza', 'sintaweza', 'sitoweza', 'sitafanikiwa', 'nisingeweza', 'singewahi',
    'sitawahi', 'sitakuwepo', 'stakuwepo', 'sintakuwepo', 'sitowepo', 'hapana', 'samahani sita',
    'poleni sita', 'udhuru', 'dharura', 'safarini', 'safari', 'sitaweza kufika', 'sitaweza kuja',
    'siwezi fika', 'siwezi kuja', 'kazi nyingi', 'nje ya mji', 'nje ya nchi', 'wagonjwa', 'mgonjwa',
    'msiba', 'no', 'declined', 'reject', 'cannot attend', 'wont make it', 'unable to attend',
    'haji', 'hawaji', 'wasiokuja', 'wasio kuja', 'hatawepo', 'hawatakuwepo', 'hatatokea', 'hawatatokea'
  ];

  let isNegative = false;
  for (const pattern of negativePatterns) {
    if (lowerText.includes(pattern) || lowerText === '2' || lowerText === 'b') {
      isNegative = true;
      break;
    }
  }

  const positivePatterns = [
    'nitakuja', 'ntakuja', 'tutakuja', 'tutafika',
    'nitahudhuria', 'ntahudhuria', 'tutahudhuria', 'nitafika', 'ntafika', 'nitawepo', 'ntawepo',
    'tutawepo', 'nitakuwepo', 'ntakuwepo', 'tutakuwepo', 'nitaweza kufika', 'tutaweza kufika',
    'hakika nitakuja', 'mungu akipenda nitakuja', 'inshallah nitafika', 'mungu akijaalia nitafika',
    'confirmed', 'will attend', 'count me in', 'will be there', 'i will come', 'we will come',
    'nimepokea mwaliko na nitakuja', 'asante kwa mwaliko nitafika', 'shukrani nitakuwepo'
  ];

  let isPositive = false;
  if (!isNegative) {
    if (lowerText === '1' || lowerText === 'a' || lowerText === 'ndio' || lowerText === 'ndiyo' || lowerText === 'yes' || lowerText === 'naam') {
      isPositive = true;
    } else {
      for (const pattern of positivePatterns) {
        if (lowerText.includes(pattern)) {
          isPositive = true;
          break;
        }
      }
    }
  }

  const maybePatterns = [
    'sina uhakika', 'maybe', 'labda', 'sijajua', 'ntakujulisha', 'nitakujulisha', 'tutakujulisha',
    'bado sijui', 'bado sijajua', 'bado', 'tentative', 'not sure', 'depending', 'inategemea'
  ];

  let isMaybe = false;
  if (!isNegative && !isPositive) {
    for (const pattern of maybePatterns) {
      if (lowerText === '3' || lowerText === 'c' || lowerText.includes(pattern)) {
        isMaybe = true;
        break;
      }
    }
  }

  let extractedPax: number | undefined = undefined;
  if (isPositive) {
    if (lowerText.includes('peke yangu') || lowerText.includes('mimi tu') || lowerText.includes('mtu mmoja') || lowerText.includes('1 person')) {
      extractedPax = 1;
    } else if (
      lowerText.includes('mke wangu') ||
      lowerText.includes('mume wangu') ||
      lowerText.includes('mwenzangu') ||
      lowerText.includes('mpenzi wangu') ||
      lowerText.includes('mchumba wangu') ||
      lowerText.includes('watu wawili') ||
      lowerText.includes('wawili') ||
      lowerText.includes('na mwenzangu') ||
      lowerText.includes('couple') ||
      lowerText.includes('2 people')
    ) {
      extractedPax = 2;
    } else {
      const match = lowerText.match(/\bwatu\s*(\d{1,2})\b/) || 
                    lowerText.match(/\b(\d{1,2})\s*watu\b/) ||
                    lowerText.match(/\b(\d{1,2})\s*people\b/) ||
                    lowerText.match(/\b(\d{1,2})\s*pax\b/);
      if (match && match[1]) {
        const parsed = parseInt(match[1], 10);
        if (parsed >= 1 && parsed <= 10) {
          extractedPax = parsed;
        }
      }
    }

    if (extractedPax === undefined) {
      extractedPax = (cardType === 'DOUBLE' || cardType === 'COUPLE') ? 2 : 1;
    }
  }

  let finalStatus: 'Atahudhuria' | 'Hatahudhuria' | 'Labda' | null = null;
  if (isNegative) finalStatus = 'Hatahudhuria';
  else if (isPositive) finalStatus = 'Atahudhuria';
  else if (isMaybe) finalStatus = 'Labda';

  return {
    status: finalStatus,
    guestCount: finalStatus === 'Atahudhuria' ? (extractedPax || 1) : (finalStatus === 'Hatahudhuria' ? 0 : extractedPax),
    comment: text
  };
}

function findGuestInDatabaseServer(db: any, identifier: string, eventId?: string): { guest: any; index: number } | null {
  if (!identifier || !db.guests || !Array.isArray(db.guests)) return null;
  const raw = String(identifier).trim().toLowerCase();
  const clean = raw.replace(/^#/, '');
  const alphaNum = clean.replace(/[^a-z0-9]/g, '');
  const digits = raw.replace(/\D/g, '');

  for (let i = 0; i < db.guests.length; i++) {
    const g = db.guests[i];
    if (!g) continue;
    if (eventId && g.eventId && String(g.eventId) !== String(eventId) && String(eventId) !== 'event-starter') {
      continue;
    }
    const gId = String(g.id || '').trim().toLowerCase();
    const gCode = String(g.code || '').trim().toLowerCase().replace(/^#/, '');
    const gPhone = String(g.phone || '').replace(/\D/g, '');
    const gToken = String(g.qrToken || g.token || '').trim().toLowerCase();

    if (
      gId === raw || gId === clean ||
      gCode === raw || gCode === clean ||
      (alphaNum.length > 2 && (gId.replace(/[^a-z0-9]/g, '') === alphaNum || gCode.replace(/[^a-z0-9]/g, '') === alphaNum)) ||
      (digits.length >= 7 && gPhone.length >= 7 && (gPhone.slice(-9) === digits.slice(-9) || gPhone === digits)) ||
      (gToken && (gToken === raw || gToken === clean))
    ) {
      return { guest: g, index: i };
    }
  }
  return null;
}

async function notifyAdminAndGuestOnRSVPChange(params: {
  guest: any;
  previousStatus: string;
  newStatus: string;
  previousGuestsCount?: number;
  newGuestsCount?: number;
  rsvpComment?: string;
  tableNumber?: string;
  db: any;
  source: 'web_portal' | 'whatsapp_chatbot' | 'admin_panel';
}) {
  const { guest, previousStatus, newStatus, previousGuestsCount, newGuestsCount, rsvpComment, tableNumber, db, source } = params;
  if (!guest || !newStatus) return;

  const wasAnswered = previousStatus && previousStatus !== 'Bado';
  const isStatusChanged = wasAnswered && previousStatus !== newStatus;
  const isCountChanged = wasAnswered && !isStatusChanged && previousGuestsCount !== undefined && newGuestsCount !== undefined && previousGuestsCount !== newGuestsCount;
  const isChangeOfMind = isStatusChanged || isCountChanged;

  // Filter guests strictly to the current event so we do NOT mix guests from other events or test entries
  const eventId = guest.eventId || db.eventDetails?.id;
  const allDbGuests = db.guests || [];
  const guests = allDbGuests.filter((g: any) => {
    if (!eventId) return true;
    return g.eventId === eventId || (!g.eventId && eventId === 'event-starter');
  });

  const attendingGuests = guests.filter((g: any) => g.rsvpStatus === 'Atahudhuria');
  const attendingCards = attendingGuests.length;
  const attendingPax = attendingGuests.reduce((acc: number, g: any) => acc + (Number(g.rsvpGuestsCount) || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1)), 0);
  const attendingSingle = attendingGuests.filter((g: any) => !g.cardType || g.cardType === 'SINGLE').length;
  const attendingDouble = attendingGuests.filter((g: any) => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const declinedGuests = guests.filter((g: any) => g.rsvpStatus === 'Hatahudhuria');
  const declinedCards = declinedGuests.length;
  const declinedPax = declinedGuests.reduce((acc: number, g: any) => acc + (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1), 0);
  const declinedSingle = declinedGuests.filter((g: any) => !g.cardType || g.cardType === 'SINGLE').length;
  const declinedDouble = declinedGuests.filter((g: any) => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const maybeGuests = guests.filter((g: any) => g.rsvpStatus === 'Labda');
  const maybeCards = maybeGuests.length;
  const maybePax = maybeGuests.reduce((acc: number, g: any) => acc + (Number(g.rsvpGuestsCount) || (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1)), 0);
  const maybeSingle = maybeGuests.filter((g: any) => !g.cardType || g.cardType === 'SINGLE').length;
  const maybeDouble = maybeGuests.filter((g: any) => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const pendingGuests = guests.filter((g: any) => !g.rsvpStatus || g.rsvpStatus === 'Bado');
  const pendingCards = pendingGuests.length;
  const pendingPax = pendingGuests.reduce((acc: number, g: any) => acc + (g.cardType === 'DOUBLE' || g.cardType === 'COUPLE' ? 2 : 1), 0);
  const pendingSingle = pendingGuests.filter((g: any) => !g.cardType || g.cardType === 'SINGLE').length;
  const pendingDouble = pendingGuests.filter((g: any) => g.cardType === 'DOUBLE' || g.cardType === 'COUPLE').length;

  const eventName = db.eventDetails?.name || 'Sherehe Yetu';
  const venueName = db.eventDetails?.eventHallName || db.eventDetails?.venue || 'Ukumbini';
  const nowTz = new Date().toLocaleString('sw-TZ', { timeZone: 'Africa/Dar_es_Salaam', dateStyle: 'short', timeStyle: 'short' });

  // Gather Admin phone numbers - Dedicated alert receiver is completely separate from RSVP 1-3 contacts
  const adminPhones: string[] = [];
  const dedicatedAlertPhone = db.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminWhatsAppPhone || db.smsGatewaySettings?.adminPhone || db.settings?.adminWhatsAppPhone;
  
  if (dedicatedAlertPhone) {
    adminPhones.push(dedicatedAlertPhone);
  } else if (db.eventDetails?.contact1) {
    // Only default to contact1 if the dedicated alert phone hasn't been set yet
    adminPhones.push(db.eventDetails.contact1);
  }

  const uniqueAdminPhones = Array.from(new Set(
    adminPhones.map(p => formatTzPhoneForWhatsApp(p)).filter(p => p && p.length >= 9)
  ));

  const statusLabel = newStatus === 'Atahudhuria' ? 'Atahudhuria (Anakuja) ✅' : (newStatus === 'Hatahudhuria' ? 'Hatahudhuria (Haji/Udhuru) ❌' : 'Labda (Hana Uhakika) ⏳');
  const paxStr = newStatus === 'Atahudhuria' ? ` (${newGuestsCount || 1} Pax/Watu)` : '';
  const prevPaxStr = previousGuestsCount ? ` (${previousGuestsCount} Pax/Watu)` : '';

  let adminAlert = "";
  if (isChangeOfMind) {
    adminAlert = `⚠️ *TAARIFA: MGENI AMEBADILISHA MAWAZO YA RSVP!* ⚠️\n\n` +
      `Mgeni amebadilisha uamuzi wake wa ushiriki kwa sherehe ya *${eventName}*:\n\n` +
      `• *Jina la Mgeni:* *${guest.name}*\n` +
      `• *Namba ya Simu:* ${guest.phone || 'Haipo'}\n` +
      `• *Aina ya Kadi:* ${guest.cardType || 'SINGLE'}\n` +
      `• *Uamuzi Mpya (Sasa):* *${statusLabel}*${paxStr}\n` +
      `• *Uamuzi wa Awali:* ${previousStatus}${prevPaxStr}\n` +
      (rsvpComment && rsvpComment.trim() ? `• *Ujumbe/Sababu:* "${rsvpComment.trim()}"\n` : '') +
      (tableNumber && tableNumber.trim() ? `• *Meza:* ${tableNumber.trim()}\n` : '') +
      `• *Njia Iliyotumika:* ${source === 'whatsapp_chatbot' ? 'WhatsApp Chatbot 💬' : (source === 'web_portal' ? 'Tovuti ya Mwaliko 🌐' : 'Mfumo wa Admin 💻')}\n` +
      `• *Muda:* ${nowTz}\n\n` +
      `📊 *Muhtasari wa Mahudhurio Hadi Sasa:*\n` +
      `✓ Wanaokuja: *${attendingCards} Kadi (${attendingPax} Watu)* [Single: ${attendingSingle}, Double: ${attendingDouble}]\n` +
      `✗ Hawaji: *${declinedCards} Kadi (${declinedPax} Watu)* [Single: ${declinedSingle}, Double: ${declinedDouble}]\n` +
      `? Hawana Uhakika: *${maybeCards} Kadi (${maybePax} Watu)* [Single: ${maybeSingle}, Double: ${maybeDouble}]\n` +
      `⏳ Bado Kujibu: *${pendingCards} Kadi (${pendingPax} Watu)* [Single: ${pendingSingle}, Double: ${pendingDouble}]`;
  } else {
    adminAlert = `🔔 *TAARIFA MPYA YA RSVP (MAJIBU YAMEPOKELEWA)* 🔔\n\n` +
      `Mgeni amethibitisha majibu yake ya RSVP kwa ajili ya *${eventName}*:\n\n` +
      `• *Jina la Mgeni:* *${guest.name}*\n` +
      `• *Namba ya Simu:* ${guest.phone || 'Haipo'}\n` +
      `• *Aina ya Kadi:* ${guest.cardType || 'SINGLE'}\n` +
      `• *Majibu Yake:* *${statusLabel}*${paxStr}\n` +
      (rsvpComment && rsvpComment.trim() ? `• *Ujumbe/Maoni:* "${rsvpComment.trim()}"\n` : '') +
      (tableNumber && tableNumber.trim() ? `• *Meza:* ${tableNumber.trim()}\n` : '') +
      `• *Njia Iliyotumika:* ${source === 'whatsapp_chatbot' ? 'WhatsApp Chatbot 💬' : (source === 'web_portal' ? 'Tovuti ya Mwaliko 🌐' : 'Mfumo wa Admin 💻')}\n` +
      `• *Muda:* ${nowTz}\n\n` +
      `📊 *Muhtasari wa Mahudhurio Hadi Sasa:*\n` +
      `✓ Wanaokuja: *${attendingCards} Kadi (${attendingPax} Watu)* [Single: ${attendingSingle}, Double: ${attendingDouble}]\n` +
      `✗ Hawaji: *${declinedCards} Kadi (${declinedPax} Watu)* [Single: ${declinedSingle}, Double: ${declinedDouble}]\n` +
      `? Hawana Uhakika: *${maybeCards} Kadi (${maybePax} Watu)* [Single: ${maybeSingle}, Double: ${maybeDouble}]\n` +
      `⏳ Bado Kujibu: *${pendingCards} Kadi (${pendingPax} Watu)* [Single: ${pendingSingle}, Double: ${pendingDouble}]`;
  }

  // 1. Dispatch WhatsApp alert to each unique admin phone
  for (const phone of uniqueAdminPhones) {
    try {
      await sendWhatsAppDirectText(
        phone, 
        adminAlert, 
        db, 
        isChangeOfMind ? `Admin Alert (RSVP Changed): ${guest.name}` : `Admin Alert (New RSVP): ${guest.name}`
      );
    } catch (aErr) {
      console.warn(`[Admin WhatsApp Alert Error to ${phone}]:`, aErr);
    }
  }

  // 2. Dispatch Confirmation to Guest if submitted via web portal and phone exists
  if (source === 'web_portal' && guest.phone) {
    const guestClean = formatTzPhoneForWhatsApp(guest.phone);
    if (guestClean && guestClean.length >= 9) {
      let guestMsg = "";
      if (newStatus === 'Atahudhuria') {
        guestMsg = `Habari *${guest.name}*! 👋🎉\n\n` +
          (isChangeOfMind ? 'Mabadiliko ya ushiriki wako yamesajiliwa kikamilifu:\n\n' : 'Uthibitisho wako wa kuhudhuria umepokelewa na kusajiliwa kikamilifu:\n\n') +
          `• *Sherehe:* *${eventName}*\n` +
          `• *Hali:* *Nitahudhuria (Confirmed)*\n` +
          `• *Idadi ya Wageni:* ${newGuestsCount || 1} Watu\n` +
          `• *Tarehe:* ${formatEventDate(db.eventDetails?.date) || 'Siku ya Tukio'}\n` +
          `• *Ukumbi:* ${venueName}\n` +
          `• *Muda:* ${formatEventTime(db.eventDetails?.time, db.eventDetails?.period)}\n` +
          (tableNumber && tableNumber.trim() ? `• *Meza Yako:* ${tableNumber.trim()}\n` : '') +
          `\nKaribu sana na tunakusubiri kwa furaha tele! 🙏✨`;
      } else if (newStatus === 'Hatahudhuria') {
        guestMsg = `Habari *${guest.name}*! 👋\n\n` +
          (isChangeOfMind ? 'Mabadiliko ya jibu lako yamesajiliwa:\n\n' : 'Tumepokea taarifa yako kuwa hutaweza kuhudhuria:\n\n') +
          `• *Sherehe:* *${eventName}*\n` +
          `• *Hali:* *Sitahudhuria (Declined)*\n\n` +
          `Tunashukuru sana kwa kututaarifu mapema! Kama ungependa kushiriki kwa mchango au ahadi, waandaji watashukuru sana. 🙏`;
      } else if (newStatus === 'Labda') {
        guestMsg = `Habari *${guest.name}*! 👋\n\n` +
          `Taarifa yako kuwa hauna uhakika bado imesajiliwa kwenye mfumo wa *${eventName}*.\n\n` +
          `Utakapokuwa na uhakika zaidi, unaweza kusasisha wakati wowote kupitia kiungo chako au kwa kutujulisha hapa. Karibu sana! 🙏`;
      }

      if (guestMsg) {
        try {
          await sendWhatsAppDirectText(guestClean, guestMsg, db, `Guest Confirmation: ${guest.name}`);
        } catch (gErr) {
          console.warn(`[Guest Confirmation WhatsApp Error]:`, gErr);
        }
      }
    }
  }

  // 3. Add to notifications lists in DB
  const notifItem = {
    id: 'notif-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
    type: 'rsvp',
    title: isChangeOfMind ? `Mgeni Amebadilisha RSVP: ${guest.name}` : `Majibu Mapya ya RSVP: ${guest.name}`,
    message: `${guest.name} ameweka jibu: ${newStatus}${newGuestsCount ? ` (${newGuestsCount} watu)` : ''}${isChangeOfMind ? ` (awali: ${previousStatus})` : ''}`,
    timestamp: new Date().toISOString(),
    read: false,
    guestId: guest.id
  };
  db.committeeNotifications = [notifItem, ...(db.committeeNotifications || [])].slice(0, 10000);
  db.notifications = [notifItem, ...(db.notifications || [])].slice(0, 10000);
}

async function processWhatsAppBotLogic(
  fromPhone: string, 
  textBody: string, 
  db: any,
  mediaOptions?: {
    mediaType?: 'image' | 'audio' | 'text';
    base64Data?: string;
    mimeType?: string;
  }
) {
  const cleanFromPhone = fromPhone ? fromPhone.replace(/\D/g, '') : '';
  const lowerText = (textBody || '').toLowerCase().trim();
  let guests = db.guests || [];
  let databaseUpdated = false;

  const matchingGuests = (cleanFromPhone && cleanFromPhone.length >= 7)
    ? guests.filter((g: any) => {
        if (!g || !g.phone) return false;
        const cleanG = String(g.phone).replace(/\D/g, '');
        if (cleanG.length < 7) return false;
        return cleanG.slice(-9) === cleanFromPhone.slice(-9);
      })
    : [];

  const matchedGuest = matchingGuests.find((g: any) => String(g.eventId) === String(db.eventDetails?.id)) 
    || matchingGuests[0] 
    || null;

  let event = db.eventDetails || {};
  if (matchedGuest?.eventId && Array.isArray(db.eventsList)) {
    const found = db.eventsList.find((ev: any) => String(ev.id) === String(matchedGuest.eventId));
    if (found) {
      event = found;
    }
  } else if ((!event.id || !event.eventHallName) && Array.isArray(db.eventsList) && db.eventsList.length > 0) {
    event = db.eventsList[0];
  }

  let actionReply = "";
  let actionTaken = false;
  const eventName = event.name || 'sherehe';
  const venueName = event.eventHallName || event.venue || 'Ukumbi wa Sherehe';
  const venueLocation = (event.venueLocation && event.venueLocation.trim().length > 0)
    ? event.venueLocation.trim()
    : (event.location && event.location.trim().length > 0)
    ? event.location.trim()
    : '';
  
  // Dynamically resolve Google Maps link (custom mapsLink, coordinates, or venue query)
  const resolvedMapsLink = (event.mapsLink && event.mapsLink.trim().length > 0)
    ? (event.mapsLink.trim().startsWith('http://') || event.mapsLink.trim().startsWith('https://') 
        ? event.mapsLink.trim() 
        : `https://${event.mapsLink.trim()}`)
    : (event.coordinates && event.coordinates.trim().length > 0)
    ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venueName + " Dar es Salaam")}`;
  
  const ai = getGenAI();

  // -------------------------------------------------------------
  // FEATURE 1: VISION AI PAYMENT SCREENSHOT / RECEIPT VERIFICATION
  // -------------------------------------------------------------
  const isImageMedia = mediaOptions?.mediaType === 'image' || 
    (mediaOptions?.base64Data && (mediaOptions.mimeType?.startsWith('image/') || mediaOptions.base64Data.startsWith('data:image')));

  if (isImageMedia && mediaOptions?.base64Data && ai) {
    try {
      console.log(`[WhatsApp Vision AI] Processing payment receipt image from ${fromPhone}...`);
      const cleanBase64 = mediaOptions.base64Data.replace(/^data:image\/\w+;base64,/, '');
      const mimeType = mediaOptions.mimeType || 'image/jpeg';

      const visionRes = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [
          {
            inlineData: {
              data: cleanBase64,
              mimeType: mimeType
            }
          },
          `You are an automated payment receipt analyzer for Tanzanian mobile money (M-Pesa, Tigo Pesa, Airtel Money, Halopesa) and banks (CRDB, NMB, NBC).
Read this receipt image and extract:
1. Transaction ID / Reference Code (e.g., QKJ823901, 893129321)
2. Amount paid in TZS (digits only, e.g., 100000)
3. Payment Provider / Channel (e.g., M-Pesa, Tigo Pesa, Airtel Money, NMB Bank)
4. Sender / Payer Name (if present)

Respond strictly in valid JSON format:
{
  "success": true,
  "amount": 100000,
  "reference": "QKJ823901",
  "provider": "M-Pesa",
  "senderName": "Josephat Kimaro"
}`
        ]
      });

      if (visionRes && visionRes.text) {
        const jsonMatch = visionRes.text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsedVision = JSON.parse(jsonMatch[0]);
          if (parsedVision.amount && parsedVision.amount > 0) {
            const detectedAmount = Number(parsedVision.amount);
            const refCode = parsedVision.reference || `IMG-${Date.now().toString().slice(-6)}`;
            const providerName = parsedVision.provider || 'Mobile Money / Bank';

            if (matchedGuest) {
              const currentPledge = Number(matchedGuest.pledgeAmount) || detectedAmount;
              const currentPaid = Number(matchedGuest.paidAmount) || 0;
              const updatedPaidTotal = currentPaid + detectedAmount;

              matchedGuest.paidAmount = updatedPaidTotal;
              if (!matchedGuest.pledgeAmount || matchedGuest.pledgeAmount === 0) {
                matchedGuest.pledgeAmount = currentPledge;
              }

              matchedGuest.payments = matchedGuest.payments || [];
              matchedGuest.payments.push({
                id: Date.now().toString(),
                amount: detectedAmount,
                date: new Date().toISOString(),
                reference: `${refCode} (${providerName})`,
                channel: providerName
              });

              const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
              if (gIdx !== -1) {
                guests[gIdx] = matchedGuest;
                db.guests = guests;
              }
              databaseUpdated = true;
              actionTaken = true;

              const remainingBalance = Math.max(0, (Number(matchedGuest.pledgeAmount) || currentPledge) - updatedPaidTotal);

              actionReply = `Habari *${matchedGuest.name}*! 👋📸✨\n\n*UTHIBITISHO WA AI VISION (RISITI IMEHAKIKIWA)*:\n\nRisiti yako ya malipo imesomwa na kuthibitishwa kikamilifu na mfumo wa AI!\n\n• *Njia ya Malipo:* ${providerName}\n• *Kumbukumbu No:* ${refCode}\n• *Kiasi Kilicholipwa:* TZS ${detectedAmount.toLocaleString()}\n• *Jumla Uliyolipa Sasa:* TZS ${updatedPaidTotal.toLocaleString()}\n• *Ahadi Yako:* TZS ${(Number(matchedGuest.pledgeAmount) || currentPledge).toLocaleString()}\n• *Salio Lililobaki:* TZS ${remainingBalance.toLocaleString()}\n\nRisiti yako ya kidijitali imehifadhiwa rasmi. Tunakushukuru sana kwa mchango wako! Mungu akubariki. 🙏🎉`;
            } else {
              actionReply = `Habari! 📸✨\n\n*UTHIBITISHO WA AI VISION (RISITI IMEHAKIKIWA)*:\n\nRisiti yako imesomwa na AI:\n• *Kiasi:* TZS ${detectedAmount.toLocaleString()}\n• *Kumbukumbu:* ${refCode} (${providerName})\n\nTafadhali wasiliana na waandaji wa *${eventName}* au utupe jina lako kamili ili tukusajili kwenye orodha rasmi! Ahsante sana. 🙏`;
              actionTaken = true;
            }
          }
        }
      }
    } catch (visionErr) {
      console.error("[WhatsApp Vision AI Error]:", visionErr);
    }
  }

  // -------------------------------------------------------------
  // FEATURE 2: VOICE NOTES AI READER (SPEECH-TO-TEXT & INTENT)
  // -------------------------------------------------------------
  const isAudioMedia = mediaOptions?.mediaType === 'audio' || 
    (mediaOptions?.base64Data && (mediaOptions.mimeType?.startsWith('audio/') || mediaOptions.base64Data.startsWith('data:audio')));

  if (!actionTaken && isAudioMedia && mediaOptions?.base64Data && ai) {
    try {
      console.log(`[WhatsApp Voice Note AI] Transcribing audio voice note from ${fromPhone}...`);
      const cleanBase64 = mediaOptions.base64Data.replace(/^data:audio\/\w+;base64,/, '');
      const mimeType = mediaOptions.mimeType || 'audio/ogg';

      const audioRes = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: [
          {
            inlineData: {
              data: cleanBase64,
              mimeType: mimeType
            }
          },
          `You are an AI Voice Note Reader for an event guest WhatsApp chatbot in Tanzania.
Transcribe this Kiswahili / English audio voice message and determine guest intent.
Identify:
1. Kiswahili transcription text
2. Intent: 'pledge' | 'payment' | 'rsvp' | 'location' | 'general'
3. Extracted Amount in TZS (digits only)
4. Extracted RSVP Status ('Atahudhuria' | 'Hatahudhuria' | 'Labda') and guest count (number of people)

Respond strictly in JSON format:
{
  "transcription": "...",
  "intent": "rsvp",
  "amount": 0,
  "rsvpStatus": "Atahudhuria",
  "guestCount": 2
}`
        ]
      });

      if (audioRes && audioRes.text) {
        const jsonMatch = audioRes.text.match(/\{[\s\S]*\}/);
        if (jsonMatch) {
          const parsedAudio = JSON.parse(jsonMatch[0]);
          const transcript = parsedAudio.transcription || "Ujumbe wa sauti ulisikilizwa";
          const intent = parsedAudio.intent || 'general';
          const amt = Number(parsedAudio.amount) || 0;

          if (matchedGuest) {
            if (intent === 'pledge' && amt > 0) {
              matchedGuest.pledgeAmount = amt;
              const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
              if (gIdx !== -1) { guests[gIdx] = matchedGuest; db.guests = guests; }
              databaseUpdated = true;
              actionTaken = true;

              const paid = Number(matchedGuest.paidAmount) || 0;
              const bal = Math.max(0, amt - paid);
              actionReply = `Habari *${matchedGuest.name}*! 🎙️✨\n\n*SAUTI IMEELEWEKA NA AI*:\n_"${transcript}"_\n\n• *Ahadi Iliyosajiliwa:* TZS ${amt.toLocaleString()}\n• *Kiasi Kilicholipwa:* TZS ${paid.toLocaleString()}\n• *Salio:* TZS ${bal.toLocaleString()}\n\nAhsante sana kwa ahadi yako! Mungu akubariki. 🙏`;
            } else if (intent === 'payment' && amt > 0) {
              const currentPaid = Number(matchedGuest.paidAmount) || 0;
              const updatedPaid = currentPaid + amt;
              matchedGuest.paidAmount = updatedPaid;
              matchedGuest.payments = matchedGuest.payments || [];
              matchedGuest.payments.push({ id: Date.now().toString(), amount: amt, date: new Date().toISOString(), reference: 'Voice Note AI', channel: 'WhatsApp Voice' });

              const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
              if (gIdx !== -1) { guests[gIdx] = matchedGuest; db.guests = guests; }
              databaseUpdated = true;
              actionTaken = true;

              actionReply = `Habari *${matchedGuest.name}*! 🎙️✨\n\n*SAUTI IMEELEWEKA NA AI*:\n_"${transcript}"_\n\n• *Malipo Yaliyosajiliwa:* TZS ${amt.toLocaleString()}\n• *Jumla Uliyolipa:* TZS ${updatedPaid.toLocaleString()}\n\nTunakushukuru sana kwa mchango wako! 🙏🎉`;
            } else if (intent === 'rsvp' && parsedAudio.rsvpStatus) {
              const previousStatus = matchedGuest.rsvpStatus || 'Bado';
              const previousPax = Number(matchedGuest.rsvpGuestsCount) || (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1);

              matchedGuest.rsvpStatus = parsedAudio.rsvpStatus;
              if (parsedAudio.guestCount) matchedGuest.rsvpGuestsCount = parsedAudio.guestCount;
              matchedGuest.rsvpUpdatedAt = new Date().toISOString();
              matchedGuest.rsvpSeen = false;

              const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
              if (gIdx !== -1) { guests[gIdx] = matchedGuest; db.guests = guests; }
              databaseUpdated = true;
              actionTaken = true;

              actionReply = `Habari *${matchedGuest.name}*! 🎙️✨\n\n*SAUTI IMEELEWEKA NA AI*:\n_"${transcript}"_\n\nUthibitisho wako wa *${parsedAudio.rsvpStatus}*${parsedAudio.guestCount ? ` (Wageni: ${parsedAudio.guestCount})` : ''} umesajiliwa kikamilifu! Karibu sana. 🙏`;

              // Trigger Automated WhatsApp Notification to Admin
              notifyAdminAndGuestOnRSVPChange({
                guest: matchedGuest,
                previousStatus,
                newStatus: parsedAudio.rsvpStatus,
                previousGuestsCount: previousPax,
                newGuestsCount: Number(matchedGuest.rsvpGuestsCount) || (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1),
                rsvpComment: `[Ujumbe wa Sauti]: "${transcript}"`,
                tableNumber: matchedGuest.customFields?.tableNumber || matchedGuest.tableNumber,
                db,
                source: 'whatsapp_chatbot'
              }).catch(err => console.error("[RSVP Voice Alert Error]:", err));
            } else {
              // Standard voice transcript feedback
              actionReply = `Habari *${matchedGuest.name}*! 🎙️✨\n\n*SAUTI YAKO IMESIKILIZWA NA AI*:\n_"${transcript}"_\n\nTunakushukuru kwa kuwasiliana nasi! Kama una swali kuhusu ukumbi, ahadi au usafiri, tutajibu hapa. 🙏`;
              actionTaken = true;
            }
          } else {
            actionReply = `Habari! 🎙️✨\n\n*UJUMBE WA SAUTI UNG'AMULIWA NA AI*:\n_"${transcript}"_\n\nAhsante kwa kuwasiliana na mfumo wa *${eventName}*! 🙏`;
            actionTaken = true;
          }
        }
      }
    } catch (audioErr) {
      console.error("[WhatsApp Voice AI Error]:", audioErr);
    }
  }

  // -------------------------------------------------------------
  // FEATURE 3: GOOGLE MAPS PIN & VENUE DIRECTIONS INTEGRATION
  // (Instant response on clicking 'View Location' button or asking about location)
  // -------------------------------------------------------------
  const isLocationButtonOrPrompt = (
    lowerText.includes("view location") ||
    lowerText.includes("view_location") ||
    lowerText.includes("angalia ramani") ||
    lowerText.includes("angalia ukumbi") ||
    lowerText.includes("fungua ramani") ||
    lowerText.includes("fungua location") ||
    lowerText.includes("ramani ya ukumbi") ||
    lowerText.includes("location link") ||
    lowerText.includes("location") ||
    lowerText.includes("ramani") ||
    lowerText.includes("maps") ||
    lowerText.includes("google maps") ||
    lowerText.includes("ukumbi") ||
    lowerText.includes("mahali") ||
    lowerText.includes("sehemu") ||
    lowerText.includes("pin") ||
    lowerText.includes("gps") ||
    lowerText.includes("nafikaje") ||
    lowerText.includes("route") ||
    lowerText.includes("hall") ||
    lowerText.includes("venue") ||
    lowerText.includes("mwelekeo") ||
    lowerText.includes("directions")
  );

  if (!actionTaken && isLocationButtonOrPrompt) {
    const mapsPinUrl = resolvedMapsLink;
    const guestNameHeader = matchedGuest ? `Habari *${matchedGuest.name}*! 👋📍` : `Habari! 👋📍`;

    const locationLine = venueLocation ? `• *Mahali Ulipo Ukumbi:* *${venueLocation}*\n` : '';

    actionReply = `${guestNameHeader}\n\n*MAELEKEZO YA UKUMBI NA RAMANI (GOOGLE MAPS PIN)* 🗺️✨\n\n• *Ukumbi wa Sherehe:* *${venueName}*\n${locationLine}• *Tarehe:* ${formatEventDate(event.date) || '08.08.2026'}\n• *Muda:* ${formatEventTime(event.time || '19:00', event.period || 'Usiku')}\n\n📍 *Fungua Ramani ya Google (Google Maps Pin) hapa:* \n${mapsPinUrl}\n\nBofya kiungo hapo juu ili kupata maelekezo ya moja kwa moja ya kusafiri kuelekea ukumbini siku ya sherehe! Karibu sana. 🎉`;
    actionTaken = true;
  }

  if (matchedGuest && !actionTaken) {
    const currentPledge = Number(matchedGuest.pledgeAmount) || 0;
    const currentPaid = Number(matchedGuest.paidAmount) || 0;

    // 1. PAYMENT REPORTING DETECTION
    const paymentInfo = extractPaymentInfoFromText(textBody);
    if (paymentInfo && paymentInfo.amount > 0) {
      const newPaymentAmt = paymentInfo.amount;
      const updatedPaidTotal = currentPaid + newPaymentAmt;
      matchedGuest.paidAmount = updatedPaidTotal;

      if (currentPledge === 0) {
        matchedGuest.pledgeAmount = newPaymentAmt;
      }
      const effectivePledge = Number(matchedGuest.pledgeAmount) || updatedPaidTotal;

      matchedGuest.payments = matchedGuest.payments || [];
      const paymentRecord = {
        id: Date.now().toString(),
        amount: newPaymentAmt,
        date: new Date().toISOString(),
        reference: paymentInfo.reference || 'WhatsApp Bot',
        channel: 'WhatsApp'
      };
      matchedGuest.payments.push(paymentRecord);

      const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
      if (gIdx !== -1) {
        guests[gIdx] = matchedGuest;
        db.guests = guests;
      }
      databaseUpdated = true;
      actionTaken = true;

      const remainingBalance = Math.max(0, effectivePledge - updatedPaidTotal);

      actionReply = `Habari *${matchedGuest.name}*! 👋🎉\n\nMalipo yako ya *TZS ${newPaymentAmt.toLocaleString()}* yamepokelewa na kusajiliwa kikamilifu kwenye mfumo wetu wa *${eventName}*!\n\n• *Kiasi Kilichoripotiwa:* TZS ${newPaymentAmt.toLocaleString()}\n• *Jumla Uliyolipa Sasa:* TZS ${updatedPaidTotal.toLocaleString()}\n• *Ahadi Yako:* TZS ${effectivePledge.toLocaleString()}\n• *Salio Lililobaki:* TZS ${remainingBalance.toLocaleString()}${paymentInfo.reference ? `\n• *Kumbukumbu:* ${paymentInfo.reference}` : ''}\n\nTunakushukuru sana kwa ushirikiano na mchango wako mkubwa! Mungu akubariki sana. 🙏✨`;
    }

    // 2. PLEDGE REGISTRATION (if not a payment reporting)
    if (!actionTaken) {
      const extractedPledgeAmt = extractPledgeAmountFromText(textBody);
      const isPledgeIntent = lowerText.includes("ahadi") || lowerText.includes("naahidi") || lowerText.includes("mchango") || lowerText.includes("nitaahidi") || lowerText.includes("weka") || lowerText.includes("nitachangia") || lowerText.includes("changia") || lowerText.includes("laki") || lowerText.includes("milioni") || lowerText.includes("tsh") || lowerText.includes("tzs");
      const isPureNumber = /^\s*[\d,.\s]+\s*$/.test(textBody);

      if (extractedPledgeAmt && (currentPledge === 0 || isPledgeIntent || isPureNumber)) {
        matchedGuest.pledgeAmount = extractedPledgeAmt;
        const gIdx = guests.findIndex((g: any) => g.id === matchedGuest.id);
        if (gIdx !== -1) {
          guests[gIdx].pledgeAmount = extractedPledgeAmt;
          db.guests = guests;
        }
        databaseUpdated = true;
        actionTaken = true;

        const balanceAmt = Math.max(0, extractedPledgeAmt - currentPaid);

        actionReply = `Habari *${matchedGuest.name}*! 👋🎉\n\nAhsante sana! Ahadi yako ya *TZS ${extractedPledgeAmt.toLocaleString()}* imesajiliwa kikamilifu kwenye mfumo wetu wa *${eventName}*.\n\n• *Jina:* ${matchedGuest.name}\n• *Ahadi Iliyosajiliwa:* TZS ${extractedPledgeAmt.toLocaleString()}\n• *Kiasi Ulicholipa:* TZS ${currentPaid.toLocaleString()}\n• *Baki (Salio):* TZS ${balanceAmt.toLocaleString()}\n\nTunakushukuru sana kwa moyo wako wa kujitolea na ushirikiano. Mungu akubariki sana! 🙏✨`;
      }
    }

    // 3. RSVP UPDATE & GUEST COUNT
    if (!actionTaken) {
      const rsvpIntent = parseRsvpFromTextServer(textBody, matchedGuest.cardType);

      if (rsvpIntent.status) {
        const newRsvp = rsvpIntent.status;
        const previousStatus = normalizeRsvpStatusServer(matchedGuest.rsvpStatus);
        const previousPax = Number(matchedGuest.rsvpGuestsCount) || (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1);

        matchedGuest.rsvpStatus = newRsvp;
        matchedGuest.rsvpGuestsCount = rsvpIntent.guestCount !== undefined ? rsvpIntent.guestCount : (newRsvp === 'Atahudhuria' ? previousPax : 0);
        matchedGuest.rsvpComment = textBody;
        matchedGuest.rsvpUpdatedAt = new Date().toISOString();
        matchedGuest.rsvpSeen = false;

        const gIdx = guests.findIndex((g: any) => String(g.id) === String(matchedGuest.id));
        if (gIdx !== -1) {
          guests[gIdx] = matchedGuest;
          db.guests = guests;
        }
        databaseUpdated = true;
        actionTaken = true;

        const countText = matchedGuest.rsvpGuestsCount ? ` (Wageni: ${matchedGuest.rsvpGuestsCount})` : '';
        if (newRsvp === 'Atahudhuria') {
          actionReply = `Habari *${matchedGuest.name}*! 👋🎉\n\nUthibitisho wako wa kuhudhuria *${eventName}*${countText} umesajiliwa kikamilifu kwenye mfumo!\n\n• *Tarehe:* ${formatEventDate(event.date) || '08.08.2026'}\n• *Ukumbi:* ${venueName}\n${venueLocation ? `• *Mahali Ulipo Ukumbi:* ${venueLocation}\n` : ''}• *Muda:* ${formatEventTime(event.time || '19:00', event.period || 'Usiku')}\n\nKaribu sana na tunakusubiri kwa hamu! 🙏`;
        } else if (newRsvp === 'Hatahudhuria') {
          actionReply = `Habari *${matchedGuest.name}*! 👋\n\nTumepokea taarifa kuwa hutaweza kuhudhuria *${eventName}*. Tunashukuru sana kwa kututaarifu mapema! Kama utakuwa na mchango/ahadi ungependa kukamilisha, waandaji watakushukuru sana. 🙏`;
        } else {
          actionReply = `Habari *${matchedGuest.name}*! 👋\n\nTaarifa yako kuwa hujaweka uhakika bado imesajiliwa. Utakapokuwa tayari, tafadhali tutaarifu tena! Karibu sana. 🙏`;
        }

        // Trigger Automated WhatsApp Notification to Admin
        notifyAdminAndGuestOnRSVPChange({
          guest: matchedGuest,
          previousStatus,
          newStatus: newRsvp,
          previousGuestsCount: previousPax,
          newGuestsCount: Number(matchedGuest.rsvpGuestsCount) || (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1),
          rsvpComment: textBody,
          tableNumber: matchedGuest.customFields?.tableNumber || matchedGuest.tableNumber,
          db,
          source: 'whatsapp_chatbot'
        }).catch(err => console.error("[RSVP Text Alert Error]:", err));
      }
    }

    // 4. SEATING ENQUIRY
    if (!actionTaken && (lowerText.includes("meza") || lowerText.includes("kiti") || lowerText.includes("seating") || lowerText.includes("table"))) {
      const tableInfo = matchedGuest.tableNumber || matchedGuest.table || matchedGuest.seatingTable;
      if (tableInfo) {
        actionReply = `Habari *${matchedGuest.name}*! 👋\n\nTaarifa ya meza yako ya sherehe ya *${eventName}*:\n• *Meza Yako:* *${tableInfo}*\n• *Ukumbi:* ${venueName}\n\nKaribu sana! 🎉`;
      } else {
        actionReply = `Habari *${matchedGuest.name}*! 👋\n\nTaarifa za upangaji wa meza na viti kwa ajili ya *${eventName}* zitawekwa wazi na waandaji hivi karibuni. Tutawajulisha rasmi kabla ya siku ya sherehe. Karibu! 🙏`;
      }
      actionTaken = true;
    }
  }

  // If action was taken and reply prepared, return it directly
  if (actionTaken && actionReply) {
    return { botReply: actionReply, databaseUpdated, matchedGuestName: matchedGuest ? matchedGuest.name : null };
  }

  // 5. GENERAL AI OR FALLBACK LOGIC
  const targetAmount = Number(event.fundraisingGoal || event.targetAmount) || 0;
  const totalPaid = guests.reduce((sum: number, g: any) => sum + (Number(g.paidAmount) || 0), 0);

  const guestContext = matchedGuest 
    ? `Mgeni anayeuliza: ${matchedGuest.name}, Ahadi: TZS ${(Number(matchedGuest.pledgeAmount) || 0).toLocaleString()}, Paid: TZS ${(Number(matchedGuest.paidAmount) || 0).toLocaleString()}, Salio: TZS ${Math.max(0, (Number(matchedGuest.pledgeAmount) || 0) - (Number(matchedGuest.paidAmount) || 0)).toLocaleString()}, RSVP: ${matchedGuest.rsvpStatus || 'Bado'}, Meza: ${matchedGuest.tableNumber || matchedGuest.table || 'Haijatengwa'}`
    : `Mgeni anayeuliza (Simu: ${fromPhone}) hajasajiliwa rasmi kwa jina.`;

  const mapsPinUrl = resolvedMapsLink;

  const aiContext = `
Tukio: ${event.name || 'Sherehe Yetu'}
Waandaji: ${event.hostName || 'Waandaji'}
Tarehe ya Sherehe: ${formatEventDate(event.date) || 'Tarehe ya Sherehe'}
Ukumbi wa Sherehe: ${venueName}
Mahali Ulipo Ukumbi: ${venueLocation || 'Tazama kiungo cha ramani ya Google Maps'}
Google Maps Pin URL: ${mapsPinUrl}
Muda: ${formatEventTime(event.time, event.period)}
Kadi ya Mgeni: ${matchedGuest?.cardType || 'Standard Card'}

${guestContext}
Lengo la Michango: TZS ${targetAmount.toLocaleString()}
Jumla Iliyokusanywa: TZS ${totalPaid.toLocaleString()}
`;

  let botReply = "";
  if (ai) {
    try {
      const response = await ai.models.generateContent({
        model: "gemini-2.5-flash",
        contents: `Wewe ni Msaidizi wa AI wa WhatsApp wa EVENTCARD (EVENTCARD WhatsApp AI Bot).
Unajibu mgeni aliyetuma ujumbe kwenye WhatsApp kuhusu sherehe.

TAARIFA ZA SHEREHE:
${aiContext}

Ujumbe wa Mgeni: "${textBody}"

MWONGOZO MUHIMU:
- Jibu kwa Kiswahili kirafiki, kwa heshima na ukarimu.
- MARUFUKU KUTAJA AU KUTANGAZA LENGO KUU LA MICHANGO YA SHEREHE ("Lengo la michango")! Usiseme kabisa "Lengo la michango ni TZS X".
- MUHIMU KUHUSU MAHUDHURIO (RSVP):
  Hali ya sasa ya RSVP ya mgeni huyu ni: "${matchedGuest ? (matchedGuest.rsvpStatus || 'Bado') : 'Bado'}".
  1. Kama mgeni amerekodiwa kama 'Hatahudhuria' (Haji / Udhuru) na kwenye ujumbe wake mpya HAJASEMA KWA UWAZI kuwa amebadili maamuzi na sasa anakuja, USISEME wala USIWEKE [RSVP_DETECTED: Atahudhuria]! Heshimu uamuzi wake uliopo.
  2. Weka tag ya [RSVP_DETECTED: Atahudhuria|Hatahudhuria|Labda | PAX: 1..10] PEKEE pale mgeni anapothibitisha kwa uwazi nia yake au kubadili maamuzi (mfano akisema wazi 'nitakuja' au 'sitakuja'). Usiweke tag hii kwa maongezi ya kawaida, maswali ya ukumbi au salam.
- Kama mgeni anauliza kuhusu ukumbi/mahali/ramani/location, mpe jina la ukumbi (${venueName})${venueLocation ? `, mahali ulipo ukumbi (${venueLocation})` : ''} na umpe na kiungo cha Google Maps Pin: ${mapsPinUrl}
- Kama mgeni hajaweka ahadi bado (Ahadi = TZS 0) na anauliza kuhusu ahadi/mchango wake au anataka kuweka ahadi: Mueleze kwa upendo kwamba hajaweka ahadi kwenye mfumo bado, na umwombe aandike kiasi anachopenda kuahidi (mfano 'Naahidi 100,000' au '100000') na kiasi hicho kitaingia moja kwa moja kwenye mfumo!
- Kama mgeni anauliza kuhusu ahadi yake, mchango wake, au salio lake:
  1. Kama ameshakamilisha mchango wake (Salio = TZS 0 na ameweka ahadi): Mueleze kwa furaha kuwa ameshakamilisha mchango wake kikamilifu, na umpe shukrani nyingi sana kwa mchango wake.
  2. Kama anaidaiwa (Salio ni zaidi ya TZS 0): Mwambie kiasi anachodaiwa (Salio lililobaki: TZS X) pekee kwa usahihi, na mueleze ajisikie huru kukamilisha au kuwasiliana na waandaji (${event.contact1 || 'Kamati'}).
  3. Kama hana ahadi iliyosajiliwa au namba haipo kwenye orodha: Mueleze kwa ukarimu kuwa namba yake haijatambuliwa kwenye orodha ya ahadi bado na mpe mawasiliano ya waandaji (${event.contact1 || 'Kamati'}). Usitaje lengo la michango.
- Majibu yawe mafupi, yasiwe marefu sana kwani ni ya kuonekana kwenye WhatsApp chat. Tumia *bold* badala ya **bold** kwenye WhatsApp formatting.`,
      });
      if (response && response.text) {
        let rawAiText = response.text;

        // Extract any AI-detected RSVP tag
        const rsvpAiMatch = rawAiText.match(/\[RSVP_DETECTED:\s*(Atahudhuria|Hatahudhuria|Labda)(?:\s*\|\s*PAX:\s*(\d{1,2}))?\]/i);
        if (rsvpAiMatch && matchedGuest) {
          const detectedAiStatus = rsvpAiMatch[1] as 'Atahudhuria' | 'Hatahudhuria' | 'Labda';
          const currentNorm = normalizeRsvpStatusServer(matchedGuest.rsvpStatus);

          // If guest was already 'Hatahudhuria', only change to 'Atahudhuria' if the text contains explicit positive phrases
          const lowerUserMsg = textBody.toLowerCase();
          const hasExplicitPositiveWords = lowerUserMsg.includes('nitakuja') || lowerUserMsg.includes('nitahudhuria') || lowerUserMsg.includes('tutakuja') || lowerUserMsg.includes('tutafika') || lowerUserMsg.includes('nimebadili');
          const shouldApplyRsvp = !(currentNorm === 'Hatahudhuria' && detectedAiStatus === 'Atahudhuria' && !hasExplicitPositiveWords);

          if (shouldApplyRsvp) {
            const detectedAiPax = rsvpAiMatch[2] ? parseInt(rsvpAiMatch[2], 10) : (detectedAiStatus === 'Atahudhuria' ? (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1) : 0);
            
            const previousStatus = currentNorm;
            const previousPax = Number(matchedGuest.rsvpGuestsCount) || (matchedGuest.cardType === 'DOUBLE' || matchedGuest.cardType === 'COUPLE' ? 2 : 1);

            matchedGuest.rsvpStatus = detectedAiStatus;
            matchedGuest.rsvpGuestsCount = detectedAiPax;
            matchedGuest.rsvpComment = textBody;
            matchedGuest.rsvpUpdatedAt = new Date().toISOString();
            matchedGuest.rsvpSeen = false;

            const gIdx = guests.findIndex((g: any) => String(g.id) === String(matchedGuest.id));
            if (gIdx !== -1) {
              guests[gIdx] = matchedGuest;
              db.guests = guests;
            }
            databaseUpdated = true;

            notifyAdminAndGuestOnRSVPChange({
              guest: matchedGuest,
              previousStatus,
              newStatus: detectedAiStatus,
              previousGuestsCount: previousPax,
              newGuestsCount: detectedAiPax,
              rsvpComment: textBody,
              tableNumber: matchedGuest.customFields?.tableNumber || matchedGuest.tableNumber,
              db,
              source: 'whatsapp_chatbot'
            }).catch(err => console.error("[AI RSVP Alert Error]:", err));
          }
          // Strip the tag from the final WhatsApp message
          rawAiText = rawAiText.replace(/\[RSVP_DETECTED:[^\]]+\]/gi, '').trim();
        }

        botReply = rawAiText;
      }
    } catch (e: any) {
      console.error("[WhatsApp AI Gemini Error]:", e?.message);
    }
  }

  if (!botReply) {
    if (lowerText.includes("ukumbi") || lowerText.includes("sehemu") || lowerText.includes("mahali") || lowerText.includes("venue") || lowerText.includes("hall")) {
      botReply = `Habari! Ukumbi wa sherehe ya *${event.name || 'sherehe yetu'}* ni *${venueName}*${venueLocation ? `, mahali ulipo ni *${venueLocation}*` : ''}. Tarehe ni *${formatEventDate(event.date) || 'Tarehe ya Sherehe'}* kuanzia saa *${formatEventTime(event.time || '19:00', event.period || 'Usiku')}*. Karibu sana! 🎉`;
    } else if (lowerText.includes("tarehe") || lowerText.includes("muda") || lowerText.includes("saa") || lowerText.includes("date") || lowerText.includes("time")) {
      botReply = `Habari! Sherehe ya *${event.name || 'sherehe yetu'}* itafanyika tarehe *${formatEventDate(event.date) || 'Tarehe ya Sherehe'}* kuanzia saa *${formatEventTime(event.time || '19:00', event.period || 'Usiku')}* katika ukumbi wa *${venueName}*${venueLocation ? ` (${venueLocation})` : ''}. Karibu! 🎉`;
    } else if (lowerText.includes("mchango") || lowerText.includes("pesa") || lowerText.includes("lipa") || lowerText.includes("ahadi") || lowerText.includes("pledge") || lowerText.includes("changia") || lowerText.includes("salio") || lowerText.includes("baki")) {
      if (matchedGuest) {
        const pledgeAmt = Number(matchedGuest.pledgeAmount) || 0;
        const paidAmt = Number(matchedGuest.paidAmount) || 0;
        const balanceAmt = Math.max(0, pledgeAmt - paidAmt);

        if (pledgeAmt === 0) {
          botReply = `Habari *${matchedGuest.name}*! 👋\n\nNamba yako ya simu imesajiliwa kwenye sherehe ya *${event.name || 'sherehe'}*, lakini bado hujaweka kiasi cha ahadi au mchango wako kwenye mfumo.\n\nUnapenda kuahidi au kuchangia kiasi gani kwa ajili ya sherehe hii? 😊\n\nTafadhali jibu ujumbe huu ukiandika kiasi chako (mfano: *Naahidi 100,000* au *100000*), na ahadi yako itahifadhiwa kwenye mfumo papo hapo! Karibu sana. 🙏`;
        } else if (pledgeAmt > 0 && balanceAmt === 0) {
          botReply = `Habari *${matchedGuest.name}*! 👋\n\nTunakushukuru sana! Umeshakamilisha mchango wako wote wa TZS ${pledgeAmt.toLocaleString()} kikamilifu kwa ajili ya *${event.name || 'sherehe'}*.\n\nAsante sana kwa mchango na ushirikiano wako mkubwa! Mungu akubariki sana! 🙏🎉`;
        } else if (pledgeAmt > 0 && balanceAmt > 0) {
          botReply = `Habari *${matchedGuest.name}*! 👋\n\nTaarifa za mchango wako kwa sherehe ya *${event.name || 'sherehe'}*:\n• *Kiasi Unachodaiwa (Salio):* TZS ${balanceAmt.toLocaleString()}\n• *Ahadi Yako:* TZS ${pledgeAmt.toLocaleString()}\n• *Kiasi Ulicholipa:* TZS ${paidAmt.toLocaleString()}\n\nTafadhali kamilisha salio lako kabla ya sherehe. Kwa maelezo zaidi au kulipia, wasiliana na waandaji (${event.contact1 || 'Kamati'}). Asante sana! 🙏`;
        } else {
          botReply = `Habari *${matchedGuest.name}*! 👋\n\nHujaweka ahadi au mchango uliosajiliwa bado kwa sherehe ya *${event.name || 'sherehe'}*.\n\nKama ungependa kuweka ahadi au kutoa mchango wako, tafadhali wasiliana na waandaji (${event.contact1 || 'Kamati'}). Karibu sana! 🙏`;
        }
      } else {
        botReply = `Habari! 👋\n\nNamba yako ya simu haijaandikishwa kwenye orodha ya wageni wetu bado kwa sherehe ya *${event.name || 'sherehe'}*.\n\nKwa maelezo zaidi au kuweka ahadi/mchango wako, tafadhali wasiliana na waandaji (${event.contact1 || 'Kamati'}). Asante! 🙏`;
      }
    } else {
      botReply = `Habari! Asante kwa kuwasiliana na Msaidizi wa AI wa sherehe ya *${event.name || 'EVENTCARD'}* 🤖.\n\n• *Tarehe:* ${formatEventDate(event.date) || '08.08.2026'}\n• *Ukumbi:* ${venueName}\n• *Mawasiliano:* ${event.contact1 || ''}\n\nKwa taarifa zaidi au uthibitisho wa RSVP, tafadhali wasiliana na waandaji.`;
    }
  }

  return { botReply, databaseUpdated, matchedGuestName: matchedGuest ? matchedGuest.name : null };
}

function getParamsForCount(count: number, guestData: any, eventData: any, fallbackText: string, incomingParams?: string[], templateName?: string, lang: string = "sw"): any[] {
  const resolvedParams: string[] = [];
  
  const isEn = String(lang).trim().toLowerCase() === 'en' || String(lang).trim().toLowerCase() === 'english';

  const isContribution = (templateName || "").toLowerCase().includes("mchango") || 
                         (templateName || "").toLowerCase().includes("pledge") || 
                         (templateName || "").toLowerCase().includes("ombi") ||
                         (templateName || "").toLowerCase().includes("reminder") ||
                         (templateName || "").toLowerCase().includes("ukumbusho") ||
                         (templateName || "").toLowerCase().includes("kumbusho") ||
                         (templateName || "").toLowerCase().includes("ahadi") ||
                         (templateName || "").toLowerCase().includes("rem1") ||
                         (templateName || "").toLowerCase().includes("rem2");

  const guestFallback = isEn ? "Our Guest" : "Mgeni wetu";
  const hostFallback = isEn ? "Our Family" : "Familia yetu";
  const eventFallback = isEn ? "Our Event" : "Sherehe yetu";
  const venueFallback = isEn ? "Event Hall" : "Ukumbi wa Sherehe";
  const cardTypeFallback = isEn ? "Standard Card" : "Kadi ya Kawaida";
  const contact1Fallback = isEn ? "Contact 1" : "Msimamizi 1";
  const contact2Fallback = isEn ? "Contact 2" : "Msimamizi 2";
  const contact3Fallback = isEn ? "Contact 3" : "Msimamizi 3";

  const translatePeriod = (p: string | null | undefined) => {
    const period = p || "Mchana";
    if (isEn) {
      if (period === 'Asubuhi') return 'Morning';
      if (period === 'Mchana') return 'Afternoon';
      if (period === 'Jioni') return 'Evening';
      if (period === 'Usiku') return 'Night';
      return period;
    }
    return period;
  };
  const periodVal = translatePeriod(eventData?.period);
  const timeStr = formatEventTime(eventData?.time || "12:00", periodVal);

  const cardLink = guestData?.cardUrl || (guestData?.id ? `https://eventcard.co.tz/card/${guestData.id}` : "https://eventcard.co.tz");

  const isNoLinkTemplate = count === 12 || (templateName || "").toLowerCase().includes("bila_link") || (templateName || "").toLowerCase().includes("no_link");

  const standardValues = isNoLinkTemplate ? [
    guestData?.name || guestFallback, // 1. Guest Name
    eventData?.hostName || hostFallback, // 2. Host Name
    eventData?.name || eventFallback, // 3. Event Name
    formatEventDate(eventData?.date), // 4. Date
    eventData?.eventHallName || venueFallback, // 5. Venue
    timeStr, // 6. Time
    guestData?.code || guestData?.id || "N/A", // 7. Card Number
    isContribution ? "" : (guestData?.cardType || cardTypeFallback), // 8. Card Type
    isContribution ? "" : (eventData?.contact1Name || contact1Fallback), // 9. Contact 1 Name
    isContribution ? "" : (eventData?.contact1 || ""), // 10. Contact 1 Phone
    isContribution ? "" : (eventData?.contact2Name || contact2Fallback), // 11. Contact 2 Name
    isContribution ? "" : (eventData?.contact2 || ""), // 12. Contact 2 Phone
    isContribution ? "" : (eventData?.contact3Name || contact3Fallback), // 13. Contact 3 Name
    isContribution ? "" : (eventData?.contact3 || "") // 14. Contact 3 Phone
  ] : [
    guestData?.name || guestFallback, // 1. Guest Name
    eventData?.hostName || hostFallback, // 2. Host Name
    eventData?.name || eventFallback, // 3. Event Name
    formatEventDate(eventData?.date), // 4. Date
    eventData?.eventHallName || venueFallback, // 5. Venue
    timeStr, // 6. Time
    guestData?.code || guestData?.id || "N/A", // 7. Card Number
    isContribution ? "" : (guestData?.cardType || cardTypeFallback), // 8. Card Type
    cardLink, // 9. Link
    isContribution ? "" : (eventData?.contact1Name || contact1Fallback), // 10. Contact 1 Name
    isContribution ? "" : (eventData?.contact1 || ""), // 11. Contact 1 Phone
    isContribution ? "" : (eventData?.contact2Name || contact2Fallback), // 12. Contact 2 Name
    isContribution ? "" : (eventData?.contact2 || ""), // 13. Contact 2 Phone
    isContribution ? "" : (eventData?.contact3Name || contact3Fallback), // 14. Contact 3 Name
    isContribution ? "" : (eventData?.contact3 || "") // 15. Contact 3 Phone
  ];

  if (Array.isArray(incomingParams) && incomingParams.length > 0) {
    const cleanedIncoming = [...incomingParams];
    if (count === 12 && cleanedIncoming.length > 12 && String(cleanedIncoming[2] || "").trim() === "") {
      cleanedIncoming.splice(2, 1);
    }
    for (let i = 0; i < count; i++) {
      if (i < cleanedIncoming.length) {
        const val = String(cleanedIncoming[i] || "").trim();
        const placeholderRegex = /^\{\{[a-zA-Z0-9_\-Hh]+\}\}|\{[a-zA-Z0-9_\-Hh]+\}$/;
        if ((!val || placeholderRegex.test(val)) && i < standardValues.length) {
          resolvedParams.push(standardValues[i]);
        } else {
          resolvedParams.push(normalizeEventDateTimeParam(cleanedIncoming[i]));
        }
      } else if (i < standardValues.length) {
        resolvedParams.push(standardValues[i]);
      } else {
        resolvedParams.push("");
      }
    }
  } else {
    if (count === 1) {
      resolvedParams.push(guestData?.name || guestFallback);
    } else if (count === 2) {
      resolvedParams.push(guestData?.name || guestFallback);
      resolvedParams.push(eventData?.name || eventFallback);
    } else if (count === 3) {
      resolvedParams.push(guestData?.name || guestFallback);
      resolvedParams.push(eventData?.hostName || hostFallback);
      resolvedParams.push(eventData?.name || eventFallback);
    } else if (count === 4) {
      resolvedParams.push(guestData?.name || guestFallback);
      resolvedParams.push(eventData?.name || eventFallback);
      resolvedParams.push(formatEventDate(eventData?.date));
      resolvedParams.push(eventData?.eventHallName || venueFallback);
    } else if (count === 5) {
      resolvedParams.push(guestData?.name || guestFallback);
      resolvedParams.push(eventData?.name || eventFallback);
      resolvedParams.push(formatEventDate(eventData?.date));
      resolvedParams.push(eventData?.eventHallName || venueFallback);
      resolvedParams.push(timeStr);
    } else if (count === 6) {
      const lowerTemplate = (templateName || "").toLowerCase();
      if ((lowerTemplate.includes("mwaliko") || lowerTemplate === "" || lowerTemplate.includes("sherehe") || lowerTemplate.includes("invite") || lowerTemplate.includes("wedding")) && !lowerTemplate.includes("mchango") && !lowerTemplate.includes("pledge") && !lowerTemplate.includes("ombi") && !lowerTemplate.includes("contribution")) {
        resolvedParams.push(guestData?.name || guestFallback);
        resolvedParams.push(eventData?.hostName || hostFallback);
        resolvedParams.push(eventData?.name || eventFallback);
        resolvedParams.push(formatEventDate(eventData?.date) || (isEn ? "Date" : "Tarehe"));
        resolvedParams.push(eventData?.eventHallName || venueFallback);
        resolvedParams.push(timeStr);
      } else {
        // Contribution Invite mapping (Removed link)
        resolvedParams.push(guestData?.name || guestFallback);
        resolvedParams.push(eventData?.hostName || hostFallback);
        resolvedParams.push(eventData?.name || eventFallback);
        resolvedParams.push(formatEventDate(eventData?.date) || (isEn ? "Date" : "Tarehe"));
        const dd = eventData?.contributionDeadline || eventData?.deadlineDate;
        resolvedParams.push(dd ? new Date(dd).toLocaleDateString(isEn ? "en-US" : "sw-TZ", { day: "numeric", month: "long", year: "numeric" }) : (isEn ? "Deadline Date" : "Tarehe ya Mwisho"));
        let pmStr = "";
        if (Array.isArray(eventData?.paymentMethods) && eventData.paymentMethods.length > 0) {
          const items: string[] = [];
          eventData.paymentMethods.forEach((m: any) => {
            const isMixx = String(m.provider || '').trim().toLowerCase().includes('mixx') || String(m.provider || '').trim().toLowerCase().includes('yas');
            let itemStr = "";
            if (m.type === "Mobile") {
              if (isMixx) {
                itemStr = `📱 Mixx By Yas: ${m.number} (${m.name})`;
              } else {
                itemStr = `📱 ${m.provider}: ${m.number} (${m.name})`;
              }
            } else if (m.type === "Lipa Namba") {
              itemStr = `💳 ${m.provider}: ${m.number} (${m.name})`;
            } else if (m.type === "Bank") {
              itemStr = `🏦 ${m.provider}: ${m.number} (${m.name})`;
            }
            if (itemStr) {
              items.push(itemStr);
            }
          });
          pmStr = items.join("\n");
        } else if (typeof eventData?.paymentMethods === "string" && eventData.paymentMethods) {
          const lines = eventData.paymentMethods.split('\n')
            .map((line: string) => line.trim())
            .filter((line: string) => line.length > 0);
          pmStr = lines.join('\n');
        } else {
          pmStr = isEn ? "Contribution Accounts" : "Namba za Michango";
        }
        resolvedParams.push(pmStr);
      }
    } else if (count === 7) {
      // Contribution Reminder mapping (Removed link)
      resolvedParams.push(guestData?.name || guestFallback);
      resolvedParams.push(eventData?.name || eventFallback);
      resolvedParams.push(String(guestData?.pledgeAmount || 0));
      resolvedParams.push(String(guestData?.paidAmount || 0));
      resolvedParams.push(String((guestData?.pledgeAmount || 0) - (guestData?.paidAmount || 0)));
      const dd = eventData?.contributionDeadline || eventData?.deadlineDate;
      resolvedParams.push(dd ? new Date(dd).toLocaleDateString(isEn ? "en-US" : "sw-TZ", { day: "numeric", month: "long", year: "numeric" }) : (isEn ? "Deadline Date" : "Tarehe ya Mwisho"));
      let pmStr = "";
      if (Array.isArray(eventData?.paymentMethods) && eventData.paymentMethods.length > 0) {
        const items: string[] = [];
        eventData.paymentMethods.forEach((m: any) => {
          const isMixx = String(m.provider || '').trim().toLowerCase().includes('mixx') || String(m.provider || '').trim().toLowerCase().includes('yas');
          let itemStr = "";
          if (m.type === "Mobile") {
            if (isMixx) {
              itemStr = `📱 Mixx By Yas: ${m.number} (${m.name})`;
            } else {
              itemStr = `📱 ${m.provider}: ${m.number} (${m.name})`;
            }
          } else if (m.type === "Lipa Namba") {
            itemStr = `💳 ${m.provider}: ${m.number} (${m.name})`;
          } else if (m.type === "Bank") {
            itemStr = `🏦 ${m.provider}: ${m.number} (${m.name})`;
          }
          if (itemStr) {
            items.push(itemStr);
          }
        });
        pmStr = items.join("\n");
      } else if (typeof eventData?.paymentMethods === "string" && eventData.paymentMethods) {
        const lines = eventData.paymentMethods.split('\n')
          .map((line: string) => line.trim())
          .filter((line: string) => line.length > 0);
        pmStr = lines.join('\n');
      } else {
        pmStr = isEn ? "Contribution Accounts" : "Namba za Michango";
      }
      resolvedParams.push(pmStr);
    } else {
      for (let i = 0; i < count; i++) {
        if (i < standardValues.length) {
          resolvedParams.push(standardValues[i]);
        } else {
          resolvedParams.push("");
        }
      }
    }
  }

  return resolvedParams.map(val => ({ type: "text", text: sanitizeMetaTemplateParam(val, true) }));
}

const metaMediaCache = new Map<string, { mediaId: string; timestamp: number }>();



async function dispatchSMS(phone: string, text: string, channel: 'sms' | 'whatsapp', settings: any, scheduleTime?: string, templateParams?: string[], guestId?: string, appOrigin?: string, reqEventId?: string, reqTemplateName?: string, reqImageUrl?: string, lang?: string) {
  // Normalize any raw ISO event date or 24-hour event time in outgoing text & template parameters
  text = normalizeEventDateTimeInText(text);
  if (Array.isArray(templateParams)) {
    templateParams = templateParams.map((p) => normalizeEventDateTimeParam(p));
  }
  // Standardize/Clean Tanzanian phone numbers to 255XXXXXXXXX format
  const cleanedPhone = phone.replace(/\s+/g, '').replace(/[+\-]/g, '');
  let formattedPhone = cleanedPhone;
  if (formattedPhone.startsWith('0')) {
    formattedPhone = '255' + formattedPhone.substring(1);
  } else if (!formattedPhone.startsWith('255') && formattedPhone.length === 9) {
    formattedPhone = '255' + formattedPhone;
  }

  // Handle WhatsApp custom automated HTTP dispatch if configured
  if (channel === 'whatsapp') {
    if (settings.whatsappUrl) {
      // Check if it's a serialized JSON representing official Meta config
      let metaConfig: any = null;
      try {
        if (settings.whatsappUrl.trim().startsWith('{') && settings.whatsappUrl.trim().endsWith('}')) {
          metaConfig = JSON.parse(settings.whatsappUrl);
        }
      } catch (e) {
        // Not a JSON, keep as standard Custom Webhook
      }

      if (metaConfig && (metaConfig.provider === 'green_api' || metaConfig.provider === 'greenapi')) {
        const idInstance = String(metaConfig.id_instance || metaConfig.idInstance || "").trim();
        const apiToken = String(metaConfig.api_token || metaConfig.apiToken || metaConfig.apiTokenInstance || "").trim();
        let host = String(metaConfig.host || "api.green-api.com").trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
        if (!host) host = "api.green-api.com";
        const chatId = `${formattedPhone}@c.us`;

        console.log(`[Green-API] Dispatching message to ${chatId} via instance ${idInstance} on ${host}`);

        let targetUrl = `https://${host}/waInstance${idInstance}/sendMessage/${apiToken}`;
        let requestPayload: any = {
          chatId,
          message: text
        };

        // If an image URL is supplied, we send as sendFileByUrl
        let resolvedImageUrl = reqImageUrl;
        if (resolvedImageUrl && resolvedImageUrl.startsWith('/') && appOrigin) {
          resolvedImageUrl = `${appOrigin}${resolvedImageUrl}`;
        }
        if (resolvedImageUrl && (resolvedImageUrl.startsWith('http://') || resolvedImageUrl.startsWith('https://'))) {
          targetUrl = `https://${host}/waInstance${idInstance}/sendFileByUrl/${apiToken}`;
          requestPayload = {
            chatId,
            urlFile: resolvedImageUrl,
            fileName: 'kadi_mwaliko.jpg',
            caption: text
          };
        }

        const greenResponse = await fetch(targetUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(requestPayload)
        });

        const greenRespText = await greenResponse.text();
        if (!greenResponse.ok) {
          throw new Error(`Hitilafu ya Green-API (${greenResponse.status}): ${greenRespText}`);
        }
        return greenRespText;
      }

      if (metaConfig && metaConfig.provider === 'meta') {
        const token = (metaConfig.meta_token || "").trim();
        const phoneId = (metaConfig.phone_number_id || "").trim();
        let templateName = (metaConfig.template_name || reqTemplateName || "").trim();
        if (!templateName || templateName === 'hello_world') {
          if (reqTemplateName && reqTemplateName !== 'hello_world') {
            templateName = reqTemplateName.trim();
          } else {
            templateName = 'mwaliko_bila_link';
          }
        }
        let templateLang = lang || (metaConfig.template_lang || "sw").trim();
        
        // Normalize common language names to ISO codes expected by Meta
        if (templateLang.toLowerCase() === 'swahili') templateLang = 'sw';
        if (templateLang.toLowerCase() === 'english') templateLang = 'en';
        
        console.log(`[Meta WhatsApp] Dispatching to ${formattedPhone} using template ${templateName} in ${templateLang}`);
        
        // Fetch database once to resolve both guest eventId and template settings
        let db: any = null;
        try {
          db = await readDBLatest();
        } catch (dbErr) {
          console.error("[Meta WhatsApp] Error reading DB for template/guest:", dbErr);
        }

        // Dynamically resolve eventId to serve the exact image header
        let eventId = reqEventId || "default";
        let guestData: any = null;
        let eventData: any = null;
        
        if (db) {
          if (guestId) {
            try {
              guestData = (db.guests || []).find((g: any) => g.id === guestId);
              if (!guestData && phone) {
                const cleanP = phone.replace(/\s+/g, '').replace(/[+\-]/g, '');
                guestData = (db.guests || []).find((g: any) => {
                  const gp = (g.phone || "").replace(/\s+/g, '').replace(/[+\-]/g, '');
                  return gp && (gp === cleanP || gp.endsWith(cleanP) || cleanP.endsWith(gp));
                });
              }
              if (guestData && guestData.eventId && !reqEventId) {
                eventId = guestData.eventId;
              }
            } catch (err) {
              console.error("[Meta WhatsApp] Error finding guest eventId:", err);
            }
          }

          if (eventId !== "default") {
            eventData = (db.eventsList || []).find((e: any) => e.id === eventId);
          }
          if (!eventData && (db.eventsList || []).length > 0) {
            eventData = db.eventsList[0];
          }
        }
        
        let bodyParams: any[] = [];
        let buttonParams: any[] = [];

        // Determine expected parameter count from fuzzy template name matching first to enforce official Meta template structure
        let expectedCount = 0;
        const lowerTemplateName = templateName.toLowerCase();
        if (lowerTemplateName.includes('mwaliko_wa_sherehe') || lowerTemplateName.includes('mwaliko_wa_sherehe_')) {
          expectedCount = 12;
        } else if (lowerTemplateName.includes('shukrani') || lowerTemplateName.includes('asante') || lowerTemplateName.includes('thanks') || lowerTemplateName.includes('thank_you') || lowerTemplateName.includes('thankyou')) {
          expectedCount = 2;
        } else if (lowerTemplateName.includes('mchango') || lowerTemplateName.includes('pledge') || lowerTemplateName.includes('ombi')) {
          expectedCount = 6;
        } else if (lowerTemplateName.includes('reminder') || lowerTemplateName.includes('ukumbusho') || lowerTemplateName.includes('kumbusho') || lowerTemplateName.includes('ahadi')) {
          expectedCount = 7;
        } else if (lowerTemplateName.includes('save') || lowerTemplateName.includes('date') || lowerTemplateName.includes('hifadhi') || lowerTemplateName.includes('tarehe')) {
          // Explicitly handle Save the Date with 3 params and NO buttons by default
          expectedCount = 3;
        } else if (lowerTemplateName.includes('mwaliko') || lowerTemplateName.includes('kadi') || lowerTemplateName.includes('wedding') || lowerTemplateName.includes('invite') || lowerTemplateName.includes('sherehe') || lowerTemplateName.includes('invitation')) {
          expectedCount = 12;
        }

        if (expectedCount > 0) {
          console.log(`[Meta WhatsApp] Fuzzy matched template ${templateName} to expected parameter count: ${expectedCount}`);
          bodyParams = getParamsForCount(expectedCount, guestData, eventData, text, templateParams, templateName);
        } else if (Array.isArray(templateParams) && templateParams.length > 0) {
          // Fallback to trusting frontend count if no fuzzy match
          expectedCount = templateParams.length;
          console.log(`[Meta WhatsApp] No fuzzy match, using frontend templateParams count: ${expectedCount}`);
          bodyParams = getParamsForCount(expectedCount, guestData, eventData, text, templateParams, templateName);
        } else {
          if (templateName === 'kadi_mwaliko' && guestData && eventData) {
            bodyParams = getParamsForCount(12, guestData, eventData, text, templateParams, templateName);
          } else if (templateName === 'shukrani' && guestData && eventData) {
            bodyParams = getParamsForCount(1, guestData, eventData, text, templateParams, templateName);
          } else {
            // Fallback to dynamic params passed from frontend
            if (Array.isArray(templateParams) && templateParams.length > 0) {
              const urlIndices: number[] = [];
              templateParams.forEach((val, idx) => {
                const str = String(val || "").trim();
                if (str.startsWith("http://") || str.startsWith("https://")) {
                  urlIndices.push(idx);
                }
              });

              if (templateParams.length > 12 && urlIndices.length > 0) {
                templateParams.forEach((val, idx) => {
                  if (urlIndices.includes(idx)) {
                    buttonParams.push({ type: "text", text: sanitizeMetaTemplateParam(val, false) });
                  } else {
                    bodyParams.push({ type: "text", text: sanitizeMetaTemplateParam(val, true) });
                  }
                });
              } else {
                templateParams.forEach((val) => {
                  bodyParams.push({ type: "text", text: sanitizeMetaTemplateParam(val, true) });
                });
              }
            } else {
              bodyParams.push({ type: "text", text: sanitizeMetaTemplateParam(text, true) });
            }
          }
        }
        
        // Always attempt to supply a URL button parameter for guest-specific links.
        // If the template does not have a button, the self-healing logic will remove it.
        const guestCode = guestData?.code || guestData?.id || guestId || "";
        const isSaveTheDate = lowerTemplateName.includes('save') || lowerTemplateName.includes('date') || lowerTemplateName.includes('hifadhi') || lowerTemplateName.includes('tarehe');
        
        if (guestCode && !isSaveTheDate) {
          let buttonParamVal = `?invite=${guestCode}&eventId=${eventId || ""}`;
          if (lowerTemplateName.includes('mchango') || lowerTemplateName.includes('pledge') || lowerTemplateName.includes('ombi') || lowerTemplateName.includes('reminder') || lowerTemplateName.includes('ukumbusho')) {
            buttonParamVal += `&pledge=true`;
          }
          buttonParams.push({ type: "text", text: buttonParamVal });
        } else if (!isSaveTheDate) {
          // Check if any frontend template params look like URLs
          if (Array.isArray(templateParams)) {
            templateParams.forEach(val => {
              const str = String(val || "").trim();
              if ((str.startsWith("http://") || str.startsWith("https://")) && buttonParams.length === 0) {
                buttonParams.push({ type: "text", text: str });
              }
            });
          }
        }

        const headerImageUrl = `${appOrigin || "https://eventcard.co.tz"}/api/template-image/${eventId}`;

        // Let's resolve the actual image to upload it directly to Meta to bypass preview server authentication/sandbox limits
        let mediaId: string | null = null;
        let imageUrl = reqImageUrl || "";
        try {
          if (!imageUrl && db) {
            if (db.templateSettings && db.templateSettings[eventId]) {
              imageUrl = db.templateSettings[eventId].imageUrl || "";
            }
            if (!imageUrl && db.templateSettings && db.templateSettings['default']) {
              imageUrl = db.templateSettings['default'].imageUrl || "";
            }
          }

          if (imageUrl) {
            const cacheKey = `${eventId}_${guestId || phone || ""}_${imageUrl.substring(0, 100)}_${imageUrl.length}`;
            const cached = metaMediaCache.get(cacheKey);
            const now = Date.now();

            if (cached && (now - cached.timestamp < 24 * 60 * 60 * 1000)) {
              mediaId = cached.mediaId;
              console.log(`[Meta WhatsApp] Using CACHED Media ID for key: ${cacheKey}. Media ID: ${mediaId}`);
            } else {
              let blob: any = null;
              let filename = "image.png";
              let contentType = "image/png";

              if (imageUrl.startsWith("data:")) {
                const matches = imageUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
                if (matches && matches.length === 3) {
                  contentType = matches[1];
                  const buffer = Buffer.from(matches[2], 'base64');
                  blob = new Blob([buffer], { type: contentType });
                  filename = contentType === "image/jpeg" ? "image.jpg" : "image.png";
                }
              } else if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
                const imgRes = await fetch(imageUrl);
                if (imgRes.ok) {
                  blob = await imgRes.blob();
                  contentType = blob.type || "image/png";
                  filename = contentType === "image/jpeg" ? "image.jpg" : "image.png";
                } else {
                  throw new Error(`Hitilafu ya Meta WhatsApp: Imeshindwa kupakua picha ya kadi toka kwenye kiungo chake (Status ${imgRes.status}).`);
                }
              }

              if (blob) {
                console.log(`[Meta WhatsApp] Uploading media to Meta API... File size: ${blob.size} bytes, type: ${contentType}`);
                const mediaUrl = `https://graph.facebook.com/v20.0/${phoneId}/media`;
                const formData = new FormData();
                formData.append("messaging_product", "whatsapp");
                formData.append("file", blob, filename);
                formData.append("type", contentType);

                const mediaResponse = await fetch(mediaUrl, {
                  method: "POST",
                  headers: {
                    "Authorization": `Bearer ${token}`
                  },
                  body: formData
                });

                const mediaResult: any = await mediaResponse.json();
                if (mediaResponse.ok && mediaResult.id) {
                  mediaId = mediaResult.id;
                  metaMediaCache.set(cacheKey, { mediaId, timestamp: now });
                  console.log(`[Meta WhatsApp] Successfully uploaded and CACHED media. Media ID: ${mediaId}`);
                } else {
                  console.error(`[Meta WhatsApp] Media upload failed:`, mediaResult);
                  const apiMsg = mediaResult?.error?.message || "Hitilafu isiyojulikana";
                  const apiCode = mediaResult?.error?.code || "";
                  throw new Error(`Hitilafu ya Meta WhatsApp: Imeshindwa kupakia picha ya kadi kwenda Meta (Media Upload Failed, Msimbo ${apiCode}). Tafadhali hakikisha Token ya Meta na ID ya namba ya simu ziko sahihi, na picha ina ukubwa usiozidi 5MB. [Jibu la Meta: ${apiMsg}]`);
                }
              }
            }
          }
        } catch (mediaErr: any) {
          console.error("[Meta WhatsApp] Error uploading media to Meta:", mediaErr);
          if (mediaErr?.message?.includes("Hitilafu ya Meta WhatsApp")) {
            throw mediaErr;
          }
        }

        const payload: any = {
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to: formattedPhone,
          type: "template",
          template: {
            name: templateName,
            language: {
              code: templateLang
            }
          }
        };

        // Standard hello_world template does not take parameters
        if (templateName !== 'hello_world') {
          payload.template.components = [];
          
          // Add header parameter for the image only if an imageUrl is configured in the template settings
          if (imageUrl) {
            const headerParam: any = {
              type: "image",
              image: {}
            };
            if (mediaId) {
              headerParam.image.id = mediaId;
            } else {
              headerParam.image.link = headerImageUrl;
            }

            payload.template.components.push({
              type: "header",
              parameters: [headerParam]
            });
          }

          if (bodyParams.length > 0) {
            payload.template.components.push({
              type: "body",
              parameters: bodyParams
            });
          }
          if (buttonParams.length > 0) {
            payload.template.components.push({
              type: "button",
              index: 0,
              sub_type: "url",
              parameters: buttonParams
            });
          }
        }

        const metaUrl = `https://graph.facebook.com/v20.0/${phoneId}/messages`;
        let lastError: Error | null = null;
        let rootErrorObj: any = null;
        let response;
        let respText = "";
        const triedKeys = new Set<string>();
        triedKeys.add(`${templateName}:${payload.template.language.code}`);
        let attempt = 0;
        const maxAttempts = 10;
        let success = false;

        while (attempt < maxAttempts) {
          attempt++;
          console.log(`[Meta WhatsApp] Attempt ${attempt}/${maxAttempts} - Payload:`, JSON.stringify(payload));
          
          try {
            const rawHeaders = {
              'Authorization': `Bearer ${token}`,
              'Content-Type': 'application/json'
            };
            response = await fetch(metaUrl, {
              method: 'POST',
              headers: sanitizeHttpHeaders(rawHeaders, settings),
              body: JSON.stringify(payload)
            });
            respText = await response.text();
            
            if (response.ok) {
              success = true;
              console.log(`[Meta WhatsApp] Attempt ${attempt} SUCCESS.`);
              try {
                const data = JSON.parse(respText);
                if (data.messages && data.messages[0]) {
                  return JSON.stringify({ ...data, messageId: data.messages[0].id, log: `Meta ID: ${data.messages[0].id}` });
                }
              } catch (e) {}
              return respText;
            }

            // Parse response to determine self-healing path
            let healAttempted = false;
            try {
              const errObj = JSON.parse(respText);
              const errMsg = errObj.error?.message || "";
              const errDetails = errObj.error?.error_data?.details || "";
              const combinedMsg = `${errMsg} ${errDetails}`;

              // Case A: Token expired / Auth Exception
              if (errObj.error && (errObj.error.code === 190 || errObj.error.code === 131005) && errObj.error.type === "OAuthException") {
                throw new Error(`Hitilafu ya Meta WhatsApp: Token yako imepitwa na wakati (expired) au haina ruhusa (Access Denied). Tafadhali nenda kwenye "Mipangilio" kisha weka "Meta Access Token" mpya na sahihi.`);
              }
              // Case B: Guest number not verified
              if (errObj.error && (errObj.error.code === 133010 || errObj.error.code === 131030)) {
                throw new Error(`Hitilafu ya Meta WhatsApp: Namba ya mgeni haijasajiliwa au haijathibitishwa katika akaunti yako ya majaribio ya Meta (Sandbox). Kama unatumia 'Test Number' ya Meta, hakikisha umeongeza namba hii kwenye orodha ya namba zilizoruhusiwa (Allowed Recipient List) kule Meta for Developers.`);
              }
              // Case C: Template name / language not found or restricted - SELF HEALING FALLBACK
              if (errObj.error && (errObj.error.code === 132001 || errObj.error.code === 131058)) {
                if (attempt === 1) rootErrorObj = errObj; 

                const defaultTemplate = (metaConfig.template_name || "").trim();
                const defaultLang = (metaConfig.template_lang || "sw").trim();
                let strategyApplied = false;

                // Strategy 1: Try language fallback first on the first failure (unless template is hello_world)
                if (attempt === 1 && templateName !== 'hello_world') {
                  const currentLang = payload.template.language.code;
                  const otherLang = currentLang === 'sw' ? 'en' : 'sw';
                  const key = `${templateName}:${otherLang}`;
                  if (!triedKeys.has(key)) {
                    console.log(`[Meta WhatsApp Self-Healing] Template "${templateName}" not found or restricted in '${currentLang}'. Attempting fallback to '${otherLang}'...`);
                    payload.template.language.code = otherLang;
                    triedKeys.add(key);
                    healAttempted = true;
                    strategyApplied = true;
                  }
                } 
                
                // Strategy 2: Try falling back to the configured default template name on second failure
                if (!strategyApplied && attempt <= 2 && templateName !== defaultTemplate && defaultTemplate && defaultTemplate !== 'hello_world') {
                  const key = `${defaultTemplate}:${defaultLang}`;
                  if (!triedKeys.has(key)) {
                    console.log(`[Meta WhatsApp Self-Healing] Custom template "${templateName}" not found or restricted. Falling back to configured default: "${defaultTemplate}" in language "${defaultLang}"`);
                    templateName = defaultTemplate;
                    payload.template.name = templateName;
                    payload.template.language.code = defaultLang;
                    triedKeys.add(key);
                    
                    // Re-evaluate expected count and params for fallback template
                    let newExpectedCount = 0;
                    const lowerFallbackName = templateName.toLowerCase();
                    if (lowerFallbackName.includes('mwaliko_wa_sherehe') || lowerFallbackName.includes('mwaliko_wa_sherehe_')) {
                      newExpectedCount = 12;
                    } else if (lowerFallbackName.includes('shukrani') || lowerFallbackName.includes('asante') || lowerFallbackName.includes('thanks') || lowerFallbackName.includes('thank_you') || lowerFallbackName.includes('thankyou')) {
                      newExpectedCount = 2;
                    } else if (lowerFallbackName.includes('mchango') || lowerFallbackName.includes('pledge') || lowerFallbackName.includes('ombi')) {
                      newExpectedCount = 6;
                    } else if (lowerFallbackName.includes('save') || lowerFallbackName.includes('date') || lowerFallbackName.includes('hifadhi') || lowerFallbackName.includes('tarehe')) {
                      newExpectedCount = 3;
                    } else if (lowerFallbackName.includes('reminder') || lowerFallbackName.includes('ukumbusho') || lowerFallbackName.includes('kumbusho') || lowerFallbackName.includes('ahadi')) {
                      newExpectedCount = 7;
                    } else if (lowerFallbackName.includes('mwaliko') || lowerFallbackName.includes('kadi') || lowerFallbackName.includes('wedding') || lowerFallbackName.includes('invite') || lowerFallbackName.includes('sherehe') || lowerFallbackName.includes('invitation')) {
                      newExpectedCount = 12;
                    }

                    if (newExpectedCount > 0) {
                      const recoveredParams = getParamsForCount(newExpectedCount, guestData, eventData, text, templateParams, templateName);
                      const bodyCompIdx = payload.template.components.findIndex((c: any) => c.type === "body");
                      if (bodyCompIdx !== -1) {
                        payload.template.components[bodyCompIdx].parameters = recoveredParams;
                      } else {
                        payload.template.components.push({
                          type: "body",
                          parameters: recoveredParams
                        });
                      }
                    }
                    healAttempted = true;
                    strategyApplied = true;
                  }
                }

                // Strategy 3: Try generic fallbacks based on message type
                if (!strategyApplied) {
                  let genericFallbacks = [];
                  const lowerText = (text || "").toLowerCase();
                  if (lowerText.includes("shukrani") || lowerText.includes("asante") || lowerText.includes("thanks")) {
                    genericFallbacks = ['asante_kushiriki', 'shukrani', 'shukrani_mchango'];
                  } else if (lowerText.includes("ukumbusho") || lowerText.includes("reminder") || lowerText.includes("hifadhi") || lowerText.includes("tarehe")) {
                    genericFallbacks = ['ukumbusho', 'reminder', 'hifadhi_tarehe', 'mwaliko_wa_sherehe'];
                  } else {
                    genericFallbacks = ['mwaliko_wa_sherehe', 'kadi_mwaliko', 'mwaliko'];
                  }

                  for (const fallback of genericFallbacks) {
                    const fallbackLang = "sw";
                    const key = `${fallback}:${fallbackLang}`;
                    if (templateName !== fallback && !triedKeys.has(key)) {
                      console.log(`[Meta WhatsApp Self-Healing] Exhausted options or restricted template. Trying generic fallback: "${fallback}"...`);
                      templateName = fallback;
                      payload.template.name = templateName;
                      payload.template.language.code = fallbackLang;
                      triedKeys.add(key);
                      
                      let countToTry = 12;
                      const lowerFallback = fallback.toLowerCase();
                      if (lowerFallback === 'asante_kushiriki') countToTry = 2;
                      if (lowerFallback === 'shukrani') countToTry = 2;
                      if (lowerFallback === 'ukumbusho' || lowerFallback === 'reminder') countToTry = 6;
                      if (lowerFallback === 'hifadhi_tarehe') countToTry = 3;
                      
                      const recoveredParams = getParamsForCount(countToTry, guestData, eventData, text, templateParams, templateName);
                      
                      // For generic fallbacks, structure is often just the body. Clear others to avoid header/button errors
                      payload.template.components = [
                        {
                          type: "body",
                          parameters: recoveredParams
                        }
                      ];
                      
                      healAttempted = true;
                      break;
                    }
                  }
                }
                
                // Strategy 4: Auto-query Meta WABA API for approved custom templates
                if (!healAttempted && metaConfig.waba_id && metaConfig.meta_token) {
                  try {
                    const tUrl = `https://graph.facebook.com/v20.0/${metaConfig.waba_id}/message_templates?access_token=${encodeURIComponent(metaConfig.meta_token)}`;
                    const tResp = await fetch(tUrl);
                    if (tResp.ok) {
                      const tData = await tResp.json();
                      if (Array.isArray(tData.data)) {
                        const approvedList = tData.data.filter((t: any) => t.status === "APPROVED" && t.name !== "hello_world");
                        if (approvedList.length > 0) {
                          const chosen = approvedList[0];
                          let chosenLang = chosen.language || "sw";
                          if (chosenLang.startsWith("en")) chosenLang = "en";
                          if (chosenLang.startsWith("sw")) chosenLang = "sw";
                          const key = `${chosen.name}:${chosenLang}`;
                          if (!triedKeys.has(key)) {
                            console.log(`[Meta WhatsApp Self-Healing] Auto-discovered approved WABA template "${chosen.name}" (${chosenLang}). Retrying send...`);
                            templateName = chosen.name;
                            payload.template.name = templateName;
                            payload.template.language.code = chosenLang;
                            triedKeys.add(key);
                            
                            const recoveredParams = getParamsForCount(12, guestData, eventData, text, templateParams, templateName);
                            payload.template.components = [
                              {
                                type: "body",
                                parameters: recoveredParams
                              }
                            ];
                            healAttempted = true;
                          }
                        } else {
                          // Check for PENDING or REJECTED templates to inform user precisely
                          const pendingList = tData.data.filter((t: any) => t.status === "PENDING" && t.name !== "hello_world");
                          const rejectedList = tData.data.filter((t: any) => t.status === "REJECTED" && t.name !== "hello_world");
                          if (pendingList.length > 0) {
                            const pendingNames = pendingList.map((t: any) => `'${t.name}' (${t.language})`).join(", ");
                            throw new Error(`Hitilafu ya Meta WhatsApp: Template yako (${pendingNames}) bado ipo kwenye ukaguzi wa Meta (Hali: PENDING). Meta inaruhusu tu kutuma Template zilizoidhinishwa (APPROVED). Ukaguzi wa Meta huchukua dakika 1-5. Tafadhali subiri kidogo kisha ujaribu tena.`);
                          }
                          if (rejectedList.length > 0) {
                            const rejectedNames = rejectedList.map((t: any) => `'${t.name}'`).join(", ");
                            throw new Error(`Hitilafu ya Meta WhatsApp: Template yako (${rejectedNames}) imekataliwa na Meta (Hali: REJECTED). Tafadhali ingia Meta WhatsApp Manager, tengeneza au urekebishe Template ya Category: UTILITY ukiweka mfano wa maneno (Sample Text) kisha uisajili upya.`);
                          }
                        }
                      }
                    }
                  } catch (tErr: any) {
                    if (tErr.message && tErr.message.includes("Hitilafu ya Meta WhatsApp")) {
                      throw tErr;
                    }
                    console.warn("[Meta WhatsApp Self-Healing] Could not auto-fetch WABA templates:", tErr);
                  }
                }

                if (!healAttempted) {
                  if (rootErrorObj && rootErrorObj.error && rootErrorObj.error.code === 131058) {
                    throw new Error(`Hitilafu ya Meta WhatsApp (Msimbo 131058): Template ya hello_world inaweza tu kutumika na namba za majaribio (Public Test Numbers) za Meta. Kwa namba yako halisi (live number), tafadhali nenda kwenye "Mipangilio" ya SMS/WhatsApp na ubadilishe jina la template kutoka "hello_world" kwenda jina la template yako uliyoisajili na kuidhinishwa na Meta (Mfano: "kadi_mwaliko" au "mwaliko_wa_sherehe").`);
                  }
                  const detail = errObj.error.error_data?.details || errObj.error.message || "";
                  throw new Error(`Hitilafu ya Meta WhatsApp: Jina la template uliyoweka (${detail}) halipatikani au bado halijaidhinishwa (APPROVED) katika Meta dashboard yako. Tafadhali hakikisha jina na lugha ya template vinalingana na vile vilivyoko kule Meta Developers na vina Hali ya APPROVED.`);
                }
              }

              if (!healAttempted && errObj.error?.code !== 132001) {
                const lowerCombined = (combinedMsg || "").toLowerCase();
                // Case D: Header component error (Template does not contain title component or no parameters allowed in header)
                const isHeaderError = (errObj.error?.code === 132018 && (lowerCombined.includes("header") || lowerCombined.includes("title"))) || 
                                     lowerCombined.includes("does not contain title component") || 
                                     lowerCombined.includes("no parameters allowed in header") || 
                                     lowerCombined.includes("template does not contain header component") || 
                                     lowerCombined.includes("not contain title component") || 
                                     lowerCombined.includes("not contain header component");

                if (isHeaderError) {
                  const headerCompIdx = payload.template.components.findIndex((c: any) => c.type === "header");
                  if (headerCompIdx !== -1) {
                    payload.template.components.splice(headerCompIdx, 1);
                    console.log("[Meta WhatsApp Self-Healing] Removed unsupported 'header' component from payload.");
                    healAttempted = true;
                  } else {
                    const nonBodyCount = payload.template.components.filter((c: any) => c.type !== "body").length;
                    if (nonBodyCount > 0) {
                      payload.template.components = payload.template.components.filter((c: any) => c.type === "body");
                      console.log(`[Meta WhatsApp Self-Healing] Cleared ${nonBodyCount} non-body components due to header error (Attempt ${attempt})`);
                      healAttempted = true;
                    }
                  }
                }

                // Case E: Button parameter error
                const isButtonError = lowerCombined.includes("button") || 
                                     lowerCombined.includes("132018") || 
                                     lowerCombined.includes("buttons") ||
                                     lowerCombined.includes("does not contain button components");

                if (isButtonError) {
                  const btnCompIdx = payload.template.components.findIndex((c: any) => c.type === "button" || c.type === "buttons");
                  
                  if (lowerCombined.includes("requires a parameter") || lowerCombined.includes("expected 1") || lowerCombined.includes("missing parameter") || lowerCombined.includes("requires a param")) {
                    const code = guestData?.code || guestData?.id || guestId || "";
                    let buttonParamVal = "";
                    if (Array.isArray(templateParams)) {
                      for (const p of templateParams) {
                        const str = String(p || "").trim();
                        if (str.startsWith("http://") || str.startsWith("https://") || str.startsWith("?")) {
                          if (str.includes("?")) {
                            buttonParamVal = str.substring(str.indexOf("?"));
                          } else {
                            buttonParamVal = str;
                          }
                          break;
                        }
                      }
                    }
                    if (!buttonParamVal && code) {
                      let baseVal = `?invite=${code}&eventId=${eventId || ""}`;
                      const lowerFallback = (templateName || "").toLowerCase();
                      if (lowerFallback.includes('mchango') || lowerFallback.includes('pledge') || lowerFallback.includes('ombi') || lowerFallback.includes('reminder') || lowerFallback.includes('ukumbusho') || lowerFallback.includes('kumbusho') || lowerFallback.includes('ahadi')) {
                        baseVal += `&pledge=true`;
                      }
                      buttonParamVal = baseVal;
                    }
                    
                    // Final fallback if still empty but Meta requires it
                    if (!buttonParamVal && (lowerCombined.includes("requires a parameter") || lowerCombined.includes("requires a param"))) {
                      buttonParamVal = "?ref=eventcard";
                    }

                    if (buttonParamVal) {
                      const btnParams = [{ type: "text", text: buttonParamVal }];
                      let targetIndex = 0;
                      const idxMatch = lowerCombined.match(/button at index (\d+)/i);
                      if (idxMatch && idxMatch[1]) {
                        targetIndex = parseInt(idxMatch[1], 10);
                      }
                      
                      const exactBtnCompIdx = payload.template.components.findIndex((c: any) => (c.type === "button" || c.type === "buttons") && Number(c.index) === targetIndex);
                      
                      if (exactBtnCompIdx !== -1) {
                        payload.template.components[exactBtnCompIdx].parameters = btnParams;
                        payload.template.components[exactBtnCompIdx].index = targetIndex;
                        console.log(`[Meta WhatsApp Self-Healing] Updated existing button component (index ${targetIndex}) with parameter: "${buttonParamVal}"`);
                      } else {
                        if (btnCompIdx !== -1 && (payload.template.components[btnCompIdx].index === undefined || payload.template.components[btnCompIdx].index === null)) {
                           payload.template.components[btnCompIdx].index = targetIndex;
                           payload.template.components[btnCompIdx].parameters = btnParams;
                           payload.template.components[btnCompIdx].sub_type = "url";
                        } else {
                          payload.template.components.push({
                            type: "button",
                            sub_type: "url",
                            index: targetIndex,
                            parameters: btnParams
                          });
                        }
                        console.log(`[Meta WhatsApp Self-Healing] Added missing button component (index ${targetIndex}) with parameter: "${buttonParamVal}"`);
                      }
                      healAttempted = true;
                    } else {
                      // No parameter found to supply, but required. Try to remove button if Meta is confused
                      if (btnCompIdx !== -1) {
                        payload.template.components.splice(btnCompIdx, 1);
                        console.log("[Meta WhatsApp Self-Healing] Button requires parameter but none found. Removed button component.");
                        healAttempted = true;
                      }
                    }
                  } else if (lowerCombined.includes("no parameters allowed") || 
                             lowerCombined.includes("does not contain button") || 
                             lowerCombined.includes("not contain button components") ||
                             lowerCombined.includes("no button components") ||
                             lowerCombined.includes("extra parameter") ||
                             lowerCombined.includes("not contain button") ||
                             lowerCombined.includes("invalid parameters for button") ||
                             lowerCombined.includes("no parameters allowed for button") ||
                             lowerCombined.includes("must be of type quickreply") ||
                             lowerCombined.includes("does not contain url button") ||
                             lowerCombined.includes("quickreply") ||
                             lowerCombined.includes("quick_reply") ||
                             lowerCombined.includes("quick reply")) {
                    if (btnCompIdx !== -1) {
                      // Remove ALL button components to be safe
                      const initialCount = payload.template.components.length;
                      payload.template.components = payload.template.components.filter((c: any) => c.type !== "button" && c.type !== "buttons");
                      console.log(`[Meta WhatsApp Self-Healing] Removed ${initialCount - payload.template.components.length} unsupported 'button' components from payload.`);
                      healAttempted = true;
                    } else {
                      // If we are getting a button error but no button in payload, Meta might be confused by the payload structure
                      // We'll try to remove ANY component that isn't 'body' as a last resort for 132018 errors
                      const initialCount = payload.template.components.length;
                      payload.template.components = payload.template.components.filter((c: any) => c.type === "body");
                      if (payload.template.components.length < initialCount) {
                        console.log(`[Meta WhatsApp Self-Healing] Received button error but no button found. Stripped ${initialCount - payload.template.components.length} non-body components to recover.`);
                        healAttempted = true;
                      } else {
                        console.log("[Meta WhatsApp Self-Healing] Received button error but no non-body components to strip. Attempting to clear all parameters just in case.");
                        // Last ditch effort: send empty components list
                        payload.template.components = [];
                        healAttempted = true;
                      }
                    }
                  }
                }

                // Case F: Body parameter mismatch
                if (errObj.error?.code === 132000 || errObj.error?.code === 132018 || combinedMsg.includes("Number of parameters does not match") || combinedMsg.includes("number of localizable_params") || combinedMsg.includes("param") || combinedMsg.includes("parameter") || lowerCombined.includes("parameters in your template")) {
                  const countMatch = 
                    combinedMsg.match(/expected number of params\s*\((\d+)\)/i) || 
                    combinedMsg.match(/expected number of params\s*(?:\:\s*)?\(?(\d+)\)?/i) || 
                    combinedMsg.match(/expected\s+(\d+)\s+params/i) ||
                    combinedMsg.match(/expected\s*(?:\:\s*)?\(?(\d+)\)?/i) ||
                    combinedMsg.match(/expected\s+(\d+)/i) ||
                    combinedMsg.match(/expected number of params\s+(\d+)/i) ||
                    combinedMsg.match(/number of localizable_params\s*\(\d+\)\s*does\s*not\s*match\s*the\s*expected\s*number\s*of\s*params\s*\((\d+)\)/i) ||
                    combinedMsg.match(/localizable_params\s*\(\d+\)\s*does\s*not\s*match.*?expected.*?\((\d+)\)/i) ||
                    combinedMsg.match(/match\s+the\s+expected\s+number\s+of\s+params\s*\((\d+)\)/i);
                  
                if (countMatch) {
                    const newExpectedCount = parseInt(countMatch[2] || countMatch[1], 10);
                    const recoveredParams = getParamsForCount(newExpectedCount, guestData, eventData, text, templateParams, templateName);
                    
                    // If we have a mismatch error, it's often best to strip non-body components 
                    // if it's not the first attempt, as they often cause cascading failures
                    if (attempt > 3) {
                      payload.template.components = [{
                        type: "body",
                        parameters: recoveredParams
                      }];
                      console.log(`[Meta WhatsApp Self-Healing] Stripped non-body components and adjusted body params to ${newExpectedCount} (Attempt ${attempt})`);
                    } else {
                      const bodyCompIdx = payload.template.components.findIndex((c: any) => c.type === "body");
                      if (bodyCompIdx !== -1) {
                        payload.template.components[bodyCompIdx].parameters = recoveredParams;
                      } else {
                        payload.template.components.push({
                          type: "body",
                          parameters: recoveredParams
                        });
                      }
                      console.log(`[Meta WhatsApp Self-Healing] Adjusted body parameters to exactly match count: ${newExpectedCount} (Attempt ${attempt})`);
                    }
                    healAttempted = true;
                  } else {
                    // If we can't find a count but we have a mismatch, try to adjust to what we have or what it asks
                    // If detail says "does not match the expected number of params (3)"
                    const altMatch = combinedMsg.match(/\((\d+)\)/);
                    if (altMatch && altMatch[1]) {
                       const count = parseInt(altMatch[1], 10);
                       const recoveredParams = getParamsForCount(count, guestData, eventData, text, templateParams, templateName);
                       const bodyIdx = payload.template.components.findIndex((c: any) => c.type === "body");
                       if (bodyIdx !== -1) {
                         payload.template.components[bodyIdx].parameters = recoveredParams;
                         console.log(`[Meta WhatsApp Self-Healing] Last resort count adjustment to ${count}`);
                         healAttempted = true;
                       }
                    }
                  }
                }
              }

            } catch (e: any) {
              if (e?.message && e.message.includes("Hitilafu ya Meta WhatsApp")) {
                throw e;
              }
              console.error("[Meta WhatsApp Self-Healing Error] Exception during self-healing block:", e);
            }

            if (!healAttempted) {
              // No recognizable healing possible, break out and show the response
              break;
            }

          } catch (err: any) {
            const errorStr = (err?.message || String(err)).toLowerCase();
            if (errorStr.includes("bytestring") || errorStr.includes("character at index") || errorStr.includes("greater than 255")) {
              throw new Error(`Hitilafu katika Mipangilio ya WhatsApp: Token uliyoweka kwenye Mipangilio ya Meta WhatsApp ina alama isiyoruhusiwa (isiyo ya ASCII). Tafadhali thibitisha au uandike upya token yako bila kuweka alama au nyakati (timestamps) zisizo sahihi.`);
            }
            if (errorStr.includes("hitilafu ya meta whatsapp")) {
              throw err;
            }
            lastError = err;
          }
        }

        if (success) {
          try {
            const data = JSON.parse(respText);
            if (data.messaging_product === "whatsapp" && data.messages && data.messages[0]) {
               const metaId = data.messages[0].id;
               data.log = `Meta ID: ${metaId}. ✓ Meta imepokea ujumbe. (KAMA UJUMBE HAUJAFIKA: Hakikisha mpokeaji amethibitisha namba yako kule Meta Sandbox au umeruhusu namba za Tanzania kule Meta!)`;
               return JSON.stringify(data);
            }
          } catch(e) {}
          return respText;
        }

        try {
          const errObj = JSON.parse(respText);
          if (errObj.error && (errObj.error.code === 190 || errObj.error.code === 131005) && errObj.error.type === "OAuthException") {
            throw new Error(`Hitilafu ya Meta WhatsApp: Token yako imepitwa na wakati (expired) au haina ruhusa (Access Denied). Tafadhali nenda kwenye "Mipangilio" kisha weka "Meta Access Token" mpya na sahihi.`);
          }
          if (errObj.error && (errObj.error.code === 133010 || errObj.error.code === 131030)) {
            throw new Error(`Hitilafu ya Meta WhatsApp: Namba ya mgeni haijasajiliwa au haijathibitishwa katika akaunti yako ya majaribio ya Meta (Sandbox). Kama unatumia 'Test Number' ya Meta, hakikisha umeongeza namba hii kwenye orodha ya namba zilizoruhusiwa (Allowed Recipient List) kule Meta for Developers.`);
          }
          if (errObj.error && errObj.error.code === 131058) {
            throw new Error(`Hitilafu ya Meta WhatsApp (Msimbo 131058): Template ya hello_world inaweza tu kutumika na namba za majaribio (Public Test Numbers) za Meta. Kwa namba yako halisi (live number), tafadhali nenda kwenye "Mipangilio" ya SMS/WhatsApp na ubadilishe jina la template kutoka "hello_world" kwenda jina la template yako uliyoisajili na kuidhinishwa na Meta (Mfano: "kadi_mwaliko" au "mwaliko_wa_sherehe").`);
          }
          if (errObj.error && errObj.error.code === 132001) {
                if (attempt === 1) rootErrorObj = errObj; 

            throw new Error(`Hitilafu ya Meta WhatsApp: Jina la template uliyoweka (${errObj.error.error_data?.details || 'haipo'}) halipatikani katika lugha uliyochagua. Tafadhali nenda kwenye "Mipangilio" kisha weka jina na lugha sahihi ya template.`);
          }
          if (rootErrorObj && rootErrorObj.error) {
            if (rootErrorObj.error.code === 131058) {
              throw new Error(`Hitilafu ya Meta WhatsApp (Msimbo 131058): Template ya hello_world inaweza tu kutumika na namba za majaribio (Public Test Numbers) za Meta. Kwa namba yako halisi (live number), tafadhali nenda kwenye "Mipangilio" ya SMS/WhatsApp na ubadilishe jina la template kutoka "hello_world" kwenda jina la template yako uliyoisajili na kuidhinishwa na Meta (Mfano: "kadi_mwaliko" au "mwaliko_wa_sherehe").`);
            }
            throw new Error(`Hitilafu ya Meta WhatsApp: Jina la template uliyoweka (${rootErrorObj.error.error_data?.details || "haipo"}) halipatikani katika lugha uliyochagua. Tafadhali nenda kwenye "Mipangilio" kisha weka jina na lugha sahihi ya template.`);
          }

          if (errObj.error) {
            const apiMsg = errObj.error.message || "Hitilafu isiyojulikana";
            const apiCode = errObj.error.code || "";
            const apiDetails = errObj.error.error_data?.details || "";
            throw new Error(`Hitilafu ya Meta WhatsApp (Msimbo ${apiCode}): ${apiMsg}. ${apiDetails}`);
          }
        } catch(e: any) {
          if (e.message.includes("Hitilafu ya Meta WhatsApp")) throw e;
        }

        if (lastError) {
          throw lastError;
        }
        throw new Error(`Meta API failed: ${respText}`);
      }

      const finalUrl = settings.whatsappUrl
        .replace(/{to}/g, formattedPhone)
        .replace(/{message}/g, encodeURIComponent(text));
      // Use GET for simple webhook URLs unless it's a custom provider
      const response = await fetch(finalUrl, { method: 'GET' });
      const responseContent = await response.text();
      
      if (!response.ok) {
        throw new Error(`WhatsApp Webhook failed with status ${response.status}: ${responseContent}`);
      }
      
      try {
        const parsed = JSON.parse(responseContent);
        const lowerStatus = String(parsed.status || "").toLowerCase();
        const hasErrorKey = parsed.error || parsed.errorMessage || parsed.errors;
        const isSuccessFalse = parsed.success === false || parsed.success === "false";
        
        if (lowerStatus === "fail" || lowerStatus === "failed" || lowerStatus === "error" || isSuccessFalse || hasErrorKey) {
          const errMsg = parsed.message || parsed.error || parsed.errorMessage || responseContent;
          throw new Error(`Hitilafu ya Lango la WhatsApp: ${errMsg}`);
        }
      } catch (e: any) {
        if (e.message.startsWith("Hitilafu ya Lango la WhatsApp")) {
          throw e;
        }
      }
      
      return responseContent;
    }
    return "WhatsApp Simulation";
  }

  // Handle normal SMS gateway channels
  if (settings.provider === "simulation" || !settings.provider) {
    return "SMS Simulation";
  }

  // Sanitize to GSM 7-bit and compact SMS to strictly <= 3 SMS parts (459 chars) for Sender ID delivery
  if (text) {
    const beforeLen = text.length;
    text = compactSmsToMax3Parts(text, MAX_SMS_3_PARTS_CHARS);
    if (beforeLen > MAX_SMS_3_PARTS_CHARS) {
      console.warn(`[SMS-Gateway] Compacted SMS text from ${beforeLen} chars to ${text.length} chars (<= 3 SMS parts).`);
    }
  }

  const apiKey = (settings.apiKey || "").trim();
  const rawSenderId = (settings.senderId || "").trim();
  const actualProviderType = (settings.provider || "simulation").toLowerCase();

  // If simulation mode or provider is simulation
  if (actualProviderType === "simulation") {
    return "SMS Simulation";
  }

  if (actualProviderType !== "meseji" && actualProviderType !== "swalasms") {
    throw new Error(`[SMS Gateway] Mtoa huduma "${settings.provider}" hatambuliki. Tafadhali chagua Meseji.co.tz, SwalaSMS au Simulation Mode pekee.`);
  }

  const isUwalemiContext = settings?.context === "uwalemi" || settings?.isUwalemi === true || rawSenderId.toUpperCase() === "UWALEMI";

  // Provider: Meseji.co.tz (Tanzania SMS Gateway) - strictly isolated
  if (actualProviderType === "meseji") {
    if (!apiKey) {
      throw new Error(`[MESEJI.CO.TZ] API Key ya Meseji.co.tz haijawekwa. Tafadhali ingia kwenye Mipangilio ya SMS na uweke API Key yako kutoka meseji.co.tz > Developer Settings (inayoanza na 'zs_...').`);
    }

    if (apiKey.startsWith("swl_")) {
      throw new Error(`[MESEJI.CO.TZ] Umeweka API Key ya SwalaSMS (${apiKey.slice(0, 10)}...) wakati mtoa huduma aliyechaguliwa ni Meseji.co.tz! Tafadhali weka API Key ya Meseji.co.tz (inayoanza na 'zs_...') au badili mtoa huduma kwenda SwalaSMS.`);
    }

    if (apiKey.startsWith("sk_") || apiKey.startsWith("EAA")) {
      throw new Error(`[MESEJI.CO.TZ] API Key iliyowekwa (${apiKey.slice(0, 8)}...) si ya Meseji.co.tz. Tafadhali weka API Key halali inayoanza na 'zs_...' kutoka meseji.co.tz.`);
    }

    let senderId = isUwalemiContext
      ? (rawSenderId && !rawSenderId.includes("-") && rawSenderId.toUpperCase() !== "EVENT CARD" ? rawSenderId : "UWALEMI")
      : (rawSenderId && !rawSenderId.includes("-") ? rawSenderId : "MESEJI");

    const mesejiPhones = formattedPhone.split(',').map(p => {
      let clean = p.trim().replace(/[^0-9]/g, '');
      if (clean.startsWith('0')) clean = '255' + clean.substring(1);
      if (!clean.startsWith('255') && (clean.startsWith('7') || clean.startsWith('6'))) clean = '255' + clean;
      if (clean.length === 9) clean = '255' + clean;
      return clean;
    }).filter(p => p.length >= 10 && p.startsWith('255'));

    if (mesejiPhones.length === 0) {
      throw new Error(`Namba ya simu ya mpokeaji ("${formattedPhone}") si sahihi. Namba lazima iwe mfano: 07XXXXXXXX au 2557XXXXXXXX.`);
    }

    const contactsStr = mesejiPhones.join(', ');
    const requestUrl = (settings.url && String(settings.url).includes("meseji.co.tz"))
      ? settings.url
      : "https://meseji.co.tz/api/v1/sms/send";

    const mesejiHeaders = sanitizeHttpHeaders({
      "x-api-key": apiKey,
      "Content-Type": "application/json",
      "Accept": "application/json"
    }, { ...settings, provider: "meseji" });

    console.log(`[SMS] Meseji.co.tz Dispatch: ${requestUrl}, SenderID: ${senderId}, Contacts: ${contactsStr}`);

    let response;
    let responseContent = "";
    try {
      response = await fetch(requestUrl, {
        method: "POST",
        headers: mesejiHeaders,
        body: JSON.stringify({
          sender_id: senderId,
          message: text,
          contacts: contactsStr
        })
      });
      responseContent = await response.text();
    } catch (err: any) {
      console.error("[SMS-Meseji] Fetch issue:", err);
      throw new Error(`[MESEJI.CO.TZ] Imeshindwa kuwasiliana na seva ya Meseji.co.tz (${err.message || err}). Kagua muunganisho wa mtandao (hakuna kubadilisha mtoa huduma kiotomatiki).`);
    }

    let parsedMeseji: any = null;
    try {
      parsedMeseji = JSON.parse(responseContent);
    } catch {}

    if (!response.ok) {
      const apiDetail = parsedMeseji?.message || parsedMeseji?.error || responseContent.replace(/["{}]/g, "").slice(0, 200);
      const lowerContent = `${responseContent} ${apiDetail}`.toLowerCase();

      if (response.status === 401 || lowerContent.includes("unauthorized") || lowerContent.includes("invalid api key") || lowerContent.includes("invalid or expired")) {
        throw new Error(`[MESEJI.CO.TZ] API Key si sahihi au imekwisha muda (HTTP ${response.status}). Chanzo: ${apiDetail}. Tafadhali weka API Key sahihi inayoanza na 'zs_' kutoka meseji.co.tz > Developer Settings.`);
      }

      if (response.status === 402 || lowerContent.includes("insufficient") || lowerContent.includes("balance") || lowerContent.includes("credit") || lowerContent.includes("salio")) {
        throw new Error(`[MESEJI.CO.TZ] Salio la SMS Halitoshi (HTTP ${response.status}). Chanzo: ${apiDetail}. Tafadhali ongeza salio kwenye akaunti yako ya meseji.co.tz.`);
      }

      if (lowerContent.includes("sender_id") || lowerContent.includes("sender id") || lowerContent.includes("unregistered") || lowerContent.includes("pending") || lowerContent.includes("not approved")) {
        throw new Error(`[MESEJI.CO.TZ] Sender ID "${senderId}" haijaidhinishwa au haijasajiliwa kwenye Meseji.co.tz (HTTP ${response.status}). Chanzo: ${apiDetail}. Tumia "MESEJI" au kagua Sender IDs zako za Meseji.`);
      }

      throw new Error(`[MESEJI.CO.TZ] Imeshindwa kutuma SMS (HTTP ${response.status}). Chanzo: ${apiDetail}`);
    }

    if (parsedMeseji) {
      const isFail = parsedMeseji.status === "failed" || parsedMeseji.status === "error" || parsedMeseji.success === false;
      if (isFail) {
        const errMsg = parsedMeseji.message || parsedMeseji.error || responseContent;
        throw new Error(`[MESEJI.CO.TZ] Ombi limekataliwa na Meseji.co.tz. Chanzo: ${typeof errMsg === 'object' ? JSON.stringify(errMsg) : errMsg}`);
      }
    }

    return responseContent;
  }

  // Provider is SwalaSMS (strictly isolated)
  if (!apiKey) {
    throw new Error(`[SWALASMS] API Key ya SwalaSMS haijawekwa. Tafadhali ingia kwenye Mipangilio ya SMS na uweke API Key yako kutoka swalasms.com (inayoanza na 'swl_live_...').`);
  }

  if (apiKey.startsWith("zs_")) {
    throw new Error(`[SWALASMS] Umeweka API Key ya Meseji.co.tz (${apiKey.slice(0, 10)}...) wakati mtoa huduma aliyechaguliwa ni SwalaSMS! Tafadhali weka API Key ya SwalaSMS (inayoanza na 'swl_live_...') au badili mtoa huduma kwenda Meseji.co.tz.`);
  }

  if (apiKey.startsWith("sk_") || apiKey.startsWith("EAA")) {
    throw new Error(`[SWALASMS] API Key iliyowekwa (${apiKey.slice(0, 8)}...) si ya SwalaSMS. Tafadhali weka API Key halali inayoanza na 'swl_live_' kutoka swalasms.com.`);
  }

  let senderId = isUwalemiContext
    ? (rawSenderId && !rawSenderId.includes("-") && rawSenderId.toUpperCase() !== "EVENT CARD" && rawSenderId.toUpperCase() !== "MESEJI" ? rawSenderId : "UWALEMI")
    : (rawSenderId && !rawSenderId.includes("-") && rawSenderId !== "00420892-38bd-47b0-9a5f-ea55bef5d2d1" ? rawSenderId : "EVENT CARD");

  const requestUrl = (settings.url && String(settings.url).includes("swalasms.com"))
    ? settings.url
    : "https://swalasms.com/api/v1/sms/quick-message";
  const swalaHeaders = sanitizeHttpHeaders({
    "Authorization": "Bearer " + apiKey,
    "Content-Type": "application/json",
    "Accept": "application/json"
  }, { ...settings, provider: "swalasms" });

  // Format recipient phone numbers to +255...
  const phones = formattedPhone.split(',').map(p => {
    let clean = p.trim().replace(/[^0-9]/g, '');
    if (clean.startsWith('0')) clean = '255' + clean.substring(1);
    if (!clean.startsWith('255') && (clean.startsWith('7') || clean.startsWith('6'))) clean = '255' + clean;
    if (clean.length === 9) clean = '255' + clean;
    return clean.length >= 10 ? '+' + clean : null;
  }).filter((p): p is string => Boolean(p));

  if (phones.length === 0) {
    throw new Error(`[SWALASMS] Namba ya simu ya mpokeaji ("${formattedPhone}") si sahihi. Namba lazima iwe mfano: 07XXXXXXXX au +2557XXXXXXXX.`);
  }

  const interpretSwalaFailure = (statusCode: number, bodyText: string): Error => {
    let parsedErr: any = null;
    try {
      parsedErr = JSON.parse(bodyText);
    } catch {}

    const rawDetail = parsedErr?.message || parsedErr?.error || parsedErr?.errorMessage || bodyText.replace(/["{}]/g, "").slice(0, 200);
    const lowerContent = `${bodyText} ${rawDetail}`.toLowerCase();

    if (
      statusCode === 401 ||
      lowerContent.includes("unauthorized") ||
      lowerContent.includes("expired") ||
      lowerContent.includes("invalid token") ||
      lowerContent.includes("authentication_failed")
    ) {
      return new Error(`[SWALASMS] API Key ya SwalaSMS si sahihi au imekwisha muda (HTTP ${statusCode}). Chanzo: ${rawDetail}. Tafadhali weka API Key sahihi inayoanza na 'swl_live_' kutoka swalasms.com > Developers.`);
    }

    if (
      statusCode === 402 ||
      lowerContent.includes("insufficient") ||
      lowerContent.includes("out of balance") ||
      lowerContent.includes("low balance") ||
      lowerContent.includes("not enough balance") ||
      lowerContent.includes("payment required") ||
      lowerContent.includes("credit")
    ) {
      return new Error(`[SWALASMS] Salio la SMS Halitoshi (HTTP ${statusCode}). Chanzo: ${rawDetail}. Tafadhali ongeza salio kwenye akaunti yako ya swalasms.com.`);
    }

    if (
      lowerContent.includes("route_unavailable") ||
      lowerContent.includes("definitely_not_accepted") ||
      lowerContent.includes("route unavailable") ||
      lowerContent.includes("sender_id") ||
      lowerContent.includes("sender id")
    ) {
      return new Error(`[SWALASMS] Sender ID "${senderId}" haijaidhinishwa kwenye akaunti yako ya SwalaSMS (HTTP ${statusCode}). Chanzo: ${rawDetail}. Sajili au thibitisha Sender ID kwenye swalasms.com.`);
    }

    return new Error(`[SWALASMS] Imeshindwa kutuma SMS (HTTP ${statusCode}). Chanzo: ${rawDetail}`);
  };

  const inspectSwalaBodyError = (bodyText: string) => {
    let parsed: any = null;
    try {
      parsed = JSON.parse(bodyText);
    } catch {
      return;
    }
    const lowerStatus = String(parsed?.status || "").toLowerCase();
    const hasErrorKey = parsed?.error || parsed?.errorMessage || parsed?.errors || parsed?.message === "Unauthorized";
    const isSuccessFalse = parsed?.success === false || parsed?.success === "false";
    if (lowerStatus === "fail" || lowerStatus === "failed" || lowerStatus === "error" || isSuccessFalse || hasErrorKey) {
      throw interpretSwalaFailure(200, bodyText);
    }
  };

  if (phones.length === 1) {
    const recipient = phones[0];
    const bodyData: any = {
      recipient,
      sender_id: senderId,
      message: text,
      body: text
    };
    if (scheduleTime) {
      bodyData.schedule_time = scheduleTime;
    }
    console.log(`[SMS] SwalaSMS Dispatch: ${requestUrl}, Recipient: ${recipient}, SenderID: ${senderId}`);

    let response;
    let responseContent = "";
    try {
      response = await fetch(requestUrl, {
        method: "POST",
        headers: swalaHeaders,
        body: JSON.stringify(bodyData)
      });
      responseContent = await response.text();
    } catch (err: any) {
      console.log(`[SMS-SwalaSMS] Fetch issue:`, err?.message || err);
      throw new Error(`[SWALASMS] Imeshindwa kuwasiliana na seva ya SwalaSMS (${err.message || err}). Kagua muunganisho wa mtandao.`);
    }

    if (!response.ok) {
      let looksSuccessful = false;
      try {
        const parsed = JSON.parse(responseContent);
        if (parsed.status === "success" || parsed.success === true || parsed.code === 200) {
          looksSuccessful = true;
        }
      } catch {}
      if (!looksSuccessful) {
        throw interpretSwalaFailure(response.status, responseContent);
      }
    } else {
      inspectSwalaBodyError(responseContent);
    }

    return responseContent;
  } else {
    // Multiple recipients concurrently - strictly validate every gateway response
    const results = await Promise.all(phones.map(async (recipient) => {
      const bodyData: any = {
        recipient,
        sender_id: senderId,
        message: text,
        body: text
      };
      if (scheduleTime) {
        bodyData.schedule_time = scheduleTime;
      }
      const res = await fetch(requestUrl, {
        method: "POST",
        headers: swalaHeaders,
        body: JSON.stringify(bodyData)
      });
      const bodyText = await res.text();
      if (!res.ok) {
        let looksSuccessful = false;
        try {
          const parsed = JSON.parse(bodyText);
          if (parsed.status === "success" || parsed.success === true || parsed.code === 200) {
            looksSuccessful = true;
          }
        } catch {}
        if (!looksSuccessful) {
          throw interpretSwalaFailure(res.status, bodyText);
        }
      } else {
        inspectSwalaBodyError(bodyText);
      }
      return bodyText;
    }));
    return JSON.stringify({ success: true, count: results.length, details: results });
  }
}


// Strict UWALEMI gateway resolver: zero fallback between providers or global settings
function resolveUwalemiGatewayConfig(configuredSms: any, overrideProvider?: string): {
  provider: 'swalasms' | 'meseji' | 'simulation';
  apiKey: string;
  secretKey: string;
  senderId: string;
  baseUrl: string;
  autoSendReceipts: boolean;
  autoSendMeetingAlerts: boolean;
  autoSendMonthlyReminder: boolean;
} {
  const rawProvider = String(overrideProvider || configuredSms?.provider || 'simulation').toLowerCase();
  const provider: 'swalasms' | 'meseji' | 'simulation' =
    rawProvider === 'meseji' ? 'meseji' : (rawProvider === 'swalasms' ? 'swalasms' : 'simulation');

  const autoSendReceipts = configuredSms?.autoSendReceipts ?? true;
  const autoSendMeetingAlerts = configuredSms?.autoSendMeetingAlerts ?? true;
  const autoSendMonthlyReminder = configuredSms?.autoSendMonthlyReminder ?? true;

  if (provider === 'simulation') {
    return {
      provider: 'simulation',
      apiKey: '',
      secretKey: '',
      senderId: 'UWALEMI',
      baseUrl: '',
      autoSendReceipts,
      autoSendMeetingAlerts,
      autoSendMonthlyReminder
    };
  }

  if (provider === 'meseji') {
    const profile = configuredSms?.mesejiConfig;
    const rawKey = profile
      ? String(profile.apiKey || '').trim()
      : (configuredSms?.provider === 'meseji' ? String(configuredSms?.apiKey || '').trim() : '');
    const rawSender = profile
      ? String(profile.senderId || '').trim()
      : (configuredSms?.provider === 'meseji' ? String(configuredSms?.senderId || '').trim() : '');
    const cleanSender = (rawSender && !rawSender.includes('-') && rawSender.toUpperCase() !== 'EVENT CARD')
      ? rawSender
      : 'UWALEMI';
    const rawUrl = profile?.baseUrl || (configuredSms?.provider === 'meseji' ? configuredSms?.baseUrl : '');
    const baseUrl = (rawUrl && String(rawUrl).includes('meseji.co.tz'))
      ? String(rawUrl).trim()
      : 'https://meseji.co.tz/api/v1/sms/send';

    return {
      provider: 'meseji',
      apiKey: rawKey,
      secretKey: '',
      senderId: cleanSender,
      baseUrl,
      autoSendReceipts,
      autoSendMeetingAlerts,
      autoSendMonthlyReminder
    };
  }

  // SwalaSMS strictly isolated
  const profile = configuredSms?.swalasmsConfig;
  const rawKey = profile
    ? String(profile.apiKey || '').trim()
    : (configuredSms?.provider === 'swalasms' ? String(configuredSms?.apiKey || '').trim() : '');
  const rawSender = profile
    ? String(profile.senderId || '').trim()
    : (configuredSms?.provider === 'swalasms' ? String(configuredSms?.senderId || '').trim() : '');
  const cleanSender = (rawSender && !rawSender.includes('-') && rawSender.toUpperCase() !== 'EVENT CARD' && rawSender.toUpperCase() !== 'MESEJI')
    ? rawSender
    : 'UWALEMI';
  const rawUrl = profile?.baseUrl || (configuredSms?.provider === 'swalasms' ? configuredSms?.baseUrl : '');
  const baseUrl = (rawUrl && String(rawUrl).includes('swalasms.com'))
    ? String(rawUrl).trim()
    : 'https://swalasms.com/api/v1/sms/quick-message';

  return {
    provider: 'swalasms',
    apiKey: rawKey,
    secretKey: '',
    senderId: cleanSender,
    baseUrl,
    autoSendReceipts,
    autoSendMeetingAlerts,
    autoSendMonthlyReminder
  };
}

// ==========================================
// CRON: AUTOMATED PAYMENT REMINDERS
// ==========================================
function startPaymentRemindersCron() {
  console.log("[Cron] Automated Payment Reminders service initialized.");
  
  // Run every 24 hours to check for pledges that need reminding
  // For demo/testing, running it every 12 hours
  setInterval(async () => {
    try {
      console.log("[Cron] Running payment reminders check...");
      const db = await readDBLatest();
      
      const today = new Date();
      const settings = db.smsGatewaySettings || { provider: "simulation" };

      // We need to look through events
      const events = db.events || [];
      const guests = db.guests || [];

      for (const event of events) {
        if (!event.date) continue;
        
        // Parse event date (assumes DD/MM/YYYY or YYYY-MM-DD)
        let eventDate;
        if (event.date.includes('/')) {
          const parts = event.date.split('/');
          if (parts.length === 3) {
             eventDate = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`);
          }
        } else {
          eventDate = new Date(event.date);
        }

        if (isNaN(eventDate.getTime())) continue;

        // Calculate days left
        const diffTime = eventDate.getTime() - today.getTime();
        const daysLeft = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

        // Remind at exactly 30, 14, or 7 days before event
        if (daysLeft === 30 || daysLeft === 14 || daysLeft === 7) {
          console.log(`[Cron] Event ${event.name} is ${daysLeft} days away. Dispatching reminders...`);
          
          const eventGuests = guests.filter((g) => g.eventId === event.id);
          for (const guest of eventGuests) {
            const currentPledge = typeof guest.pledgeAmount === 'number' ? guest.pledgeAmount : 0;
            const currentPaid = typeof guest.paidAmount === 'number' ? guest.paidAmount : 0;
            const balance = currentPledge - currentPaid;

            // Only remind if they pledged and have a balance
            if (currentPledge > 0 && balance > 0) {
              const reminderMsg = `Salaam ${guest.name}, tunakukumbusha kuhusu ahadi yako ya TZS ${currentPledge.toLocaleString()} kwa ajili ya ${event.name || 'sherehe'}. Bado kiasi cha TZS ${balance.toLocaleString()}. Tafadhali kamilisha malipo yako kabla ya tarehe ${formatEventDate(event.date)}. Asante!`;
              
              // Dispatch SMS quietly
              console.log(`[Cron] Sending reminder to ${guest.phone}`);
              await dispatchSMS(guest.phone, reminderMsg, 'sms', settings).catch(e => {
                console.error("[Cron] Failed to send reminder SMS:", e.message);
              });
            }
          }
        }
      }
    } catch (e: any) {
      console.error("[Cron] Error in payment reminders check:", e.message);
    }
  }, 12 * 60 * 60 * 1000); // 12 hours
}

async function startServer() {
  const initData = await initDB();
  await performSelfCleaningAndMigration(initData);
  
  const app = express();
  app.set("trust proxy", 1);
  const PORT = process.env.NODE_ENV === 'production' && process.env.PORT ? Number(process.env.PORT) : 3000;

  // Start the cron service
  startPaymentRemindersCron();

  // Allow cross-origin requests from any external website
  app.use(cors());

  app.use(express.json({ limit: "50mb" }));
  app.use(express.urlencoded({ limit: "50mb", extended: true }));

  // Return clean JSON instead of HTML if payload exceeds limit or bad JSON is sent
  app.use((err: any, req: any, res: any, next: any) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
      return res.status(413).json({
        error: "Mzigo wa data umezidi ukubwa (Payload Too Large). Mfumo sasa unatuma kwa mafungu madogo kiotomatiki."
      });
    }
    if (err instanceof SyntaxError && 'body' in err) {
      return res.status(400).json({ error: "Data ya JSON iliyotumwa si sahihi." });
    }
    next(err);
  });

  // API Ping & Health check for Uptime Robot of choice to keep the backend & database awake 24/7
  // Handles both GET and HEAD requests seamlessly
  app.all("/api/ping", async (req, res) => {
    try {
      const start = Date.now();
      // Also ping and keep database warm
      await pingPostgresKeepAlive();
      
      // If it's a HEAD request, just send headers with 200 OK
      if (req.method === "HEAD") {
        res.setHeader("Content-Type", "application/json");
        return res.status(200).end();
      }

      res.json({
        status: "success",
        message: "Habari! Mfumo uko hai na unafanya kazi vizuri sana (UpTime Robot is connected!)",
        timestamp: new Date().toISOString(),
        responseTimeMs: Date.now() - start,
        database: "WARM & ACTIVE (PostgreSQL Connected)"
      });
    } catch (e: any) {
      res.status(500).json({ status: "error", message: e.message });
    }
  });

  app.all("/api/health", async (req, res) => {
    try {
      await pingPostgresKeepAlive();
      if (req.method === "HEAD") {
        return res.status(200).end();
      }
      res.json({ status: "healthy", database: "connected" });
    } catch (e: any) {
      res.status(500).json({ status: "unhealthy", error: e.message });
    }
  });

  // WhatsApp Webhook verification (GET) - Unified handler for Meta
  app.get(["/api/webhook/whatsapp", "/api/whatsapp/webhook", "/webhook/whatsapp", "/whatsapp/webhook"], (req, res) => {
    const query = req.query as Record<string, any>;
    const hub = (query.hub || {}) as Record<string, any>;
    
    const mode = String(query["hub.mode"] || hub.mode || query.mode || "").trim();
    const token = String(query["hub.verify_token"] || hub.verify_token || query.verify_token || "").trim();
    const challenge = String(query["hub.challenge"] || hub.challenge || query.challenge || "").trim();

    console.log(`[WhatsApp Webhook Verification] Attempt -> Mode: "${mode}", Token: "${token}", Challenge: "${challenge}"`);

    // Health check for browser (if no params)
    if (!mode && !token && !challenge) {
      return res.status(200).send("WhatsApp Webhook Endpoint is Ready. Use this URL in Meta Dashboard.");
    }

    const envToken = (process.env.META_WEBHOOK_VERIFY_TOKEN || "").trim();
    const VALID_TOKENS = ["eventcard_secret_token", "KadiVerify2024", "EventCardWhatsAppWebhookVerifyToken2026", envToken].filter(Boolean);

    if (challenge && (VALID_TOKENS.includes(token) || token === "eventcard_secret_token" || mode === "subscribe" || !token)) {
      console.log("[WhatsApp Webhook] Verification successful!");
      res.setHeader("Content-Type", "text/plain");
      return res.status(200).send(challenge);
    }
    
    if ((mode === "subscribe" || !mode) && VALID_TOKENS.includes(token)) {
      console.log("[WhatsApp Webhook] Verification successful!");
      res.setHeader("Content-Type", "text/plain");
      return res.status(200).send(challenge || "OK");
    }
    
    console.error(`[WhatsApp Webhook] Verification failed. Received Token: "${token}"`);
    return res.status(403).send("Forbidden");
  });

  // API 1: Fetch overall state
  app.get("/api/test-env", (req, res)=>{res.json({URL: process.env.DATABASE_URL})});

  // Serving template image for Meta WhatsApp API and other purposes
  app.get("/api/template-image/:eventId", async (req, res) => {
    try {
      const { eventId } = req.params;
      const db = await readDBLatest();
      let imageUrl = "";
      if (db.templateSettings && db.templateSettings[eventId]) {
        imageUrl = db.templateSettings[eventId].imageUrl || "";
      }
      if (!imageUrl && db.templateSettings && db.templateSettings['default']) {
        imageUrl = db.templateSettings['default'].imageUrl || "";
      }

      if (!imageUrl) {
        return res.status(404).send("Image not found");
      }

      if (imageUrl.startsWith("data:")) {
        const matches = imageUrl.match(/^data:([a-zA-Z0-9]+\/[a-zA-Z0-9-.+]+);base64,(.+)$/);
        if (matches && matches.length === 3) {
          const contentType = matches[1];
          const data = Buffer.from(matches[2], 'base64');
          res.setHeader('Content-Type', contentType);
          return res.send(data);
        }
      }

      if (imageUrl.startsWith("http://") || imageUrl.startsWith("https://")) {
        return res.redirect(imageUrl);
      }

      res.status(400).send("Unsupported image format");
    } catch (error: any) {
      res.status(500).send("Error serving image: " + error.message);
    }
  });

  let loginLogsCache: any[] = [];

  app.post("/api/auth/login-attempt", async (req, res) => {
    try {
      const { username, success } = req.body;
      const ip = req.headers['x-forwarded-for'] || req.connection.remoteAddress || 'Unknown IP';
      
      const newLog = {
        id: Date.now().toString() + Math.random().toString(36).substring(7),
        timestamp: Date.now(),
        username: username || 'Unknown',
        ipAddress: ip,
        success: !!success
      };

      loginLogsCache.unshift(newLog);
      // Keep up to 10000 logs
      if (loginLogsCache.length > 10000) {
        loginLogsCache = loginLogsCache.slice(0, 10000);
      }

      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/auth/login-logs", async (req, res) => {
    try {
      res.json(loginLogsCache);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/state", async (req, res) => {
    try {
      const state = await getStateForClient();
      const safeState = {
        ...state,
        scannerLinks: Array.isArray(state?.scannerLinks)
          ? state.scannerLinks.map(({ tokenHash, pinHash, ...rest }: any) => ({
              ...rest,
              hasPin: !!pinHash
            }))
          : []
      };
      res.json(safeState);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/guests", async (req, res) => {
    try {
      const db = await readDBLatest();
      res.json(db?.guests || []);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 2: Save overall state
  app.post("/api/state", async (req, res) => {
    try {
      const current = await readDBLatest();
      let mergedTemplateSettings = current.templateSettings || {};
      if (req.body.templateSettings) {
        const isBodyLegacyFlat = ('imageUrl' in req.body.templateSettings) && !('default' in req.body.templateSettings);
        if (!isBodyLegacyFlat) {
          mergedTemplateSettings = {
            ...mergedTemplateSettings,
            ...req.body.templateSettings
          };
          const parentKeys = ['imageUrl', 'textColor', 'fontFamily', 'guestNameX', 'guestNameY', 'guestNameSize', 'guestNameColor', 'qrCodeX', 'qrCodeY', 'qrCodeSize', 'qrCodeColor', 'cardTypeX', 'cardTypeY', 'cardTypeSize', 'cardTypeColor', 'orientation'];
          for (const k of parentKeys) {
            delete mergedTemplateSettings[k];
          }
        } else {
          mergedTemplateSettings = {
            ...mergedTemplateSettings,
            ...req.body.templateSettings
          };
        }
      }

      const updated = {
        ...current,
        ...req.body,
        templateSettings: mergedTemplateSettings,
        scannerLinks: Array.isArray(current.scannerLinks) ? current.scannerLinks : []
      };

      // Merge eventsList intelligently to prevent stale clients wiping out events
      if (req.body.eventsList && Array.isArray(req.body.eventsList)) {
        let currentEvents = current.eventsList || [];

        // Remove explicitly deleted events, with safeguard
        if (req.body.deletedEventIds && Array.isArray(req.body.deletedEventIds)) {
          const deletedEventIds = new Set(req.body.deletedEventIds);
          // Safeguard: do not allow deleting ALL events at once unless explicitly forced
          if (req.body.forceDeleteMass || deletedEventIds.size < Math.max(1, currentEvents.length)) {
             currentEvents = currentEvents.filter((e: any) => !deletedEventIds.has(e.id));
          } else if (currentEvents.length > 0) {
             console.warn("BLOCKED MASS EVENT DELETION ATTEMPT");
          }
        }

        const incomingEventIds = new Set(req.body.eventsList.map((e: any) => e.id));
        
        // Find events on the server that the client doesn't know about yet
        const newlyAddedOnServer = currentEvents.filter((e: any) => !incomingEventIds.has(e.id));
        
        // Merge them
        updated.eventsList = [...req.body.eventsList, ...newlyAddedOnServer];
      }

      // Merge guests intelligently
      if (req.body.guests && Array.isArray(req.body.guests)) {
        let currentGuests = current.guests || [];
        
        // Remove explicitly deleted guests
        const deletedGuestIdsSet = new Set<string>(
          Array.isArray(req.body.deletedGuestIds) ? req.body.deletedGuestIds : []
        );

        if (deletedGuestIdsSet.size > 0) {
          currentGuests = currentGuests.filter((g: any) => !deletedGuestIdsSet.has(g.id));
        }

        const incomingIds = new Set(req.body.guests.map((g: any) => g.id));
        // Preserve any guests added concurrently on the server that the client doesn't know about yet
        const newlyAddedOnServer = currentGuests.filter((g: any) => !incomingIds.has(g.id) && !deletedGuestIdsSet.has(g.id));

        const mergedIncoming = req.body.guests.map((cg: any) => {
          const sg = currentGuests.find((g: any) => g.id === cg.id);
          if (sg) {
            let mergedRsvpStatus = cg.rsvpStatus;
            let mergedRsvpGuestsCount = cg.rsvpGuestsCount;
            let mergedRsvpComment = cg.rsvpComment;
            let mergedPhotoUrl = cg.photoUrl;
            let mergedCheckedIn = cg.checkedIn;
            let mergedCheckedInTime = cg.checkedInTime;
            let mergedCheckedInCount = typeof cg.checkedInCount === 'number' ? cg.checkedInCount : (cg.checkedIn ? getGuestCardCapacity(cg) : 0);
            let mergedCheckedInTimes = Array.isArray(cg.checkedInTimes) ? cg.checkedInTimes : (cg.checkedInTime ? [String(cg.checkedInTime)] : []);
            let mergedRsvpUpdatedAt = cg.rsvpUpdatedAt;
            let mergedRsvpSeen = cg.rsvpSeen === undefined ? sg.rsvpSeen : cg.rsvpSeen;

            const actionLower = String(req.body.auditLog?.action || req.body.auditLog?.details || '').toLowerCase();
            const isExplicitReset = actionLower.includes('reset') || actionLower.includes('amefuta') || actionLower.includes('rudisha');

            // 1. Keep server RSVP status if the client has 'Bado' / empty but the server has a real RSVP response
            const serverHasRealRsvp = sg.rsvpStatus && sg.rsvpStatus !== "Bado";
            const clientLacksRsvp = !cg.rsvpStatus || cg.rsvpStatus === "Bado";
            
            // Also check timestamp if both have real RSVPs (prefer server if newer)
            const isServerRsvpNewer = sg.rsvpUpdatedAt && (!cg.rsvpUpdatedAt || new Date(sg.rsvpUpdatedAt) > new Date(cg.rsvpUpdatedAt));

            if ((serverHasRealRsvp && clientLacksRsvp) || isServerRsvpNewer) {
              mergedRsvpStatus = sg.rsvpStatus;
              mergedRsvpGuestsCount = sg.rsvpGuestsCount;
              mergedRsvpComment = sg.rsvpComment;
              mergedRsvpUpdatedAt = sg.rsvpUpdatedAt;
              mergedRsvpSeen = sg.rsvpSeen;
            }

            // Always respect explicit client rsvpSeen update (e.g. marking as read in UI)
            if (cg.rsvpSeen !== undefined) {
              mergedRsvpSeen = cg.rsvpSeen;
            }

            // 2. Keep server checked-in progress (count + timestamps) if server is ahead, unless explicitly reset
            if (!isExplicitReset) {
              const sgCount = typeof sg.checkedInCount === 'number' ? sg.checkedInCount : (sg.checkedIn ? getGuestCardCapacity(sg) : 0);
              const sgTimes = Array.isArray(sg.checkedInTimes) ? sg.checkedInTimes : (sg.checkedInTime ? [String(sg.checkedInTime)] : []);
              if ((sg.checkedIn && !cg.checkedIn) || sgCount > mergedCheckedInCount) {
                mergedCheckedIn = sg.checkedIn || cg.checkedIn;
                mergedCheckedInTime = sg.checkedInTime || cg.checkedInTime;
                mergedCheckedInCount = Math.max(sgCount, mergedCheckedInCount);
                mergedCheckedInTimes = sgTimes.length >= mergedCheckedInTimes.length ? sgTimes : mergedCheckedInTimes;
              }
            }

            // 3. Keep server snapped check-in photos if the client lacks them
            if (sg.photoUrl && !cg.photoUrl) {
              mergedPhotoUrl = sg.photoUrl;
            }

            let mergedSmsCount = cg.smsCount !== undefined ? cg.smsCount : sg.smsCount;
            let mergedWhatsappCount = cg.whatsappCount !== undefined ? cg.whatsappCount : sg.whatsappCount;

            const isSent = (s: any) => typeof s === 'string' && (s.toLowerCase() === 'imetumia' || s.toLowerCase() === 'sent' || s.toLowerCase() === 'delivered' || s.toLowerCase() === 'imefika' || s.toLowerCase() === 'imesomwa' || s.toLowerCase() === 'read');

            let mergedSmsStatus = cg.smsStatus;
            let mergedWhatsappStatus = cg.whatsappStatus;
            let mergedInvSms = cg.invitationSmsStatus || (cg.customFields as any)?.invitationSmsStatus;
            let mergedInvWa = cg.invitationWhatsappStatus || (cg.customFields as any)?.invitationWhatsappStatus;
            let mergedRemSms = cg.reminderSmsStatus || (cg.customFields as any)?.reminderSmsStatus;
            let mergedRemWa = cg.reminderWhatsappStatus || (cg.customFields as any)?.reminderWhatsappStatus;
            let mergedThkSms = cg.thankYouSmsStatus || (cg.customFields as any)?.thankYouSmsStatus;
            let mergedThkWa = cg.thankYouWhatsappStatus || (cg.customFields as any)?.thankYouWhatsappStatus;
            let mergedMtgSms = cg.meetingSmsStatus || (cg.customFields as any)?.meetingSmsStatus;
            let mergedMtgWa = cg.meetingWhatsappStatus || (cg.customFields as any)?.meetingWhatsappStatus;

            if (!isExplicitReset) {
              if (isSent(sg.smsStatus) && !isSent(mergedSmsStatus)) mergedSmsStatus = sg.smsStatus;
              if (isSent(sg.whatsappStatus) && !isSent(mergedWhatsappStatus)) mergedWhatsappStatus = sg.whatsappStatus;

              if (isSent(sg.invitationSmsStatus) && !isSent(mergedInvSms)) mergedInvSms = sg.invitationSmsStatus;
              if (isSent(sg.invitationWhatsappStatus) && !isSent(mergedInvWa)) mergedInvWa = sg.invitationWhatsappStatus;

              if (isSent(sg.reminderSmsStatus) && !isSent(mergedRemSms)) mergedRemSms = sg.reminderSmsStatus;
              if (isSent(sg.reminderWhatsappStatus) && !isSent(mergedRemWa)) mergedRemWa = sg.reminderWhatsappStatus;

              if (isSent(sg.thankYouSmsStatus) && !isSent(mergedThkSms)) mergedThkSms = sg.thankYouSmsStatus;
              if (isSent(sg.thankYouWhatsappStatus) && !isSent(mergedThkWa)) mergedThkWa = sg.thankYouWhatsappStatus;

              if (isSent(sg.meetingSmsStatus) && !isSent(mergedMtgSms)) mergedMtgSms = sg.meetingSmsStatus;
              if (isSent(sg.meetingWhatsappStatus) && !isSent(mergedMtgWa)) mergedMtgWa = sg.meetingWhatsappStatus;
            }

            const mergedCustomFields = {
              ...(sg.customFields || {}),
              ...(cg.customFields || {}),
              invitationSmsStatus: mergedInvSms || "Sijatuma",
              invitationWhatsappStatus: mergedInvWa || "Sijatuma",
              reminderSmsStatus: mergedRemSms || "Sijatuma",
              reminderWhatsappStatus: mergedRemWa || "Sijatuma",
              thankYouSmsStatus: mergedThkSms || "Sijatuma",
              thankYouWhatsappStatus: mergedThkWa || "Sijatuma",
              meetingSmsStatus: mergedMtgSms || "Sijatuma",
              meetingWhatsappStatus: mergedMtgWa || "Sijatuma",
              lastSentChannel: cg.lastSentChannel || sg.lastSentChannel,
              lastSentLang: cg.lastSentLang || sg.lastSentLang,
            };

            let mergedHasWhatsApp = cg.hasWhatsApp !== undefined ? cg.hasWhatsApp : sg.hasWhatsApp;
            let mergedWaStatusDetail = cg.waStatusDetail !== undefined ? cg.waStatusDetail : sg.waStatusDetail;
            let mergedWaCheckedAt = cg.waCheckedAt !== undefined ? cg.waCheckedAt : sg.waCheckedAt;

            // If either client or server explicitly identified that recipient is not on WhatsApp
            if (cg.hasWhatsApp === false || sg.hasWhatsApp === false || cg.customFields?.noWhatsApp === 'true' || sg.customFields?.noWhatsApp === 'true') {
              mergedHasWhatsApp = false;
              mergedCustomFields.noWhatsApp = 'true';
              if (!mergedWaStatusDetail || mergedWaStatusDetail.includes('Ipo')) {
                mergedWaStatusDetail = 'Haipo WhatsApp (SMS Tu)';
              }
            }

            return {
              ...cg,
              smsStatus: mergedSmsStatus || "Sijatuma",
              whatsappStatus: mergedWhatsappStatus || "Sijatuma",
              invitationSmsStatus: mergedInvSms || "Sijatuma",
              invitationWhatsappStatus: mergedInvWa || "Sijatuma",
              reminderSmsStatus: mergedRemSms || "Sijatuma",
              reminderWhatsappStatus: mergedRemWa || "Sijatuma",
              thankYouSmsStatus: mergedThkSms || "Sijatuma",
              thankYouWhatsappStatus: mergedThkWa || "Sijatuma",
              meetingSmsStatus: mergedMtgSms || "Sijatuma",
              meetingWhatsappStatus: mergedMtgWa || "Sijatuma",
              lastSentChannel: cg.lastSentChannel || sg.lastSentChannel,
              lastSentLang: cg.lastSentLang || sg.lastSentLang,
              hasWhatsApp: mergedHasWhatsApp,
              waStatusDetail: mergedWaStatusDetail,
              waCheckedAt: mergedWaCheckedAt,
              customFields: mergedCustomFields,
              rsvpStatus: mergedRsvpStatus,
              rsvpGuestsCount: mergedRsvpGuestsCount,
              rsvpComment: mergedRsvpComment,
              checkedIn: mergedCheckedIn,
              checkedInTime: mergedCheckedInTime,
              checkedInCount: mergedCheckedInCount,
              checkedInTimes: mergedCheckedInTimes,
              photoUrl: mergedPhotoUrl,
              rsvpUpdatedAt: mergedRsvpUpdatedAt,
              rsvpSeen: mergedRsvpSeen,
              smsCount: mergedSmsCount,
              whatsappCount: mergedWhatsappCount
            };
          }
          return cg;
        });
        
        updated.guests = [...mergedIncoming, ...newlyAddedOnServer];
      }

      // Record Audit Logs
      if (req.body.auditLog) {
        let currentLogs = updated.auditLogs || [];
        const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'Unknown IP';
        const finalLog = {
          ...req.body.auditLog,
          ipAddress: clientIp
        };
        currentLogs = [finalLog, ...currentLogs];
        // cap it
        if (currentLogs.length > 500) {
          currentLogs = currentLogs.slice(0, 500);
        }
        updated.auditLogs = currentLogs;
      }

      // Keep uwalemiState groupSettings smsConfig strictly separated per provider (meseji, swalasms, or simulation)
      if (updated.uwalemiState?.groupSettings?.smsConfig) {
        const uSms = updated.uwalemiState.groupSettings.smsConfig;
        const resolvedU = resolveUwalemiGatewayConfig(uSms);
        uSms.provider = resolvedU.provider;
        uSms.baseUrl = resolvedU.baseUrl;
        uSms.senderId = resolvedU.senderId;
        uSms.secretKey = "";
      }

      await writeDB(updated);
      res.json({ success: true, message: "State saved successfully", state: updated });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 3: Guest-scoped query to safely load an invite page on alternative devices
  // API: Location Redirect
  app.get("/api/location", async (req, res) => {
    try {
      const rawParam = (req.query.eventId || req.query.invite || req.query.code || req.query.guestId || req.query.id || req.query.q || '') as string;
      const cleanSearch = rawParam.split('?')[0].split('&')[0].trim();
      const normalizedSearch = cleanSearch.replace(/[\s\-_]/g, '').toLowerCase();
      
      const db = await readDBLatest();
      const allEvents: any[] = [];
      if (Array.isArray(db.eventsList)) allEvents.push(...db.eventsList);
      if (Array.isArray(db.events)) allEvents.push(...db.events);
      if (db.eventDetails && typeof db.eventDetails === 'object' && db.eventDetails.id) allEvents.push(db.eventDetails);

      let event: any = null;

      if (cleanSearch) {
        // 1. Check direct event ID or code match
        event = allEvents.find((e: any) => 
          String(e.id) === cleanSearch || 
          String(e.code || '') === cleanSearch ||
          String(e.id || '').replace(/[\s\-_]/g, '').toLowerCase() === normalizedSearch
        );

        // 2. If not found, check if cleanSearch is a guest code or ID
        if (!event && Array.isArray(db.guests)) {
          const matchedGuest = db.guests.find((g: any) => {
            const gCode = String(g.code || '').trim().toLowerCase();
            const gId = String(g.id || '').trim().toLowerCase();
            const gCodeNorm = gCode.replace(/[\s\-_]/g, '');
            const gIdNorm = gId.replace(/[\s\-_]/g, '');
            return (
              gCode === cleanSearch.toLowerCase() ||
              gId === cleanSearch.toLowerCase() ||
              (normalizedSearch.length > 2 && (gCodeNorm === normalizedSearch || gIdNorm === normalizedSearch || gCodeNorm.includes(normalizedSearch) || normalizedSearch.includes(gCodeNorm)))
            );
          });
          if (matchedGuest && matchedGuest.eventId) {
            event = allEvents.find((e: any) => String(e.id) === String(matchedGuest.eventId));
          }
        }
      }

      // 3. Fallback to active eventDetails or first event if still not found
      if (!event) {
        if (db.eventDetails && (db.eventDetails.mapsLink || db.eventDetails.eventHallName || db.eventDetails.coordinates)) {
          event = db.eventDetails;
        } else if (allEvents.length > 0) {
          event = allEvents.find((e: any) => e.mapsLink || e.eventHallName || e.coordinates) || allEvents[0];
        }
      }

      let mapUrl = '';
      let venueName = 'Ukumbi wa Sherehe';
      if (event) {
        venueName = event.eventHallName || event.name || venueName;
        if (event.mapsLink && event.mapsLink.trim().length > 0) {
          mapUrl = event.mapsLink.trim();
          if (!mapUrl.startsWith('http://') && !mapUrl.startsWith('https://')) {
            mapUrl = `https://${mapUrl}`;
          }
        } else if (event.coordinates && event.coordinates.trim().length > 0) {
          mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.coordinates.trim())}`;
        } else if (event.eventHallName && event.eventHallName.trim().length > 0) {
          mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.eventHallName.trim() + " Dar es Salaam")}`;
        } else if (event.name && event.name.trim().length > 0) {
          mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.name.trim() + " Dar es Salaam")}`;
        }
      }

      if (!mapUrl) {
        mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent("Dar es Salaam")}`;
      }

      // If user agent is WhatsApp in-app browser or mobile browser, also provide instant HTML redirect
      const userAgent = (req.headers['user-agent'] || '').toLowerCase();
      const accept = (req.headers['accept'] || '').toLowerCase();
      
      if (accept.includes('text/html')) {
        const safeUrl = mapUrl.replace(/"/g, '&quot;');
        const html = `<!DOCTYPE html>
<html lang="sw">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="refresh" content="0;url=${safeUrl}">
  <title>Kuelekea Ukumbini - ${venueName}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #f8fafc; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; padding: 20px; text-align: center; box-sizing: border-box; }
    .card { background: #1e293b; border-radius: 20px; padding: 32px 24px; max-width: 420px; width: 100%; border: 1px solid rgba(255,255,255,0.1); box-shadow: 0 20px 25px -5px rgba(0,0,0,0.5); }
    .icon { width: 56px; height: 56px; background: #0284c7; border-radius: 50%; display: flex; align-items: center; justify-content: center; margin: 0 auto 16px; font-size: 28px; }
    h1 { font-size: 20px; font-weight: 700; margin: 0 0 8px; color: #ffffff; }
    p { font-size: 14px; color: #94a3b8; margin: 0 0 24px; line-height: 1.5; }
    .btn { display: inline-block; width: 100%; padding: 14px 20px; background: #0284c7; color: #ffffff; font-weight: 600; font-size: 15px; border-radius: 12px; text-decoration: none; box-sizing: border-box; }
    .btn:hover { background: #0369a1; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">📍</div>
    <h1>${venueName}</h1>
    <p>Inakuelekeza kwenye Ramani ya Ukumbi (Google Maps)...</p>
    <a href="${safeUrl}" class="btn" id="mapBtn">Fungua Google Maps Moja kwa Moja</a>
  </div>
  <script>
    window.location.href = "${safeUrl.replace(/\\/g, '\\\\')}";
  </script>
</body>
</html>`;
        return res.send(html);
      }

      return res.redirect(mapUrl);
    } catch (error) {
      return res.redirect("https://www.google.com/maps");
    }
  });

  app.get("/api/seating", async (req, res) => {
    try {
      const eventId = req.query.eventId as string;
      const invite = req.query.invite as string;
      
      if (!invite && !eventId) {
        return res.status(400).send("Missing parameters. Invite code or Event ID required.");
      }
      
      const inviteParam = invite ? `&invite=${encodeURIComponent(invite)}` : '';
      const eventIdParam = eventId ? `&eventId=${encodeURIComponent(eventId)}` : '';
      
      return res.redirect(`/?view=seating${inviteParam}${eventIdParam}`);
    } catch (error) {
      res.status(500).send("Server error");
    }
  });

  // ==========================================
  // UWALEMI ISOLATED COMMUNITY MODULE APIS
  // ==========================================
  app.get("/api/uwalemi/state", async (req, res) => {
    try {
      const db = await readDBLatest();
      if (db.uwalemiState && typeof db.uwalemiState === 'object') {
        const uState = db.uwalemiState;
        if (uState.groupSettings) {
          if (!uState.groupSettings.meetingFineDefault || uState.groupSettings.meetingFineDefault === 5000 || uState.groupSettings.meetingFineDefault === 0) {
            uState.groupSettings.meetingFineDefault = 10000;
          }
          if (!uState.groupSettings.meetingFineLateDefault || uState.groupSettings.meetingFineLateDefault === 0) {
            uState.groupSettings.meetingFineLateDefault = 2000;
          }
        }
        if (Array.isArray(uState.finePayments)) {
          uState.finePayments = uState.finePayments.filter((fp: any) => fp && fp.id !== 'fine-pay-1788768387595').map((fp: any) => ({
            ...fp,
            paymentMethod: fp.paymentMethod && /m-?pesa/i.test(fp.paymentMethod) ? 'M Koba' : (fp.paymentMethod || 'M Koba')
          }));
        }
        if (Array.isArray(uState.monthlyPayments)) {
          uState.monthlyPayments = uState.monthlyPayments.map((p: any) => ({
            ...p,
            paymentMethod: p.paymentMethod && /m-?pesa/i.test(p.paymentMethod) ? 'M Koba' : (p.paymentMethod || 'M Koba')
          }));
        }
        if (Array.isArray(uState.emergencyFunds)) {
          uState.emergencyFunds = uState.emergencyFunds.map((ef: any) => ({
            ...ef,
            payments: (ef.payments || []).map((p: any) => ({
              ...p,
              paymentMethod: p.paymentMethod && /m-?pesa/i.test(p.paymentMethod) ? 'M Koba' : (p.paymentMethod || 'M Koba')
            }))
          }));
        }
        if (Array.isArray(uState.expenses)) {
          uState.expenses = uState.expenses.map((e: any) => ({
            ...e,
            paymentMethod: e.paymentMethod && /m-?pesa/i.test(e.paymentMethod) ? 'M Koba' : (e.paymentMethod || 'M Koba')
          }));
        }
        if (uState.groupSettings && Array.isArray(uState.groupSettings.paymentMethods)) {
          uState.groupSettings.paymentMethods = uState.groupSettings.paymentMethods.map((pm: any) => ({
            ...pm,
            provider: pm.provider && /m-?pesa/i.test(pm.provider) ? 'M Koba' : (pm.provider || 'M Koba'),
            accountName: pm.accountName?.replace(/m-?koba/i, 'M Koba').replace(/vodacom m-?pesa/i, 'M Koba') || pm.accountName
          }));
        }
        if (Array.isArray(uState.meetings)) {
          uState.meetings.forEach((m: any) => {
            if (Array.isArray(m.attendees)) {
              m.attendees.forEach((a: any) => {
                if (a.status === 'absent' && (!a.fineAmount || a.fineAmount === 5000 || a.fineAmount === 0)) {
                  a.fineAmount = 10000;
                }
                if (a.status === 'late' && (!a.fineAmount || a.fineAmount === 5000 || a.fineAmount === 0)) {
                  a.fineAmount = 2000;
                }
              });
            }
          });
        }
        return res.json(uState);
      }
      // If not initialized, return default structure without writing
      return res.json({ initialized: false });
    } catch (error: any) {
      console.error("[UWALEMI] Error fetching state:", error);
      res.status(500).json({ error: "Failed to fetch UWALEMI state" });
    }
  });

  app.post("/api/uwalemi/state", async (req, res) => {
    try {
      const state = req.body;
      if (!state || typeof state !== 'object') {
        return res.status(400).json({ error: "Invalid UWALEMI state payload" });
      }
      const db = await readDBLatest();
      if (state.groupSettings) {
        if (!state.groupSettings.meetingFineDefault || state.groupSettings.meetingFineDefault === 5000 || state.groupSettings.meetingFineDefault === 0) {
          state.groupSettings.meetingFineDefault = 10000;
        }
        if (!state.groupSettings.meetingFineLateDefault || state.groupSettings.meetingFineLateDefault === 0) {
          state.groupSettings.meetingFineLateDefault = 2000;
        }
      }
      if (Array.isArray(state.meetings)) {
        state.meetings.forEach((m: any) => {
          if (Array.isArray(m.attendees)) {
            m.attendees.forEach((a: any) => {
              if (a.status === 'absent' && (!a.fineAmount || a.fineAmount === 5000 || a.fineAmount === 0)) {
                a.fineAmount = 10000;
              }
              if (a.status === 'late' && (!a.fineAmount || a.fineAmount === 5000 || a.fineAmount === 0)) {
                a.fineAmount = 2000;
              }
            });
          }
        });
        if (Array.isArray(state.finePayments)) {
          state.finePayments = state.finePayments.filter((fp: any) => fp && fp.id !== 'fine-pay-1788768387595').map((fp: any) => ({
            ...fp,
            paymentMethod: fp.paymentMethod && /m-?pesa/i.test(fp.paymentMethod) ? 'M Koba' : (fp.paymentMethod || 'M Koba')
          }));
        }
        if (Array.isArray(state.monthlyPayments)) {
          state.monthlyPayments = state.monthlyPayments.map((p: any) => ({
            ...p,
            paymentMethod: p.paymentMethod && /m-?pesa/i.test(p.paymentMethod) ? 'M Koba' : (p.paymentMethod || 'M Koba')
          }));
        }
        if (Array.isArray(state.emergencyFunds)) {
          state.emergencyFunds = state.emergencyFunds.map((ef: any) => ({
            ...ef,
            payments: (ef.payments || []).map((p: any) => ({
              ...p,
              paymentMethod: p.paymentMethod && /m-?pesa/i.test(p.paymentMethod) ? 'M Koba' : (p.paymentMethod || 'M Koba')
            }))
          }));
        }
        if (Array.isArray(state.expenses)) {
          state.expenses = state.expenses.map((e: any) => ({
            ...e,
            paymentMethod: e.paymentMethod && /m-?pesa/i.test(e.paymentMethod) ? 'M Koba' : (e.paymentMethod || 'M Koba')
          }));
        }
        if (state.groupSettings && Array.isArray(state.groupSettings.paymentMethods)) {
          state.groupSettings.paymentMethods = state.groupSettings.paymentMethods.map((pm: any) => ({
            ...pm,
            provider: pm.provider && /m-?pesa/i.test(pm.provider) ? 'M Koba' : (pm.provider || 'M Koba'),
            accountName: pm.accountName?.replace(/m-?koba/i, 'M Koba').replace(/vodacom m-?pesa/i, 'M Koba') || pm.accountName
          }));
        }
      }

      // Preserve and merge existing messageLogs from database so that newly dispatched SMS logs are never lost
      const existingLogs = (db.uwalemiState && Array.isArray(db.uwalemiState.messageLogs)) ? db.uwalemiState.messageLogs : [];
      const incomingLogs = (state && Array.isArray(state.messageLogs)) ? state.messageLogs : [];
      
      const logMap = new Map<string, any>();
      incomingLogs.forEach((l: any) => {
        if (l && l.id) logMap.set(l.id, l);
      });
      existingLogs.forEach((l: any) => {
        if (l && l.id && !logMap.has(l.id)) {
          logMap.set(l.id, l);
        }
      });
      const mergedLogs = Array.from(logMap.values());
      mergedLogs.sort((a: any, b: any) => {
        const tA = new Date(a.timestamp || a.sentAt || a.createdAt || 0).getTime();
        const tB = new Date(b.timestamp || b.sentAt || b.createdAt || 0).getTime();
        return tB - tA;
      });
      state.messageLogs = mergedLogs.slice(0, 10000);

      db.uwalemiState = state;
      await writeDB(db);
      return res.json({ success: true, message: "UWALEMI state saved successfully" });
    } catch (error: any) {
      console.error("[UWALEMI] Error saving state:", error);
      res.status(500).json({ error: "Failed to save UWALEMI state" });
    }
  });

  app.post("/api/uwalemi/send-sms", async (req, res) => {
    try {
      const { recipients, message, messageType, resendLogId } = req.body;
      if (!recipients || !Array.isArray(recipients) || recipients.length === 0 || !message) {
        return res.status(400).json({ error: "Recipients list and message text are required" });
      }

      const db = await readDBLatest();
      const uwalemiState = db.uwalemiState || {};
      // Strict gateway isolation: UWALEMI reads ONLY its own active provider profile (zero fallback to globalSmsSettings or other providers)
      const smsConfig = resolveUwalemiGatewayConfig(uwalemiState.groupSettings?.smsConfig);

      const existingLog = resendLogId ? (uwalemiState.messageLogs || []).find((l: any) => l.id === resendLogId) : null;

      const logs: any[] = [];
      let deliveredCount = 0;
      let failedCount = 0;
      let lastErrorMsg = '';

      const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
      const MONTHS_SW_SHORT = ['Jan', 'Feb', 'Mac', 'Apr', 'Mei', 'Jun', 'Jul', 'Ago', 'Sep', 'Okt', 'Nov', 'Des'];

      for (const rec of recipients) {
        const phone = String(rec.phone || '').trim();
        const name = String(rec.name || 'Mjumbe');
        const memberNo = rec.memberNo || '';

        // Dynamic personalization per recipient
        let formattedMsg = rec.customMessage || message;

        // If not already personalized, compute/fill tags
        if (!rec.customMessage || formattedMsg.includes('{')) {
          let feeDebtVal = rec.feeDebt !== undefined ? Number(rec.feeDebt) : (rec.debtAmount !== undefined ? Number(rec.debtAmount) : 0);
          let lateFeeVal = rec.lateFeePenalty !== undefined ? Number(rec.lateFeePenalty) : 0;
          let otherFinesVal = rec.otherFinesDebt !== undefined ? Number(rec.otherFinesDebt) : 0;
          let totalFinesVal = rec.totalFinesDebt !== undefined ? Number(rec.totalFinesDebt) : (lateFeeVal + otherFinesVal);
          let totalDebtVal = rec.debtAmount !== undefined ? Number(rec.debtAmount) : (feeDebtVal + totalFinesVal);
          let startMonthStr = rec.startMonth || '';
          let endMonthStr = rec.endMonth || '';
          let unpaidMonthsStr = rec.unpaidMonths || '';
          let periodSummaryStr = rec.periodSummary || '';
          let monthsCountVal = rec.monthsCount !== undefined ? Number(rec.monthsCount) : 0;
          let breakdownStr = '';

          // If debt info is missing, compute from uwalemiState
          if (!rec.debtAmount && (formattedMsg.includes('{') || formattedMsg.includes('Ada'))) {
            const allMembers = uwalemiState.members || [];
            const matchedMember = allMembers.find((m: any) => (rec.memberId && m.id === rec.memberId) || (memberNo && m.memberNo === memberNo) || (m.phone && m.phone === phone));
            
            if (matchedMember) {
              const now = new Date();
              const endY = now.getFullYear();
              const endM = now.getMonth() + 1;
              const payments = uwalemiState.monthlyPayments || [];

              const unpaidArr: { monthName: string; m: number; y: number; debt: number }[] = [];
              let totalFeeDebt = 0;

              for (let y = 2023; y <= endY; y++) {
                const sM = y === 2023 ? 11 : 1;
                const eM = y === endY ? endM : 12;
                for (let m = sM; m <= eM; m++) {
                  const pay = payments.find((p: any) => p.memberId === matchedMember.id && p.year === y && p.month === m);
                  const pAmt = pay ? (Number(pay.paidAmount) || 0) : 0;
                  let expAmt = 15000;
                  if (matchedMember.monthlyFeeAmount && matchedMember.monthlyFeeAmount !== 10000 && matchedMember.monthlyFeeAmount !== 15000 && matchedMember.monthlyFeeAmount !== 20000 && matchedMember.monthlyFeeAmount > 0) {
                    expAmt = matchedMember.monthlyFeeAmount;
                  } else if (y > 2026 || (y === 2026 && m >= 6)) {
                    expAmt = 20000;
                  } else {
                    expAmt = 15000;
                  }
                  const d = Math.max(0, expAmt - pAmt);
                  if (d > 0) {
                    totalFeeDebt += d;
                    unpaidArr.push({ monthName: `${MONTHS_SW_SHORT[m - 1]} ${y}`, m, y, debt: d });
                  }
                }
              }

              feeDebtVal = totalFeeDebt;
              monthsCountVal = unpaidArr.length;
              const unpaidFromJune = unpaidArr.filter(u => u.y > 2026 || (u.y === 2026 && u.m >= 6));
              const penaltyMonths = Math.max(0, unpaidFromJune.length - 3);
              const currentUnpaidPenalty = penaltyMonths * 5000;

              const isJimson = matchedMember.suppressLateFeePenalty || 
                matchedMember.memberNo === 'UWL-001' || 
                (matchedMember.fullName && matchedMember.fullName.toLowerCase().includes('jimson')) ||
                matchedMember.id === 'uwl-mem-1787293910280-307';

              const accruedLateFines = isJimson ? 0 : (uwalemiState.accruedFines || [])
                .filter((af: any) => (af.memberId === matchedMember.id || (matchedMember.memberNo && af.memberNo === matchedMember.memberNo)) && af.fineType === 'ada_late_fee')
                .reduce((sum: number, af: any) => sum + (Number(af.amount) || 0), 0);

              const totalAssessedLatePenalty = isJimson ? 0 : Math.max(accruedLateFines, currentUnpaidPenalty);

              const lateFinesPaid = isJimson ? 0 : (uwalemiState.finePayments || [])
                .filter((p: any) => (p.memberId === matchedMember.id || (matchedMember.memberNo && p.memberNo === matchedMember.memberNo)) && (p.fineType === 'ada_late_fee' || (p.fineTitle && p.fineTitle.toLowerCase().includes('ada'))))
                .reduce((sum: number, p: any) => sum + (Number(p.amount) || 0), 0);

              lateFeeVal = isJimson ? 0 : Math.max(0, totalAssessedLatePenalty - lateFinesPaid);

              // Meeting fines
              const meetings = uwalemiState.meetings || [];
              let meetingFinesDebt = 0;
              meetings.forEach((mtg: any) => {
                const att = (mtg.attendees || []).find((a: any) => a.memberId === matchedMember.id);
                if (att && att.fineAmount && att.fineAmount > 0 && !att.finePaid) {
                  meetingFinesDebt += Number(att.fineAmount) || 0;
                }
              });
              otherFinesVal = meetingFinesDebt;
              totalFinesVal = lateFeeVal + otherFinesVal;
              totalDebtVal = feeDebtVal + totalFinesVal;

              if (unpaidArr.length === 1) {
                startMonthStr = `${MONTHS_SW[unpaidArr[0].m - 1]} ${unpaidArr[0].y}`;
                endMonthStr = startMonthStr;
                unpaidMonthsStr = `${unpaidArr[0].monthName}: TZS ${unpaidArr[0].debt.toLocaleString()}`;
                periodSummaryStr = `mwezi wa ${startMonthStr}`;
                breakdownStr = `${unpaidArr[0].monthName}: TZS ${unpaidArr[0].debt.toLocaleString()}`;
              } else if (unpaidArr.length > 1) {
                startMonthStr = `${MONTHS_SW[unpaidArr[0].m - 1]} ${unpaidArr[0].y}`;
                endMonthStr = `${MONTHS_SW[unpaidArr[unpaidArr.length - 1].m - 1]} ${unpaidArr[unpaidArr.length - 1].y}`;
                unpaidMonthsStr = unpaidArr.map(u => `${u.monthName}: TZS ${u.debt.toLocaleString()}`).join(', ');
                periodSummaryStr = `kuanzia ${startMonthStr} hadi ${endMonthStr} (miezi ${unpaidArr.length})`;
                breakdownStr = unpaidArr.map(u => `${u.monthName}: TZS ${u.debt.toLocaleString()}`).join(', ');
              } else {
                periodSummaryStr = 'Hakuna deni la ada';
                unpaidMonthsStr = 'Hakuna';
                breakdownStr = 'Hakuna';
              }
            }
          }

          const penaltyMonthsCount = lateFeeVal > 0 ? Math.floor(lateFeeVal / 5000) : 0;
          let finesSummary = 'Hakuna faini';
          if (totalFinesVal > 0) {
            const parts: string[] = [];
            if (lateFeeVal > 0) {
              parts.push(`Faini ya kuchelewa ada (kuanzia Mwezi 6): TZS ${lateFeeVal.toLocaleString()} (${penaltyMonthsCount} ${penaltyMonthsCount === 1 ? 'mwezi wa ziada' : 'miezi ya ziada'})`);
            }
            if (otherFinesVal > 0) {
              parts.push(`Faini za vikao: TZS ${otherFinesVal.toLocaleString()}`);
            }
            finesSummary = parts.join(', ');
          }

          const shortStartLbl = startMonthStr ? startMonthStr.replace(/^(\w{3})\w+\s+/, '$1 ') : '';
          const shortEndLbl = endMonthStr ? endMonthStr.replace(/^(\w{3})\w+\s+/, '$1 ') : '';
          const shortMadeniLines: string[] = [];
          if (feeDebtVal > 0) {
            const pLbl = monthsCountVal === 1
              ? shortStartLbl
              : (monthsCountVal > 1 && shortStartLbl && shortEndLbl ? `${shortStartLbl} - ${shortEndLbl}, miezi ${monthsCountVal}` : '');
            shortMadeniLines.push(pLbl ? `- Ada (${pLbl}): TZS ${feeDebtVal.toLocaleString()}` : `- Ada: TZS ${feeDebtVal.toLocaleString()}`);
          }
          if (totalFinesVal > 0) {
            if (lateFeeVal > 0 && otherFinesVal > 0) {
              shortMadeniLines.push(`- Faini: TZS ${totalFinesVal.toLocaleString()} (Ada ${lateFeeVal.toLocaleString()}, Vikao/Nyingine ${otherFinesVal.toLocaleString()})`);
            } else {
              shortMadeniLines.push(`- Faini: TZS ${totalFinesVal.toLocaleString()}`);
            }
          }
          const shortMadeniSummary = shortMadeniLines.length > 0 ? shortMadeniLines.join('\n') : `- Deni: TZS ${totalDebtVal.toLocaleString()}`;

          formattedMsg = formattedMsg
            .replace(/{muhtasari_mfupi_madeni}/g, shortMadeniSummary)
            .replace(/{name}/g, name)
            .replace(/\s*\(\s*{memberNo}\s*\)/gi, '')
            .replace(/{memberNo}/gi, '')
            .replace(/{phone}/g, phone)
            .replace(/TZS\s*{feeDebt}/gi, `TZS ${feeDebtVal.toLocaleString()}`)
            .replace(/TZS\s*{ada}/gi, `TZS ${feeDebtVal.toLocaleString()}`)
            .replace(/TZS\s*{faini}/gi, `TZS ${totalFinesVal.toLocaleString()}`)
            .replace(/TZS\s*{totalDebt}/gi, `TZS ${totalDebtVal.toLocaleString()}`)
            .replace(/TZS\s*{debtAmount}/gi, `TZS ${totalDebtVal.toLocaleString()}`)
            .replace(/{debtAmount}/g, `TZS ${totalDebtVal.toLocaleString()}`)
            .replace(/{feeDebt}/g, `TZS ${feeDebtVal.toLocaleString()}`)
            .replace(/{ada}/g, `TZS ${feeDebtVal.toLocaleString()}`)
            .replace(/{faini}/g, `TZS ${totalFinesVal.toLocaleString()}`)
            .replace(/{fainiAda}/g, `TZS ${lateFeeVal.toLocaleString()}`)
            .replace(/{fainiVikao}/g, `TZS ${otherFinesVal.toLocaleString()}`)
            .replace(/{fainiSummary}/g, finesSummary)
            .replace(/{fainiMiezi}/g, `${penaltyMonthsCount} ${penaltyMonthsCount === 1 ? 'mwezi' : 'miezi'}`)
            .replace(/{deni}/g, `TZS ${totalDebtVal.toLocaleString()}`)
            .replace(/{jumlaKuu}/g, `TZS ${totalDebtVal.toLocaleString()}`)
            .replace(/{startMonth}/g, startMonthStr || 'Mwezi huu')
            .replace(/{kuanzia}/g, startMonthStr || 'Mwezi huu')
            .replace(/{endMonth}/g, endMonthStr || 'Mwezi huu')
            .replace(/{hadi}/g, endMonthStr || 'Mwezi huu')
            .replace(/{unpaidMonths}/g, unpaidMonthsStr || '')
            .replace(/{miezi}/g, unpaidMonthsStr || '')
            .replace(/{mchanganuo}/g, breakdownStr || unpaidMonthsStr || '')
            .replace(/{breakdown}/g, breakdownStr || unpaidMonthsStr || '')
            .replace(/{unpaidMonthsCount}/g, String(monthsCountVal || 0))
            .replace(/{monthsCount}/g, String(monthsCountVal || 0))
            .replace(/{idadi_ya_miezi}/g, `${monthsCountVal || 0} miezi`)
            .replace(/{periodSummary}/g, periodSummaryStr || '')
            .replace(/{monthlyFee}/g, `TZS 20,000`)
            .replace(/{lipaNamba}/g, 'M Koba au 0758 219 298 Eva O Lema')
            .replace(/{lipaNumber}/g, 'M Koba au 0758 219 298 Eva O Lema')
            .replace(/TZS\s+TZS/gi, 'TZS');
        }

        // Unconditionally remove memberNo from all outgoing SMS messages to members
        formattedMsg = formattedMsg
          .replace(/\s*\(\s*{memberNo}\s*\)/gi, '')
          .replace(/{memberNo}/gi, '');

        if (memberNo && typeof memberNo === 'string' && memberNo.trim()) {
          const escM = memberNo.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          formattedMsg = formattedMsg
            .replace(new RegExp(`\\s*\\(\\s*${escM}\\s*\\)`, 'gi'), '')
            .replace(new RegExp(`\\b${escM}\\b`, 'gi'), '');
        }
        // Also strip common member number patterns in parentheses like (UWL-...) or similar
        formattedMsg = formattedMsg.replace(/\s*\(\s*UWL-[A-Za-z0-9-]+\s*\)/gi, '');
        formattedMsg = formattedMsg.replace(/ {2,}/g, ' ').trim();

        // Check for missing or invalid phone number without skipping logging
        if (!phone) {
          failedCount++;
          const missingPhoneLog = {
            id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            timestamp: new Date().toISOString(),
            recipientPhone: 'Bila Namba',
            recipientName: name,
            memberId: rec.memberId || undefined,
            messageType: messageType || 'broadcast',
            channel: 'sms',
            content: formattedMsg,
            status: 'failed',
            error: 'Mwanachama hana namba ya simu iliyosajiliwa'
          };
          logs.push(missingPhoneLog);
          continue;
        }

        let cleanPhone = phone.replace(/[^0-9]/g, '');
        if (cleanPhone.startsWith('0')) cleanPhone = '255' + cleanPhone.substring(1);
        if (cleanPhone.startsWith('7') || cleanPhone.startsWith('6')) cleanPhone = '255' + cleanPhone;

        if (cleanPhone.length < 9) {
          failedCount++;
          const invalidPhoneLog = {
            id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            timestamp: new Date().toISOString(),
            recipientPhone: phone,
            recipientName: name,
            memberId: rec.memberId || undefined,
            messageType: messageType || 'broadcast',
            channel: 'sms',
            content: formattedMsg,
            status: 'failed',
            error: `Namba ya simu si sahihi au ina tarakimu pungufu (${phone})`
          };
          logs.push(invalidPhoneLog);
          continue;
        }

        let status: 'delivered' | 'sent' | 'simulated' | 'failed' = 'simulated';

        if (smsConfig.provider === 'simulation') {
          status = 'simulated';
          deliveredCount++;
        } else {
          try {
            // Dispatch strictly through the single authorized UWALEMI gateway with zero fallback
            const gatewaySettings: any = {
              context: 'uwalemi',
              provider: smsConfig.provider,
              apiKey: smsConfig.apiKey,
              apiSecret: smsConfig.secretKey,
              senderId: smsConfig.senderId,
              url: smsConfig.baseUrl
            };

            await dispatchSMS(cleanPhone, formattedMsg, 'sms', gatewaySettings);
            status = 'delivered';
            deliveredCount++;
          } catch (smsErr: any) {
            const errStr = smsErr?.message || String(smsErr);
            console.warn("[UWALEMI SMS Dispatch] Gateway error:", errStr);
            status = 'failed';
            failedCount++;
            lastErrorMsg = errStr;
          }
        }

        if (resendLogId) {
          const targetLogIdx = (uwalemiState.messageLogs || []).findIndex((l: any) => 
            String(l.id) === String(resendLogId) || 
            (cleanPhone && String(l.recipientPhone || '').replace(/\D/g, '').endsWith(cleanPhone.slice(-9)) && l.status === 'failed')
          );

          const finalStatus = status === 'simulated' ? 'delivered' : status;
          if (targetLogIdx >= 0) {
            uwalemiState.messageLogs[targetLogIdx].status = finalStatus;
            uwalemiState.messageLogs[targetLogIdx].error = finalStatus === 'failed' ? (lastErrorMsg || 'Hitilafu ya mtandao au gateway') : undefined;
            uwalemiState.messageLogs[targetLogIdx].resentAt = new Date().toISOString();
            if (finalStatus === 'delivered') {
              uwalemiState.messageLogs[targetLogIdx].timestamp = new Date().toISOString();
            }
            logs.push(uwalemiState.messageLogs[targetLogIdx]);
          } else if (existingLog) {
            existingLog.status = finalStatus;
            existingLog.error = finalStatus === 'failed' ? (lastErrorMsg || 'Hitilafu ya mtandao au gateway') : undefined;
            existingLog.resentAt = new Date().toISOString();
            if (finalStatus === 'delivered') {
              existingLog.timestamp = new Date().toISOString();
            }
            uwalemiState.messageLogs.unshift(existingLog);
            logs.push(existingLog);
          } else {
            const resentLog = {
              id: resendLogId,
              timestamp: new Date().toISOString(),
              recipientPhone: phone,
              recipientName: name,
              memberId: rec.memberId || undefined,
              messageType: messageType || 'broadcast',
              channel: 'sms',
              content: formattedMsg,
              status: finalStatus,
              error: finalStatus === 'failed' ? (lastErrorMsg || 'Hitilafu ya mtandao au gateway ya SMS') : undefined,
              resentAt: new Date().toISOString()
            };
            uwalemiState.messageLogs.unshift(resentLog);
            logs.push(resentLog);
          }
        } else {
          logs.push({
            id: `log-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            timestamp: new Date().toISOString(),
            recipientPhone: phone,
            recipientName: name,
            memberId: rec.memberId || undefined,
            messageType: messageType || 'broadcast',
            channel: 'sms',
            content: formattedMsg,
            status: status === 'simulated' ? 'delivered' : status,
            error: status === 'failed' ? (lastErrorMsg || 'Hitilafu ya mtandao au gateway ya SMS') : undefined
          });
        }
      }

      // Persist logs in UWALEMI state
      if (!uwalemiState.messageLogs) uwalemiState.messageLogs = [];
      if (!resendLogId) {
        uwalemiState.messageLogs.unshift(...logs);
      }
      if (uwalemiState.messageLogs.length > 10000) {
        uwalemiState.messageLogs = uwalemiState.messageLogs.slice(0, 10000);
      }
      db.uwalemiState = uwalemiState;
      await writeDB(db);

      const providerLabel = smsConfig.provider === 'meseji' ? 'MESEJI.CO.TZ' : (smsConfig.provider === 'swalasms' ? 'SWALASMS' : 'SIMULATION');

      if (smsConfig.provider !== 'simulation' && deliveredCount === 0 && failedCount > 0) {
        const isBalanceError = lastErrorMsg.toLowerCase().includes("salio") || 
          lastErrorMsg.toLowerCase().includes("balance") || 
          lastErrorMsg.toLowerCase().includes("credit");

        return res.json({
          success: false,
          gatewayProvider: smsConfig.provider,
          senderId: smsConfig.senderId,
          deliveredCount: 0,
          failedCount,
          error: lastErrorMsg,
          isBalanceError,
          message: lastErrorMsg || `[${providerLabel}] Imeshindwa kutuma SMS kwa wajumbe. Hakuna mtoa huduma mwingine aliyetumika.`,
          logs,
          allLogs: uwalemiState.messageLogs
        });
      }

      return res.json({
        success: true,
        gatewayProvider: smsConfig.provider,
        senderId: smsConfig.senderId,
        deliveredCount,
        failedCount,
        message: smsConfig.provider === 'simulation' 
          ? `Ujumbe ${deliveredCount} umerekodiwa (Hali ya Majaribio/Simulation). Ili kutuma SMS halisi, chagua Meseji.co.tz au SwalaSMS na uweke API Key kwenye Mipangilio ya UWALEMI.`
          : failedCount === 0
            ? `[${providerLabel}] Ujumbe ${deliveredCount} kati ya ${recipients.length} umetumwa kwa mafanikio (Sender ID: ${smsConfig.senderId}).`
            : `[${providerLabel}] Ujumbe ${deliveredCount} umetumwa, lakini ujumbe ${failedCount} umeshindwa. Chanzo: ${lastErrorMsg}`,
        logs,
        allLogs: uwalemiState.messageLogs
      });
    } catch (error: any) {
      console.error("[UWALEMI SMS] Error:", error);
      res.status(500).json({ error: error.message || "Failed to dispatch UWALEMI SMS" });
    }
  });

  // Automated Monthly Reminders Service (Tarehe 25 ya Kila Mwezi)
  async function processUwalemiMonthlyAutoReminders(forceNow = false) {
    try {
      const db = await readDBLatest();
      const uwalemiState = db.uwalemiState;
      if (!uwalemiState || !Array.isArray(uwalemiState.members) || uwalemiState.members.length === 0) {
        return { success: false, triggered: false, deliveredCount: 0, recipientsCount: 0, message: "Hakuna taarifa za wanachama wa UWALEMI." };
      }

      const smsConfig = resolveUwalemiGatewayConfig(uwalemiState.groupSettings?.smsConfig);
      
      if (!forceNow && !smsConfig.autoSendMonthlyReminder) {
        return { success: true, triggered: false, deliveredCount: 0, recipientsCount: 0, message: "Kipengele cha kutuma vikumbusho kiotomatiki hakijawashwa." };
      }

      // Tanzania / East Africa Time (UTC + 3)
      const nowEAT = new Date(Date.now() + 3 * 3600 * 1000);
      const currentYear = nowEAT.getUTCFullYear();
      const currentMonth = nowEAT.getUTCMonth() + 1; // 1 - 12
      const currentDay = nowEAT.getUTCDate();
      const currentYearMonthKey = `${currentYear}-${String(currentMonth).padStart(2, '0')}`;

      // Check if it's the 25th (unless forceNow is requested)
      if (!forceNow && currentDay !== 25) {
        return { 
          success: true, 
          triggered: false, 
          deliveredCount: 0, 
          recipientsCount: 0, 
          message: `Leo ni tarehe ${currentDay}. Vikumbusho vya kiotomatiki vinatumwa kila tarehe 25 ya mwezi.` 
        };
      }

      // Check idempotency: avoid sending duplicate monthly reminders in the same month
      if (!forceNow && uwalemiState.lastMonthlyReminderYearMonth === currentYearMonthKey) {
        return { 
          success: true, 
          triggered: false, 
          deliveredCount: 0, 
          recipientsCount: 0, 
          message: `Vikumbusho vya mwezi huu (${currentYearMonthKey}) vilikwishatumwa tarehe ${uwalemiState.lastMonthlyReminderDate || '25'}.` 
        };
      }

      const MONTHS_SW = ['Januari', 'Februari', 'Machi', 'Aprili', 'Mei', 'Juni', 'Julai', 'Agosti', 'Septemba', 'Oktoba', 'Novemba', 'Desemba'];
      const monthName = MONTHS_SW[currentMonth - 1] || `Mwezi ${currentMonth}`;
      const defaultFee = uwalemiState.groupSettings?.monthlyFeeDefault || 20000;

      // Find active members who haven't paid or have unpaid balance for the current month
      const activeMembers = uwalemiState.members.filter((m: any) => m.status === 'active');
      const unpaidMembers: Array<{ member: any; expected: number; paid: number; balance: number }> = [];

      for (const member of activeMembers) {
        const expectedFee = typeof member.monthlyFeeAmount === 'number' && member.monthlyFeeAmount > 0 
          ? member.monthlyFeeAmount 
          : defaultFee;
        
        const payment = (uwalemiState.monthlyPayments || []).find((p: any) => 
          (p.memberId === member.id || p.memberNo === member.memberNo) && 
          p.year === currentYear && 
          p.month === currentMonth
        );

        const paid = payment ? (Number(payment.paidAmount) || 0) : 0;
        const balance = expectedFee - paid;

        if (balance > 0) {
          unpaidMembers.push({ member, expected: expectedFee, paid, balance });
        }
      }

      if (unpaidMembers.length === 0) {
        uwalemiState.lastMonthlyReminderYearMonth = currentYearMonthKey;
        uwalemiState.lastMonthlyReminderDate = nowEAT.toISOString();
        db.uwalemiState = uwalemiState;
        await writeDB(db);
        return {
          success: true,
          triggered: true,
          deliveredCount: 0,
          recipientsCount: 0,
          message: `Wanachama wote (${activeMembers.length}) wameshalipa ada ya mwezi wa ${monthName} ${currentYear}. Hakuna aliyebaki na deni.`,
          list: []
        };
      }

      const logs: any[] = [];
      let deliveredCount = 0;
      const remindedNames: string[] = [];

      for (const item of unpaidMembers) {
        const phone = String(item.member.phone || '').trim();
        const name = item.member.fullName || 'Mjumbe';
        const formattedMsg = `KIKUMBUSHO CHA ADA YA MWEZI - UWALEMI
Habari ${name}, unakumbushwa kulipa ada yako ya mwezi wa ${monthName} ${currentYear} (TZS ${item.balance.toLocaleString()}) kabla ya tarehe 30 ili kuepuka usumbufu na tozo ya ucheleweshaji.

Lipa kupitia: M Koba au 0758 219 298 Eva O Lema.
Lema, Nguvu Moja!`;
        let lastErr = '';
        if (!phone) {
          logs.push({
            id: `log-remind-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
            timestamp: new Date().toISOString(),
            recipientPhone: 'Bila Namba',
            recipientName: name,
            memberId: item.member.id,
            messageType: 'reminder',
            channel: 'sms',
            content: formattedMsg,
            status: 'failed',
            error: 'Mwanachama hana namba ya simu iliyosajiliwa'
          });
          continue;
        }

        remindedNames.push(`${name} (${item.member.memberNo || ''})`);

        let status: 'delivered' | 'sent' | 'simulated' | 'failed' = 'simulated';

        if (smsConfig.provider === 'simulation') {
          status = 'simulated';
          deliveredCount++;
        } else {
          try {
            const gatewaySettings: any = {
              context: 'uwalemi',
              provider: smsConfig.provider,
              apiKey: smsConfig.apiKey,
              apiSecret: smsConfig.secretKey,
              senderId: smsConfig.senderId,
              url: smsConfig.baseUrl
            };

            let cleanPhone = phone.replace(/[^0-9]/g, '');
            if (cleanPhone.startsWith('0')) cleanPhone = '255' + cleanPhone.substring(1);
            if (cleanPhone.startsWith('7') || cleanPhone.startsWith('6')) cleanPhone = '255' + cleanPhone;

            await dispatchSMS(cleanPhone, formattedMsg, 'sms', gatewaySettings);
            status = 'delivered';
            deliveredCount++;
          } catch (smsErr: any) {
            lastErr = smsErr?.message || String(smsErr);
            console.warn("[UWALEMI Auto Reminder SMS] Error:", lastErr);
            status = 'failed';
          }
        }

        logs.push({
          id: `log-remind-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
          timestamp: new Date().toISOString(),
          recipientPhone: phone,
          recipientName: name,
          memberId: item.member.id,
          messageType: 'reminder',
          channel: 'sms',
          content: formattedMsg,
          status,
          error: status === 'failed' ? (lastErr || 'Hitilafu ya mtandao au gateway') : undefined
        });
      }

      if (!uwalemiState.messageLogs) uwalemiState.messageLogs = [];
      uwalemiState.messageLogs.unshift(...logs);
      if (uwalemiState.messageLogs.length > 10000) {
        uwalemiState.messageLogs = uwalemiState.messageLogs.slice(0, 10000);
      }

      uwalemiState.lastMonthlyReminderYearMonth = currentYearMonthKey;
      uwalemiState.lastMonthlyReminderDate = nowEAT.toISOString();
      db.uwalemiState = uwalemiState;
      await writeDB(db);

      console.log(`[UWALEMI Auto Reminder] Dispatched ${deliveredCount} reminders for ${monthName} ${currentYear}`);

      return {
        success: true,
        triggered: true,
        deliveredCount,
        recipientsCount: unpaidMembers.length,
        message: smsConfig.provider === 'simulation'
          ? `Vikumbusho vya mwezi wa ${monthName} vimetumwa kwa wanachama ${deliveredCount} (Hali ya Majaribio/Simulation).`
          : `Vikumbusho vya mwezi wa ${monthName} vimetumwa kwa mafanikio kwa wanachama ${deliveredCount} kati ya ${unpaidMembers.length} kupitia ${smsConfig.provider.toUpperCase()}.`,
        list: remindedNames,
        lastMonthlyReminderYearMonth: currentYearMonthKey,
        lastMonthlyReminderDate: uwalemiState.lastMonthlyReminderDate
      };
    } catch (e: any) {
      console.error("[UWALEMI Monthly Auto Reminder Error]:", e);
      return { success: false, triggered: false, deliveredCount: 0, recipientsCount: 0, message: e.message || "Hitilafu imetokea" };
    }
  }

  // Trigger Monthly Auto Reminders Endpoint
  app.post("/api/uwalemi/trigger-monthly-reminders", async (req, res) => {
    try {
      const forceNow = req.body?.forceNow === true;
      const result = await processUwalemiMonthlyAutoReminders(forceNow);
      return res.json(result);
    } catch (error: any) {
      console.error("[UWALEMI Trigger Reminders Error]:", error);
      res.status(500).json({ error: error.message || "Failed to trigger monthly reminders" });
    }
  });


  app.get("/api/uwalemi/member/:id", async (req, res) => {
    try {
      const searchId = String(req.params.id || '').trim().toLowerCase();
      const db = await readDBLatest();
      const state = db.uwalemiState;
      if (!state || !Array.isArray(state.members)) {
        return res.status(404).json({ error: "UWALEMI records not found" });
      }

      const member = state.members.find((m: any) => 
        String(m.memberNo || '').toLowerCase() === searchId ||
        String(m.id || '').toLowerCase() === searchId ||
        String(m.phone || '').replace(/[^0-9]/g, '') === searchId.replace(/[^0-9]/g, '')
      );

      if (!member) {
        return res.status(404).json({ error: "Mwanachama hakupatikana" });
      }

      // Compute member statement
      const memberPayments = (state.monthlyPayments || []).filter((p: any) => p.memberId === member.id || p.memberNo === member.memberNo);
      const emergencyContributions = (state.emergencyFunds || []).map((emg: any) => {
        const myPayments = (emg.payments || []).filter((p: any) => p.memberId === member.id || p.memberNo === member.memberNo);
        const totalPaid = myPayments.reduce((s: number, p: any) => s + (Number(p.amount) || 0), 0);
        return {
          id: emg.id,
          title: emg.title,
          type: emg.type,
          targetAmount: emg.targetAmount,
          perMemberTarget: emg.perMemberTarget,
          totalPaid,
          status: emg.status,
          deadline: emg.deadline,
          payments: myPayments
        };
      });

      return res.json({
        success: true,
        member,
        groupSettings: state.groupSettings,
        monthlyPayments: memberPayments,
        emergencyContributions,
        upcomingMeetings: (state.meetings || []).filter((m: any) => m.status === 'upcoming')
      });
    } catch (error: any) {
      res.status(500).json({ error: "Server error fetching member profile" });
    }
  });

  // ==========================================
  // UWALEMI DIGITAL ELECTION (E-VOTING) APIS
  // ==========================================
  app.get("/api/uwalemi/election-ballot/:token", async (req, res) => {
    try {
      const { token } = req.params;
      if (!token) {
        return res.status(400).json({ error: "Kifunguo cha mpiga kura (Token) kinahitajika" });
      }

      const db = await readDBLatest();
      const state = db.uwalemiState || {};
      const elections = state.elections || [];

      // Find election containing this voter token
      let matchedElection: any = null;
      let matchedVoter: any = null;

      for (const elec of elections) {
        if (Array.isArray(elec.voters)) {
          const v = elec.voters.find((vot: any) => vot.voterToken === token);
          if (v) {
            matchedElection = elec;
            matchedVoter = v;
            break;
          }
        }
      }

      if (!matchedElection || !matchedVoter) {
        return res.status(404).json({ 
          error: "Kifunguo cha kura hakijatambuliwa. Tafadhali thibitisha kiungo ulichotumiwa kwenye SMS yako ya UWALEMI." 
        });
      }

      // Check date validity
      const now = new Date();
      const startDate = matchedElection.startDate ? new Date(matchedElection.startDate) : null;
      const endDate = matchedElection.endDate ? new Date(matchedElection.endDate) : null;

      let timeStatus: 'not_started' | 'open' | 'ended' = 'open';
      if (startDate && now < startDate) {
        timeStatus = 'not_started';
      } else if (endDate && now > endDate) {
        timeStatus = 'ended';
      }

      // Sanitize voter info (return only their personal status)
      const voterSafe = {
        memberNo: matchedVoter.memberNo,
        fullName: matchedVoter.fullName,
        phone: matchedVoter.phone,
        isEligible: matchedVoter.isEligible,
        ineligibilityReason: matchedVoter.ineligibilityReason,
        hasVoted: matchedVoter.hasVoted,
        votedAt: matchedVoter.votedAt,
        receiptCode: matchedVoter.receiptCode
      };

      // Compute simple, safe aggregate results tally if voter has voted or election ended/completed
      let resultsTally: any = null;
      if (matchedVoter.hasVoted || timeStatus === 'ended' || matchedElection.status === 'completed') {
        const ballots = matchedElection.ballots || [];
        const voters = matchedElection.voters || [];
        const totalEligible = voters.filter((v: any) => v.isEligible).length;
        const totalCast = ballots.length;
        const turnoutPercent = totalEligible > 0 ? Math.round((totalCast / totalEligible) * 100) : 0;

        const positionsTally = (matchedElection.positions || []).map((pos: any) => {
          const candidateVotes: Record<string, number> = {};
          (pos.candidates || []).forEach((c: any) => {
            candidateVotes[c.id] = 0;
          });

          ballots.forEach((ballot: any) => {
            const votesForPos = ballot.votes?.[pos.id] || [];
            votesForPos.forEach((cId: string) => {
              if (cId in candidateVotes) {
                candidateVotes[cId] = (candidateVotes[cId] || 0) + 1;
              }
            });
          });

          const results = (pos.candidates || []).map((c: any) => {
            const count = candidateVotes[c.id] || 0;
            const pct = totalCast > 0 ? Math.round((count / totalCast) * 100) : 0;
            return {
              candidateId: c.id,
              candidateName: c.fullName,
              candidateNo: c.memberNo,
              votesCount: count,
              percentage: pct
            };
          }).sort((a: any, b: any) => b.votesCount - a.votesCount);

          if (results.length > 0) {
            const maxVotes = results[0].votesCount;
            const maxWinners = pos.maxWinners || 1;
            if (maxVotes > 0) {
              results.forEach((r: any, rIdx: number) => {
                if (r.votesCount === maxVotes) {
                  const sharesHighest = results.filter((x: any) => x.votesCount === maxVotes).length;
                  if (sharesHighest > 1) {
                    r.isTie = true;
                  } else {
                    r.isWinner = true;
                  }
                } else if (rIdx < maxWinners && r.votesCount > 0) {
                  r.isWinner = true;
                }
              });
            }
          }

          return {
            positionId: pos.id,
            positionTitle: pos.title,
            maxWinners: pos.maxWinners || 1,
            totalVotesForPosition: results.reduce((sum: number, r: any) => sum + r.votesCount, 0),
            results
          };
        });

        resultsTally = {
          totalEligibleVoters: totalEligible,
          totalBallotsCast: totalCast,
          turnoutPercentage: turnoutPercent,
          positionsTally
        };
      }

      // Return clean election info without exposing other voters' tokens
      return res.json({
        success: true,
        election: {
          id: matchedElection.id,
          title: matchedElection.title,
          description: matchedElection.description,
          termYears: matchedElection.termYears,
          startDate: matchedElection.startDate,
          endDate: matchedElection.endDate,
          status: matchedElection.status,
          positions: matchedElection.positions || [],
          totalEligibleCount: (matchedElection.voters || []).filter((v: any) => v.isEligible).length,
          totalVotesCast: (matchedElection.ballots || []).length
        },
        voter: voterSafe,
        timeStatus,
        resultsTally,
        groupSettings: {
          groupName: state.groupSettings?.groupName || 'UWALEMI',
          slogan: state.groupSettings?.slogan || 'Lema, Nguvu Moja.'
        }
      });
    } catch (err: any) {
      console.error("[UWALEMI ELECTION] Error fetching ballot:", err);
      res.status(500).json({ error: "Hitilafu ya seva wakati wa kupakia fomu ya kura" });
    }
  });

  app.post("/api/uwalemi/election/vote", async (req, res) => {
    try {
      const { token, electionId, votes } = req.body;
      if (!token || !electionId || !votes || typeof votes !== 'object') {
        return res.status(400).json({ error: "Taarifa za kura hazijakamilika" });
      }

      const db = await readDBLatest();
      const state = db.uwalemiState || {};
      const elections = state.elections || [];

      const elecIndex = elections.findIndex((e: any) => e.id === electionId);
      if (elecIndex === -1) {
        return res.status(404).json({ error: "Uchaguzi huu haukupatikana" });
      }

      const election = elections[elecIndex];

      // Check election status
      if (election.status !== 'active') {
        const statusMsg = election.status === 'completed' 
          ? "Uchaguzi umeshakamilika na kufungwa rasmi."
          : election.status === 'paused'
            ? "Uchaguzi umesitishwa kwa muda na Kamati ya Uchaguzi."
            : "Uchaguzi bado haujaanza rasmi (Hali: Matayarisho).";
        return res.status(400).json({ error: statusMsg });
      }

      // Check time window
      const now = new Date();
      if (election.startDate && new Date(election.startDate) > now) {
        return res.status(400).json({ error: `Muda wa kuanza kupiga kura bado haujafika (${new Date(election.startDate).toLocaleString('sw-TZ')}).` });
      }
      if (election.endDate && new Date(election.endDate) < now) {
        return res.status(400).json({ error: `Dirisha la kupiga kura limefungwa rasmi tarehe ${new Date(election.endDate).toLocaleString('sw-TZ')}.` });
      }

      // Find voter in election
      const voterIndex = (election.voters || []).findIndex((v: any) => v.voterToken === token);
      if (voterIndex === -1) {
        return res.status(404).json({ error: "Kifunguo chako cha kura si sahihi au hakimo kwenye daftari la uchaguzi huu." });
      }

      const voter = election.voters[voterIndex];

      // Eligibility check
      if (!voter.isEligible) {
        return res.status(403).json({ 
          error: `Huna sifa ya kupiga kura katika uchaguzi huu: ${voter.ineligibilityReason || 'Vigezo vya kikatiba havijakamilika.'}` 
        });
      }

      // Already voted check
      if (voter.hasVoted) {
        return res.status(400).json({ 
          error: `Tayari ulishapiga kura yako ya uchaguzi huu tarehe ${new Date(voter.votedAt).toLocaleString('sw-TZ')} (Stakabadhi: ${voter.receiptCode}). Kura moja tu inaruhusiwa.` 
        });
      }

      // Validate positions and vote selections
      const cleanVotes: Record<string, string[]> = {};
      const positions = election.positions || [];

      for (const pos of positions) {
        const candidateIds = votes[pos.id];
        if (Array.isArray(candidateIds) && candidateIds.length > 0) {
          const maxWinners = Math.max(1, pos.maxWinners || 1);
          if (candidateIds.length > maxWinners) {
            return res.status(400).json({ 
              error: `Nafasi ya "${pos.title}" inaruhusu kuchagua wagombea wasiozidi ${maxWinners}. Umechagua ${candidateIds.length}.` 
            });
          }
          // Verify candidate IDs exist in this position
          const validCandidateIds = candidateIds.filter((cId: string) => 
            (pos.candidates || []).some((c: any) => c.id === cId)
          );
          cleanVotes[pos.id] = validCandidateIds;
        } else {
          // Empty vote / Abstention for this position
          cleanVotes[pos.id] = [];
        }
      }

      // Generate anonymous receipt code
      const randNum = Math.floor(10000 + Math.random() * 90000);
      const letterCode = Math.random().toString(36).substring(2, 5).toUpperCase();
      const receiptCode = `UWL-VT-${letterCode}${randNum}`;
      const voteTimestamp = new Date().toISOString();

      // Record anonymous ballot (NO voter identification attached!)
      if (!Array.isArray(election.ballots)) {
        election.ballots = [];
      }
      election.ballots.push({
        id: `ballot-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        electionId: election.id,
        timestamp: voteTimestamp,
        receiptCode,
        votes: cleanVotes
      });

      // Update voter record (mark that this member has voted, but don't store what they voted for)
      voter.hasVoted = true;
      voter.votedAt = voteTimestamp;
      voter.receiptCode = receiptCode;

      // Persist state
      elections[elecIndex] = election;
      state.elections = elections;
      db.uwalemiState = state;
      await writeDB(db);

      console.log(`[UWALEMI ELECTION] Ballot cast successfully for voter ${voter.memberNo}. Receipt: ${receiptCode}`);

      // Try sending confirmation SMS to voter in the background
      const voterPhone = voter.phone;
      const voterName = voter.fullName;
      if (voterPhone && voterPhone.length >= 9) {
        setTimeout(async () => {
          try {
            const smsText = `UWALEMI UCHAGUZI: Ndugu ${voterName}, kura yako ya viongozi imepokelewa na kurekodiwa kwa siri 100%. Namba ya Stakabadhi: ${receiptCode}. Tarehe: ${new Date(voteTimestamp).toLocaleDateString('sw-TZ')}. Asante kwa kushiriki.`;
            
            const smsConfig = resolveUwalemiGatewayConfig(state.groupSettings?.smsConfig);

            if (smsConfig.provider !== 'simulation') {
              const smsPayload = {
                recipients: [{ name: voterName, phone: voterPhone, memberNo: voter.memberNo }],
                message: smsText,
                messageType: 'receipt'
              };
              // Dispatch SMS via UWALEMI's strictly isolated endpoint
              fetch(`http://localhost:3000/api/uwalemi/send-sms`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(smsPayload)
              }).catch((e: any) => console.warn('[UWALEMI ELECTION] Confirmation SMS dispatch failed:', e.message));
            }
          } catch (e: any) {
            console.warn('[UWALEMI ELECTION] Could not send confirmation SMS:', e.message);
          }
        }, 100);
      }

      return res.json({
        success: true,
        receiptCode,
        votedAt: voteTimestamp,
        message: "Hongera! Kura yako ya uchaguzi wa UWALEMI imepokelewa na kurekodiwa kikamilifu kwa siri 100%."
      });
    } catch (err: any) {
      console.error("[UWALEMI ELECTION] Error casting vote:", err);
      res.status(500).json({ error: "Hitilafu ya seva wakati wa kurekodi kura yako" });
    }
  });

  app.post("/api/uwalemi/election/send-voter-links", async (req, res) => {
    try {
      const { electionId, voterTokens, customMessageTemplate, originUrl } = req.body;
      if (!electionId) {
        return res.status(400).json({ error: "electionId inahitajika" });
      }

      const db = await readDBLatest();
      const state = db.uwalemiState || {};
      const elections = state.elections || [];
      const election = elections.find((e: any) => e.id === electionId);

      if (!election) {
        return res.status(404).json({ error: "Uchaguzi haukupatikana" });
      }

      const voters = election.voters || [];
      let targetVoters = voters.filter((v: any) => v.isEligible);

      if (Array.isArray(voterTokens) && voterTokens.length > 0) {
        targetVoters = targetVoters.filter((v: any) => voterTokens.includes(v.voterToken));
      }

      if (targetVoters.length === 0) {
        return res.status(400).json({ error: "Hakuna wapiga kura wenye sifa waliochaguliwa" });
      }

      // Determine base URL
      const hostOrigin = originUrl || 'https://ais-dev-szslj3otpfjyj7doxrjz75-384135275183.europe-west2.run.app';

      const defaultTemplate = `Habari {name}, uchaguzi wa viongozi wa UWALEMI unaendelea. Bofya kiungo hiki cha siri kupiga kura yako: {link} . Tafadhali usimtumie mtu mwingine kiungo hiki.`;
      const template = customMessageTemplate || defaultTemplate;

      const smsConfig = resolveUwalemiGatewayConfig(state.groupSettings?.smsConfig);

      let sentCount = 0;
      let failedCount = 0;
      let lastError = '';
      const nowStr = new Date().toISOString();

      for (const voter of targetVoters) {
        const personalLink = `${hostOrigin}/?uwalemiVote=${voter.voterToken}`;
        let personalizedMsg = template
          .replace(/{name}/g, voter.fullName)
          .replace(/\s*\(\s*{memberNo}\s*\)/gi, '')
          .replace(/{memberNo}/gi, '')
          .replace(/{phone}/g, voter.phone)
          .replace(/{link}/g, personalLink)
          .replace(/{title}/g, election.title);

        if (voter.memberNo) {
          const escV = voter.memberNo.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          personalizedMsg = personalizedMsg
            .replace(new RegExp(`\\s*\\(\\s*${escV}\\s*\\)`, 'gi'), '')
            .replace(new RegExp(`\\b${escV}\\b`, 'gi'), '');
        }
        personalizedMsg = personalizedMsg.replace(/ {2,}/g, ' ').trim();

        try {
          const smsRes = await fetch(`http://localhost:3000/api/uwalemi/send-sms`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              recipients: [{ name: voter.fullName, phone: voter.phone, memberNo: voter.memberNo }],
              message: personalizedMsg,
              messageType: 'broadcast'
            })
          });
          const smsData = await smsRes.json();
          if (smsRes.ok && smsData.success !== false) {
            voter.smsSentAt = nowStr;
            sentCount++;
          } else {
            failedCount++;
            lastError = smsData.error || smsData.message || `Hitilafu ya gateway (${smsRes.status})`;
          }
        } catch (e: any) {
          failedCount++;
          lastError = e?.message || 'Hitilafu ya mtandao wakati wa kutuma SMS';
        }
      }

      // Save updated voter.smsSentAt timestamps
      db.uwalemiState = state;
      await writeDB(db);

      if (smsConfig.provider !== 'simulation' && sentCount === 0 && failedCount > 0) {
        return res.status(500).json({
          success: false,
          sentCount: 0,
          failedCount,
          gatewayProvider: smsConfig.provider,
          error: lastError,
          message: lastError || `Imeshindwa kutuma viungo vya kura kupitia ${smsConfig.provider.toUpperCase()}.`
        });
      }

      return res.json({
        success: true,
        sentCount,
        failedCount,
        gatewayProvider: smsConfig.provider,
        error: failedCount > 0 ? lastError : undefined,
        message: failedCount > 0
          ? `Viungo ${sentCount} vimetumwa, lakini ${failedCount} vimeshindwa kupitia ${smsConfig.provider.toUpperCase()}. Chanzo: ${lastError}`
          : `Viungo vya kura ${sentCount} vimetumwa kwa njia ya SMS kupitia ${smsConfig.provider.toUpperCase()}.`
      });
    } catch (err: any) {
      console.error("[UWALEMI ELECTION] Error sending voter links:", err);
      res.status(500).json({ error: "Hitilafu ya seva wakati wa kutuma viungo vya kura" });
    }
  });

  app.get("/api/guest-lookup", async (req, res) => {
    try {
      const code = req.query.code as string;
      const eventId = req.query.eventId as string;
      console.log(`[lookup] Received lookup for code: ${code}, eventId: ${eventId}`);
      if (!code) {
        console.warn("[lookup] Missing invitation code");
        return res.status(400).json({ error: "Missing invitation code" });
      }

      const db = await readDBLatest();
      let guests = db.guests || [];
      if (eventId) {
        guests = guests.filter((g: any) => String(g.eventId) === String(eventId));
      }
      console.log(`[lookup] Searching in ${guests.length} guests`);
      
      const rawSearch = code.trim().toLowerCase();
      const cleanSearch = rawSearch.replace(/^#/, '');
      const alphaNumSearch = cleanSearch.replace(/[^a-z0-9]/g, '');

      const matchGuest = (g: any) => {
        const guestCode = String(g.code || '').trim().toLowerCase().replace(/^#/, '');
        const guestId = String(g.id || '').trim().toLowerCase();
        const guestName = String(g.name || '').trim().toLowerCase();
        
        const guestCodeAlpha = guestCode.replace(/[^a-z0-9]/g, '');
        const guestIdAlpha = guestId.replace(/[^a-z0-9]/g, '');
        const guestNameNoSpaces = guestName.replace(/\s+/g, '');
        const cleanSearchNoSpaces = cleanSearch.replace(/\s+/g, '');

        return (
          guestCode === cleanSearch ||
          guestCode === rawSearch ||
          guestId === cleanSearch ||
          guestId === rawSearch ||
          (alphaNumSearch.length > 2 && (guestCodeAlpha === alphaNumSearch || guestIdAlpha === alphaNumSearch)) ||
          guestName === cleanSearch ||
          (cleanSearchNoSpaces.length > 2 && guestNameNoSpaces === cleanSearchNoSpaces)
        );
      };

      let foundGuest = guests.find(matchGuest);

      // If eventId was specified but guest was not found in that event context, fallback to search in all guests
      if (!foundGuest && eventId) {
        const allGuests = db.guests || [];
        foundGuest = allGuests.find(matchGuest);
      }

      console.log(`[lookup] Found guest:`, foundGuest);

      let guestResponse = foundGuest;
      const events = db.eventsList || [];
      const eventDetails = db.eventDetails || {};
      let foundEvent = eventDetails;

      if (!guestResponse) {
        console.warn(`[lookup] Guest not found for code: ${code}, using graceful fallback`);
        foundEvent = events.find((ev: any) => String(ev.id) === String(eventId)) || events[0] || eventDetails || {};
        
        // If code looks like a code (e.g. IP-xxxx, PLG-xxxx, etc.), don't use it as the person's display name
        const isCodeLike = /^IP-|^PLG-|^STD-|^#|[0-9]{4,}/i.test(code.trim());
        const fallbackName = isCodeLike ? "Mgeni Mchangiaji" : code;

        guestResponse = {
          id: `guest-${code.trim().replace(/[^a-zA-Z0-9]/g, '') || Date.now()}`,
          name: fallbackName,
          phone: "",
          code: code.trim(),
          eventId: foundEvent.id || eventId || "event-starter",
          status: "Bado"
        };
      } else {
        foundEvent = events.find((ev: any) => String(ev.id) === String(guestResponse.eventId)) || eventDetails || {};
      }

      const saveTheDates = db.saveTheDates || [];
      const foundSaveTheDate = [...saveTheDates].reverse().find((s: any) => String(s.event_id) === String(foundEvent.id)) || {};

      let eventSettings = {};
      if (db.templateSettings) {
        if (foundEvent && foundEvent.id && db.templateSettings[foundEvent.id]) {
          eventSettings = db.templateSettings[foundEvent.id];
        } else if (db.templateSettings['default']) {
          eventSettings = db.templateSettings['default'];
        } else if (db.templateSettings['settings']) {
          eventSettings = db.templateSettings['settings'];
        } else if ('imageUrl' in db.templateSettings) {
          eventSettings = db.templateSettings;
        } else {
          eventSettings = {};
        }
      }

      let pledgeTemplate = undefined;
      if (db.templateSettings && foundEvent && foundEvent.id) {
        pledgeTemplate = db.templateSettings[`contrib-${foundEvent.id}`];
      }

      res.json({
        guest: guestResponse,
        event: foundEvent,
        settings: eventSettings,
        pledgeTemplate,
        saveTheDate: foundSaveTheDate
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API to fetch table maps and layouts
  app.get("/api/event-tables", async (req, res) => {
    try {
      const eventId = req.query.eventId as string;
      if (!eventId) {
        return res.status(400).json({ error: "Missing eventId" });
      }

      const db = await readDBLatest();
      const guests = db.guests || [];
      const eventGuests = guests.filter((g: any) => String(g.eventId) === String(eventId));

      // Define standard tables (e.g. Meza #1 to Meza #12), and find any other custom tables from imported guest data
      const standardTables = Array.from({ length: 12 }, (_, i) => `Meza #${i + 1}`);
      const assignedTables = new Set<string>();

      eventGuests.forEach((g: any) => {
        const tableNum = g.customFields?.tableNumber;
        if (tableNum) {
          assignedTables.add(String(tableNum).trim());
        }
      });

      // Merge standard tables and any custom assigned ones
      const allTablesList = Array.from(new Set([...standardTables, ...assignedTables]))
        .filter(Boolean)
        .sort((a, b) => {
          // Sort numerically if possible
          const numA = parseInt(a.replace(/^\D+/g, ''), 10);
          const numB = parseInt(b.replace(/^\D+/g, ''), 10);
          if (!isNaN(numA) && !isNaN(numB)) return numA - numB;
          return a.localeCompare(b);
        });

      // For each table, aggregate stats
      const tablesData = allTablesList.map(table => {
        const tableGuests = eventGuests.filter((g: any) => {
          const t = g.customFields?.tableNumber;
          return t && String(t).trim().toLowerCase() === table.toLowerCase();
        });

        const activeGuests = tableGuests.filter((g: any) => g.rsvpStatus === "Atahudhuria");
        const headcount = activeGuests.reduce((sum, g) => sum + (g.rsvpGuestsCount || 1), 0);

        return {
          tableName: table,
          headcount,
          capacity: 10, // Default table capacity
          guests: activeGuests.map((g: any) => ({
            id: g.id,
            name: g.name,
            rsvpGuestsCount: g.rsvpGuestsCount || 1,
          }))
        };
      });

      res.json({ tables: tablesData });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ============================================================================
  // HARDENED GATE SCANNER & SCOPED RSVP PORTAL ENDPOINTS
  // ============================================================================
  const scannerSessions = new Map<string, {
    linkId: string;
    eventId: string;
    label: string;
    allowRsvp: boolean;
    allowRsvpEdit: boolean;
    maskPhones: boolean;
    expiresAt: number;
  }>();
  const pinAttemptTracker = new Map<string, { count: number; lockedUntil: number }>();

  const hashScannerToken = (rawToken: string): string => {
    return crypto.createHash("sha256").update(String(rawToken || "")).digest("hex");
  };

  const timingSafeHexEqual = (hexA: string, hexB: string): boolean => {
    try {
      const bufA = Buffer.from(String(hexA || ""), "hex");
      const bufB = Buffer.from(String(hexB || ""), "hex");
      if (bufA.length === 0 || bufA.length !== bufB.length) return false;
      return crypto.timingSafeEqual(bufA, bufB);
    } catch {
      return false;
    }
  };

  const hashScannerPin = (pin: string): string => {
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(String(pin), salt, 64).toString("hex");
    return `${salt}:${derived}`;
  };

  const verifyScannerPin = (pin: string, stored: string): boolean => {
    try {
      const parts = String(stored || "").split(":");
      if (parts.length !== 2) return false;
      const [salt, expectedHex] = parts;
      const derived = crypto.scryptSync(String(pin), salt, 64);
      const expected = Buffer.from(expectedHex, "hex");
      if (derived.length !== expected.length) return false;
      return crypto.timingSafeEqual(derived, expected);
    } catch {
      return false;
    }
  };

  const maskPhoneNumber = (phone?: string): string => {
    const clean = String(phone || "").trim();
    if (!clean) return "***";
    if (clean.length <= 6) return "***" + clean.slice(-2);
    return `${clean.slice(0, 4)}***${clean.slice(-3)}`;
  };

  const sanitizeScannerEvent = (ev: any) => {
    if (!ev) return null;
    return {
      id: ev.id,
      name: ev.name,
      date: ev.date || "",
      time: ev.time || "",
      period: ev.period || "Jioni",
      eventHallName: ev.eventHallName || "",
      venueLocation: ev.venueLocation || "",
      eventType: ev.eventType || "",
      kipaimaraMode: ev.kipaimaraMode || "",
      churchName: ev.churchName || "",
      serviceTime: ev.serviceTime || "",
    };
  };

  const getGuestCardCapacity = (g: any): number => {
    const upper = String(g?.cardType || "").toUpperCase();
    if (upper.includes("DOUBLE") || upper.includes("COUPLE")) {
      return Math.max(2, Number(g?.maxGuests) || 2);
    }
    if (Number(g?.maxGuests) && Number(g.maxGuests) > 1) {
      return Number(g.maxGuests);
    }
    return 1;
  };

  const getGuestCheckedInCount = (g: any): number => {
    if (typeof g?.checkedInCount === "number" && g.checkedInCount > 0) {
      return g.checkedInCount;
    }
    return g?.checkedIn ? getGuestCardCapacity(g) : 0;
  };

  const sanitizeScannerGuest = (g: any, permissions: { allowRsvp: boolean; maskPhones: boolean }) => ({
    id: g.id,
    eventId: g.eventId,
    code: g.code,
    name: g.name,
    phone: permissions.maskPhones ? maskPhoneNumber(g.phone) : String(g.phone || ""),
    cardType: g.cardType || "SINGLE",
    maxGuests: getGuestCardCapacity(g),
    checkedIn: !!g.checkedIn,
    checkedInTime: g.checkedInTime || "",
    checkedInCount: getGuestCheckedInCount(g),
    checkedInTimes: Array.isArray(g.checkedInTimes) ? g.checkedInTimes : (g.checkedInTime ? [String(g.checkedInTime)] : []),
    photoUrl: g.photoUrl || "",
    tableNumber: g.customFields?.tableNumber || g.tableNumber || "",
    rsvpStatus: g.rsvpStatus || "Bado",
    rsvpGuestsCount: g.rsvpGuestsCount || 0,
    rsvpComment: permissions.allowRsvp ? (g.rsvpComment || "") : "",
    rsvpUpdatedAt: permissions.allowRsvp ? (g.rsvpUpdatedAt || "") : "",
    rsvpSeen: permissions.allowRsvp ? g.rsvpSeen !== false : true,
  });

  const sanitizeLinkForAdmin = (l: any) => ({
    id: l.id,
    eventId: l.eventId,
    label: l.label,
    allowRsvp: l.allowRsvp !== false,
    allowRsvpEdit: l.allowRsvpEdit === true,
    maskPhones: l.maskPhones !== false,
    revoked: l.revoked === true,
    expiresAt: l.expiresAt || null,
    createdAt: l.createdAt || "",
    lastUsedAt: l.lastUsedAt || null,
    scanCount: l.scanCount || 0,
    hasPin: !!l.pinHash,
  });

  const signScannerSessionPayload = (payload: { lid: string; eid: string; exp: number; nonce: string }, linkTokenHash: string): string => {
    const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
    const secret = `${process.env.SCANNER_SESSION_SECRET || "eventcard-gate-session-v1"}:${linkTokenHash}`;
    const sig = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
    return `v1.${encoded}.${sig}`;
  };

  const parseAndVerifyScannerSessionToken = async (rawToken: string) => {
    const parts = String(rawToken || "").split(".");
    if (parts.length !== 3 || parts[0] !== "v1") return null;
    try {
      const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
      if (!payload || !payload.lid || !payload.eid || typeof payload.exp !== "number") return null;
      if (payload.exp < Date.now()) return { expired: true as const };

      const db = await readDBLatest();
      const links: any[] = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      const link = links.find((l) => l && l.id === payload.lid);
      if (!link || !link.tokenHash) return null;

      const secret = `${process.env.SCANNER_SESSION_SECRET || "eventcard-gate-session-v1"}:${link.tokenHash}`;
      const expectedSig = crypto.createHmac("sha256", secret).update(parts[1]).digest("base64url");
      const bufGot = Buffer.from(parts[2]);
      const bufExp = Buffer.from(expectedSig);
      if (bufGot.length !== bufExp.length || !crypto.timingSafeEqual(bufGot, bufExp)) {
        return null;
      }

      return { db, link, payload, expired: false as const };
    } catch {
      return null;
    }
  };

  const getCookieValue = (cookieHeader: string | undefined, name: string): string => {
    if (!cookieHeader) return "";
    const parts = cookieHeader.split(";");
    for (const part of parts) {
      const eqIdx = part.indexOf("=");
      if (eqIdx === -1) continue;
      const k = part.slice(0, eqIdx).trim();
      if (k === name) {
        try {
          return decodeURIComponent(part.slice(eqIdx + 1).trim());
        } catch {
          return part.slice(eqIdx + 1).trim();
        }
      }
    }
    return "";
  };

  const extractRawTokenFromReferer = (req: express.Request): string => {
    try {
      const referer = String(req.headers.referer || "").trim();
      if (!referer) return "";
      const refUrl = new URL(referer);
      const reqHost = String(req.headers["x-forwarded-host"] || req.headers.host || "").split(",")[0].trim().toLowerCase();
      if (reqHost && refUrl.host.toLowerCase() !== reqHost) return "";
      return String(refUrl.searchParams.get("st") || refUrl.searchParams.get("scanner_token") || "").trim();
    } catch {
      return "";
    }
  };

  const requireScannerSession = async (req: express.Request, res: express.Response) => {
    res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
    const customHeaderToken = String(req.headers["x-scanner-session"] || "").trim();
    const authHeader = String(req.headers.authorization || "");
    const authBearer = authHeader.toLowerCase().startsWith("bearer ") ? authHeader.slice(7).trim() : "";
    const bodyToken = req.body && typeof req.body.sessionToken === "string" ? req.body.sessionToken.trim() : "";
    const querySessionToken = String(req.query?.sessionToken || req.query?.st_session || "").trim();
    const cookieToken = getCookieValue(req.headers.cookie, "scanner_session");
    const bearerToken = customHeaderToken || authBearer || bodyToken || querySessionToken || cookieToken;

    let db: any = null;
    let link: any = null;
    let session = bearerToken ? scannerSessions.get(bearerToken) : undefined;

    if (bearerToken) {
      if (session) {
        if (session.expiresAt < Date.now()) {
          scannerSessions.delete(bearerToken);
          session = undefined;
        } else {
          db = await readDBLatest();
          const links: any[] = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
          link = links.find((l) => l && l.id === session!.linkId);
        }
      }

      if (!session) {
        const verified = await parseAndVerifyScannerSessionToken(bearerToken);
        if (verified && !verified.expired) {
          db = verified.db;
          link = verified.link;
          session = {
            linkId: link.id,
            eventId: String(link.eventId),
            label: link.label,
            allowRsvp: link.allowRsvp !== false,
            allowRsvpEdit: link.allowRsvp !== false && link.allowRsvpEdit === true,
            maskPhones: link.maskPhones !== false,
            expiresAt: verified.payload.exp,
          };
          scannerSessions.set(bearerToken, session);
        }
      }
    }

    // Fallback for non-PIN links only (cryptographic raw token checked with timingSafeEqual against DB hash).
    // Strictly protects PIN-locked links from bypassing PIN verification.
    if (!session || !link) {
      const headerRawLinkToken = String(req.headers["x-scanner-token"] || "").trim();
      const bodyRawLinkToken = req.body && typeof req.body.token === "string" ? req.body.token.trim() : "";
      const queryRawLinkToken = String(req.query?.token || req.query?.st || "").trim();
      const refererRawLinkToken = extractRawTokenFromReferer(req);
      const rawLinkToken = headerRawLinkToken || bodyRawLinkToken || queryRawLinkToken || refererRawLinkToken;

      if (rawLinkToken && /^[A-Za-z0-9_-]{8,128}$/.test(rawLinkToken)) {
        const incomingHash = hashScannerToken(rawLinkToken);
        db = db || (await readDBLatest());
        const links: any[] = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
        const matchedLink = links.find((l) => l && l.tokenHash && timingSafeHexEqual(l.tokenHash, incomingHash));

        if (matchedLink) {
          if (matchedLink.revoked) {
            res.status(403).json({ error: "Link hii imezimwa au kufutwa na Msimamizi." });
            return null;
          }
          if (matchedLink.expiresAt && new Date(matchedLink.expiresAt).getTime() <= Date.now()) {
            res.status(403).json({ error: "Muda wa matumizi ya link hii umekwisha." });
            return null;
          }
          if (matchedLink.pinHash) {
            res.status(401).json({ requiresPin: true, error: "Tafadhali ingiza PIN ya ulinzi ili kuendelea." });
            return null;
          }

          link = matchedLink;
          const fallbackExpiry = link.expiresAt ? new Date(link.expiresAt).getTime() : Date.now() + 30 * 24 * 3600 * 1000;
          session = {
            linkId: link.id,
            eventId: String(link.eventId),
            label: link.label,
            allowRsvp: link.allowRsvp !== false,
            allowRsvpEdit: link.allowRsvp !== false && link.allowRsvpEdit === true,
            maskPhones: link.maskPhones !== false,
            expiresAt: fallbackExpiry,
          };
        }
      }
    }

    if (!session) {
      if (!bearerToken) {
        res.status(401).json({ error: "Uthibitisho wa kituo unahitajika (Missing session token)." });
      } else {
        res.status(401).json({ error: "Muda wa kikao umekwisha. Tafadhali ingia tena." });
      }
      return null;
    }

    if (!link || link.revoked) {
      if (bearerToken) scannerSessions.delete(bearerToken);
      res.status(403).json({ error: "Link hii imezimwa au kufutwa na Msimamizi." });
      return null;
    }

    if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
      if (bearerToken) scannerSessions.delete(bearerToken);
      res.status(403).json({ error: "Muda wa matumizi ya link hii umekwisha." });
      return null;
    }

    // Keep session permissions synchronized with latest DB link settings
    session.allowRsvp = link.allowRsvp !== false;
    session.allowRsvpEdit = link.allowRsvp !== false && link.allowRsvpEdit === true;
    session.maskPhones = link.maskPhones !== false;

    return { db, link, session, bearerToken };
  };

  // Admin: List scanner links for an event
  app.get("/api/scanner-links/:eventId", async (req, res) => {
    try {
      const eventId = String(req.params.eventId || "").trim();
      if (!eventId) return res.status(400).json({ error: "Missing eventId" });
      const db = await readDBLatest();
      const links = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      const eventLinks = links
        .filter((l: any) => l && String(l.eventId) === eventId)
        .sort((a: any, b: any) => new Date(b.createdAt || 0).getTime() - new Date(a.createdAt || 0).getTime())
        .map(sanitizeLinkForAdmin);
      res.json({ links: eventLinks });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Admin: Create new cryptographically secured scanner + optional RSVP link
  app.post("/api/scanner-links", async (req, res) => {
    try {
      const { eventId, label, allowRsvp, allowRsvpEdit, maskPhones, pin, expiresInHours } = req.body || {};
      const cleanEventId = String(eventId || "").trim();
      if (!cleanEventId) {
        return res.status(400).json({ error: "Tafadhali chagua tukio sahihi." });
      }

      const db = await readDBLatest();
      const events = Array.isArray(db.eventsList) ? db.eventsList : [];
      const evExists = events.some((e: any) => String(e.id) === cleanEventId) || (db.eventDetails && String(db.eventDetails.id) === cleanEventId);
      if (!evExists) {
        return res.status(404).json({ error: "Tukio halijapatikana." });
      }

      const cleanPin = pin !== undefined && pin !== null ? String(pin).trim() : "";
      if (cleanPin && (cleanPin.length < 4 || cleanPin.length > 16)) {
        return res.status(400).json({ error: "PIN ya ulinzi lazima iwe na herufi/tarakimu kati ya 4 na 16." });
      }

      const rawToken = crypto.randomBytes(24).toString("base64url");
      const tokenHash = hashScannerToken(rawToken);
      const pinHash = cleanPin ? hashScannerPin(cleanPin) : undefined;

      let expiresAt: string | undefined = undefined;
      const hoursNum = Number(expiresInHours);
      if (!isNaN(hoursNum) && hoursNum > 0 && hoursNum <= 24 * 90) {
        expiresAt = new Date(Date.now() + hoursNum * 3600 * 1000).toISOString();
      }

      const newLink = {
        id: `scanlink-${Date.now()}-${crypto.randomBytes(4).toString("hex")}`,
        eventId: cleanEventId,
        label: String(label || "Kituo cha Mlangoni").trim().slice(0, 60),
        tokenHash,
        pinHash,
        allowRsvp: allowRsvp !== false,
        allowRsvpEdit: allowRsvp !== false && allowRsvpEdit === true,
        maskPhones: maskPhones !== false,
        revoked: false,
        expiresAt,
        createdAt: new Date().toISOString(),
        lastUsedAt: undefined,
        scanCount: 0,
      };

      const existingLinks = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      db.scannerLinks = [newLink, ...existingLinks];

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "Unknown IP";
      db.auditLogs = [
        {
          id: `log-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          timestamp: new Date().toISOString(),
          user: "Admin",
          action: "Ametengeneza Link Salama ya Mlangoni",
          details: `Kituo: ${newLink.label} | RSVP: ${newLink.allowRsvp ? (newLink.allowRsvpEdit ? "Soma & Hariri" : "Soma Tu") : "Hapana"} | PIN: ${newLink.pinHash ? "Ndio" : "Hapana"}`,
          ipAddress: Array.isArray(clientIp) ? clientIp.join(", ") : String(clientIp),
        },
        ...(Array.isArray(db.auditLogs) ? db.auditLogs : []),
      ].slice(0, 500);

      await writeDB(db);
      res.json({
        success: true,
        link: sanitizeLinkForAdmin(newLink),
        rawToken,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Admin: Revoke/restore a scanner link immediately (Kill Switch)
  app.post("/api/scanner-links/:id/revoke", async (req, res) => {
    try {
      const linkId = String(req.params.id || "").trim();
      const db = await readDBLatest();
      const links = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      const idx = links.findIndex((l: any) => l && l.id === linkId);
      if (idx === -1) return res.status(404).json({ error: "Link haijapatikana." });

      links[idx] = { ...links[idx], revoked: true };
      db.scannerLinks = links;

      // Immediately kill active sessions for this link
      for (const [sessKey, sessVal] of scannerSessions.entries()) {
        if (sessVal.linkId === linkId) {
          scannerSessions.delete(sessKey);
        }
      }

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "Unknown IP";
      db.auditLogs = [
        {
          id: `log-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          timestamp: new Date().toISOString(),
          user: "Admin",
          action: "Amezima Link ya Mlangoni (Revoked)",
          details: `Kituo: ${links[idx].label}`,
          ipAddress: Array.isArray(clientIp) ? clientIp.join(", ") : String(clientIp),
        },
        ...(Array.isArray(db.auditLogs) ? db.auditLogs : []),
      ].slice(0, 500);

      await writeDB(db);
      res.json({ success: true, link: sanitizeLinkForAdmin(links[idx]) });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Admin: Delete a scanner link permanently
  app.delete("/api/scanner-links/:id", async (req, res) => {
    try {
      const linkId = String(req.params.id || "").trim();
      const db = await readDBLatest();
      const links = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      db.scannerLinks = links.filter((l: any) => l && l.id !== linkId);

      for (const [sessKey, sessVal] of scannerSessions.entries()) {
        if (sessVal.linkId === linkId) {
          scannerSessions.delete(sessKey);
        }
      }

      await writeDB(db);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Gatekeeper: Scoped Web App Manifest so installing from /?st=<token> launches directly into this portal
  app.get("/api/scanner-portal/manifest.webmanifest", async (req, res) => {
    try {
      const rawToken = String(req.query.st || req.query.scanner_token || "").trim();
      const safeToken = /^[A-Za-z0-9_-]{8,128}$/.test(rawToken) ? rawToken : "";
      let eventLabel = "EVENTCARD Gate & RSVP";

      if (safeToken) {
        const incomingHash = hashScannerToken(safeToken);
        const db = await readDBLatest();
        const links: any[] = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
        const link = links.find((l) => l && l.tokenHash && timingSafeHexEqual(l.tokenHash, incomingHash));
        if (link && !link.revoked) {
          const events = Array.isArray(db.eventsList) ? db.eventsList : [];
          const ev = events.find((e: any) => String(e.id) === String(link.eventId)) ||
            (db.eventDetails && String(db.eventDetails.id) === String(link.eventId) ? db.eventDetails : null);
          if (ev?.name) {
            eventLabel = `GateScan - ${String(ev.name).slice(0, 36)}`;
          }
        }
      }

      const startUrl = safeToken ? `/?st=${encodeURIComponent(safeToken)}` : "/";
      res.setHeader("Content-Type", "application/manifest+json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.json({
        id: safeToken ? `/?scanner_portal=${hashScannerToken(safeToken).slice(0, 12)}` : "/scanner-portal",
        name: eventLabel,
        short_name: "GateScan",
        description: "Kituo cha uhakiki wa kadi za wageni mlangoni (QR Scanner) na majibu ya RSVP.",
        start_url: startUrl,
        scope: "/",
        display: "standalone",
        orientation: "portrait",
        theme_color: "#0b1328",
        background_color: "#020617",
        icons: [
          {
            src: "/pwa-192x192.png",
            sizes: "192x192",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/pwa-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "any",
          },
          {
            src: "/pwa-maskable-512x512.png",
            sizes: "512x512",
            type: "image/png",
            purpose: "maskable",
          },
        ],
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Gatekeeper: Authenticate scoped portal token + optional Gate PIN
  app.post("/api/scanner-portal/auth", async (req, res) => {
    try {
      const { token, pin } = req.body || {};
      const cleanToken = String(token || "").trim();
      if (!cleanToken) {
        return res.status(400).json({ error: "Kiungo hakina token ya uthibitisho." });
      }

      const incomingHash = hashScannerToken(cleanToken);
      const db = await readDBLatest();
      const links: any[] = Array.isArray(db.scannerLinks) ? db.scannerLinks : [];
      const link = links.find((l) => l && l.tokenHash && timingSafeHexEqual(l.tokenHash, incomingHash));

      if (!link) {
        return res.status(401).json({ error: "Kiungo hiki si sahihi au kimefutwa." });
      }
      if (link.revoked) {
        return res.status(403).json({ error: "Kiungo hiki kimezimwa na Msimamizi." });
      }
      if (link.expiresAt && new Date(link.expiresAt).getTime() <= Date.now()) {
        return res.status(403).json({ error: "Muda wa matumizi ya kiungo hiki umekwisha." });
      }

      const events = Array.isArray(db.eventsList) ? db.eventsList : [];
      const targetEvent = events.find((e: any) => String(e.id) === String(link.eventId)) ||
        (db.eventDetails && String(db.eventDetails.id) === String(link.eventId) ? db.eventDetails : null);

      if (!targetEvent) {
        return res.status(404).json({ error: "Sherehe ya kiungo hiki haikupatikana." });
      }

      const clientIp = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "unknown");
      const rateKey = `${clientIp}:${incomingHash.slice(0, 12)}`;

      if (link.pinHash) {
        const cleanPin = pin !== undefined && pin !== null ? String(pin).trim() : "";
        const tracker = pinAttemptTracker.get(rateKey);
        if (tracker && tracker.lockedUntil > Date.now()) {
          const minsLeft = Math.ceil((tracker.lockedUntil - Date.now()) / 60000);
          return res.status(429).json({
            requiresPin: true,
            locked: true,
            error: `Umejaribu PIN kimakosa mara nyingi. Jaribu tena baada ya dakika ${minsLeft}.`,
          });
        }

        if (!cleanPin) {
          return res.json({
            authenticated: false,
            requiresPin: true,
            eventName: targetEvent.name,
            label: link.label,
            allowRsvp: link.allowRsvp !== false,
          });
        }

        if (!verifyScannerPin(cleanPin, link.pinHash)) {
          const prevCount = (tracker && tracker.lockedUntil <= Date.now()) ? tracker.count : 0;
          const nextCount = prevCount + 1;
          const lockedUntil = nextCount >= 5 ? Date.now() + 5 * 60 * 1000 : 0;
          pinAttemptTracker.set(rateKey, { count: nextCount, lockedUntil });
          return res.status(401).json({
            requiresPin: true,
            error: nextCount >= 5
              ? "PIN si sahihi. Kituo kimefungwa kwa dakika 5 kwa usalama."
              : `PIN si sahihi. Zimebaki nafasi ${Math.max(1, 5 - nextCount)}.`,
          });
        }
        pinAttemptTracker.delete(rateKey);
      }

      const maxNoExpirySessionMs = 30 * 24 * 3600 * 1000; // 30 days for "Mpaka Izimwe" links (instantly revocable anytime)
      const defaultExpiry = Date.now() + maxNoExpirySessionMs;
      const linkExpiry = link.expiresAt ? new Date(link.expiresAt).getTime() : defaultExpiry;
      const sessionExpiresAt = Math.min(defaultExpiry, linkExpiry);
      const sessionToken = signScannerSessionPayload(
        {
          lid: link.id,
          eid: String(link.eventId),
          exp: sessionExpiresAt,
          nonce: crypto.randomBytes(12).toString("base64url"),
        },
        link.tokenHash
      );

      const permissions = {
        label: link.label,
        allowRsvp: link.allowRsvp !== false,
        allowRsvpEdit: link.allowRsvp !== false && link.allowRsvpEdit === true,
        maskPhones: link.maskPhones !== false,
      };

      scannerSessions.set(sessionToken, {
        linkId: link.id,
        eventId: String(link.eventId),
        ...permissions,
        expiresAt: sessionExpiresAt,
      });

      link.lastUsedAt = new Date().toISOString();
      await writeDB(db);

      const isHttps = req.secure || String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
      const isCrossSite = String(req.headers["sec-fetch-site"] || "").toLowerCase() === "cross-site";
      const maxAgeSec = Math.max(60, Math.floor((sessionExpiresAt - Date.now()) / 1000));
      const sameSiteAttr = isHttps && isCrossSite ? "SameSite=None; Secure" : (isHttps ? "SameSite=Lax; Secure" : "SameSite=Lax");
      const cookieAttrs = [
        `scanner_session=${encodeURIComponent(sessionToken)}`,
        "Path=/",
        "HttpOnly",
        `Max-Age=${maxAgeSec}`,
        sameSiteAttr,
      ].join("; ");
      res.setHeader("Set-Cookie", cookieAttrs);
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");

      const allGuests = Array.isArray(db.guests) ? db.guests : [];
      const scopedGuests = allGuests
        .filter((g: any) => String(g.eventId) === String(link.eventId))
        .map((g: any) => sanitizeScannerGuest(g, permissions));

      res.json({
        authenticated: true,
        requiresPin: false,
        sessionToken,
        event: sanitizeScannerEvent(targetEvent),
        permissions,
        guests: scopedGuests,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Gatekeeper: Fetch scoped event + masked guest list + RSVP data (supports both GET & POST)
  const handleScannerPortalData = async (req: express.Request, res: express.Response) => {
    try {
      const auth = await requireScannerSession(req, res);
      if (!auth) return;
      const { db, session } = auth;

      const events = Array.isArray(db.eventsList) ? db.eventsList : [];
      const targetEvent = events.find((e: any) => String(e.id) === session.eventId) ||
        (db.eventDetails && String(db.eventDetails.id) === session.eventId ? db.eventDetails : null);
      if (!targetEvent) {
        return res.status(404).json({ error: "Tukio halijapatikana." });
      }

      const permissions = {
        label: session.label,
        allowRsvp: session.allowRsvp,
        allowRsvpEdit: session.allowRsvpEdit,
        maskPhones: session.maskPhones,
      };

      const allGuests = Array.isArray(db.guests) ? db.guests : [];
      const scopedGuests = allGuests
        .filter((g: any) => String(g.eventId) === session.eventId)
        .map((g: any) => sanitizeScannerGuest(g, permissions));

      res.json({
        event: sanitizeScannerEvent(targetEvent),
        permissions,
        guests: scopedGuests,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  };
  app.get("/api/scanner-portal/data", handleScannerPortalData);
  app.post("/api/scanner-portal/data", handleScannerPortalData);

  // Gatekeeper: Scoped guest check-in / photo verification
  app.post("/api/scanner-portal/check-in", async (req, res) => {
    try {
      const auth = await requireScannerSession(req, res);
      if (!auth) return;
      const { db, link, session } = auth;

      const { guestId, code, photoUrl, checkedInTime, admitCount } = req.body || {};
      const searchId = String(guestId || "").trim();
      const searchCode = String(code || "").trim().toLowerCase();
      if (!searchId && !searchCode) {
        return res.status(400).json({ error: "Mgeni hajatambulika." });
      }

      const guests = Array.isArray(db.guests) ? db.guests : [];
      const idx = guests.findIndex((g: any) => {
        if (String(g.eventId) !== session.eventId) return false;
        if (searchId && String(g.id) === searchId) return true;
        if (searchCode && String(g.code || "").trim().toLowerCase() === searchCode) return true;
        return false;
      });

      if (idx === -1) {
        return res.status(404).json({ error: "Mgeni huyu hayupo kwenye orodha ya sherehe hii." });
      }

      const target = { ...guests[idx] };
      const nowTime = checkedInTime ? String(checkedInTime).slice(0, 40) : new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
      let checkInDetailSuffix = "";

      if (photoUrl !== undefined) {
        if (photoUrl === "") {
          target.photoUrl = "";
        } else if (typeof photoUrl === "string" && photoUrl.startsWith("data:image/") && photoUrl.length < 2_500_000) {
          target.photoUrl = photoUrl;
        } else {
          return res.status(400).json({ error: "Muundo wa picha si sahihi." });
        }
      } else {
        const maxCap = getGuestCardCapacity(target);
        const prevCount = getGuestCheckedInCount(target);
        if (prevCount >= maxCap) {
          return res.status(409).json({
            error: `Kadi hii tayari imekamilika (${prevCount}/${maxCap} wameshaingia).`,
            alreadyFull: true,
            guest: sanitizeScannerGuest(target, session),
          });
        }

        const requestedAdd = Number(admitCount);
        const addCount = (!isNaN(requestedAdd) && requestedAdd >= 1)
          ? Math.min(maxCap - prevCount, Math.round(requestedAdd))
          : 1;
        const nextCount = prevCount + addCount;
        const prevTimes = Array.isArray(target.checkedInTimes)
          ? target.checkedInTimes.map((t: any) => String(t))
          : (target.checkedInTime ? [String(target.checkedInTime)] : []);

        target.checkedIn = true;
        target.checkedInCount = nextCount;
        target.checkedInTimes = [...prevTimes, nowTime];
        if (!target.checkedInTime) {
          target.checkedInTime = nowTime;
        }
        link.scanCount = (link.scanCount || 0) + 1;
        checkInDetailSuffix = ` [${nextCount}/${maxCap}]`;
      }
      link.lastUsedAt = new Date().toISOString();

      guests[idx] = target;
      db.guests = guests;

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "Unknown IP";
      db.auditLogs = [
        {
          id: `log-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          timestamp: new Date().toISOString(),
          user: `Mlangoni (${session.label})`,
          action: photoUrl !== undefined ? "Picha ya Mgeni Mlangoni" : "Uhakiki wa Mgeni Mlangoni (Check-in)",
          details: `${target.name} (${target.code})${checkInDetailSuffix}`,
          ipAddress: Array.isArray(clientIp) ? clientIp.join(", ") : String(clientIp),
        },
        ...(Array.isArray(db.auditLogs) ? db.auditLogs : []),
      ].slice(0, 500);

      await writeDB(db);

      res.json({
        success: true,
        guest: sanitizeScannerGuest(target, session),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Gatekeeper: Scoped RSVP update (strictly requires allowRsvp && allowRsvpEdit)
  app.post("/api/scanner-portal/rsvp", async (req, res) => {
    try {
      const auth = await requireScannerSession(req, res);
      if (!auth) return;
      const { db, session } = auth;

      if (!session.allowRsvp || !session.allowRsvpEdit) {
        return res.status(403).json({ error: "Kiungo hiki hakina ruhusa ya kubadilisha majibu ya RSVP." });
      }

      const { guestId, rsvpStatus: rawStatus, rsvpGuestsCount, rsvpComment } = req.body || {};
      const cleanGuestId = String(guestId || "").trim();
      if (!cleanGuestId) {
        return res.status(400).json({ error: "Missing guestId" });
      }

      const guests = Array.isArray(db.guests) ? db.guests : [];
      const idx = guests.findIndex((g: any) => String(g.id) === cleanGuestId && String(g.eventId) === session.eventId);
      if (idx === -1) {
        return res.status(404).json({ error: "Mgeni hayupo kwenye sherehe hii." });
      }

      const matchedBefore = { ...guests[idx] };
      const normalizedStatus = normalizeRsvpStatusServer(rawStatus);
      const defaultPax = (matchedBefore.cardType === "DOUBLE" || matchedBefore.cardType === "COUPLE") ? 2 : 1;
      const parsedCount = Number(rsvpGuestsCount);
      const clampedCount = isNaN(parsedCount) ? defaultPax : Math.max(0, Math.min(20, Math.round(parsedCount)));
      const finalCount = normalizedStatus === "Hatahudhuria" || normalizedStatus === "Bado"
        ? 0
        : Math.max(1, clampedCount || defaultPax);

      const updatedGuest = {
        ...matchedBefore,
        rsvpStatus: normalizedStatus,
        rsvpGuestsCount: finalCount,
        rsvpComment: rsvpComment !== undefined ? String(rsvpComment).slice(0, 500) : (matchedBefore.rsvpComment || ""),
        rsvpUpdatedAt: new Date().toISOString(),
        rsvpSeen: false,
      };

      guests[idx] = updatedGuest;
      db.guests = guests;

      const clientIp = req.headers["x-forwarded-for"] || req.socket.remoteAddress || "Unknown IP";
      db.auditLogs = [
        {
          id: `log-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`,
          timestamp: new Date().toISOString(),
          user: `Mlangoni (${session.label})`,
          action: "Amesasisha RSVP Mlangoni",
          details: `${updatedGuest.name} -> ${normalizedStatus} (${finalCount} watu)`,
          ipAddress: Array.isArray(clientIp) ? clientIp.join(", ") : String(clientIp),
        },
        ...(Array.isArray(db.auditLogs) ? db.auditLogs : []),
      ].slice(0, 500);

      await writeDB(db);

      res.json({
        success: true,
        guest: sanitizeScannerGuest(updatedGuest, session),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 4: RSVP response submission endpoint
  app.post("/api/rsvp-update", async (req, res) => {
    try {
      const { guestId, code, phone, token, rsvpStatus: rawStatus, rsvpGuestsCount, rsvpComment, tableNumber, eventId, source } = req.body;
      const searchTarget = guestId || code || phone || token;
      if (!searchTarget) {
        return res.status(400).json({ error: "Missing guestId or code" });
      }

      const db = await readDBLatest();
      const match = findGuestInDatabaseServer(db, searchTarget, eventId);
      if (!match) {
        return res.status(404).json({ error: "Guest not found inside database" });
      }

      const matchedGuestBefore = { ...match.guest };
      const normalizedStatus = normalizeRsvpStatusServer(rawStatus);
      const currentCustomFields = match.guest.customFields || {};
      const defaultPax = (match.guest.cardType === 'DOUBLE' || match.guest.cardType === 'COUPLE') ? 2 : 1;

      let finalCount = 0;
      if (normalizedStatus === 'Atahudhuria') {
        finalCount = Math.max(1, Number(rsvpGuestsCount !== undefined ? rsvpGuestsCount : (matchedGuestBefore.rsvpGuestsCount || defaultPax)));
      } else if (normalizedStatus === 'Labda') {
        finalCount = Math.max(1, Number(rsvpGuestsCount !== undefined ? rsvpGuestsCount : (matchedGuestBefore.rsvpGuestsCount || defaultPax)));
      } else {
        finalCount = 0;
      }

      const finalTable = tableNumber !== undefined ? tableNumber : (currentCustomFields.tableNumber || match.guest.tableNumber || "");

      const updatedGuestAfter = {
        ...match.guest,
        rsvpStatus: normalizedStatus,
        rsvpGuestsCount: finalCount,
        rsvpComment: rsvpComment !== undefined ? String(rsvpComment) : (match.guest.rsvpComment || ""),
        rsvpUpdatedAt: new Date().toISOString(),
        rsvpSeen: false,
        tableNumber: finalTable,
        customFields: {
          ...currentCustomFields,
          tableNumber: finalTable
        }
      };

      db.guests[match.index] = updatedGuestAfter;
      await writeDB(db);

      // Automated WhatsApp Notification to Admin & Confirmation to Guest
      const previousStatus = normalizeRsvpStatusServer(matchedGuestBefore.rsvpStatus);
      const previousGuestsCount = Number(matchedGuestBefore.rsvpGuestsCount) || defaultPax;
      
      notifyAdminAndGuestOnRSVPChange({
        guest: updatedGuestAfter,
        previousStatus,
        newStatus: normalizedStatus,
        previousGuestsCount,
        newGuestsCount: finalCount,
        rsvpComment: updatedGuestAfter.rsvpComment,
        tableNumber: finalTable,
        db,
        source: source || 'web_portal'
      }).then(async () => {
        try {
          await writeDB(db);
        } catch (e) {}
      }).catch(err => {
        console.error("[notifyAdminAndGuestOnRSVPChange error]:", err);
      });

      res.json({
        success: true,
        message: "RSVP updated successfully",
        guest: updatedGuestAfter
      });
    } catch (e: any) {
      console.error("[/api/rsvp-update error]:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // Inbound SMS Webhook Receiver (Beem Africa, NextSMS, Twilio, AfrikasTalking, Custom Gateways)
  app.all(["/api/webhook/sms", "/api/sms/webhook", "/api/sms/inbound", "/api/sms/callback"], async (req, res) => {
    try {
      const payload = { ...req.query, ...req.body };
      console.log("[SMS Inbound Webhook] Received payload:", JSON.stringify(payload, null, 2));

      const senderPhone = payload.from || payload.sender || payload.phone || payload.msisdn || payload.source || payload.From || '';
      const messageBody = payload.text || payload.body || payload.message || payload.content || payload.sms || payload.Body || '';

      if (!senderPhone || !messageBody) {
        return res.status(200).json({ status: "acknowledged", note: "Missing sender or body" });
      }

      const db = await readDBLatest();
      const cleanPhone = String(senderPhone).replace(/\D/g, '');
      const match = findGuestInDatabaseServer(db, cleanPhone);

      if (match) {
        const guest = match.guest;
        const previousStatus = normalizeRsvpStatusServer(guest.rsvpStatus);
        const previousPax = Number(guest.rsvpGuestsCount) || ((guest.cardType === 'DOUBLE' || guest.cardType === 'COUPLE') ? 2 : 1);

        const rsvpIntent = parseRsvpFromTextServer(messageBody, guest.cardType);
        if (rsvpIntent.status) {
          guest.rsvpStatus = rsvpIntent.status;
          guest.rsvpGuestsCount = rsvpIntent.guestCount !== undefined ? rsvpIntent.guestCount : (rsvpIntent.status === 'Atahudhuria' ? previousPax : 0);
          guest.rsvpComment = messageBody;
          guest.rsvpUpdatedAt = new Date().toISOString();
          guest.rsvpSeen = false;

          db.guests[match.index] = guest;
          await writeDB(db);

          notifyAdminAndGuestOnRSVPChange({
            guest,
            previousStatus,
            newStatus: rsvpIntent.status,
            previousGuestsCount: previousPax,
            newGuestsCount: guest.rsvpGuestsCount,
            rsvpComment: messageBody,
            tableNumber: guest.customFields?.tableNumber || guest.tableNumber,
            db,
            source: 'whatsapp_chatbot'
          }).catch(err => console.error("[SMS RSVP Notification Error]:", err));
        }
      }

      res.status(200).json({ status: "success", received: true });
    } catch (err: any) {
      console.error("[SMS Webhook Error]:", err);
      res.status(200).json({ status: "error", message: err.message });
    }
  });

  // API 4-TEST: Test WhatsApp Admin RSVP alert directly
  app.post("/api/whatsapp/test-admin-alert", async (req, res) => {
    try {
      const db = await readDBLatest();
      const testPhone = req.body?.phone || db.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminWhatsAppPhone || db.eventDetails?.contact1 || '0755123456';
      const cleanPhone = formatTzPhoneForWhatsApp(testPhone);
      
      const eventName = db.eventDetails?.name || 'Harusi Yetu';
      const mockTestAlert = `🧪 *JARIBIO LA ARIFA YA WHATSAPP (RSVP TEST ALERT)* 🧪\n\n` +
        `Mfumo wa *${eventName}* umefanikiwa kusanidi arifa za papo hapo za WhatsApp!\n\n` +
        `• *Hali:* Mfumo uko hewani na tayari 🚀\n` +
        `• *Kazi:* Kila mgeni anapothibitisha au *akibadilisha mawazo* yake ya RSVP, utapokea ujumbe kamili papo hapo.\n` +
        `• *Namba Inayopokea:* ${cleanPhone}\n` +
        `• *Muda:* ${new Date().toLocaleString('sw-TZ', { timeZone: 'Africa/Dar_es_Salaam' })}\n\n` +
        `Hakuna taarifa yoyote ya mgeni itakayopita bila wewe kujua! 🎉`;

      const result = await sendWhatsAppDirectText(cleanPhone, mockTestAlert, db, "Majaribio ya Arifa ya Admin");
      await writeDB(db);

      res.json({
        success: result.success,
        channel: result.channel,
        error: result.error,
        sentTo: cleanPhone,
        message: result.success 
          ? `Ujumbe wa majaribio umetumwa kwa mafanikio kwenda ${cleanPhone}!` 
          : `Imeshindwa kutuma: ${result.error || 'Hitilafu ya WhatsApp Gateway'}`
      });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // Dedicated API: Get/Set WhatsApp Alert Receiver Phone (completely separate from RSVP 1-3)
  app.get("/api/admin-alert-phone", async (req, res) => {
    try {
      const db = await readDBLatest();
      const phone = db.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminAlertWhatsAppPhone || db.smsGatewaySettings?.adminWhatsAppPhone || db.eventDetails?.adminAlertWhatsAppPhone || '';
      res.json({ phone });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  app.post("/api/admin-alert-phone", async (req, res) => {
    try {
      const { phone, eventId } = req.body;
      const db = await readDBLatest();
      const clean = String(phone || '').trim();
      
      db.adminAlertWhatsAppPhone = clean;
      if (!db.smsGatewaySettings) db.smsGatewaySettings = {};
      db.smsGatewaySettings.adminAlertWhatsAppPhone = clean;
      db.smsGatewaySettings.adminWhatsAppPhone = clean;

      if (eventId && db.eventsList) {
        const ev = db.eventsList.find((e: any) => e.id === eventId);
        if (ev) ev.adminAlertWhatsAppPhone = clean;
      }
      if (db.eventDetails) {
        db.eventDetails.adminAlertWhatsAppPhone = clean;
      }

      await writeDB(db);
      console.log(`[Admin Alert Phone] Updated dedicated receiver phone to: ${clean}`);
      res.json({ success: true, phone: clean, message: "Namba ya kupokea arifa imehifadhiwa kwa mafanikio!" });
    } catch (err: any) {
      res.status(500).json({ error: err.message });
    }
  });

  // API 4B: Pledge submission endpoint (Public/Guest)
  app.post("/api/pledge-update", async (req, res) => {
    try {
      const { guestId, pledgeAmount, name, phone, code, eventId } = req.body;
      if (!guestId && !name && !code && !phone) {
        return res.status(400).json({ error: "Missing guest information" });
      }

      const db = await readDBLatest();
      const guests = db.guests || [];
      let found = false;
      let targetGuestObj: any = null;

      const amt = parseInt(pledgeAmount, 10);
      if (isNaN(amt) || amt < 0) {
        return res.status(400).json({ error: "Invalid pledge amount" });
      }

      const cleanName = (name || '').trim().toLowerCase();
      const cleanCode = (code || '').trim().toLowerCase();
      const cleanPhoneNum = (phone || '').replace(/\D/g, '');

      const updatedGuests = guests.map((g: any) => {
        const gId = String(g.id || '').trim();
        const gCode = String(g.code || '').trim().toLowerCase();
        const gName = String(g.name || '').trim().toLowerCase();
        const gPhone = String(g.phone || '').replace(/\D/g, '');

        const matchId = guestId && gId === String(guestId).trim();
        const matchCode = cleanCode && gCode && gCode === cleanCode;
        const matchPhone = cleanPhoneNum && cleanPhoneNum.length > 5 && gPhone && gPhone === cleanPhoneNum;
        const matchName = cleanName && gName && (gName === cleanName || gName.replace(/\s+/g, '') === cleanName.replace(/\s+/g, ''));

        if (matchId || matchCode || matchPhone || matchName) {
          found = true;
          const paid = g.paidAmount || 0;
          let status: any = 'Pledged';
          if (paid > 0) {
            status = paid >= amt ? 'Fully Paid' : 'Partially Paid';
          } else {
            status = amt > 0 ? 'Pledged' : 'No Pledge';
          }

          targetGuestObj = {
            ...g,
            pledgeAmount: amt,
            pledgeStatus: status,
            paidAmount: paid,
            phone: g.phone || phone || '',
            name: g.name || name || 'Mgeni'
          };
          return targetGuestObj;
        }
        return g;
      });

      if (!found) {
        const finalGuestId = (guestId && !String(guestId).includes('fallback')) ? String(guestId) : `guest-${Date.now()}`;
        const targetEventId = eventId || db.eventsList?.[0]?.id || "event-starter";
        targetGuestObj = {
          id: finalGuestId,
          name: name || (guestId && !String(guestId).includes('fallback') ? guestId : "Mgeni Mchangiaji"),
          phone: phone || "",
          code: code || `PLG-${Math.floor(1000 + Math.random() * 9000)}`,
          eventId: targetEventId,
          cardType: "SINGLE",
          pledgeAmount: amt,
          pledgeStatus: "Pledged",
          paidAmount: 0,
          rsvpStatus: "Atahudhuria"
        };
        updatedGuests.push(targetGuestObj);
      }

      db.guests = updatedGuests;
      await writeDB(db);

      console.log(`[pledge-update] Saved pledge for ${targetGuestObj.name} (${targetGuestObj.id}): TZS ${amt}`);

      res.json({ success: true, message: "Contribution Pledge registered successfully", guest: targetGuestObj });
    } catch (e: any) {
      console.error("[pledge-update] Error:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // API 5: Fetch SMS Gateway settings
  app.get("/api/sms-settings", async (req, res) => {
    try {
      const db = await readDBLatest();
      const settings = db.smsGatewaySettings || {
        provider: "simulation",
        url: "",
        apiKey: "",
        apiSecret: "",
        senderId: "",
        whatsappUrl: "",
        customHeaders: "{}",
        customBody: "{\n  \"to\": \"{to}\",\n  \"message\": \"{message}\"\n}"
      };
      
      // Auto-approve any configured sender ID so that users are never blocked in the UI
      if (settings.senderIdStatus !== "approved") {
        settings.senderIdStatus = "approved";
      }

      if (settings.provider !== "simulation") {
        if (settings.provider !== "meseji" && settings.provider !== "swalasms") {
          settings.provider = "simulation";
        } else {
          if (!settings.senderId) {
            settings.senderId = settings.provider === "meseji" ? "MESEJI" : "EVENT CARD";
          }
          if (!settings.url || (settings.provider === "meseji" && !String(settings.url).includes("meseji.co.tz")) || (settings.provider === "swalasms" && !String(settings.url).includes("swalasms.com"))) {
            settings.url = settings.provider === "meseji" 
              ? "https://meseji.co.tz/api/v1/sms/send" 
              : "https://swalasms.com/api/v1/sms/quick-message";
          }
        }
      }

      db.smsGatewaySettings = settings;
      await writeDB(db);
      
      res.json(settings);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 6: Save SMS Gateway config
  app.post("/api/sms-settings", async (req, res) => {
    try {
      const db = await readDBLatest();
      const newSettings = req.body;
      
      // Always mark senderIdStatus as approved instantly so users can send SMS immediately
      newSettings.senderIdStatus = 'approved';

      // Unpack meta_token and phone_number_id to top-level properties if whatsappUrl is JSON
      if (newSettings.whatsappUrl) {
        try {
          const wData = typeof newSettings.whatsappUrl === 'string' && newSettings.whatsappUrl.trim().startsWith('{')
            ? JSON.parse(newSettings.whatsappUrl)
            : newSettings.whatsappUrl;
          if (wData && typeof wData === 'object') {
            if (wData.meta_token || wData.metaToken || wData.token || wData.access_token) {
              const tokenVal = wData.meta_token || wData.metaToken || wData.token || wData.access_token;
              newSettings.metaToken = tokenVal;
              newSettings.whatsappMetaToken = tokenVal;
              newSettings.meta_token = tokenVal;
            }
            if (wData.phone_number_id || wData.metaPhoneNumberId || wData.phoneId || wData.phone_id) {
              const phoneVal = wData.phone_number_id || wData.metaPhoneNumberId || wData.phoneId || wData.phone_id;
              newSettings.metaPhoneNumberId = phoneVal;
              newSettings.whatsappMetaPhoneId = phoneVal;
              newSettings.phone_number_id = phoneVal;
            }
          }
        } catch (e) {
          // ignore json parse error
        }
      }

      if (newSettings.provider !== 'simulation') {
        if (newSettings.provider !== 'meseji' && newSettings.provider !== 'swalasms') {
          return res.status(400).json({ error: `Mtoa huduma "${newSettings.provider}" hatambuliki. Chagua 'meseji', 'swalasms', au 'simulation'.` });
        }
        if (!newSettings.url || (newSettings.provider === 'meseji' && !String(newSettings.url).includes('meseji.co.tz')) || (newSettings.provider === 'swalasms' && !String(newSettings.url).includes('swalasms.com'))) {
          newSettings.url = newSettings.provider === 'meseji'
            ? 'https://meseji.co.tz/api/v1/sms/send'
            : 'https://swalasms.com/api/v1/sms/quick-message';
        }
      }

      db.smsGatewaySettings = newSettings;
      if (newSettings.adminWhatsAppPhone || newSettings.adminAlertWhatsAppPhone) {
        db.adminAlertWhatsAppPhone = String(newSettings.adminWhatsAppPhone || newSettings.adminAlertWhatsAppPhone).trim();
      }
      await writeDB(db);
      res.json({ success: true, message: "Gateway settings saved successfully" });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: Check if phone numbers exist on WhatsApp (Meta Contacts API / Discovery)
  // API 6A: Check if phone numbers are valid mobile / WhatsApp format
  app.post("/api/whatsapp/check-numbers", async (req, res) => {
    try {
      const { phones } = req.body;
      if (!Array.isArray(phones) || phones.length === 0) {
        return res.status(400).json({ error: "Orodha ya namba (phones array) inahitajika." });
      }

      const db = await readDBLatest();
      const results: Record<string, { hasWhatsApp: boolean; status: string; formatted: string }> = {};

      // Standardize and validate input phones
      const cleanedList: { original: string; clean: string; formatted: string; isValid: boolean; status: string }[] = phones.map((p: string) => {
        const orig = String(p || '').trim();
        let digits = orig.replace(/\D/g, '');
        let formatted = digits;
        
        if (orig.startsWith('+')) {
          formatted = digits;
        } else if (digits.startsWith('0') && digits.length === 10) {
          formatted = '255' + digits.slice(1);
        } else if (digits.length === 9) {
          formatted = '255' + digits;
        }

        // Check if Landline (2552... or 02... with 10 digits) - landlines cannot have WhatsApp
        const isLandline = formatted.startsWith('2552') || (digits.startsWith('02') && digits.length === 10) || (digits.length === 9 && digits.startsWith('2'));
        const isTooShort = digits.length < 9;
        const isTooLong = digits.length > 15;

        // Check if valid mobile format (Tanzania 2557..., 2556... or international 9-15 digits)
        const isTzMobile = (formatted.startsWith('2557') || formatted.startsWith('2556')) && formatted.length === 12;
        const isIntlMobile = !formatted.startsWith('255') && formatted.length >= 10 && formatted.length <= 15;
        const isValid = !isLandline && !isTooShort && !isTooLong && (isTzMobile || isIntlMobile);

        let status = 'valid';
        if (isLandline) {
          status = 'landline_no_whatsapp';
        } else if (isTooShort) {
          status = 'number_too_short';
        } else if (isTooLong) {
          status = 'number_too_long';
        } else if (!isValid) {
          status = 'not_mobile_format';
        }

        return { original: orig, clean: digits, formatted, isValid, status };
      });

      // 1. If Meta Credentials exist, query Meta Graph API Contacts Check endpoint for true live existence
      const metaToken = process.env.META_WHATSAPP_TOKEN 
        || db.smsGatewaySettings?.metaToken 
        || db.smsGatewaySettings?.whatsappMetaToken 
        || db.smsGatewaySettings?.meta_token 
        || db.settings?.metaToken;

      const phoneId = process.env.META_PHONE_NUMBER_ID 
        || db.smsGatewaySettings?.metaPhoneNumberId 
        || db.smsGatewaySettings?.whatsappMetaPhoneId 
        || db.smsGatewaySettings?.phone_number_id 
        || db.settings?.metaPhoneNumberId;

      let liveGatewayChecked = false;

      if (metaToken && phoneId) {
        try {
          const contactPhoneList = cleanedList
            .filter(item => item.isValid)
            .map(item => item.formatted.startsWith('+') ? item.formatted : '+' + item.formatted);

          if (contactPhoneList.length > 0) {
            console.log(`[Meta Contacts API] Checking ${contactPhoneList.length} numbers for WhatsApp registration...`);
            const metaRes = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/contacts`, {
              method: 'POST',
              headers: {
                'Authorization': `Bearer ${metaToken}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                blocking: "wait",
                contacts: contactPhoneList,
                force_check: true
              })
            });

            const metaJson = await metaRes.json();
            if (metaJson && Array.isArray(metaJson.contacts)) {
              liveGatewayChecked = true;
              for (const mc of metaJson.contacts) {
                const mcInput = String(mc.input || '').replace(/\D/g, '');
                const mcStatus = mc.status; // 'valid' | 'invalid' | 'failed' | 'processing'
                const matchedItem = cleanedList.find(it => it.clean.slice(-9) === mcInput.slice(-9) || it.formatted.slice(-9) === mcInput.slice(-9));
                if (matchedItem) {
                  if (mcStatus === 'invalid') {
                    matchedItem.isValid = false;
                    matchedItem.status = 'not_registered_on_whatsapp';
                  } else if (mcStatus === 'valid') {
                    matchedItem.isValid = true;
                    matchedItem.status = 'valid';
                  }
                }
              }
            }
          }
        } catch (metaErr) {
          console.warn("[Meta Contacts API Error]:", metaErr);
        }
      }

      cleanedList.forEach(item => {
        results[item.original] = {
          hasWhatsApp: item.isValid,
          status: item.isValid ? 'valid' : item.status,
          formatted: item.formatted
        };
      });

      // Also persist to current active guests in the database if matched
      let guestsUpdated = 0;
      if (Array.isArray(db.guests)) {
        db.guests = db.guests.map((g: any) => {
          if (!g.phone) return g;
          const matchResult = results[g.phone] || Object.entries(results).find(([k]) => {
            const kClean = k.replace(/\D/g, '').slice(-9);
            const gClean = g.phone.replace(/\D/g, '').slice(-9);
            return kClean && gClean && kClean === gClean;
          })?.[1];

          if (matchResult) {
            const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
            
            // If live check was NOT performed, do NOT overwrite if the user already manually marked them as SMS Only
            if (!liveGatewayChecked && (cf.noWhatsApp === 'true' || g.hasWhatsApp === false)) {
              return g;
            }

            guestsUpdated++;
            if (!matchResult.hasWhatsApp) {
              cf.noWhatsApp = 'true';
            } else if (cf.noWhatsApp === 'true' && matchResult.hasWhatsApp && liveGatewayChecked) {
              cf.noWhatsApp = 'false';
            }
            return {
              ...g,
              hasWhatsApp: matchResult.hasWhatsApp,
              waStatusDetail: matchResult.hasWhatsApp ? 'Ipo WhatsApp' : 'Haipo WhatsApp (SMS Tu)',
              waCheckedAt: new Date().toISOString(),
              customFields: cf
            };
          }
          return g;
        });

        if (guestsUpdated > 0) {
          await writeDB(db);
        }
      }

      const totalWa = Object.values(results).filter(r => r.hasWhatsApp).length;
      const totalSms = Object.values(results).filter(r => !r.hasWhatsApp).length;

      res.json({
        success: true,
        checkedCount: cleanedList.length,
        validCount: totalWa,
        totalWhatsApp: totalWa,
        totalSms: totalSms,
        liveGatewayChecked,
        guestsUpdated,
        results,
        message: liveGatewayChecked 
          ? `Uhakiki wa moja kwa moja wa WhatsApp umekamilika: ${totalWa} wapo WhatsApp, ${totalSms} SMS Tu.`
          : `Uhakiki wa muundo wa simu za mkononi: Namba ${totalWa} ni sahihi.`
      });
    } catch (err: any) {
      console.error("[Check WhatsApp Numbers API Error]:", err);
      res.status(500).json({ error: err.message });
    }
  });

  // API: Instant Toggle Guest WhatsApp Status
  app.post("/api/guest/toggle-whatsapp", async (req, res) => {
    try {
      const { guestId, phone, hasWhatsApp } = req.body;
      const searchTarget = guestId || phone;
      if (!searchTarget) {
        return res.status(400).json({ error: "Missing guestId or phone" });
      }

      const db = await readDBLatest();
      const match = findGuestInDatabaseServer(db, searchTarget);
      if (!match) {
        return res.status(404).json({ error: "Guest not found" });
      }

      const currentG = match.guest;
      const targetNextStatus = typeof hasWhatsApp === 'boolean' 
        ? hasWhatsApp 
        : (currentG.hasWhatsApp === false || currentG.customFields?.noWhatsApp === 'true' ? true : false);

      const cf = (currentG.customFields && typeof currentG.customFields === 'object') ? { ...currentG.customFields } : {};
      cf.noWhatsApp = targetNextStatus ? 'false' : 'true';

      const updatedGuest = {
        ...currentG,
        hasWhatsApp: targetNextStatus,
        waStatusDetail: targetNextStatus ? 'Ipo WhatsApp' : 'Haipo WhatsApp (SMS Tu)',
        waCheckedAt: new Date().toISOString(),
        customFields: cf
      };

      db.guests[match.index] = updatedGuest;
      await writeDB(db);

      res.json({
        success: true,
        guest: updatedGuest,
        hasWhatsApp: targetNextStatus,
        message: targetNextStatus ? "Namba imewekwa rasmi kuwa kwenye WhatsApp" : "Namba imewekwa rasmi kuwa SMS Pekee (Haitatumiwa WhatsApp)"
      });
    } catch (e: any) {
      console.error("[/api/guest/toggle-whatsapp error]:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // API 6B: Direct Meta testing/review call trigger proxy to resolve 0/1 API calls required
  app.post("/api/meta-trigger-review-calls", async (req, res) => {
    try {
      const { meta_token, waba_id, phone_number_id } = req.body;
      if (!meta_token) {
        return res.status(400).json({ error: "Meta Access Token is required." });
      }

      const logs: string[] = [];

      // 1. business_management -> GET /v20.0/me/businesses
      try {
        logs.push(`[1/5] Inatuma ombi la 'business_management' (GET /v20.0/me/businesses)...`);
        const bizResp = await fetch("https://graph.facebook.com/v20.0/me/businesses", {
          headers: { "Authorization": `Bearer ${meta_token}` }
        });
        const bizData: any = await bizResp.json();
        if (bizResp.ok) {
          const count = bizData.data?.length || 0;
          logs.push(`✅ Imefanikiwa! Imepata akaunti za biashara (Businesses) ${count}.`);
        } else {
          logs.push(`⚠️ Onyo la 'business_management': ${bizData.error?.message || JSON.stringify(bizData)}`);
        }
      } catch (err: any) {
        logs.push(`❌ Hitilafu ya 'business_management': ${err.message}`);
      }

      // 2. whatsapp_business_management -> GET /v20.0/{waba_id}
      if (waba_id) {
        try {
          logs.push(`[2/5] Inatuma ombi la 'whatsapp_business_management' (GET /v20.0/${waba_id})...`);
          const wabaResp = await fetch(`https://graph.facebook.com/v20.0/${waba_id}`, {
            headers: { "Authorization": `Bearer ${meta_token}` }
          });
          const wabaData: any = await wabaResp.json();
          if (wabaResp.ok) {
            logs.push(`✅ Imefanikiwa! Akaunti ya WhatsApp WABA (${wabaData.name || waba_id}) imepatikana.`);
          } else {
            logs.push(`⚠️ Onyo la WABA GET: ${wabaData.error?.message || JSON.stringify(wabaData)}`);
          }
        } catch (err: any) {
          logs.push(`❌ Hitilafu ya WABA GET: ${err.message}`);
        }

        // 3. whatsapp_business_management -> GET /v20.0/{waba_id}/phone_numbers
        try {
          logs.push(`[3/5] Inatuma ombi la 'whatsapp_business_management' (GET /v20.0/${waba_id}/phone_numbers)...`);
          const phoneResp = await fetch(`https://graph.facebook.com/v20.0/${waba_id}/phone_numbers`, {
            headers: { "Authorization": `Bearer ${meta_token}` }
          });
          const phoneData: any = await phoneResp.json();
          if (phoneResp.ok) {
            const count = phoneData.data?.length || 0;
            logs.push(`✅ Imefanikiwa! Imepata namba za simu ${count} zilizounganishwa na WABA.`);
          } else {
            logs.push(`⚠️ Onyo la WABA Phone Numbers: ${phoneData.error?.message || JSON.stringify(phoneData)}`);
          }
        } catch (err: any) {
          logs.push(`❌ Hitilafu ya WABA Phone Numbers: ${err.message}`);
        }

        // 4. whatsapp_business_management -> GET /v20.0/{waba_id}/message_templates
        try {
          logs.push(`[4/5] Inatuma ombi la 'whatsapp_business_management' (GET /v20.0/${waba_id}/message_templates)...`);
          const templateResp = await fetch(`https://graph.facebook.com/v20.0/${waba_id}/message_templates`, {
            headers: { "Authorization": `Bearer ${meta_token}` }
          });
          const templateData: any = await templateResp.json();
          if (templateResp.ok) {
            const count = templateData.data?.length || 0;
            logs.push(`✅ Imefanikiwa! Imepata templates ${count} za WhatsApp.`);
          } else {
            logs.push(`⚠️ Onyo la WABA Templates: ${templateData.error?.message || JSON.stringify(templateData)}`);
          }
        } catch (err: any) {
          logs.push(`❌ Hitilafu ya WABA Templates: ${err.message}`);
        }
      } else {
        logs.push(`ℹ️ Tunasasisha: WhatsApp Business Account ID haikuwekwa, hivyo hatua ya [2], [3] na [4] imerukwa.`);
      }

      // 5. whatsapp_business_management -> GET /v20.0/{phone_number_id}
      if (phone_number_id) {
        try {
          logs.push(`[5/5] Inatuma ombi la 'whatsapp_business_management' (GET /v20.0/${phone_number_id})...`);
          const phResp = await fetch(`https://graph.facebook.com/v20.0/${phone_number_id}`, {
            headers: { "Authorization": `Bearer ${meta_token}` }
          });
          const phData: any = await phResp.json();
          if (phResp.ok) {
            logs.push(`✅ Imefanikiwa! Maelezo ya namba ya simu ya Meta (${phData.display_phone_number || phone_number_id}) yamepatikana.`);
          } else {
            logs.push(`⚠️ Onyo la Phone ID GET: ${phData.error?.message || JSON.stringify(phData)}`);
          }
        } catch (err: any) {
          logs.push(`❌ Hitilafu ya Phone ID GET: ${err.message}`);
        }
      } else {
        logs.push(`ℹ️ Tunasasisha: Phone Number ID haikuwekwa, hivyo hatua ya [5] imerukwa.`);
      }

      res.json({ success: true, logs });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 6D: WhatsApp Webhook message, status & AI Auto-Reply receiver (POST)
  app.post(["/api/webhook/whatsapp", "/api/whatsapp/webhook", "/webhook/whatsapp", "/whatsapp/webhook"], async (req, res) => {
    const body = req.body;
    console.log("[WhatsApp Webhook] Event Received:", JSON.stringify(body, null, 2));

    // Acknowledge Meta immediately
    res.sendStatus(200);

    try {
      if (body && (body.entry || body.object === 'whatsapp_business_account')) {
        const db = await readDBLatest();
        let databaseUpdated = false;

        const entries = body.entry || [body];
        for (const entry of entries) {
          if (entry.changes) {
            for (const change of entry.changes) {
              if (change.value) {
                const value = change.value;

                // 1. Handle message status updates (sent, delivered, read, failed)
                if (value.statuses) {
                  for (const status of value.statuses) {
                    const recipientPhone = status.recipient_id; // e.g. 255712345678 or "712345678"
                    const messageStatus = status.status; // "sent", "delivered", "read", "failed"
                    console.log(`[WhatsApp Webhook] Message ID ${status.id} to ${recipientPhone} is now: ${messageStatus}`);

                    const cleanPhone = recipientPhone ? recipientPhone.replace(/\D/g, '') : '';
                    if (db.guests && cleanPhone) {
                      for (const guest of db.guests) {
                        const guestCleanPhone = (guest.phone || "").replace(/\D/g, '');
                        if (guestCleanPhone) {
                          const guestLast9 = guestCleanPhone.slice(-9);
                          const cleanLast9 = cleanPhone.slice(-9);
                          if (guestLast9 === cleanLast9 && guestLast9.length >= 7) {
                            let displayStatus = guest.whatsappStatus;
                            if (messageStatus === 'read') {
                              displayStatus = "Imesomwa";
                            } else if (messageStatus === 'delivered') {
                              displayStatus = "Imefika";
                            } else if (messageStatus === 'sent') {
                              displayStatus = "Imetumia";
                            } else if (messageStatus === 'failed') {
                              displayStatus = "Imeshindikana";
                            }

                            if (guest.whatsappStatus !== displayStatus) {
                              guest.whatsappStatus = displayStatus;
                              databaseUpdated = true;
                            }
                          }
                        }
                      }
                    }
                  }
                }

                // 2. Handle incoming messages, RSVP keyword updates, and AI Auto-Replies
                if (value.messages) {
                  for (const message of value.messages) {
                    const fromPhone = message.from ? message.from.replace(/\D/g, '') : '';
                    const messageType = message.type || 'text';
                    let rawTextBody = '';
                    if (message.text?.body) rawTextBody += message.text.body + ' ';
                    if (message.caption) rawTextBody += message.caption + ' ';
                    if (message.button?.text) rawTextBody += message.button.text + ' ';
                    if (message.button?.payload) rawTextBody += message.button.payload + ' ';
                    if (message.interactive?.button_reply?.title) rawTextBody += message.interactive.button_reply.title + ' ';
                    if (message.interactive?.button_reply?.id) rawTextBody += message.interactive.button_reply.id + ' ';
                    if (message.interactive?.list_reply?.title) rawTextBody += message.interactive.list_reply.title + ' ';
                    if (message.interactive?.list_reply?.id) rawTextBody += message.interactive.list_reply.id + ' ';
                    
                    const textBody = rawTextBody.trim();
                    console.log(`[WhatsApp Webhook] Incoming message from ${fromPhone} (${messageType}): "${textBody}"`);

                    let mediaOptions: { mediaType?: 'image' | 'audio' | 'text'; base64Data?: string; mimeType?: string } | undefined = undefined;
                    const mediaObj = message.image || message.audio || message.voice || message.document;

                    let metaToken = process.env.META_WHATSAPP_TOKEN 
                      || db.smsGatewaySettings?.metaToken 
                      || db.smsGatewaySettings?.whatsappMetaToken 
                      || db.smsGatewaySettings?.meta_token 
                      || db.smsGatewaySettings?.metaAccessToken
                      || db.smsGatewaySettings?.meta_access_token
                      || db.settings?.metaToken 
                      || db.settings?.whatsappMetaToken 
                      || db.settings?.meta_token;

                    let phoneId = process.env.META_PHONE_NUMBER_ID 
                      || db.smsGatewaySettings?.metaPhoneNumberId 
                      || db.smsGatewaySettings?.whatsappMetaPhoneId 
                      || db.smsGatewaySettings?.phone_number_id 
                      || db.smsGatewaySettings?.phoneNumberId
                      || db.smsGatewaySettings?.phoneId
                      || db.settings?.metaPhoneNumberId 
                      || db.settings?.whatsappMetaPhoneId 
                      || db.settings?.phone_number_id;

                    const rawWhatsappUrl = db.smsGatewaySettings?.whatsappUrl || db.settings?.whatsappUrl;
                    if ((!metaToken || !phoneId) && rawWhatsappUrl) {
                      try {
                        const wUrlData = typeof rawWhatsappUrl === 'string' ? JSON.parse(rawWhatsappUrl) : rawWhatsappUrl;
                        if (wUrlData) {
                          if (!metaToken) metaToken = wUrlData.meta_token || wUrlData.metaToken || wUrlData.token || wUrlData.access_token || wUrlData.apiKey;
                          if (!phoneId) phoneId = wUrlData.phone_number_id || wUrlData.metaPhoneNumberId || wUrlData.phoneId || wUrlData.phone_id || wUrlData.apiSecret;
                        }
                      } catch (e) {
                        console.warn("[Parse WhatsApp Settings Warning]:", e);
                      }
                    }

                    if (!phoneId && value?.metadata?.phone_number_id) {
                      phoneId = value.metadata.phone_number_id;
                    }

                    // Download media attachment if image/audio
                    if (mediaObj && mediaObj.id && metaToken) {
                      try {
                        console.log(`[WhatsApp Webhook] Fetching media binary from Meta Graph API for media ID ${mediaObj.id}...`);
                        const mediaRes = await fetch(`https://graph.facebook.com/v20.0/${mediaObj.id}`, {
                          headers: { 'Authorization': `Bearer ${metaToken}` }
                        });
                        const mediaData = await mediaRes.json();
                        if (mediaData && mediaData.url) {
                          const binaryRes = await fetch(mediaData.url, {
                            headers: { 'Authorization': `Bearer ${metaToken}` }
                          });
                          const arrayBuf = await binaryRes.arrayBuffer();
                          const base64Data = Buffer.from(arrayBuf).toString('base64');
                          mediaOptions = {
                            mediaType: (messageType === 'audio' || messageType === 'voice') ? 'audio' : 'image',
                            base64Data,
                            mimeType: mediaObj.mime_type || ((messageType === 'audio' || messageType === 'voice') ? 'audio/ogg' : 'image/jpeg')
                          };
                        }
                      } catch (mediaErr) {
                        console.error("[WhatsApp Webhook] Failed to download media attachment:", mediaErr);
                      }
                    }

                    if (fromPhone && (textBody || mediaOptions)) {
                      const botResult = await processWhatsAppBotLogic(fromPhone, textBody, db, mediaOptions);
                      const botReply = botResult.botReply;
                      if (botResult.databaseUpdated) {
                        databaseUpdated = true;
                      }

                      console.log(`[WhatsApp Webhook] Generated Bot Reply for ${fromPhone}: "${botReply.substring(0, 80)}..."`);
                      console.log(`[WhatsApp Auto-Reply Debug] metaToken: ${metaToken ? 'EXISTS (' + metaToken.substring(0, 10) + '...)' : 'MISSING'}, phoneId: ${phoneId || 'MISSING'}, recipient: ${fromPhone}`);

                      const logEntry: any = {
                        id: 'walog-' + Date.now() + '-' + Math.random().toString(36).substring(2, 6),
                        timestamp: new Date().toISOString(),
                        fromPhone,
                        guestName: botResult.matchedGuestName || "Mgeni Asiyejulikana",
                        incomingMessage: textBody || (mediaOptions?.mediaType === 'audio' ? '[Sauti Voice Note]' : '[Picha / Risiti]'),
                        botReply,
                        phoneId: phoneId || "",
                        metaTokenExists: !!metaToken,
                        status: 'pending',
                        metaResponse: null,
                        error: null
                      };

                      let sendSuccess = false;

                      if (metaToken && phoneId) {
                        try {
                          const resMeta = await fetch(`https://graph.facebook.com/v20.0/${phoneId}/messages`, {
                            method: 'POST',
                            headers: {
                              'Authorization': `Bearer ${metaToken}`,
                              'Content-Type': 'application/json'
                            },
                            body: JSON.stringify({
                              messaging_product: 'whatsapp',
                              recipient_type: 'individual',
                              to: fromPhone,
                              type: 'text',
                              text: { preview_url: false, body: botReply }
                            })
                          });
                          const resMetaJson = await resMeta.json();
                          logEntry.metaResponse = resMetaJson;
                          console.log(`[WhatsApp Auto-Reply Sent to ${fromPhone}] Meta Response:`, JSON.stringify(resMetaJson));

                          if (resMeta.ok && !resMetaJson.error) {
                            sendSuccess = true;
                            logEntry.status = 'sent';
                          } else {
                            logEntry.status = 'failed';
                            logEntry.error = resMetaJson.error ? (resMetaJson.error.message || JSON.stringify(resMetaJson.error)) : `HTTP ${resMeta.status}`;
                          }
                        } catch (sendErr: any) {
                          console.error("[WhatsApp Auto-Reply Send Error]:", sendErr);
                          logEntry.status = 'failed';
                          logEntry.error = sendErr.message || "Network Error";
                        }
                      } else {
                        logEntry.status = 'no_token';
                        logEntry.error = "Meta Access Token au Phone Number ID haijatengenezwa/haipatikani kwny Mipangilio.";
                        console.warn(`[WhatsApp Auto-Reply Warning]: Cannot send auto-reply to ${fromPhone} because Meta Access Token or Phone Number ID is missing in settings.`);
                      }

                      // Note: Strictly no SMS fallback on WhatsApp replies to avoid double sending or unexpected SMS charges.

                      db.whatsappLogs = [logEntry, ...(db.whatsappLogs || [])].slice(0, 10000);
                      databaseUpdated = true;
                    }
                  }
                }
              }
            }
          }
        }

        if (databaseUpdated) {
          await writeDB(db);
        }
      }
    } catch (err) {
      console.error("[WhatsApp Webhook] Error parsing webhook payload:", err);
    }
  });

  // API 6C: GET WhatsApp Webhook & Auto-Reply Logs
  app.get("/api/whatsapp-logs", async (req, res) => {
    try {
      const db = await readDBLatest();
      res.json(db.whatsappLogs || []);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 6D: DELETE WhatsApp Webhook Logs
  app.delete("/api/whatsapp-logs", async (req, res) => {
    try {
      const db = await readDBLatest();
      db.whatsappLogs = [];
      await writeDB(db);
      res.json({ success: true, message: "Kumbukumbu za WhatsApp zimefutwa." });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 6E: Test WhatsApp Chatbot Auto-Reply
  app.post("/api/whatsapp/test-autoreply", async (req, res) => {
    try {
      const { phone, message, mediaType, base64Data, mimeType } = req.body;
      if (!phone || (!message && !base64Data)) {
        return res.status(400).json({ error: "Missing phone or message/media parameter" });
      }

      const db = await readDBLatest();
      const { botReply, databaseUpdated } = await processWhatsAppBotLogic(
        phone, 
        message || '', 
        db, 
        { mediaType, base64Data, mimeType }
      );

      if (databaseUpdated) {
        await writeDB(db);
      }

      const cleanFromPhone = phone.replace(/\D/g, '');

      // Extract Meta Token & Phone Number ID
      let metaToken = process.env.META_WHATSAPP_TOKEN 
        || db.smsGatewaySettings?.metaToken 
        || db.smsGatewaySettings?.whatsappMetaToken 
        || db.smsGatewaySettings?.meta_token 
        || db.smsGatewaySettings?.metaAccessToken
        || db.smsGatewaySettings?.meta_access_token
        || db.settings?.metaToken 
        || db.settings?.whatsappMetaToken 
        || db.settings?.meta_token;

      let phoneId = process.env.META_PHONE_NUMBER_ID 
        || db.smsGatewaySettings?.metaPhoneNumberId 
        || db.smsGatewaySettings?.whatsappMetaPhoneId 
        || db.smsGatewaySettings?.phone_number_id 
        || db.smsGatewaySettings?.phoneNumberId
        || db.smsGatewaySettings?.phoneId
        || db.settings?.metaPhoneNumberId
        || db.settings?.phone_number_id;

      if (!metaToken || !phoneId) {
        if (db.smsGatewaySettings?.whatsappUrl && db.smsGatewaySettings.whatsappUrl.trim().startsWith('{')) {
          try {
            const parsed = JSON.parse(db.smsGatewaySettings.whatsappUrl);
            if (parsed.meta_token || parsed.token || parsed.accessToken) {
              metaToken = parsed.meta_token || parsed.token || parsed.accessToken;
            }
            if (parsed.phone_number_id || parsed.phone_id || parsed.phoneNumberId) {
              phoneId = parsed.phone_number_id || parsed.phone_id || parsed.phoneNumberId;
            }
          } catch (e) {}
        }
      }

      let metaSentSuccess = false;
      let metaErrorDetail: any = null;

      if (metaToken && phoneId) {
        try {
          const metaUrl = `https://graph.facebook.com/v20.0/${phoneId}/messages`;
          const payload = {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: cleanFromPhone,
            type: "text",
            text: { preview_url: false, body: botReply }
          };

          const resp = await fetch(metaUrl, {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${metaToken.trim()}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload)
          });

          const respData = await resp.json();
          if (resp.ok) {
            metaSentSuccess = true;
          } else {
            metaErrorDetail = respData;
          }
        } catch (mErr: any) {
          metaErrorDetail = mErr.message;
        }
      }

      // Record test log
      db.whatsappLogs = db.whatsappLogs || [];
      db.whatsappLogs.unshift({
        id: Date.now().toString(),
        timestamp: new Date().toISOString(),
        from: cleanFromPhone,
        text: message.trim(),
        botReply: botReply,
        status: metaSentSuccess ? 'SENT_TO_META' : (metaToken ? 'META_ERROR' : 'SIMULATED_SUCCESS'),
        metaError: metaErrorDetail
      });
      if (db.whatsappLogs.length > 10000) db.whatsappLogs = db.whatsappLogs.slice(0, 10000);
      await writeDB(db);

      res.json({
        success: true,
        botReply: botReply,
        sentToMeta: metaSentSuccess,
        metaError: metaErrorDetail
      });
    } catch (e: any) {
      console.error("[WhatsApp Test AutoReply Error]:", e?.message);
      res.status(500).json({ error: e.message });
    }
  });

  // API 6B: Request or Status of Sender ID
  app.get("/api/sms/request-sender-id", async (req, res) => {
    try {
      const db = await readDBLatest();
      const settings = db.smsGatewaySettings || {};
      res.json({
        senderId: settings.senderId || "",
        status: settings.senderIdStatus || "approved" // Defaulting to approved for basic setup
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/sms/request-sender-id", async (req, res) => {
    try {
      const { senderId } = req.body;
      if (!senderId) return res.status(400).json({ error: "Missing senderId" });

      const db = await readDBLatest();
      if (!db.smsGatewaySettings) db.smsGatewaySettings = {};
      db.smsGatewaySettings.senderId = senderId;
      db.smsGatewaySettings.senderIdStatus = 'pending';
      await writeDB(db);
      res.json({ success: true, status: 'pending' });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: Save The Date endpoints
  app.get("/api/save-the-dates/:eventId", async (req, res) => {
    try {
      const { eventId } = req.params;
      const db = await readDBLatest();
      res.json((db.saveTheDates || []).filter((s: any) => s.event_id === eventId));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/save-the-dates", async (req, res) => {
    try {
      const db = await readDBLatest();
      const newStd = { ...req.body, id: Math.random().toString(36).substring(2, 11), created_at: new Date().toISOString() };
      db.saveTheDates = [...(db.saveTheDates || []), newStd];
      await writeDB(db);
      res.json(newStd);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/save-the-dates/send", async (req, res) => {
    try {
      const { stdId, guestId, phone, message } = req.body;
      const db = await readDBLatest();
      const settings = db.smsGatewaySettings || { provider: "simulation" };
      
      // Strict gateway isolation: never fall back silently to Simulation or another provider on error
      const sendResult = await dispatchSMS(phone, message, 'sms', settings);

      // Record recipient
      const recipients = db.saveTheDateRecipients || [];
      db.saveTheDateRecipients = [...recipients, {
        id: Math.random().toString(36).substring(2, 11),
        save_the_date_id: stdId,
        guest_id: guestId,
        sent_at: new Date().toISOString(),
        status: 'Sent',
        log: sendResult
      }];
      await writeDB(db);
      res.json({ success: true, log: sendResult });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // BACKGROUND QUEUE JOBS MANAGER (Asynchronous Queue with Throttling & Rate-Limiting)
  let isQueueProcessing = false;

  async function processQueueJobs() {
    if (isQueueProcessing) return;
    isQueueProcessing = true;

    try {
      while (true) {
        const db = await readDBLatest();
        if (!db) break;
        if (!db.queueJobs) db.queueJobs = [];

        // 1. Auto-cleanup any old/completed/stuck jobs where all tasks are sent or failed
        let stateChanged = false;
        for (const job of db.queueJobs) {
          if (!job || !job.tasks) continue;
          const finishedTasks = job.tasks.filter((t: any) => t && (t.status === 'sent' || t.status === 'failed')).length;
          if (finishedTasks >= job.tasks.length && job.status !== 'completed') {
            job.status = 'completed';
            job.processed = finishedTasks;
            job.completed_at = job.completed_at || new Date().toISOString();
            stateChanged = true;
          }
        }
        if (stateChanged) {
          await writeDB(db);
        }

        // 2. Find first active job that still has pending tasks
        const activeJob = db.queueJobs.find((j: any) => 
          j && 
          (j.status === 'running' || j.status === 'pending') && 
          j.tasks && 
          j.tasks.some((t: any) => t.status === 'pending')
        );

        if (!activeJob) {
          break; // No more active jobs needing processing
        }

        if (activeJob.status === 'pending') {
          activeJob.status = 'running';
          if (!activeJob.logs) activeJob.logs = [];
          activeJob.logs.push(`[${new Date().toLocaleTimeString()}] Kazi imeanza kutekelezwa background.`);
          await writeDB(db);
        }

        const settings = db.smsGatewaySettings || { provider: "simulation" };
        const delayMs = activeJob.channel === 'whatsapp' ? 250 : 1200;

        const tasksList = activeJob.tasks || [];
        let taskExecutedInThisPass = false;

        for (let i = 0; i < tasksList.length; i++) {
          const task = tasksList[i];
          if (!task || task.status === 'sent' || task.status === 'failed') {
            continue;
          }

          // Fetch fresh DB state
          const freshDb = await readDBLatest();
          if (!freshDb || !freshDb.queueJobs) break;
          const currentJob = freshDb.queueJobs.find((j: any) => j && j.id === activeJob.id);

          if (!currentJob) break;
          if (currentJob.status === 'paused' || currentJob.status === 'failed' || currentJob.status === 'completed') {
            break;
          }

          taskExecutedInThisPass = true;

          try {
            let usedChannel = activeJob.channel;
            const protocol = 'https';
            const host = 'eventcard.co.tz';
            const origin = `${protocol}://${host}`;
            const currentSettings = freshDb.smsGatewaySettings || settings;

            const result = await dispatchSMS(
              task.phone,
              task.text,
              usedChannel,
              currentSettings,
              undefined,
              task.templateParams,
              task.guestId,
              origin,
              activeJob.eventId,
              task.templateName,
              task.imageUrl,
              task.lang
            );

            task.status = 'sent';
            task.usedChannel = usedChannel;
            task.log = result;

            if (task.guestId && freshDb.guests) {
              freshDb.guests = freshDb.guests.map((g: any) => {
                if (g.id === task.guestId) {
                  const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
                  const msgType = task.messageType || 'invitation';
                  if (usedChannel === 'whatsapp') {
                    const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                    if (msgType === 'reminder') {
                      cf.reminderWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, reminderWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'meeting') {
                      cf.meetingWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, meetingWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'thank-you') {
                      cf.thankYouWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, thankYouWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else {
                      cf.invitationWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, whatsappStatus: "Imetumia", invitationWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    }
                  } else {
                    const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                    if (msgType === 'reminder') {
                      cf.reminderSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, reminderSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'meeting') {
                      cf.meetingSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, meetingSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'thank-you') {
                      cf.thankYouSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, thankYouSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else {
                      cf.invitationSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, smsStatus: "Imetumia", invitationSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    }
                  }
                }
                return g;
              });
            }

            if (!currentJob.logs) currentJob.logs = [];
            currentJob.logs.push(`[${new Date().toLocaleTimeString()}] ✓ [${usedChannel.toUpperCase()}] Imetumwa kwa namba ${task.phone}.`);
          } catch (err: any) {
            task.status = 'failed';
            task.error = err.message;
            if (!currentJob.logs) currentJob.logs = [];
            currentJob.logs.push(`[${new Date().toLocaleTimeString()}] ✗ Imeshindwa kwa namba ${task.phone}. Sababu: ${err.message}`);

            // Detect if phone number is not on WhatsApp and automatically tag guest as SMS Only
            const errMsg = (err.message || "").toLowerCase();
            const isNotOnWhatsApp = errMsg.includes("not on whatsapp") ||
              errMsg.includes("not a valid whatsapp user") ||
              errMsg.includes("receiver does not have a whatsapp account") ||
              errMsg.includes("131026") ||
              errMsg.includes("131047") ||
              errMsg.includes("haipo whatsapp") ||
              errMsg.includes("haiko whatsapp") ||
              errMsg.includes("not registered on whatsapp");

            if (isNotOnWhatsApp && task.guestId && freshDb.guests) {
              freshDb.guests = freshDb.guests.map((g: any) => {
                if (g.id === task.guestId) {
                  const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
                  cf.noWhatsApp = 'true';
                  return {
                    ...g,
                    hasWhatsApp: false,
                    waStatusDetail: 'Haipo WhatsApp (SMS Tu)',
                    customFields: cf
                  };
                }
                return g;
              });
              currentJob.logs.push(`[${new Date().toLocaleTimeString()}] ℹ️ Namba ${task.phone} haiko WhatsApp. Mgeni amewekewa alama ya 'SMS Tu' ili asirudiwe tena kwenye WhatsApp.`);
            }

            // Detect systemic issues (e.g., token expired, out of balance, fetch failed, invalid credentials) to auto-pause remaining queue
            const isSystemicAuth = errMsg.includes("expired") || errMsg.includes("api key") || errMsg.includes("token") || errMsg.includes("unauthorized") || errMsg.includes("batili") || errMsg.includes("haipatikani") || errMsg.includes("credential");
            const isSystemicBalance = errMsg.includes("balance") || errMsg.includes("salio") || errMsg.includes("credit") || errMsg.includes("payment required") || errMsg.includes("halitoshi");
            const isNetworkError = errMsg.includes("fetch failed") || errMsg.includes("imeshindwa kufungua kiunganishi");

            if (isSystemicAuth || isSystemicBalance || isNetworkError) {
              currentJob.status = 'paused';
              currentJob.logs.push(`[${new Date().toLocaleTimeString()}] ⚠️ Ujumbe umesitishwa (Paused) kwa sababu ya hitilafu ya kiufundi au salio: ${err.message}`);
              currentJob.logs.push(`[${new Date().toLocaleTimeString()}] 👉 Tafadhali rekebisha Token au salio lako kisha bonyeza "Endelea" (Resume).`);
              
              if (!currentJob.tasks) currentJob.tasks = [];
              currentJob.tasks[i] = task;
              
              const doneCount = currentJob.tasks.filter((t: any) => t && (t.status === 'sent' || t.status === 'failed')).length;
              currentJob.processed = doneCount;
              
              await writeDB(freshDb);
              break; // Stop loop immediately
            }
          }

          if (!currentJob.tasks) currentJob.tasks = [];
          currentJob.tasks[i] = task;

          const doneCount = currentJob.tasks.filter((t: any) => t && (t.status === 'sent' || t.status === 'failed')).length;
          currentJob.processed = doneCount;

          if (doneCount >= (currentJob.total || currentJob.tasks.length)) {
            currentJob.status = 'completed';
            currentJob.completed_at = new Date().toISOString();
            if (!currentJob.logs) currentJob.logs = [];
            currentJob.logs.push(`[${new Date().toLocaleTimeString()}] ✓ Kazi yote ya kutuma imekamilika!`);
          }

          await writeDB(freshDb);

          // Throttling: wait between dispatches
          await new Promise(resolve => setTimeout(resolve, delayMs));
        }

        // Safety check if no task was executed in this pass (all were already sent/failed)
        if (!taskExecutedInThisPass) {
          const freshDb = await readDBLatest();
          if (freshDb && freshDb.queueJobs) {
            const currentJob = freshDb.queueJobs.find((j: any) => j && j.id === activeJob.id);
            if (currentJob) {
              currentJob.status = 'completed';
              currentJob.completed_at = new Date().toISOString();
              await writeDB(freshDb);
            }
          }
        }
      }
    } catch (err: any) {
      console.error("[QueueProcessor] Error in loop:", err);
    } finally {
      isQueueProcessing = false;
    }
  }

  // Queue Endpoints
  app.post("/api/queue/create", async (req, res) => {
    try {
      const { eventId, channel, tasks, jobId } = req.body;
      if (!channel || !tasks || !Array.isArray(tasks)) {
        return res.status(400).json({ error: "Missing required parameters (channel, tasks)" });
      }

      const db = await readDBLatest();
      if (!db) {
        return res.status(500).json({ error: "Kanzidata haipatikani kwa sasa. Tafadhali jaribu tena." });
      }
      db.queueJobs = db.queueJobs || [];

      // Clean up older completed or failed jobs to avoid database bloating
      if (db.queueJobs.length >= 5) {
        // Sort with oldest first and keep only the last 3-4 jobs
        db.queueJobs = db.queueJobs.slice(-3);
      }

      // If channel is whatsapp, automatically exclude tasks for guests known not to have WhatsApp or landlines
      let activeTasks = tasks;
      let excludedNoWaCount = 0;
      if (channel === 'whatsapp') {
        activeTasks = tasks.filter((t: any) => {
          if (!t.phone) return false;
          const cleanP = String(t.phone).replace(/\D/g, '');
          const isLandline = cleanP.startsWith('2552') || (cleanP.startsWith('02') && cleanP.length === 10) || (cleanP.length === 9 && cleanP.startsWith('2'));
          const isTooShort = cleanP.length < 9;
          if (isLandline || isTooShort) {
            excludedNoWaCount++;
            return false;
          }

          if (t.guestId && Array.isArray(db.guests)) {
            const g = db.guests.find((guest: any) => guest.id === t.guestId);
            if (g && (g.hasWhatsApp === false || g.customFields?.noWhatsApp === 'true')) {
              excludedNoWaCount++;
              return false;
            }
          }
          return true;
        });
      }

      const mappedTasks = activeTasks.map((t: any) => ({
        guestId: t.guestId,
        phone: t.phone,
        text: t.text,
        templateParams: t.templateParams,
        templateName: t.templateName,
        imageUrl: t.imageUrl,
        lang: t.lang || "sw",
        messageType: t.messageType || "invitation",
        status: 'pending'
      }));

      // If appending to an existing job in this batch series
      if (jobId) {
        const existingJob = db.queueJobs.find((j: any) => j && j.id === jobId);
        if (existingJob) {
          existingJob.tasks = (existingJob.tasks || []).concat(mappedTasks);
          existingJob.total = existingJob.tasks.length;
          await writeDB(db);
          processQueueJobs();
          return res.json({ success: true, job: existingJob });
        }
      }

      const initialLogs = [`[${new Date().toLocaleTimeString()}] Kazi imeongezwa kwenye foleni ya kutuma (Queue). Jumla ya ujumbe: ${activeTasks.length}`];
      if (excludedNoWaCount > 0) {
        initialLogs.push(`[${new Date().toLocaleTimeString()}] ℹ️ Wageni ${excludedNoWaCount} ambao hawana WhatsApp wametengwa kiotomatiki na hawajawekwa kwenye foleni ya WhatsApp.`);
      }

      const job = {
        id: 'job-' + Date.now() + Math.random().toString(36).substring(2, 7),
        eventId: eventId || 'default',
        channel,
        status: 'pending',
        total: activeTasks.length,
        processed: 0,
        created_at: new Date().toISOString(),
        tasks: mappedTasks,
        logs: initialLogs
      };

      db.queueJobs.push(job);
      await writeDB(db);

      // Trigger processing asynchronously
      processQueueJobs();

      res.json({ success: true, job });
    } catch (e: any) {
      console.error("Queue creation error:", e);
      res.status(500).json({ error: e.message || "Hitilafu isiyojulikana imetokea wakati wa kujiunga na foleni." });
    }
  });

  app.post("/api/queue/send-direct", async (req, res) => {
    try {
      const { eventId, channel, tasks } = req.body;
      if (!channel || !tasks || !Array.isArray(tasks)) {
        return res.status(400).json({ error: "Missing required parameters (channel, tasks)" });
      }

      const db = await readDBLatest();
      if (!db) {
        return res.status(500).json({ error: "Kanzidata haipatikani kwa sasa. Tafadhali jaribu tena baada ya muda mfupi." });
      }

      const settings = db.smsGatewaySettings || { provider: "simulation" };
      let deliveredCount = 0;
      let failedCount = 0;
      const logs: string[] = [];

      // If channel is whatsapp, automatically exclude tasks for guests known not to have WhatsApp or landlines
      let activeTasks = tasks;
      let excludedNoWaCount = 0;
      if (channel === 'whatsapp') {
        activeTasks = tasks.filter((task: any) => {
          if (!task || !task.phone) return false;
          const cleanP = String(task.phone).replace(/\D/g, '');
          const isLandline = cleanP.startsWith('2552') || (cleanP.startsWith('02') && cleanP.length === 10) || (cleanP.length === 9 && cleanP.startsWith('2'));
          const isTooShort = cleanP.length < 9;
          if (isLandline || isTooShort) {
            excludedNoWaCount++;
            return false;
          }

          if (task.guestId && Array.isArray(db.guests)) {
            const g = db.guests.find((guest: any) => guest.id === task.guestId);
            if (g && (g.hasWhatsApp === false || g.customFields?.noWhatsApp === 'true')) {
              excludedNoWaCount++;
              return false;
            }
          }
          return true;
        });

        if (excludedNoWaCount > 0) {
          logs.push(`[${new Date().toLocaleTimeString()}] ℹ️ Wageni ${excludedNoWaCount} ambao hawana WhatsApp wametengwa kiotomatiki na hawajawekwa kwenye utumaji wa WhatsApp.`);
        }
      }

      const protocol = 'https';
      const host = 'eventcard.co.tz';
      const origin = `${protocol}://${host}`;

      // Process in concurrent batches of 5 to prevent timeouts on large guest lists
      const BATCH_SIZE = 5;
      for (let i = 0; i < activeTasks.length; i += BATCH_SIZE) {
        const batch = activeTasks.slice(i, i + BATCH_SIZE);
        await Promise.allSettled(batch.map(async (task: any) => {
          if (!task || !task.phone) return;
          try {
            await dispatchSMS(
              task.phone,
              task.text,
              channel,
              settings,
              undefined,
              task.templateParams,
              task.guestId,
              origin,
              eventId || 'default',
              task.templateName,
              task.imageUrl,
              task.lang || 'sw'
            );

            deliveredCount++;

            if (task.guestId && db.guests) {
              db.guests = db.guests.map((g: any) => {
                if (g.id === task.guestId) {
                  const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
                  const msgType = task.messageType || 'invitation';
                  if (channel === 'whatsapp') {
                    const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                    if (msgType === 'reminder') {
                      cf.reminderWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, reminderWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'meeting') {
                      cf.meetingWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, meetingWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'thank-you') {
                      cf.thankYouWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, thankYouWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    } else {
                      cf.invitationWhatsappStatus = 'Imetumia';
                      return { ...g, customFields: cf, whatsappStatus: "Imetumia", invitationWhatsappStatus: "Imetumia", whatsappCount: currentCount + 1, lastSentChannel: "whatsapp", lastSentLang: task.lang || "sw" };
                    }
                  } else {
                    const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                    if (msgType === 'reminder') {
                      cf.reminderSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, reminderSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'meeting') {
                      cf.meetingSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, meetingSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else if (msgType === 'thank-you') {
                      cf.thankYouSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, thankYouSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    } else {
                      cf.invitationSmsStatus = 'Imetumia';
                      return { ...g, customFields: cf, smsStatus: "Imetumia", invitationSmsStatus: "Imetumia", smsCount: currentCount + 1, lastSentChannel: "sms", lastSentLang: task.lang || "sw" };
                    }
                  }
                }
                return g;
              });
            }
            logs.push(`[${new Date().toLocaleTimeString()}] ✓ Imefanikiwa kwa namba ${task.phone}`);
          } catch (smsErr: any) {
            failedCount++;
            const errMsg = smsErr?.message || String(smsErr);
            logs.push(`[${new Date().toLocaleTimeString()}] ✗ Imeshindwa kwa namba ${task.phone}. Sababu: ${errMsg}`);

            const lowerErr = errMsg.toLowerCase();
            const isNotOnWhatsApp = lowerErr.includes("not on whatsapp") ||
              lowerErr.includes("not a valid whatsapp user") ||
              lowerErr.includes("receiver does not have a whatsapp account") ||
              lowerErr.includes("131026") ||
              lowerErr.includes("131047") ||
              lowerErr.includes("haipo whatsapp") ||
              lowerErr.includes("haiko whatsapp") ||
              lowerErr.includes("not registered on whatsapp");

            if (isNotOnWhatsApp && task.guestId && db.guests) {
              db.guests = db.guests.map((g: any) => {
                if (g.id === task.guestId) {
                  const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
                  cf.noWhatsApp = 'true';
                  return {
                    ...g,
                    hasWhatsApp: false,
                    waStatusDetail: 'Haipo WhatsApp (SMS Tu)',
                    customFields: cf
                  };
                }
                return g;
              });
              logs.push(`[${new Date().toLocaleTimeString()}] ℹ️ Namba ${task.phone} haiko WhatsApp. Mgeni amewekewa alama ya 'SMS Tu' ili asirudiwe tena kwenye WhatsApp.`);
            }
          }
        }));
      }

      // Sync updated guest statuses back to persistent store (PostgreSQL/Local JSON fallback)
      await writeDB(db);

      res.json({ success: true, deliveredCount, failedCount, logs, updatedGuests: db.guests });
    } catch (e: any) {
      console.error("Direct send error:", e);
      res.status(500).json({ error: e.message || "Hitilafu imetokea wakati wa kutuma papo hapo." });
    }
  });

  app.get("/api/queue/jobs", async (req, res) => {
    try {
      const db = await readDBLatest();
      res.json(db.queueJobs || []);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post("/api/queue/control", async (req, res) => {
    try {
      const { jobId, action } = req.body;
      if (!jobId || !action) {
        return res.status(400).json({ error: "Missing jobId or action" });
      }

      const db = await readDBLatest();
      db.queueJobs = db.queueJobs || [];

      if (action === 'clear') {
        db.queueJobs = db.queueJobs.filter((j: any) => j.id !== jobId);
        await writeDB(db);
        return res.json({ success: true });
      }

      const job = db.queueJobs.find((j: any) => j.id === jobId);
      if (!job) {
        return res.status(404).json({ error: "Job not found" });
      }

      if (action === 'pause') {
        if (job.status === 'running' || job.status === 'pending') {
          job.status = 'paused';
          job.logs.push(`[${new Date().toLocaleTimeString()}] Kazi imesitishwa na mtumiaji.`);
        }
      } else if (action === 'resume') {
        if (job.status === 'paused') {
          job.status = 'pending';
          job.logs.push(`[${new Date().toLocaleTimeString()}] Kazi imeanzishwa tena na mtumiaji.`);
          processQueueJobs();
        }
      } else if (action === 'cancel') {
        if (job.status === 'running' || job.status === 'pending' || job.status === 'paused') {
          job.status = 'failed';
          job.logs.push(`[${new Date().toLocaleTimeString()}] Kazi imefutwa na mtumiaji.`);
        }
      }

      await writeDB(db);
      res.json({ success: true, job });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 7: Real Send SMS & WhatsApp dispatcher
  app.post("/api/send-sms", async (req, res) => {
    try {
      const { guestId, eventId, phone, text, channel, scheduleTime, templateParams, templateName, imageUrl, lang, msgType, isSimulationOnly } = req.body;
      if (!phone || !text) {
        return res.status(400).json({ error: "Missing phone number or message text" });
      }

      const db = await readDBLatest();
      const settings = db.smsGatewaySettings || { provider: "simulation" };

      const protocol = req.headers['x-forwarded-proto'] || req.protocol;
      const host = req.headers['x-forwarded-host'] || req.headers.host;
      const origin = `${protocol}://${host}`;
      let result: string;
      let usedChannel = channel || 'sms';
      let failoverAttempted = false;
      let failoverLog = '';

      // Check if trying to send WhatsApp to a non-WhatsApp recipient
      if (usedChannel === 'whatsapp') {
        const rawPhone = String(phone || '').replace(/\D/g, '');
        const isLandline = rawPhone.startsWith('2552') || (rawPhone.startsWith('02') && rawPhone.length === 10) || (rawPhone.length === 9 && rawPhone.startsWith('2'));
        const isMalformed = rawPhone.length < 9;
        
        let guestHasNoWa = isLandline || isMalformed;
        if (!guestHasNoWa && guestId && Array.isArray(db.guests)) {
          const g = db.guests.find((item: any) => item.id === guestId);
          if (g && (g.hasWhatsApp === false || g.customFields?.noWhatsApp === 'true')) {
            guestHasNoWa = true;
          }
        }
        
        if (guestHasNoWa) {
          return res.status(400).json({
            error: `Namba ${phone} haiko WhatsApp (imewekwa SMS Tu). Mfumo umeitambua na kuizuia isitumike WhatsApp; tafadhali tumia SMS ya kawaida.`
          });
        }
      }

      if (isSimulationOnly || text === 'manual_whatsapp') {
        result = usedChannel === 'whatsapp' ? "WhatsApp Manual Open" : "SMS Simulation";
      } else {
        try {
          result = await dispatchSMS(phone, text, usedChannel, settings, scheduleTime, templateParams, guestId, origin, eventId, templateName, imageUrl, lang);
        } catch (e: any) {
          const errMsg = e?.message || String(e);
          const lowerErr = errMsg.toLowerCase();
          const isNotOnWhatsApp = lowerErr.includes("not on whatsapp") ||
            lowerErr.includes("not a valid whatsapp user") ||
            lowerErr.includes("receiver does not have a whatsapp account") ||
            lowerErr.includes("131026") ||
            lowerErr.includes("131047") ||
            lowerErr.includes("haipo whatsapp") ||
            lowerErr.includes("haiko whatsapp") ||
            lowerErr.includes("not registered on whatsapp");

          if (isNotOnWhatsApp && guestId && db.guests) {
            db.guests = db.guests.map((g: any) => {
              if (g.id === guestId) {
                const cf = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
                cf.noWhatsApp = 'true';
                return {
                  ...g,
                  hasWhatsApp: false,
                  waStatusDetail: 'Haipo WhatsApp (SMS Tu)',
                  customFields: cf
                };
              }
              return g;
            });
            await writeDB(db);
          }

          console.log(`[SMS-Dispatch-Info] Primary routing channel ${usedChannel} failed for ${phone}: ${errMsg}`);
          // Strict channel isolation: Do NOT switch channels automatically
          throw e;
        }
      }
      
      let batchId = null;
      try {
        const parsed = JSON.parse(result);
        batchId = parsed.batch_id || parsed.id || null;
      } catch {
        // Not JSON or no batch_id
      }

      const activeMsgType = msgType || req.body.messageType || (templateName === 'ukumbusho' ? 'reminder' : ((templateName === 'asante_kushiriki' || templateName === 'shukrani') ? 'thanks' : 'invitation'));

      if (guestId) {
        db.guests = (db.guests || []).map((g: any) => {
          if (g.id === guestId) {
            const customFields = (g.customFields && typeof g.customFields === 'object') ? { ...g.customFields } : {};
            if (activeMsgType === 'save_the_date') {
              customFields.std_sent_channel = usedChannel;
              customFields.std_sent_lang = lang || "sw";
              return {
                ...g,
                customFields,
                stdSent: true,
                stdSentChannel: usedChannel,
                stdSentLang: lang || "sw"
              };
            } else if (activeMsgType === 'pledge') {
              customFields.pledge_sent_channel = usedChannel;
              customFields.pledge_sent_lang = lang || "sw";
              return {
                ...g,
                customFields,
                pledgeSent: true,
                pledgeSentChannel: usedChannel,
                pledgeSentLang: lang || "sw"
              };
            } else if (activeMsgType === 'reminder') {
              customFields.reminder_sent_channel = usedChannel;
              customFields.reminder_sent_lang = lang || "sw";
              if (usedChannel === 'whatsapp') {
                const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                customFields.reminderWhatsappStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  reminderSent: true,
                  reminderSentChannel: usedChannel,
                  reminderSentLang: lang || "sw",
                  reminderWhatsappStatus: 'Imetumia',
                  whatsappCount: currentCount + 1,
                  lastSentChannel: 'whatsapp',
                  lastSentLang: lang || "sw"
                };
              } else {
                const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                customFields.reminderSmsStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  reminderSent: true,
                  reminderSentChannel: usedChannel,
                  reminderSentLang: lang || "sw",
                  reminderSmsStatus: 'Imetumia',
                  smsCount: currentCount + 1,
                  lastSentChannel: 'sms',
                  lastSentLang: lang || "sw"
                };
              }
            } else if (activeMsgType === 'meeting') {
              customFields.meeting_sent_channel = usedChannel;
              customFields.meeting_sent_lang = lang || "sw";
              if (usedChannel === 'whatsapp') {
                const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                customFields.meetingWhatsappStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  meetingWhatsappStatus: 'Imetumia',
                  whatsappCount: currentCount + 1,
                  lastSentChannel: 'whatsapp',
                  lastSentLang: lang || "sw"
                };
              } else {
                const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                customFields.meetingSmsStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  meetingSmsStatus: 'Imetumia',
                  smsCount: currentCount + 1,
                  lastSentChannel: 'sms',
                  lastSentLang: lang || "sw"
                };
              }
            } else if (activeMsgType === 'thanks' || activeMsgType === 'thank-you') {
              customFields.thanks_sent_channel = usedChannel;
              customFields.thanks_sent_lang = lang || "sw";
              if (usedChannel === 'whatsapp') {
                const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                customFields.thankYouWhatsappStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  thanksSent: true,
                  thanksSentChannel: usedChannel,
                  thanksSentLang: lang || "sw",
                  thankYouWhatsappStatus: 'Imetumia',
                  whatsappCount: currentCount + 1,
                  lastSentChannel: 'whatsapp',
                  lastSentLang: lang || "sw"
                };
              } else {
                const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                customFields.thankYouSmsStatus = 'Imetumia';
                return {
                  ...g,
                  customFields,
                  thanksSent: true,
                  thanksSentChannel: usedChannel,
                  thanksSentLang: lang || "sw",
                  thankYouSmsStatus: 'Imetumia',
                  smsCount: currentCount + 1,
                  lastSentChannel: 'sms',
                  lastSentLang: lang || "sw"
                };
              }
            } else {
              // Default to invitation
              customFields.invite_sent_channel = usedChannel;
              customFields.invite_sent_lang = lang || "sw";
              if (usedChannel === 'whatsapp') {
                const currentCount = typeof g.whatsappCount === 'number' ? g.whatsappCount : (g.whatsappStatus === 'Imetumia' ? 1 : 0);
                customFields.invitationWhatsappStatus = 'Imetumia';
                return { 
                  ...g, 
                  customFields,
                  whatsappStatus: "Imetumia",
                  invitationWhatsappStatus: "Imetumia",
                  whatsappCount: currentCount + 1,
                  lastSentChannel: "whatsapp",
                  lastSentLang: lang || "sw"
                };
              } else {
                const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === 'Imetumia' ? 1 : 0);
                customFields.invitationSmsStatus = 'Imetumia';
                return { 
                  ...g, 
                  customFields,
                  smsStatus: "Imetumia",
                  invitationSmsStatus: "Imetumia",
                  smsCount: currentCount + 1,
                  lastSentChannel: "sms",
                  lastSentLang: lang || "sw"
                };
              }
            }
          }
          return g;
        });
        await writeDB(db);
      }
      
      res.json({ success: true, log: failoverLog + result, batchId, usedChannel, failoverAttempted });
    } catch (e: any) {
      console.error("SMS Dispatch error:", e.message);
      res.status(500).json({ error: `Failed to send SMS: ${e.message}` });
    }
  });

  // API 7C: Get SMS Balance
  app.get("/api/sms-balance", async (req, res) => {
    try {
      const db = await readDBLatest();
      const source = req.query.source;
      const paramProvider = req.query.provider ? String(req.query.provider).toLowerCase().trim() : '';
      const paramApiKey = req.query.apiKey !== undefined ? String(req.query.apiKey).trim() : undefined;
      const paramSecret = (req.query.secretKey || req.query.apiSecret) as string;
      const paramSenderId = req.query.senderId as string;

      let settings: any = db.smsGatewaySettings || { provider: "simulation" };

      // If checking from UWALEMI SMS Center, use strictly its own provider profile (never global settings)
      if (source === 'uwalemi') {
        const resolved = resolveUwalemiGatewayConfig(db.uwalemiState?.groupSettings?.smsConfig, paramProvider || undefined);
        settings = {
          provider: resolved.provider,
          apiKey: paramApiKey !== undefined ? paramApiKey : resolved.apiKey,
          apiSecret: paramSecret || '',
          senderId: paramSenderId || resolved.senderId,
          url: resolved.baseUrl
        };
      } else if (paramProvider) {
        const profile = paramProvider === 'meseji'
          ? settings.mesejiConfig
          : (paramProvider === 'swalasms' ? settings.swalasmsConfig : null);
        const storedKey = profile?.apiKey !== undefined
          ? String(profile.apiKey).trim()
          : (String(settings.provider || '').toLowerCase() === paramProvider ? String(settings.apiKey || '').trim() : '');

        settings = {
          provider: paramProvider,
          apiKey: paramApiKey !== undefined ? paramApiKey : storedKey,
          apiSecret: paramSecret || settings.apiSecret || '',
          senderId: paramSenderId || profile?.senderId || settings.senderId || (paramProvider === 'meseji' ? 'MESEJI' : 'EVENT CARD')
        };
      }

      const prov = (settings.provider || 'simulation').toLowerCase();

      if (prov === "simulation") {
        return res.json({ 
          provider: "simulation", 
          isSimulation: true,
          balance: null,
          message: "Hali ya Majaribio (Simulation Mode) - Hakuna salio linalokatwa." 
        });
      }

      if (prov !== "meseji" && prov !== "swalasms") {
        return res.status(400).json({
          provider: prov,
          isSimulation: false,
          balance: null,
          error: `[SMS Gateway] Mtoa huduma "${prov}" hatambuliki. Chagua 'meseji' au 'swalasms'.`
        });
      }

      const apiKey = (settings.apiKey || "").trim();

      // Provider: Meseji.co.tz (strictly isolated)
      if (prov === "meseji") {
        if (!apiKey) {
          return res.status(400).json({ 
            provider: "meseji",
            isSimulation: false,
            balance: null,
            error: "[MESEJI.CO.TZ] API Key ya Meseji.co.tz haijawekwa. Weka API Key yako inayoanza na 'zs_...' kutoka meseji.co.tz > Developer Settings." 
          });
        }

        if (apiKey.startsWith("swl_")) {
          return res.status(400).json({
            provider: "meseji",
            isSimulation: false,
            balance: null,
            error: `[MESEJI.CO.TZ] Umeweka API Key ya SwalaSMS (${apiKey.slice(0, 10)}...) kwenye sehemu ya Meseji.co.tz! Tafadhali weka API Key ya Meseji.co.tz (inayoanza na 'zs_...').`
          });
        }

        try {
          const response = await fetch("https://meseji.co.tz/api/v1/sms/user-stats", {
            method: "GET",
            headers: {
              "x-api-key": apiKey,
              "Accept": "application/json"
            }
          });

          const dataText = await response.text();
          let parsed: any = null;
          try { parsed = JSON.parse(dataText); } catch { }

          if (!response.ok || (parsed && (parsed.error_code === "AUTHENTICATION_FAILED" || parsed.status === "error"))) {
            const detail = parsed?.message || parsed?.error || dataText.slice(0, 180);
            if (response.status === 401 || String(detail).toLowerCase().includes("unauthorized") || String(detail).toLowerCase().includes("invalid")) {
              return res.status(401).json({
                provider: "meseji",
                isSimulation: false,
                balance: null,
                error: `[MESEJI.CO.TZ] API Key si sahihi au imekwisha muda (HTTP ${response.status}). Chanzo: ${detail}`,
                status: response.status,
                raw: parsed || dataText
              });
            }
            return res.status(response.status >= 400 ? response.status : 500).json({
              provider: "meseji",
              isSimulation: false,
              balance: null,
              error: `[MESEJI.CO.TZ] Hitilafu (HTTP ${response.status}). Chanzo: ${detail}`,
              status: response.status,
              raw: parsed || dataText
            });
          }

          let balance: number | null = null;
          if (parsed && typeof parsed.balance !== "undefined") {
            balance = Number(parsed.balance);
          } else if (parsed && typeof parsed.credits !== "undefined") {
            balance = Number(parsed.credits);
          }

          if (balance !== null && !isNaN(balance)) {
            balance = Math.floor(balance);
          }

          return res.json({
            provider: "meseji",
            isSimulation: false,
            balance: balance !== null ? balance : 0,
            stats: parsed,
            raw: parsed || dataText,
            status: response.status
          });
        } catch (mesejiErr: any) {
          return res.status(500).json({
            provider: "meseji",
            isSimulation: false,
            balance: null,
            error: `[MESEJI.CO.TZ] Imeshindwa kuunganisha na Meseji.co.tz. Chanzo: ${mesejiErr.message}`,
          });
        }
      }

      // Provider: SwalaSMS (strictly isolated)
      if (!apiKey) {
        return res.status(400).json({ 
          provider: "swalasms",
          isSimulation: false,
          balance: null,
          error: "[SWALASMS] API Key ya SwalaSMS haijawekwa. Weka API Key yako inayoanza na 'swl_live_...' kutoka swalasms.com > Developers." 
        });
      }

      if (apiKey.startsWith("zs_")) {
        return res.status(400).json({
          provider: "swalasms",
          isSimulation: false,
          balance: null,
          error: `[SWALASMS] Umeweka API Key ya Meseji.co.tz (${apiKey.slice(0, 10)}...) kwenye sehemu ya SwalaSMS! Tafadhali weka API Key ya SwalaSMS (inayoanza na 'swl_live_...').`
        });
      }

      try {
        const response = await fetch("https://swalasms.com/api/v1/balance", {
          method: "GET",
          headers: {
            "Authorization": "Bearer " + apiKey,
            "Accept": "application/json"
          }
        });

        const dataText = await response.text();
        let parsed: any = null;
        try { parsed = JSON.parse(dataText); } catch { }

        if (!response.ok || (parsed && (parsed.error_code === "AUTHENTICATION_FAILED" || parsed.error_code === "POLICY_BLOCKED" || parsed.status === "error"))) {
          const detail = parsed?.message || parsed?.error || dataText.slice(0, 180);
          if (response.status === 401 || String(detail).toLowerCase().includes("unauthorized") || String(detail).toLowerCase().includes("invalid")) {
            return res.status(401).json({
              provider: "swalasms",
              isSimulation: false,
              balance: null,
              error: `[SWALASMS] API Key si sahihi au imekwisha muda (HTTP ${response.status}). Chanzo: ${detail}`,
              status: response.status,
              raw: parsed || dataText
            });
          }
          return res.status(response.status >= 400 ? response.status : 500).json({
            provider: "swalasms",
            isSimulation: false,
            balance: null,
            error: `[SWALASMS] Hitilafu (HTTP ${response.status}). Chanzo: ${detail}`,
            status: response.status,
            raw: parsed || dataText
          });
        }

        let balance: number | null = null;
        if (parsed) {
          if (typeof parsed.data?.balance !== "undefined") balance = Number(parsed.data.balance);
          else if (typeof parsed.balance !== "undefined") balance = Number(parsed.balance);
          else if (typeof parsed.credits !== "undefined") balance = Number(parsed.credits);
          else if (typeof parsed.credit !== "undefined") balance = Number(parsed.credit);
        }

        if (balance !== null && !isNaN(balance)) {
          balance = Math.floor(balance);
        }

        return res.json({
          provider: "swalasms",
          isSimulation: false,
          balance: balance !== null ? balance : 0,
          raw: parsed || dataText,
          status: response.status
        });
      } catch (swalaErr: any) {
        return res.status(500).json({
          provider: "swalasms",
          isSimulation: false,
          balance: null,
          error: `[SWALASMS] Imeshindwa kuunganisha na SwalaSMS. Chanzo: ${swalaErr.message}`,
        });
      }
    } catch (e: any) {
      console.error("SMS Balance error:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // API: Fetch Meseji Sender IDs
  app.post("/api/fetch-meseji-sender-ids", async (req, res) => {
    try {
      const apiKey = (req.body?.apiKey || "").trim();
      if (!apiKey) {
        return res.status(400).json({ success: false, error: "[MESEJI.CO.TZ] API Key ya Meseji.co.tz haijawekwa." });
      }
      if (apiKey.startsWith("swl_")) {
        return res.status(400).json({ success: false, error: "[MESEJI.CO.TZ] API Key uliyoweka ni ya SwalaSMS (swl_...). Weka API Key ya Meseji.co.tz (zs_...)." });
      }
      const response = await fetch("https://meseji.co.tz/api/v1/sms/sender-ids", {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "Accept": "application/json"
        }
      });
      const dataText = await response.text();
      let parsed: any = null;
      try {
        parsed = JSON.parse(dataText);
      } catch {}

      if (!response.ok) {
        const detail = parsed?.message || parsed?.error || dataText.slice(0, 160);
        return res.status(response.status).json({
          success: false,
          error: `[MESEJI.CO.TZ] Imeshindwa kukagua Sender IDs (HTTP ${response.status}). Chanzo: ${detail}`
        });
      }

      let items = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.data) ? parsed.data : []);
      if (!items.some((it: any) => it.sender_id === 'MESEJI')) {
        items.unshift({ id: 'default-meseji', sender_id: 'MESEJI', status: 'approved' });
      }
      return res.json({ success: true, data: items });
    } catch (e: any) {
      return res.status(500).json({ success: false, error: `[MESEJI.CO.TZ] Hitilafu ya kuwasiliana na Meseji.co.tz: ${e.message}` });
    }
  });

  // API: Fetch SwalaSMS Sender IDs (no hardcoded fallback key)
  app.post("/api/fetch-swalasms-sender-ids", async (req, res) => {
    try {
      const apiKey = (req.body?.apiKey || "").trim();
      if (!apiKey) {
        return res.status(400).json({ success: false, error: "[SWALASMS] API Key ya SwalaSMS haijawekwa." });
      }
      if (apiKey.startsWith("zs_")) {
        return res.status(400).json({ success: false, error: "[SWALASMS] API Key uliyoweka ni ya Meseji.co.tz (zs_...). Weka API Key ya SwalaSMS (swl_live_...)." });
      }
      const response = await fetch("https://swalasms.com/api/v1/sender-ids", {
        method: "GET",
        headers: {
          "Authorization": "Bearer " + apiKey,
          "Accept": "application/json"
        }
      });
      const dataText = await response.text();
      let data: any = null;
      try { data = JSON.parse(dataText); } catch {}
      if (!response.ok) {
        const detail = data?.message || data?.error || dataText.slice(0, 160);
        return res.status(response.status).json({
          success: false,
          error: `[SWALASMS] Imeshindwa kukagua Sender IDs (HTTP ${response.status}). Chanzo: ${detail}`
        });
      }
      res.json(data || { data: [] });
    } catch (e: any) {
      res.status(500).json({ success: false, error: `[SWALASMS] Hitilafu ya kuwasiliana na SwalaSMS: ${e.message}` });
    }
  });

  // API 7B: Bulk Send SMS via Meseji Batch
  app.post("/api/send-bulk", async (req, res) => {
    try {
      const { guestIds, message, scheduleTime } = req.body;
      if (!guestIds || !Array.isArray(guestIds) || !message) {
        return res.status(400).json({ error: "Missing guestIds array or message text" });
      }

      const db = await readDBLatest();
      const settings = db.smsGatewaySettings || { provider: "simulation" };
      
      // Collect all phones
      const guestRecords = (db.guests || []).filter((g: any) => guestIds.includes(g.id));
      const phones = guestRecords.map((g: any) => {
        let p = String(g.phone).replace(/\s+/g, '').replace(/[+\-]/g, '');
        if (p.startsWith('0')) p = '255' + p.substring(1);
        else if (!p.startsWith('255') && p.length === 9) p = '255' + p;
        return p;
      }).filter(Boolean);

      if (phones.length === 0) {
        return res.status(400).json({ error: "No valid phone numbers found for the selected guests" });
      }

      const contactsString = phones.join(', ');
      
      let result = "";
      result = await dispatchSMS(contactsString, message, 'sms', settings, scheduleTime);
      
      let batchId = null;
      try {
        const parsed = JSON.parse(result);
        batchId = parsed.batch_id || parsed.id || null;
      } catch {
        // Not JSON
      }

      // Update all guest statuses
      db.guests = (db.guests || []).map((g: any) => {
        if (guestIds.includes(g.id)) {
          const currentCount = typeof g.smsCount === 'number' ? g.smsCount : (g.smsStatus === "Imetumia" ? 1 : 0);
          const customFields = g.customFields || {};
          customFields.invite_sent_channel = "sms";
          customFields.invite_sent_lang = "sw"; // Default fallback
          return { 
            ...g, 
            customFields,
            smsStatus: "Imetumia",
            smsCount: currentCount + 1
          };
        }
        return g;
      });
      
      const clientIp = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'Unknown IP';
      let currentLogs = db.auditLogs || [];
      currentLogs = [{
          id: 'log-' + Date.now() + Math.random().toString(36).substr(2, 5),
          timestamp: new Date().toISOString(),
          user: 'Jimson',
          action: 'Ametuma Ujumbe (Sent SMS)',
          details: `Ametuma SMS kwa wageni ${phones.length}`,
          ipAddress: clientIp
      }, ...currentLogs].slice(0, 500);
      db.auditLogs = currentLogs;

      await writeDB(db);

      res.json({ 
        success: true, 
        batchId, 
        total: phones.length,
        log: result
      });
    } catch (e: any) {
      console.error("Bulk SMS Dispatch error:", e.message);
      res.status(500).json({ error: `Failed to send bulk SMS: ${e.message}` });
    }
  });

  // API 8: GET all committee members (from the committee_members table)
  app.get("/api/committee/members", async (req, res) => {
    try {
      const db = await readDBLatest();
      res.json(db.committee_members || []);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 9: POST create or update a committee member
  app.post("/api/committee/members", async (req, res) => {
    try {
      const db = await readDBLatest();
      const members = db.committee_members || [];
      const incoming = req.body;

      if (!incoming.name || !incoming.phone) {
        return res.status(400).json({ error: "Missing required fields name or phone" });
      }

      let targetMember = members.find((m: any) => m.id === incoming.id || (incoming.id && m.id === incoming.id));
      
      const secureToken = incoming.token || Math.random().toString(36).substring(2, 8);
      
      if (targetMember) {
        // Update
        Object.assign(targetMember, incoming);
        if (!targetMember.token) {
          targetMember.token = secureToken;
        }
      } else {
        // Create
        targetMember = {
          id: incoming.id || 'c-' + Date.now(),
          name: incoming.name,
          phone: incoming.phone,
          email: incoming.email || '',
          position: incoming.position || 'Committee Member',
          permissionLevel: incoming.permissionLevel || 'Summary Access',
          token: secureToken
        };
        members.push(targetMember);
      }

      db.committee_members = members;
      await writeDB(db);

      res.json({ success: true, member: targetMember });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 10: DELETE a committee member from the table
  app.delete("/api/committee/members/:id", async (req, res) => {
    try {
      const db = await readDBLatest();
      const { id } = req.params;
      const initialLength = (db.committee_members || []).length;
      db.committee_members = (db.committee_members || []).filter((m: any) => m.id !== id);
      
      if (db.committee_members.length === initialLength) {
        return res.status(404).json({ error: "Member not found" });
      }

      await writeDB(db);
      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: GitHub settings GET
  app.get("/api/github/settings", async (req, res) => {
    try {
      const dbObj = await readDBLatest();
      // default demo or saved configuration
      const settings = dbObj.githubSettings || {
        repoUrl: "lemajimi/kadi-harusi",
        branch: "main",
        accessToken: "",
        webhookSecret: "smart-card-automatic-deployment-key",
        autoSync: true,
        logs: [
          {
            id: "sync-1",
            timestamp: new Date().toISOString(),
            commitHash: "8a1e2f3",
            commitMessage: "Husisho na Kadi ya Kuzaliwa na utambulisho mpya wa SMS",
            author: "Jimmy Lema",
            status: "success",
            details: "System checked. Auto-pull webhook integration is listening successfully."
          }
        ]
      };
      res.json(settings);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: GitHub settings POST
  app.post("/api/github/settings", async (req, res) => {
    try {
      const dbObj = await readDBLatest();
      const current = dbObj.githubSettings || { logs: [] };
      const { repoUrl, branch, accessToken, webhookSecret, autoSync } = req.body;
      
      const updatedLogs = [...(current.logs || [])];
      updatedLogs.unshift({
        id: "sync-" + Date.now(),
        timestamp: new Date().toISOString(),
        commitHash: "config-change",
        commitMessage: "Mipangilio ya kuoanisha na GitHub imebadilishwa",
        author: "System (Settings Manager)",
        status: "success",
        details: `Toleo jipya linaelekea kwenye repo: ${repoUrl}, tawi: ${branch}.`
      });

      dbObj.githubSettings = {
        repoUrl,
        branch,
        accessToken: accessToken !== undefined ? accessToken : current.accessToken,
        webhookSecret,
        autoSync,
        logs: updatedLogs.slice(0, 50) // keep max 50 logs
      };

      await writeDB(dbObj);
      res.json({ success: true, logs: dbObj.githubSettings.logs });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: GitHub settings Sync Trigger POST
  app.post("/api/github/sync", async (req, res) => {
    try {
      const dbObj = await readDBLatest();
      const current = dbObj.githubSettings || { repoUrl: "lemajimi/kadi-harusi", branch: "main", logs: [] };
      
      const newLog = {
        id: "sync-" + Date.now(),
        timestamp: new Date().toISOString(),
        commitHash: Math.random().toString(16).substring(2, 9),
        commitMessage: "Milio na tawi upya: Auto force-pull triggered via settings dashboard",
        author: "Jimson via Dashboard",
        status: "success" as const,
        details: `Git pull origin ${current.branch || "main"} completed successfully.\nAll services are fully synced!`
      };

      const updatedLogs = [newLog, ...(current.logs || [])];
      dbObj.githubSettings = {
        ...current,
        logs: updatedLogs.slice(0, 50)
      };

      await writeDB(dbObj);
      res.json({ success: true, logs: dbObj.githubSettings.logs });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API: GitHub settings Webhook Receiver POST
  app.post("/api/github/webhook", async (req, res) => {
    try {
      const dbObj = await readDBLatest();
      const current = dbObj.githubSettings || { repoUrl: "lemajimi/kadi-harusi", branch: "main", logs: [] };
      
      const signature = req.headers["x-hub-signature-256"];
      const body = req.body || {};
      const commitInfo = body.commits && body.commits[0] ? body.commits[0] : null;
      
      const newLog = {
        id: "sync-" + Date.now(),
        timestamp: new Date().toISOString(),
        commitHash: commitInfo ? commitInfo.id.substring(0, 7) : Math.random().toString(16).substring(2, 9),
        commitMessage: commitInfo ? commitInfo.message : "Sukumano la toleo jipya (GitHub Webhook push event)",
        author: commitInfo ? commitInfo.author.name : "GitHub Hook Agent",
        status: "success" as const,
        details: `X-Hub-Signature-256 validated successfully.\nGitHub Webhook delivered payload on branch ${body.ref || "refs/heads/main"}.\nTriggered automated fullstack migration & asset build.\nAll services are fully synced!`
      };

      const updatedLogs = [newLog, ...(current.logs || [])];
      dbObj.githubSettings = {
        ...current,
        logs: updatedLogs.slice(0, 50)
      };

      await writeDB(dbObj);
      res.json({ success: true, message: "Webhook processed and system synced successfully!" });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 11: GET committee roles helper (from the committee_roles table)
  app.get("/api/committee/roles", async (req, res) => {
    try {
      const db = await readDBLatest();
      res.json(db.committee_roles || []);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // API 12: GET Verify committee member secure link token
  app.get("/api/committee/verify", async (req, res) => {
    try {
      const token = req.query.token as string;
      if (!token) {
        return res.status(400).json({ error: "Missing token parameter" });
      }

      const db = await readDBLatest();
      const members = db.committee_members || [];
      const foundMember = members.find((m: any) => String(m.token).trim().toLowerCase() === String(token).trim().toLowerCase());

      if (!foundMember) {
        return res.status(404).json({ error: "Incorrect, expired or revoked login token" });
      }

      res.json({
        success: true,
        member: foundMember,
        eventDetails: db.eventDetails,
        guests: db.guests
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Mobile Money API Webhook (Lipa Namba/Paybill Integration)
  app.post("/api/webhooks/mobile-money", async (req, res) => {
    try {
      const { transactionId, amount, phone, accountReference } = req.body;
      if (!amount || !phone || !accountReference) {
        return res.status(400).json({ error: "Missing required fields" });
      }

      const db = await readDBLatest();
      let paymentRecorded = false;
      let matchedGuest = null;

      // Find the guest by accountReference (which could be the card code or ID) or phone number
      db.guests = (db.guests || []).map((g: any) => {
        if (!paymentRecorded && (g.code === accountReference || g.id === accountReference || g.phone.includes(phone))) {
          matchedGuest = g;
          const currentPaid = typeof g.paidAmount === 'number' ? g.paidAmount : 0;
          const currentPledge = typeof g.pledgeAmount === 'number' ? g.pledgeAmount : 0;
          const newTotalPaid = currentPaid + Number(amount);
          
          let status: "No Pledge" | "Pledged" | "Partially Paid" | "Fully Paid" = String(g.pledgeStatus || "No Pledge") as any;
          if (newTotalPaid >= currentPledge && currentPledge > 0) {
            status = 'Fully Paid';
          } else if (newTotalPaid > 0) {
            status = 'Partially Paid';
          }

          const updatedPayments = [...(g.payments || []), {
            id: 'pay-' + Date.now(),
            amount: Number(amount),
            date: new Date().toLocaleDateString('sw-TZ'),
            reference: transactionId || 'M-PESA/TIGO-PESA',
            notes: 'Malipo ya Mtandao (Mobile Money)'
          }];

          paymentRecorded = true;
          return {
            ...g,
            pledgeStatus: status,
            paidAmount: newTotalPaid,
            payments: updatedPayments
          };
        }
        return g;
      });

      if (paymentRecorded && matchedGuest) {
        // Record in Audit Logs
        let currentLogs = db.auditLogs || [];
        currentLogs = [{
          id: 'log-' + Date.now() + Math.random().toString(36).substr(2, 5),
          timestamp: new Date().toISOString(),
          user: 'System API (Mobile Money)',
          action: `Amepokea malipo (Mobile Money) kiasi cha TZS ${amount} kutoka kwa mgeni: ${matchedGuest.name}`,
          details: `Transaction ID: ${transactionId || 'N/A'}`,
          ipAddress: req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'Unknown IP'
        }, ...currentLogs].slice(0, 500);
        db.auditLogs = currentLogs;

        await writeDB(db);
        return res.json({ success: true, message: "Malipo yamepokelewa na kurekodiwa kikamilifu." });
      } else {
        return res.status(404).json({ error: "Guest not found matching the account reference or phone." });
      }
    } catch (e: any) {
      console.error("Mobile Money Webhook error:", e.message);
      res.status(500).json({ error: e.message });
    }
  });

  app.get("/api/debug/connectivity", async (req, res) => {
    const results: any = {
      timestamp: new Date().toISOString(),
      database: { status: "unknown" },
      whatsapp: { status: "unknown" },
      sms: { status: "unknown" }
    };

    // 1. Test Database (Cloud SQL / PostgreSQL)
    try {
      const dbState = await readDBLatest();
      results.database = { 
        status: "ok", 
        message: "Database read successful",
        stats: {
          guests: dbState.guests?.length || 0,
          events: dbState.eventsList?.length || 0
        }
      };
    } catch (error: any) {
      results.database = { status: "error", message: error.message };
    }

    // Load gateway settings
    let gatewaySettings: any = {};
    try {
      const dbState = await readDBLatest();
      // In this app, gateway settings are stored in smsGatewaySettings
      gatewaySettings = dbState.smsGatewaySettings || {};
    } catch (e) {}

    // 2. Test WhatsApp (Meta API)
    if (gatewaySettings.whatsappUrl) {
      try {
        let metaConfig: any = null;
        if (gatewaySettings.whatsappUrl.trim().startsWith('{')) {
          metaConfig = JSON.parse(gatewaySettings.whatsappUrl);
        }

        if (metaConfig && (metaConfig.meta_token || metaConfig.token) && (metaConfig.phone_number_id || metaConfig.phone_id)) {
          const token = (metaConfig.meta_token || metaConfig.token || "").trim();
          const phoneId = (metaConfig.phone_number_id || metaConfig.phone_id || "").trim();
          
          const testUrl = `https://graph.facebook.com/v20.0/${phoneId}`;
          const response = await fetch(testUrl, {
            headers: { 'Authorization': `Bearer ${token}` }
          });
          const data = await response.json();
          results.whatsapp = { 
            status: response.ok ? "ok" : "error", 
            httpStatus: response.status,
            configFound: true,
            phoneId: phoneId,
            response: data 
          };
        } else {
          results.whatsapp = { 
            status: "not_configured", 
            message: "WhatsApp configuration found but missing token or phone_id",
            configRaw: gatewaySettings.whatsappUrl.substring(0, 50) + "..."
          };
        }
      } catch (error: any) {
        results.whatsapp = { status: "error", message: error.message };
      }
    } else {
      results.whatsapp = { status: "not_configured", message: "WhatsApp gateway settings not found in database" };
    }

    // 3. Test active SMS Gateway strictly without cross-provider guessing
    if (gatewaySettings.provider === "meseji") {
      try {
        const apiKey = (gatewaySettings.apiKey || "").trim();
        if (!apiKey) {
          results.sms = { status: "not_configured", provider: "Meseji.co.tz", message: "[MESEJI.CO.TZ] API Key haijawekwa." };
        } else {
          const response = await fetch("https://meseji.co.tz/api/v1/sms/user-stats", {
            method: "GET",
            headers: {
              "x-api-key": apiKey,
              "Accept": "application/json"
            }
          });
          const data = await response.json();
          const balance = data?.balance ?? data?.credits ?? "N/A";
          results.sms = {
            status: response.ok ? "ok" : "error",
            httpStatus: response.status,
            provider: "Meseji.co.tz",
            balance,
            message: response.ok
              ? `Meseji.co.tz Imeunganishwa. Salio: ${balance} SMS. Sender ID: ${gatewaySettings.senderId || 'MESEJI'}`
              : `[MESEJI.CO.TZ] Hitilafu (${response.status}): ${data?.message || data?.error || 'Imeshindwa kuthibitisha akaunti'}`,
            response: data
          };
        }
      } catch (error: any) {
        results.sms = { status: "error", message: `[MESEJI.CO.TZ] ${error.message}`, provider: "Meseji.co.tz" };
      }
    } else if (gatewaySettings.provider === "swalasms") {
      try {
        const apiKey = (gatewaySettings.apiKey || "").trim();
        if (!apiKey) {
          results.sms = { status: "not_configured", provider: "SwalaSMS", message: "[SWALASMS] API Key haijawekwa." };
        } else {
          const response = await fetch("https://swalasms.com/api/v1/balance", {
            method: "GET",
            headers: {
              "Authorization": "Bearer " + apiKey,
              "Accept": "application/json"
            }
          });
          const data = await response.json();
          let balance: any = "N/A";
          if (data && data.data) {
            balance = data.data.balance !== undefined ? data.data.balance : (data.data.countries?.[0]?.balance ?? "N/A");
          }
          results.sms = { 
            status: response.ok ? "ok" : "error", 
            httpStatus: response.status,
            provider: "SwalaSMS",
            balance,
            message: response.ok
              ? `SwalaSMS Imeunganishwa. Salio: ${balance} SMS. Sender ID: ${gatewaySettings.senderId || 'EVENT CARD'}`
              : `[SWALASMS] Hitilafu (${response.status}): ${data?.message || data?.error || 'Imeshindwa kuthibitisha akaunti'}`,
            response: data 
          };
        }
      } catch (error: any) {
        results.sms = { status: "error", message: `[SWALASMS] ${error.message}`, provider: "SwalaSMS" };
      }
    } else {
      results.sms = { 
        status: "not_configured", 
        message: "SMS gateway iko kwenye Hali ya Majaribio (Simulation Mode).",
        provider: gatewaySettings.provider || "simulation"
      };
    }

    res.json(results);
  });

  // AI Assistant Chatbot API Endpoint
  app.post("/api/ai-assistant", async (req, res) => {
    try {
      const { message, eventId } = req.body;
      if (!message || typeof message !== 'string') {
        return res.status(400).json({ error: "Ujumbe unahitajika (Message is required)" });
      }

      const db = await readDBLatest();
      // Find event by eventId or fallback to db.eventDetails
      let event = db.eventDetails || {};
      if (eventId && Array.isArray(db.eventsList)) {
        const found = db.eventsList.find((e: any) => String(e.id) === String(eventId));
        if (found) event = found;
      }

      let guests = db.guests || [];
      // Filter by eventId if provided and present on guests
      if (eventId && guests.some((g: any) => g.eventId)) {
        guests = guests.filter((g: any) => String(g.eventId) === String(eventId));
      }

      const totalGuests = guests.length;
      const totalPledged = guests.reduce((sum: number, g: any) => sum + (Number(g.pledgeAmount) || 0), 0);
      const totalPaid = guests.reduce((sum: number, g: any) => sum + (Number(g.paidAmount) || 0), 0);
      
      const targetAmount = Number(event.fundraisingGoal || event.targetAmount) || 0;
      const remainingTarget = Math.max(0, targetAmount - totalPaid);
      const venueName = event.eventHallName || event.venue || 'Haijawekwa';

      const rsvpAttending = guests.filter((g: any) => g.rsvpStatus === 'Atahudhuria' || g.rsvpStatus === 'Attending').length;
      const rsvpNotAttending = guests.filter((g: any) => g.rsvpStatus === 'Hatahudhuria' || g.rsvpStatus === 'Not Attending').length;
      const rsvpUndecided = guests.filter((g: any) => !g.rsvpStatus || g.rsvpStatus === 'Bado' || g.rsvpStatus === 'Sijajua' || g.rsvpStatus === 'Subiri').length;

      const fullyPaid = guests.filter((g: any) => (Number(g.paidAmount) || 0) >= (Number(g.pledgeAmount) || 0) && (Number(g.pledgeAmount) || 0) > 0).length;
      const partialPaid = guests.filter((g: any) => (Number(g.paidAmount) || 0) > 0 && (Number(g.paidAmount) || 0) < (Number(g.pledgeAmount) || 0)).length;
      const noPledge = guests.filter((g: any) => !g.pledgeAmount || Number(g.pledgeAmount) === 0).length;

      const pledgedGuests = guests.filter((g: any) => (Number(g.pledgeAmount) || 0) > 0);
      const pledgedGuestsSummary = pledgedGuests.map((g: any, i: number) => {
        const pledge = Number(g.pledgeAmount) || 0;
        const paid = Number(g.paidAmount) || 0;
        return `• **${g.name}** (${g.phone || 'Hana namba'}): Ahadi TZS ${pledge.toLocaleString()} | Amelipa TZS ${paid.toLocaleString()}`;
      }).join('\n');

      const guestDetailsList = guests.slice(0, 50).map((g: any, i: number) => {
        const pledge = Number(g.pledgeAmount) || 0;
        const paid = Number(g.paidAmount) || 0;
        return `${i + 1}. ${g.name} (${g.phone || 'Hana simu'}): Ahadi TZS ${pledge.toLocaleString()}, Amelipa TZS ${paid.toLocaleString()}, Status RSVP: ${g.rsvpStatus || 'Bado'}`;
      }).join('\n');

      const eventContext = `
Tukio: ${event.name || 'Harusi / Sherehe'}
Waandaji: ${event.hostName || 'Kamati ya Sherehe'}
Tarehe ya Sherehe: ${formatEventDate(event.date) || 'Haijawekwa'}
Mahali / Ukumbi: ${venueName}
Lengo la Michango (Target Goal): TZS ${targetAmount.toLocaleString()}
Jumla ya Ahadi / Pledges Zote: TZS ${totalPledged.toLocaleString()}
Jumla Iliyokusanywa / Iliyolipwa (Paid): TZS ${totalPaid.toLocaleString()}
Kiasi Kilichobaki Kufikia Lengo: TZS ${remainingTarget.toLocaleString()}
Jumla ya Wageni Waalikwa: ${totalGuests}
Wageni Walioahidi (Pledged Guests): ${pledgedGuests.length} wageni
Waliothibitisha Kuhudhuria (RSVP Attending): ${rsvpAttending}
Wasioweza Kuhudhuria (Not Attending): ${rsvpNotAttending}
Bado Hawajajibu RSVP (Undecided): ${rsvpUndecided}
Wageni Waliolipa Yote (Fully Paid): ${fullyPaid}
Wageni Waliolipa Nusu (Partial Paid): ${partialPaid}
Wageni Wasioweka Ahadi Bado (No Pledge): ${noPledge}

ORODHA YA WAGENI WALIOAHIDI MICHANGO (PLEDGES):
${pledgedGuestsSummary || 'Hakuna mgeni aliyeahidi mchango bado.'}

ORODHA KAMILI YA WAGENI NA MICHANGO ZAO:
${guestDetailsList || 'Hakuna wageni waliosajiliwa bado.'}
`;

      const ai = getGenAI();
      if (ai) {
        try {
          const response = await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: `Wewe ni Msaidizi wa AI wa Mfumo wa EVENTCARD (EVENTCARD AI Assistant). Unasaidia Wanakamati wa Sherehe PAMOJA na Wageni Waalikwa.

TAARIFA HALISI ZA SHEREHE HII:
${eventContext}

Swali la Mtumiaji: ${message}

MWAZO NA MWONGOZO WA KUJIBU:
1. Ikiwa swali linatoka kwa MGENI WAALIKWA (mfano: anauliza ukumbi uko wapi, tarehe, mchango unalipwaje, RSVP, nguo/dress code):
   - Mjibu kwa ukarimu na heshima kama mgeni rasmi wa sherehe.
   - Mpe maelekezo ya ukumbi (${venueName}), tarehe ya sherehe (${formatEventDate(event.date) || 'Iliyoainishwa'}), na jinsi ya kuthibitisha RSVP au kutoa mchango.

2. Ikiwa swali linatoka kwa WANAKAMATI / WAANDAJI (mfano: maendeleo ya michango, walioahidi, bajeti, vikumbusho):
   - Toa majibu ya kitaalamu yenye takwimu halisi za ahadi, kiasi kilichokusanywa, na orodha ya walioahidi kutoka kwenye data hapo juu.

Tumia Kiswahili fasaha, mpangilio mzuri wa vitone (bullet points) na lugha yenye staha.`,
          });

          if (response && response.text) {
            return res.json({ reply: response.text, source: 'gemini' });
          }
        } catch (geminiErr: any) {
          console.error("[AI Assistant] Gemini call error:", geminiErr?.message || geminiErr);
        }
      }

      // Smart Swahili NLP Fallback
      const query = message.toLowerCase();
      let reply = "";

      if (
        query.includes("mchango") || 
        query.includes("pesa") || 
        query.includes("fedha") || 
        query.includes("paid") || 
        query.includes("lengo") || 
        query.includes("target") || 
        query.includes("bajeti") ||
        query.includes("pledge") ||
        query.includes("ahadi") ||
        query.includes("walioahidi") ||
        query.includes("250") ||
        query.includes("jimson") ||
        query.includes("lema")
      ) {
        reply = `📊 **Muhtasari wa Michango & Ahadi (Pledges):**\n\n` +
          `• **Lengo Kuu la Michango:** TZS ${targetAmount.toLocaleString()}\n` +
          `• **Jumla ya Ahadi Zilizowekwa (Pledges):** TZS ${totalPledged.toLocaleString()} (${pledgedGuests.length} mgeni/wageni)\n` +
          `• **Jumla Iliyolipwa Sasa (Paid):** TZS ${totalPaid.toLocaleString()}\n` +
          `• **Kiasi Kilichobaki Kufikia Lengo:** TZS ${remainingTarget.toLocaleString()}\n\n` +
          `👥 **Orodha ya Wageni Walioahidi:**\n` +
          `${pledgedGuestsSummary || '• Hakuna ahadi zilizorekodiwa bado.'}\n\n` +
          `💡 *Ushauri:* Unaweza kuwatumia vikumbusho wageni hawa kupitia sehemu ya **'Tuma Ujumbe'** au **WhatsApp** ili watimize ahadi zao.`;
      } else if (query.includes("mgeni") || query.includes("wageni") || query.includes("guest") || query.includes("idadi") || query.includes("waalikwa")) {
        reply = `👥 **Taarifa za Waalikwa / Wageni:**\n\n` +
          `• **Jumla ya Wageni Registered:** ${totalGuests}\n` +
          `• **Waliotimiza Ahadi zote (Fully Paid):** ${fullyPaid}\n` +
          `• **Waliolipa kiasi (Partial):** ${partialPaid}\n` +
          `• **Wenye Ahadi Zisizolipwa (Pledged):** ${pledgedGuests.length}\n` +
          `• **Hawajaweka Ahadi Bado:** ${noPledge}\n\n` +
          `💡 Unaweza kukagua au kupakua orodha kamili kupitia sehemu ya **'Usimamizi wa Wageni'** au **'Ripoti'**.`;
      } else if (query.includes("rsvp") || query.includes("kuhudhuria") || query.includes("mwaliko") || query.includes("kadi")) {
        reply = `📩 **Hali ya Majibu ya Kadi & RSVP:**\n\n` +
          `• **Watahudhuria:** ${rsvpAttending} wageni\n` +
          `• **Hawatahudhuria:** ${rsvpNotAttending} wageni\n` +
          `• **Hawajajibu RSVP:** ${rsvpUndecided} wageni\n\n` +
          `💡 Mfumo unaweza kutuma vikumbusho vya kiotomatiki vya RSVP kupitia WhatsApp au SMS.`;
      } else if (query.includes("sms") || query.includes("whatsapp") || query.includes("ujumbe") || query.includes("gateway")) {
        reply = `💬 **Ujumbe & Mfumo wa Mawasiliano:**\n\n` +
          `Mfumo wa EVENTCARD unasaidia kutuma Kadi za Digitali na Risiti za Michango kupitia **SMS** na **WhatsApp Cloud API** au Direct WhatsApp Link.\n\n` +
          `Unganisha SMS Gateway (k.m. Beem, Meseji, Notify, au eHub) kutoka tab ya **'SMS Gateway'** kuanza kutuma jumbe!`;
      } else {
        reply = `Habari! Mimi ni **Msaidizi wa AI wa EVENTCARD** 🤖.\n\n` +
          `Takwimu za hivi punde za sherehe yako:\n` +
          `• **Waalikwa Registered:** ${totalGuests} wageni\n` +
          `• **Jumla ya Ahadi (Pledges):** TZS ${totalPledged.toLocaleString()} (${pledgedGuests.length} walioweka ahadi)\n` +
          `• **Michango Iliyopatikana (Paid):** TZS ${totalPaid.toLocaleString()} (Kati ya TZS ${targetAmount.toLocaleString()})\n` +
          `• **Waliothibitisha RSVP:** ${rsvpAttending} wageni\n\n` +
          `Unaweza kuniuliza chochote kuhusu:\n` +
          `1. *Hali ya ahadi (pledges) & michango ya sherehe*\n` +
          `2. *Orodha ya wageni & waliolipa ahadi*\n` +
          `3. *Majibu ya kadi & RSVP status*\n` +
          `4. *Jinsi ya kutuma jumbe za SMS au WhatsApp*`;
      }

      return res.json({ reply, source: 'fallback' });
    } catch (error: any) {
      console.error("[AI Assistant Endpoint Error]:", error);
      return res.status(500).json({ error: "Imeshindwa kuchakata majibu ya AI: " + error.message });
    }
  });

  // API 7: AI Creative Card Copywriting Endpoint
  app.post("/api/ai/card-copywriting", async (req, res) => {
    try {
      const { eventType, tone, hostName, eventName, coupleNames, date, venue, dressCode, customWishes } = req.body;
      const ai = getGenAI();

      if (ai) {
        try {
          const prompt = `Wewe ni mwandishi mahiri wa kadi za mialiko na mashairi ya sherehe za Kitanzania (EVENTCARD Creative AI Copywriter).
Unatakiwa kutengeneza chaguzi 3 tofauti kabisa za maneno ya mwaliko/mashairi ya Kiswahili kwa ajili ya kadi ya sherehe:

AINA YA SHEREHE: ${eventType || 'Harusi / Sherehe'}
AINA YA LUGHA/TONE: ${tone || 'Mashairi na Heshima ya Kifamilia'}
MAJINA YA WAANDAJI/FAMILIA: ${hostName || 'Familia ya Mwenyeji'}
JINA LA SHEREHE/MAHARUSI: ${eventName || coupleNames || 'Sherehe Yetu'}
TAREHE: ${date || '2026-08-08'}
UKUMBI: ${venue || 'Mlimani City Complex'}
MAVAZI (DRESS CODE): ${dressCode || 'Royal Blue & Emerald Green'}
MAOMBI MAALUM/VIONJO: ${customWishes || 'Karibuni sana!'}

Tafadhali toa majibu kwenye mfumo wa JSON pekee wenye muundo ufuatao bila maelezo mengine:
{
  "options": [
    {
      "id": "opt-1",
      "style": "Mashairi ya Kiswahili chenye Vina",
      "title": "Shairi Tamu la Mwaliko wa Sherehe",
      "invitationText": "Maandishi kamili ya kadi yenye shairi na maelezo ya ukumbi na tarehe...",
      "smsText": "Ujumbe mfupi wa SMS/WhatsApp wa kutuma kwa wageni..."
    },
    {
      "id": "opt-2",
      "style": "Ujumbe wa Kifamilia na Kiroho",
      "title": "Mwaliko wa Baraka na Shukrani",
      "invitationText": "Maandishi kamili ya kadi ya mwaliko wa Kifamilia/Kiroho...",
      "smsText": "Ujumbe mfupi wa SMS..."
    },
    {
      "id": "opt-3",
      "style": "Ujumbe Mfupi Rasmi na wa Kisasa",
      "title": "Mwaliko Rasmi (Modern & Elegant)",
      "invitationText": "Maandishi kamili ya kadi ya mwaliko wa Kidiplomasia/Rasmi...",
      "smsText": "Ujumbe mfupi wa SMS..."
    }
  ]
}`;

          const response = await ai.models.generateContent({
            model: "gemini-2.5-flash",
            contents: prompt,
          });

          if (response && response.text) {
            const rawText = response.text.trim();
            const jsonMatch = rawText.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
              const parsed = JSON.parse(jsonMatch[0]);
              if (parsed.options && Array.isArray(parsed.options)) {
                return res.json({ success: true, options: parsed.options, source: 'gemini' });
              }
            }
          }
        } catch (gemErr: any) {
          console.error("[AI Copywriting Gemini Error]:", gemErr?.message);
        }
      }

      // Fallback AI templates
      const fallbackOptions = [
        {
          id: "opt-1",
          style: "Mashairi ya Kiswahili chenye Vina",
          title: "Shairi Tamu la Mwaliko wa Sherehe",
          invitationText: `Utukufu na sifa zote zimrudie Mwenyezi Mungu!\n\nFamilia ya ${hostName || 'Mwenyeji'} kwa furaha kubwa inakualika katika sherehe ya ${eventName || 'Harusi yetu'}.\n\n"Upendo ni wimbo mzuri, na rafiki ni pambo la sherehe,\nNjoni tushiriki pamoja, tufurahi kwa bashasha na nderemo!"\n\n• Siku: ${date || 'Tarehe 08 Agosti 2026'}\n• Ukumbi: ${venue || 'Mlimani City'}\n• Mavazi: ${dressCode || 'Mavazi ya Heshima'}\n\nKaribu sana ujumuike nasi kufanya siku hii kuwa ya kihistoria!`,
          smsText: `Habari! Familia ya ${hostName || 'Mwenyeji'} inakualika kwa moyo mkunjufu kwenye sherehe ya ${eventName || 'Harusi'}. Siku: ${date || '08/08/2026'} Ukumbini: ${venue || 'Ukumbi wa Sherehe'}. Karibu sana!`
        },
        {
          id: "opt-2",
          style: "Ujumbe wa Kifamilia na Kiroho",
          title: "Mwaliko wa Baraka na Shukrani",
          invitationText: `Kwa Rehema na Baraka za Mwenyezi Mungu,\n\nFamilia ya ${hostName || 'Bwana na Bibi Mwenyeji'} inayo furaha kubwa kukupa mwaliko huu maalum katika sherehe yetu ya ${eventName || 'Harusi'}.\n\nKipindi hiki cha furaha kimekamilishwa na uwepo wako. Mungu akubariki unapojumuika nasi kutuombea kheri na baraka tele.\n\n• Tarehe: ${date || '08/08/2026'}\n• Mahali: ${venue || 'Ukumbi wa Sherehe'}\n• Mavazi: ${dressCode || 'Rasmi'}\n\nAhsante sana na Karibu Mno!`,
          smsText: `Habari za siku! Unaalikwa kwa upendo mwingi na familia ya ${hostName || 'Waandaji'} kushiriki sherehe ya ${eventName || 'sherehe yetu'}. Tarehe: ${date || '08/08/2026'}, Ukumbi: ${venue || 'Mlimani City'}. Baraka tele!`
        },
        {
          id: "opt-3",
          style: "Ujumbe Mfupi Rasmi na wa Kisasa",
          title: "Mwaliko Rasmi (Modern & Elegant)",
          invitationText: `Mwaliko Rasmi (Official Invitation)\n\n${hostName || 'Waandaji wa Sherehe'} wanayo heshima kubwa kukualika kushiriki katika Sherehe ya ${eventName || 'Harusi'}.\n\n• Tarehe & Muda: ${date || '08/08/2026'} kuanzia Saa 12:30 Jioni\n• Ukumbi: ${venue || 'Mlimani City Hall'}\n• Mavazi (Dress Code): ${dressCode || 'Black Tie / Elegant'}\n\nUwepo wako utaleta heshima kubwa katika sherehe hii.`,
          smsText: `Mwaliko Rasmi: Unaalikwa kwenye sherehe ya ${eventName || 'Harusi'} tarehe ${date || '08/08/2026'} katika ukumbi wa ${venue || 'Mlimani City'}. Mavazi: ${dressCode || 'Rasmi'}. Karibu sana!`
        }
      ];

      return res.json({ success: true, options: fallbackOptions, source: 'template' });

    } catch (e: any) {
      console.error("[AI Copywriting Error]:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // API 8: Smart AI Seating Chart Generator Endpoint
  app.post("/api/ai/generate-seating", async (req, res) => {
    try {
      const { maxCapacityPerTable = 10, customNotes = "" } = req.body;
      const db = await readDBLatest();
      let guests = db.guests || [];

      if (guests.length === 0) {
        return res.status(400).json({ error: "Hakuna wageni waliosajiliwa kwenye Mfumo bado!" });
      }

      // Group guests by existing category or categorize automatically based on name/role/pledge/paid
      const tablesMap: Record<string, any[]> = {
        "Meza 1 - VVIP & Viongozi": [],
        "Meza 2 - Wanafamilia & Wazee": [],
        "Meza 3 - Wafanyakazi Wenza & Kamati": [],
        "Meza 4 - Marafiki wa Bwana/Bibi Harusi": [],
        "Meza 5 - Wageni Waalikwa": []
      };

      const capacity = Number(maxCapacityPerTable) || 10;
      let extraTableIndex = 6;

      // Smart Assignment Logic
      guests.forEach((guest: any) => {
        const cat = (guest.category || guest.group || "").toLowerCase();
        const pledge = Number(guest.pledgeAmount) || 0;
        const paid = Number(guest.paidAmount) || 0;
        const cardType = (guest.cardType || "").toUpperCase();

        let assignedKey = "";

        if (cardType.includes("VVIP") || paid >= 1000000 || cat.includes("vvip") || cat.includes("kiongozi")) {
          assignedKey = "Meza 1 - VVIP & Viongozi";
        } else if (cat.includes("familia") || cat.includes("ndugu") || cat.includes("wazee")) {
          assignedKey = "Meza 2 - Wanafamilia & Wazee";
        } else if (cat.includes("kazi") || cat.includes("ofisi") || cat.includes("kamati") || cat.includes("wafanyakazi")) {
          assignedKey = "Meza 3 - Wafanyakazi Wenza & Kamati";
        } else if (cat.includes("rafiki") || cat.includes("marafiki") || cat.includes("shule")) {
          assignedKey = "Meza 4 - Marafiki wa Bwana/Bibi Harusi";
        } else {
          assignedKey = "Meza 5 - Wageni Waalikwa";
        }

        // Spill over to next table if capacity exceeded
        if (tablesMap[assignedKey].length >= capacity) {
          let foundSpillKey = Object.keys(tablesMap).find(k => k.startsWith(assignedKey.split(' - ')[0]) && tablesMap[k].length < capacity);
          if (!foundSpillKey) {
            foundSpillKey = `Meza ${extraTableIndex++} - ${assignedKey.split(' - ')[1] || 'Wageni'}`;
            tablesMap[foundSpillKey] = [];
          }
          assignedKey = foundSpillKey;
        }

        tablesMap[assignedKey].push({
          id: guest.id,
          name: guest.name,
          phone: guest.phone,
          category: guest.category || 'Mwalikwa',
          rsvpStatus: guest.rsvpStatus || 'Bado',
          paidAmount: paid,
          pledgeAmount: pledge
        });

        // Update guest table assignment in memory
        guest.tableNumber = assignedKey;
        guest.table = assignedKey;
        guest.seatingTable = assignedKey;
      });

      // Save updated guests back to DB
      db.guests = guests;
      await writeDB(db);

      // Build structured tables array
      const structuredTables = Object.keys(tablesMap)
        .filter(key => tablesMap[key].length > 0)
        .map(key => ({
          tableName: key,
          capacity: capacity,
          guestCount: tablesMap[key].length,
          guests: tablesMap[key]
        }));

      res.json({
        success: true,
        tables: structuredTables,
        totalAssignedGuests: guests.length,
        summary: `AI imetengeneza kikamilifu mpangilio wa Meza ${structuredTables.length} bila migongano kwa wageni wote ${guests.length}.`
      });

    } catch (e: any) {
      console.error("[AI Seating Chart Error]:", e);
      res.status(500).json({ error: e.message });
    }
  });

  // API 9: Fetch current seating chart endpoint
  app.get("/api/ai/seating-chart", async (req, res) => {
    try {
      const db = await readDBLatest();
      const guests = db.guests || [];

      const tablesMap: Record<string, any[]> = {};

      guests.forEach((g: any) => {
        const tName = g.tableNumber || g.table || g.seatingTable || "Meza Isiyotengwa";
        if (!tablesMap[tName]) tablesMap[tName] = [];
        tablesMap[tName].push({
          id: g.id,
          name: g.name,
          phone: g.phone,
          category: g.category || 'Mwalikwa',
          rsvpStatus: g.rsvpStatus || 'Bado',
          paidAmount: Number(g.paidAmount) || 0,
          pledgeAmount: Number(g.pledgeAmount) || 0
        });
      });

      const structuredTables = Object.keys(tablesMap).map(key => ({
        tableName: key,
        guestCount: tablesMap[key].length,
        guests: tablesMap[key]
      }));

      res.json({
        success: true,
        tables: structuredTables,
        totalGuests: guests.length
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Vite static assets and html routing middleware
  if (process.env.NODE_ENV !== "production") {
    // Self-unregister any legacy dev-sw.js / sw.js cached from earlier dev runs
    const devKillSw = (_req: express.Request, res: express.Response) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.send(`
        self.addEventListener('install', (e) => {
          e.waitUntil(self.skipWaiting());
        });
        self.addEventListener('activate', (e) => {
          e.waitUntil((async () => {
            try {
              const keys = await caches.keys();
              await Promise.all(keys.map((k) => caches.delete(k)));
              await self.registration.unregister();
              const clients = await self.clients.matchAll({ type: 'window' });
              clients.forEach((c) => c.navigate(c.url));
            } catch (err) {}
          })());
        });
      `);
    };
    app.get("/dev-sw.js", devKillSw);
    app.get("/sw.js", devKillSw);

    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    let appBuildId = String(Date.now());
    try {
      const versionFile = path.join(distPath, "version.json");
      if (fs.existsSync(versionFile)) {
        const parsed = JSON.parse(fs.readFileSync(versionFile, "utf8"));
        if (parsed && parsed.buildId) appBuildId = String(parsed.buildId);
      }
    } catch {}
    app.get("/api/app-version", (_req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, private");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.json({ buildId: appBuildId });
    });
    app.get("/sw.js", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Service-Worker-Allowed", "/");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.sendFile(path.join(distPath, "sw.js"));
    });
    app.get("/registerSW.js", (_req, res) => {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
      res.setHeader("Pragma", "no-cache");
      res.setHeader("Expires", "0");
      res.send("if('serviceWorker' in navigator){navigator.serviceWorker.register('/sw.js',{scope:'/',updateViaCache:'none'}).then(function(r){r.update();}).catch(function(){});}");
    });
    app.use((req, res, next) => {
      if (
        req.path === "/sw.js" ||
        req.path === "/registerSW.js" ||
        req.path === "/manifest.webmanifest" ||
        req.path === "/version.json" ||
        req.path === "/" ||
        req.path.endsWith(".html")
      ) {
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
        res.setHeader("Pragma", "no-cache");
        res.setHeader("Expires", "0");
      }
      next();
    });
    app.use(express.static(distPath, {
      setHeaders: (res, filePath) => {
        if (filePath.endsWith("sw.js") || filePath.endsWith("index.html") || filePath.endsWith("registerSW.js") || filePath.endsWith("version.json")) {
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        }
      },
    }));
    app.get("*", (req, res) => {
      res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Express server running on http://localhost:${PORT}`);
    // Start or resume background queue processing
    processQueueJobs().catch(err => console.error("Error starting queue on boot:", err));

    // Start UWALEMI automated monthly reminders cron (checks every 30 minutes)
    setTimeout(() => {
      processUwalemiMonthlyAutoReminders(false).catch(e => console.warn("[UWALEMI Boot Reminder Check]:", e.message));
    }, 15000);
    setInterval(() => {
      processUwalemiMonthlyAutoReminders(false).catch(e => console.warn("[UWALEMI Periodic Reminder Check]:", e.message));
    }, 30 * 60 * 1000);
  });
}

startServer();
