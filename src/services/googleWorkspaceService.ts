/**
 * Google Workspace REST API Service (Gmail API v1 & Google Calendar API v3)
 *
 * - Gmail (read-only): Fetches ONLY messages matching the user's configured allowlist
 *   (allowed labels and allowed senders/domains).
 * - Google Calendar: Fetches events across the user's selected calendars for Monthly/Weekly
 *   views and creates linked events for tasks synced to Google Calendar.
 */

import { CalendarEvent, GmailMessage } from '../types/domain';

// ============================================================================
// GMAIL API v1 (READ-ONLY ALLOWLISTED MESSAGES)
// ============================================================================

export function buildGmailAllowlistQuery(
  allowedLabels: string[],
  allowedSenders: string[]
): string {
  const parts: string[] = [];

  for (const rawLabel of allowedLabels) {
    const lbl = rawLabel.trim();
    if (!lbl) continue;
    // Quote label names so multi-word or special-character labels work in Gmail search
    const escaped = lbl.replace(/"/g, '');
    parts.push(`label:"${escaped}"`);
  }

  for (const rawSender of allowedSenders) {
    const snd = rawSender.trim();
    if (!snd) continue;
    const cleaned = snd.startsWith('*@') ? snd.slice(2) : snd;
    if (cleaned) {
      parts.push(`from:${cleaned}`);
    }
  }

  if (parts.length === 0) return '';
  return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
}

function decodeBase64UrlUtf8(data: string): string {
  if (!data) return '';
  try {
    const base64 = data.replace(/-/g, '+').replace(/_/g, '/');
    const pad = base64.length % 4 === 0 ? '' : '='.repeat(4 - (base64.length % 4));
    const binary = atob(base64 + pad);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return '';
  }
}

function stripHtmlToPlainText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function extractBodyFromPayload(payload: any): string {
  if (!payload) return '';

  // Direct plain text
  if (payload.mimeType === 'text/plain' && payload.body?.data) {
    return decodeBase64UrlUtf8(payload.body.data).trim();
  }

  // Recurse multipart parts (prefer text/plain over text/html)
  if (Array.isArray(payload.parts) && payload.parts.length > 0) {
    let htmlFallback = '';
    for (const part of payload.parts) {
      if (part.mimeType === 'text/plain' && part.body?.data) {
        const text = decodeBase64UrlUtf8(part.body.data).trim();
        if (text) return text;
      }
      if (part.parts) {
        const nested = extractBodyFromPayload(part);
        if (nested) return nested;
      }
      if (part.mimeType === 'text/html' && part.body?.data && !htmlFallback) {
        htmlFallback = stripHtmlToPlainText(decodeBase64UrlUtf8(part.body.data));
      }
    }
    if (htmlFallback) return htmlFallback;
  }

  if (payload.mimeType === 'text/html' && payload.body?.data) {
    return stripHtmlToPlainText(decodeBase64UrlUtf8(payload.body.data));
  }

  if (payload.body?.data) {
    return decodeBase64UrlUtf8(payload.body.data).trim();
  }

  return '';
}

function parseFromHeader(rawFrom: string): { fromName: string; fromEmail: string } {
  const trimmed = rawFrom.trim();
  const angleMatch = trimmed.match(/^(.*?)<([^>]+)>$/);
  if (angleMatch) {
    const name = angleMatch[1].trim().replace(/^["']|["']$/g, '');
    const email = angleMatch[2].trim();
    return {
      fromName: name || email,
      fromEmail: email,
    };
  }
  return {
    fromName: trimmed || 'Unknown Sender',
    fromEmail: trimmed,
  };
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export interface GmailFetchResult {
  success: boolean;
  messages: GmailMessage[];
  availableLabels: string[];
  error?: string;
}

/**
 * Fetches Gmail messages matching the configured allowlist (labels & senders),
 * automatically excluding any message IDs the user deleted/dismissed from the app list.
 */
export async function fetchAllowedGmailMessages(options: {
  accessToken: string;
  allowedLabels: string[];
  allowedSenders: string[];
  dismissedIds?: string[];
  maxResults?: number;
}): Promise<GmailFetchResult> {
  const {
    accessToken,
    allowedLabels,
    allowedSenders,
    dismissedIds = [],
    maxResults = 35,
  } = options;

  if (!accessToken) {
    return {
      success: false,
      messages: [],
      availableLabels: [],
      error: 'Google Account is not connected. Sign in with Google in Settings first.',
    };
  }

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };

  try {
    // 1. Fetch Gmail labels so we can map label IDs -> display names (and offer suggestions in UI)
    const labelIdToName = new Map<string, string>();
    const availableLabels: string[] = [];
    const labelsRes = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/labels', {
      headers,
    });

    if (!labelsRes.ok) {
      const errText = await labelsRes.text();
      if (labelsRes.status === 401) {
        return {
          success: false,
          messages: [],
          availableLabels: [],
          error:
            'Your Google session has expired (401). Go to Settings → Google Account and click "Reconnect & Sync Now".',
        };
      }
      if (labelsRes.status === 403) {
        return {
          success: false,
          messages: [],
          availableLabels: [],
          error:
            'Gmail API access denied (403). Make sure the Gmail API is enabled in Google Cloud Console → APIs & Services → Library, then reconnect Google in Settings.',
        };
      }
      return {
        success: false,
        messages: [],
        availableLabels: [],
        error: `Failed to connect to Gmail (${labelsRes.status}): ${errText}`,
      };
    }

    const labelsData = await labelsRes.json();
    for (const lbl of labelsData.labels || []) {
      if (lbl.id && lbl.name) {
        labelIdToName.set(lbl.id, lbl.name);
        if (lbl.type === 'user' || ['INBOX', 'IMPORTANT', 'STARRED'].includes(lbl.id)) {
          availableLabels.push(lbl.name);
        }
      }
    }

    // 2. Build strict allowlist query
    const query = buildGmailAllowlistQuery(allowedLabels, allowedSenders);
    if (!query) {
      return {
        success: true,
        messages: [],
        availableLabels: availableLabels.sort(),
      };
    }

    const listUrl = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encodeURIComponent(
      query
    )}&maxResults=${maxResults}`;
    const listRes = await fetch(listUrl, { headers });
    if (!listRes.ok) {
      const errText = await listRes.text();
      return {
        success: false,
        messages: [],
        availableLabels: availableLabels.sort(),
        error: `Failed to list Gmail messages (${listRes.status}): ${errText}`,
      };
    }

    const listData = await listRes.json();
    const dismissedSet = new Set(dismissedIds);
    const rawIds: string[] = (listData.messages || [])
      .map((m: any) => String(m.id))
      .filter((id: string) => id && !dismissedSet.has(id));

    if (rawIds.length === 0) {
      return {
        success: true,
        messages: [],
        availableLabels: availableLabels.sort(),
      };
    }

    // 3. Fetch message details in small parallel batches
    const messages: GmailMessage[] = [];
    const batchSize = 6;
    for (let i = 0; i < rawIds.length; i += batchSize) {
      const slice = rawIds.slice(i, i + batchSize);
      const batchResults = await Promise.all(
        slice.map(async (msgId) => {
          try {
            const msgRes = await fetch(
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(
                msgId
              )}?format=full`,
              { headers }
            );
            if (!msgRes.ok) return null;
            const msgData = await msgRes.json();
            const hdrs: Array<{ name: string; value: string }> = msgData.payload?.headers || [];
            const getHdr = (name: string) =>
              hdrs.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

            const { fromName, fromEmail } = parseFromHeader(getHdr('From'));
            const subject = getHdr('Subject') || '(No Subject)';
            const dateHdr = getHdr('Date');
            const receivedAt = msgData.internalDate
              ? new Date(Number(msgData.internalDate)).toISOString()
              : dateHdr
              ? new Date(dateHdr).toISOString()
              : new Date().toISOString();

            const snippet = decodeHtmlEntities(msgData.snippet || '');
            const bodyText = extractBodyFromPayload(msgData.payload) || snippet;
            const labels: string[] = (msgData.labelIds || []).map(
              (lid: string) => labelIdToName.get(lid) || lid
            );

            const item: GmailMessage = {
              id: msgData.id,
              threadId: msgData.threadId || msgData.id,
              fromName,
              fromEmail,
              subject,
              snippet,
              bodyText,
              receivedAt,
              labels,
              gmailWebUrl: `https://mail.google.com/mail/u/0/#inbox/${msgData.id}`,
            };
            return item;
          } catch {
            return null;
          }
        })
      );

      for (const m of batchResults) {
        if (m) messages.push(m);
      }
    }

    messages.sort((a, b) => (b.receivedAt > a.receivedAt ? 1 : -1));

    return {
      success: true,
      messages,
      availableLabels: availableLabels.sort(),
    };
  } catch (err: any) {
    return {
      success: false,
      messages: [],
      availableLabels: [],
      error: err?.message || 'Network error while fetching Gmail messages.',
    };
  }
}

// ============================================================================
// GOOGLE CALENDAR API v3 (MONTHLY / WEEKLY EVENTS + STANDALONE EVENT CREATION)
// ============================================================================

export interface CalendarColorOption {
  id: string; // Google Calendar official colorId ('1'..'11')
  name: string;
  hex: string;
}

export const GOOGLE_CALENDAR_EVENT_COLORS: CalendarColorOption[] = [
  { id: '9', name: 'Blueberry', hex: '#3f51b5' },
  { id: '3', name: 'Grape', hex: '#8e24aa' },
  { id: '6', name: 'Tangerine', hex: '#f4511e' },
  { id: '4', name: 'Flamingo', hex: '#e67c73' },
  { id: '11', name: 'Tomato', hex: '#d50000' },
  { id: '5', name: 'Banana', hex: '#f6bf26' },
  { id: '2', name: 'Sage', hex: '#33b679' },
  { id: '7', name: 'Peacock', hex: '#039be5' },
  { id: '8', name: 'Graphite', hex: '#616161' },
];

export const DEFAULT_EVENT_COLOR_ID = '9'; // Blueberry (#3f51b5)

const GOOGLE_EVENT_COLOR_MAP: Record<string, string> = {
  '1': '#7986cb', // Lavender
  '2': '#33b679', // Sage
  '3': '#8e24aa', // Grape
  '4': '#e67c73', // Flamingo
  '5': '#f6bf26', // Banana
  '6': '#f4511e', // Tangerine
  '7': '#039be5', // Peacock
  '8': '#616161', // Graphite
  '9': '#3f51b5', // Blueberry
  '10': '#0b8043', // Basil
  '11': '#d50000', // Tomato
};

export function getGoogleEventColorHex(colorId?: string): string | undefined {
  if (!colorId) return undefined;
  return GOOGLE_EVENT_COLOR_MAP[colorId];
}

export interface CalendarFetchResult {
  success: boolean;
  events: CalendarEvent[];
  calendarsCount: number;
  error?: string;
}

/**
 * Fetches events across all of the user's selected Google Calendars within [timeMin, timeMax].
 */
export async function fetchGoogleCalendarEvents(options: {
  accessToken: string;
  timeMinIso: string;
  timeMaxIso: string;
}): Promise<CalendarFetchResult> {
  const { accessToken, timeMinIso, timeMaxIso } = options;

  if (!accessToken) {
    return {
      success: false,
      events: [],
      calendarsCount: 0,
      error: 'Google Account is not connected. Sign in with Google in Settings first.',
    };
  }

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };

  try {
    // 1. Fetch user's calendar list so primary + work/shared/holiday calendars all appear
    let calendars: Array<{ id: string; summary: string; backgroundColor?: string }> = [
      { id: 'primary', summary: 'Primary', backgroundColor: '#10b981' },
    ];

    const listCalRes = await fetch(
      'https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=reader',
      { headers }
    );

    if (listCalRes.ok) {
      const calData = await listCalRes.json();
      const selectedCals = (calData.items || [])
        .filter((c: any) => c.id && c.selected !== false)
        .map((c: any) => ({
          id: String(c.id),
          summary: String(c.summaryOverride || c.summary || 'Calendar'),
          backgroundColor: c.backgroundColor ? String(c.backgroundColor) : undefined,
        }));
      if (selectedCals.length > 0) {
        calendars = selectedCals;
      }
    } else if (listCalRes.status === 401) {
      return {
        success: false,
        events: [],
        calendarsCount: 0,
        error:
          'Your Google session has expired (401). Go to Settings → Google Account and click "Reconnect & Sync Now".',
      };
    } else if (listCalRes.status === 403) {
      return {
        success: false,
        events: [],
        calendarsCount: 0,
        error:
          'Google Calendar API access denied (403). Make sure the Google Calendar API is enabled in Google Cloud Console → APIs & Services → Library, then reconnect Google in Settings.',
      };
    }

    // 2. Fetch expanded recurring events (`singleEvents=true`) from each selected calendar
    const allEvents: CalendarEvent[] = [];
    const seenIds = new Set<string>();

    await Promise.all(
      calendars.map(async (cal) => {
        const params = new URLSearchParams({
          timeMin: timeMinIso,
          timeMax: timeMaxIso,
          singleEvents: 'true',
          orderBy: 'startTime',
          maxResults: '250',
        });

        const evRes = await fetch(
          `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
            cal.id
          )}/events?${params.toString()}`,
          { headers }
        );

        if (!evRes.ok) return;
        const evData = await evRes.json();

        for (const item of evData.items || []) {
          if (item.status === 'cancelled') continue;
          const isAllDay = Boolean(item.start?.date && !item.start?.dateTime);
          const startIso = String(item.start?.dateTime || item.start?.date || '');
          const endIso = String(item.end?.dateTime || item.end?.date || startIso);
          if (!startIso) continue;

          const uniqueId = `gcal-${cal.id}-${item.id}`;
          if (seenIds.has(uniqueId)) continue;
          seenIds.add(uniqueId);

          const linkedTaskId = item.extendedProperties?.private?.memoryHubTaskId
            ? String(item.extendedProperties.private.memoryHubTaskId)
            : undefined;
          const createdInApp =
            item.extendedProperties?.private?.createdInMemoryHub === 'true' ||
            Boolean(linkedTaskId);
          const colorId = item.colorId ? String(item.colorId) : undefined;
          const resolvedColor = getGoogleEventColorHex(colorId) || cal.backgroundColor;

          allEvents.push({
            id: uniqueId,
            googleEventId: item.id,
            title: item.summary || '(Untitled Event)',
            description: item.description || undefined,
            startIso,
            endIso,
            allDay: isAllDay,
            location: item.location || undefined,
            color: resolvedColor,
            colorId,
            calendarId: cal.id,
            calendarName: cal.summary,
            htmlLink: item.htmlLink || undefined,
            createdInApp,
            source: 'google_calendar',
            linkedTaskId,
          });
        }
      })
    );

    allEvents.sort((a, b) => (a.startIso > b.startIso ? 1 : -1));

    return {
      success: true,
      events: allEvents,
      calendarsCount: calendars.length,
    };
  } catch (err: any) {
    return {
      success: false,
      events: [],
      calendarsCount: 0,
      error: err?.message || 'Network error while fetching Google Calendar events.',
    };
  }
}

/**
 * Creates a standalone Google Calendar event on the user's primary calendar
 * tagged with `createdInMemoryHub: 'true'` so Memory Hub knows it may delete it later.
 */
export async function createGoogleCalendarEvent(options: {
  accessToken: string;
  title: string;
  description?: string;
  startIso: string;
  endIso: string;
  allDay?: boolean;
  colorId?: string;
}): Promise<{ success: boolean; googleEventId?: string; htmlLink?: string; error?: string }> {
  const { accessToken, title, description, startIso, endIso, allDay, colorId } = options;
  if (!accessToken) {
    return { success: false, error: 'Google Account is not connected.' };
  }

  try {
    const body: Record<string, unknown> = {
      summary: title,
      description: description || 'Created in Memory Hub',
      start: allDay ? { date: startIso.slice(0, 10) } : { dateTime: new Date(startIso).toISOString() },
      end: allDay ? { date: endIso.slice(0, 10) } : { dateTime: new Date(endIso).toISOString() },
      extendedProperties: {
        private: { createdInMemoryHub: 'true' },
      },
    };

    if (colorId) {
      body.colorId = colorId;
    }

    const res = await fetch(
      'https://www.googleapis.com/calendar/v3/calendars/primary/events',
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
      }
    );

    if (!res.ok) {
      const errText = await res.text();
      return { success: false, error: `Failed to create Google Calendar event (${res.status}): ${errText}` };
    }

    const data = await res.json();
    return {
      success: true,
      googleEventId: data.id,
      htmlLink: data.htmlLink,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error creating Google Calendar event.',
    };
  }
}

/**
 * Updates an existing event in Google Calendar (defaults to primary calendar)
 */
export async function updateGoogleCalendarEvent(options: {
  accessToken: string;
  googleEventId: string;
  calendarId?: string;
  title?: string;
  description?: string;
  startIso?: string;
  endIso?: string;
  allDay?: boolean;
  colorId?: string;
}): Promise<{ success: boolean; htmlLink?: string; error?: string }> {
  const {
    accessToken,
    googleEventId,
    calendarId = 'primary',
    title,
    description,
    startIso,
    endIso,
    allDay,
    colorId,
  } = options;
  if (!accessToken || !googleEventId || googleEventId.startsWith('gcal-') || googleEventId.startsWith('local-evt-')) {
    return { success: false, error: 'Missing access token or real Google Calendar event ID.' };
  }

  try {
    const body: Record<string, unknown> = {};
    if (title !== undefined) body.summary = title;
    if (description !== undefined) body.description = description;
    if (colorId !== undefined) body.colorId = colorId;
    if (startIso) {
      body.start = allDay
        ? { date: startIso.slice(0, 10) }
        : { dateTime: new Date(startIso).toISOString() };
    }
    if (endIso) {
      body.end = allDay
        ? { date: endIso.slice(0, 10) }
        : { dateTime: new Date(endIso).toISOString() };
    }

    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      calendarId
    )}/events/${encodeURIComponent(googleEventId)}`;
    const res = await fetch(url, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const errText = await res.text();
      return {
        success: false,
        error: `Failed to update Google Calendar event (${res.status}): ${errText}`,
      };
    }

    const data = await res.json();
    return { success: true, htmlLink: data.htmlLink };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error updating Google Calendar event.',
    };
  }
}

/**
 * Deletes an event from Google Calendar (defaults to primary calendar)
 */
export async function deleteGoogleCalendarEvent(options: {
  accessToken: string;
  googleEventId: string;
  calendarId?: string;
}): Promise<{ success: boolean; error?: string }> {
  const { accessToken, googleEventId, calendarId = 'primary' } = options;
  if (!accessToken || !googleEventId || googleEventId.startsWith('gcal-')) {
    return { success: false, error: 'Missing access token or real Google Calendar event ID.' };
  }

  try {
    const url = `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(
      calendarId
    )}/events/${encodeURIComponent(googleEventId)}`;
    const res = await fetch(url, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });

    if (!res.ok && res.status !== 404 && res.status !== 410) {
      const errText = await res.text();
      return {
        success: false,
        error: `Failed to delete Google Calendar event (${res.status}): ${errText}`,
      };
    }
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || 'Network error deleting Google Calendar event.',
    };
  }
}
