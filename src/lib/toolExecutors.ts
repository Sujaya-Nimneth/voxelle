import { Temporal } from '@js-temporal/polyfill';
import type { ToolCall } from '@/types/types';

// ─── Tool execution (server-side) ───
//
// Tool calls are executed HERE — never in the browser — so the model can be
// told what actually happened, and unknown tool names coming out of the model
// can be rejected by an allow-list.

export interface ToolExecutionResult {
  ok: boolean;
  /** Human-readable outcome, shown on the tool card and spoken context. */
  message: string;
  /** Downloadable iCalendar payload when the tool produced one. */
  ics?: string;
  /** True when no real side effect exists (honesty label in the UI). */
  simulated: boolean;
}

function str(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function num(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export interface ExecuteToolOptions {
  now?: Date;
  timeZone?: string;
}

export function executeToolCall(call: ToolCall, options?: ExecuteToolOptions): ToolExecutionResult {
  const now = options?.now ?? new Date();
  const timeZone = options?.timeZone;

  const reject = (message: string) => ({ ok: false, simulated: false, message });
  if (!call.arguments || typeof call.arguments !== 'object' || Array.isArray(call.arguments)) {
    return reject('Invalid tool arguments.');
  }

  switch (call.name) {
    case 'add_calendar_event': {
      const title = str(call.arguments.title, '');
      const date = str(call.arguments.date, '');
      const time = str(call.arguments.time, '');
      const durationMinutes = num(call.arguments.duration_minutes);
      if (!title || !time || !date) return reject('Please specify the event title, date and time.');
      if (
        call.arguments.duration_minutes !== undefined &&
        (!durationMinutes ||
          !Number.isInteger(durationMinutes) ||
          durationMinutes < 5 ||
          durationMinutes > 720)
      ) {
        return reject('Please specify a duration between 5 and 720 whole minutes.');
      }
      try {
        const { ics, start } = calendar({ title, date, time, durationMinutes, timeZone }, now);
        return {
          ok: true,
          message: `Invite for "${title}" ready for ${start.toPlainDate()} at ${start.toPlainTime().toString({ smallestUnit: 'minute' })} (${start.timeZoneId}). Download and import it to add it to your calendar.`,
          ics,
          simulated: false,
        };
      } catch {
        return reject(
          'Please provide a valid, unambiguous future date and time, including AM or PM or a 24-hour time.'
        );
      }
    }
    case 'toggle_smart_home_device': {
      const device = str(call.arguments.device_name, '');
      const state = str(call.arguments.state, '');
      if (!device || !['on', 'off'].includes(state))
        return reject('Please specify a device and on or off.');
      const setting = str(call.arguments.setting, '');
      const detail = setting ? ` (${setting})` : '';
      // No hardware integration exists; the result says so plainly.
      return {
        ok: true,
        message: `Simulated: ${device} turned ${state}${detail}. No device hub is connected.`,
        simulated: true,
      };
    }
    case 'calculate_expression': {
      const expression = str(call.arguments.expression, '');
      const value = evaluateMathExpression(expression);
      if (value === null) {
        return {
          ok: false,
          message: `Could not evaluate arithmetic expression "${expression || '(empty)'}".`,
          simulated: false,
        };
      }
      const formatted = formatCalculatedNumber(value);
      return {
        ok: true,
        message: `${expression} = ${formatted}`,
        simulated: false,
      };
    }
    case 'get_world_time': {
      const locations = str(call.arguments.locations, '');
      const { entries, unknown } = resolveWorldTimes(locations, now);
      if (entries.length === 0) {
        return {
          ok: false,
          message: `Could not resolve a recognized city or time zone from "${locations || '(empty)'}".`,
          simulated: false,
        };
      }
      const summary = entries.map((e) => `${e.label}: ${e.formatted}`).join(' · ');
      const suffix = unknown.length > 0 ? ` (Unrecognized: ${unknown.join(', ')})` : '';
      return {
        ok: true,
        message: `${summary}${suffix}`,
        simulated: false,
      };
    }
    default:
      // The model proposed a tool outside the declared allow-list.
      return {
        ok: false,
        message: `Rejected unknown tool "${call.name}".`,
        simulated: false,
      };
  }
}

// ─── Safe Recursive-Descent Arithmetic Evaluator (no eval) ───

type MathToken =
  | { type: 'num'; value: number }
  | { type: 'op'; value: '+' | '-' | '*' | '/' | '%' }
  | { type: 'paren'; value: '(' | ')' };

function tokenizeMath(input: string): MathToken[] | null {
  const cleaned = input.replace(/[,$]/g, '').trim();
  if (!cleaned || cleaned.length > 200) return null;

  const tokens: MathToken[] = [];
  let i = 0;

  while (i < cleaned.length) {
    const ch = cleaned[i];
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      let seenDot = false;
      while (i < cleaned.length && /[0-9.]/.test(cleaned[i])) {
        if (cleaned[i] === '.') {
          if (seenDot) return null;
          seenDot = true;
        }
        numStr += cleaned[i];
        i++;
      }
      if (numStr === '.') return null;
      const val = Number(numStr);
      if (!Number.isFinite(val)) return null;
      tokens.push({ type: 'num', value: val });
      continue;
    }
    if (ch === '+' || ch === '-' || ch === '*' || ch === '/' || ch === '%') {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i++;
      continue;
    }
    return null;
  }

  return tokens;
}

export function evaluateMathExpression(expr: string): number | null {
  const tokens = tokenizeMath(expr);
  if (!tokens || tokens.length === 0) return null;

  let pos = 0;

  const parseExpression = (): number | null => {
    let left = parseTerm();
    if (left === null) return null;

    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
        pos++;
        const right = parseTerm();
        if (right === null) return null;
        left = tok.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return Number.isFinite(left) ? left : null;
  };

  const parseTerm = (): number | null => {
    let left = parseFactor();
    if (left === null) return null;

    while (pos < tokens.length) {
      const tok = tokens[pos];
      if (tok.type === 'op' && (tok.value === '*' || tok.value === '/' || tok.value === '%')) {
        pos++;
        const right = parseFactor();
        if (right === null) return null;
        if (tok.value === '*') {
          left = left * right;
        } else {
          if (right === 0) return null;
          left = tok.value === '/' ? left / right : left % right;
        }
      } else {
        break;
      }
    }
    return Number.isFinite(left) ? left : null;
  };

  const parseFactor = (): number | null => {
    if (pos >= tokens.length) return null;
    const tok = tokens[pos];
    if (tok.type === 'op' && (tok.value === '+' || tok.value === '-')) {
      pos++;
      const inner = parseFactor();
      if (inner === null) return null;
      return tok.value === '-' ? -inner : inner;
    }
    if (tok.type === 'paren' && tok.value === '(') {
      pos++;
      const inner = parseExpression();
      if (inner === null) return null;
      const close = tokens[pos];
      if (!close || close.type !== 'paren' || close.value !== ')') return null;
      pos++;
      return inner;
    }
    if (tok.type === 'num') {
      pos++;
      return tok.value;
    }
    return null;
  };

  const result = parseExpression();
  if (result === null || pos !== tokens.length || !Number.isFinite(result)) return null;
  return result;
}

export function formatCalculatedNumber(value: number): string {
  const normalized = Number(value.toFixed(10));
  return Number.isInteger(normalized) ? String(normalized) : normalized.toString();
}

// ─── World Clock Lookup ───

const CITY_TIMEZONES: Record<string, { label: string; timeZone: string }> = {
  tokyo: { label: 'Tokyo', timeZone: 'Asia/Tokyo' },
  london: { label: 'London', timeZone: 'Europe/London' },
  'new york': { label: 'New York', timeZone: 'America/New_York' },
  nyc: { label: 'New York', timeZone: 'America/New_York' },
  'los angeles': { label: 'Los Angeles', timeZone: 'America/Los_Angeles' },
  'san francisco': { label: 'San Francisco', timeZone: 'America/Los_Angeles' },
  chicago: { label: 'Chicago', timeZone: 'America/Chicago' },
  paris: { label: 'Paris', timeZone: 'Europe/Paris' },
  berlin: { label: 'Berlin', timeZone: 'Europe/Berlin' },
  sydney: { label: 'Sydney', timeZone: 'Australia/Sydney' },
  singapore: { label: 'Singapore', timeZone: 'Asia/Singapore' },
  dubai: { label: 'Dubai', timeZone: 'Asia/Dubai' },
  mumbai: { label: 'Mumbai', timeZone: 'Asia/Kolkata' },
  delhi: { label: 'Delhi', timeZone: 'Asia/Kolkata' },
  colombo: { label: 'Colombo', timeZone: 'Asia/Colombo' },
  seoul: { label: 'Seoul', timeZone: 'Asia/Seoul' },
  toronto: { label: 'Toronto', timeZone: 'America/Toronto' },
  utc: { label: 'UTC', timeZone: 'UTC' },
  gmt: { label: 'GMT', timeZone: 'UTC' },
};

export interface WorldTimeEntry {
  label: string;
  timeZone: string;
  formatted: string;
}

export function resolveWorldTimes(
  locations: string,
  now: Date = new Date()
): { entries: WorldTimeEntry[]; unknown: string[] } {
  const parts = locations
    .split(/,|\band\b/i)
    .map((p) =>
      p
        .replace(/^(?:in|the)\s+/i, '')
        .replace(/[?.,!]+$/, '')
        .trim()
    )
    .filter(Boolean);

  const entries: WorldTimeEntry[] = [];
  const unknown: string[] = [];
  const seenZones = new Set<string>();

  for (const part of parts) {
    const key = part.toLowerCase();
    const mapped = CITY_TIMEZONES[key];
    let label = mapped?.label ?? part;
    let timeZone = mapped?.timeZone;

    if (!timeZone) {
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: part });
        timeZone = part;
        label = part.split('/').pop()?.replace(/_/g, ' ') || part;
      } catch {
        unknown.push(part);
        continue;
      }
    }

    const dedupeKey = `${label}:${timeZone}`;
    if (seenZones.has(dedupeKey)) continue;
    seenZones.add(dedupeKey);

    const formatted = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: 'numeric',
      minute: '2-digit',
      hour12: true,
      timeZoneName: 'short',
    }).format(now);

    entries.push({ label, timeZone, formatted });
  }

  return { entries, unknown };
}

// ─── RFC 5545 iCalendar generation ───
//
// Produces a real, importable .ics file the user can download — no calendar
// API needed. This section is pure and self-contained so it stays testable.

export interface CalendarEventInput {
  title: string;
  date: string;
  time: string;
  durationMinutes?: number;
  timeZone?: string;
}

const DEFAULT_DURATION_MINUTES = 60;

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n');
}

function toIcsUtcTime(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}` +
    `T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
  );
}

// "3:00 PM", "14:30", "2pm", "9 a.m." → {hour, minute}; null when unparseable.
export function parseTimeString(value: string): { hour: number; minute: number } | null {
  const match = value.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*([ap]\.?m\.?)?$/i);
  if (!match) return null;

  let hour = parseInt(match[1], 10);
  const minute = match[2] ? parseInt(match[2], 10) : 0;
  const meridiem = match[3]?.toLowerCase().startsWith('p')
    ? 'pm'
    : match[3]?.toLowerCase().startsWith('a')
      ? 'am'
      : undefined;

  if (meridiem ? hour < 1 || hour > 12 : !match[2]) return null;
  if (meridiem === 'pm' && hour < 12) hour += 12;
  if (meridiem === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  return { hour, minute };
}

function resolveDay(value: string, today: Temporal.PlainDate) {
  const v = value.trim().toLowerCase();
  if (v === 'tomorrow') return today.add({ days: 1 });
  if (/^(today|tonight|this (morning|afternoon|evening))$/.test(v)) return today;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return Temporal.PlainDate.from(v);
  const match = v.match(/^([a-z]+)\s+(\d{1,2})(?:,?\s+(\d{4}))?$/);
  if (!match) throw new RangeError('Invalid date');
  const months =
    'january february march april may june july august september october november december'.split(
      ' '
    );
  const month = months.findIndex((m) => m === match[1] || m.slice(0, 3) === match[1]) + 1;
  const day = Number(match[2]);
  const nextYear = month < today.month || (month === today.month && day < today.day);
  const year = match[3] ? Number(match[3]) : today.year + Number(nextYear);
  return Temporal.PlainDate.from({ year, month, day }, { overflow: 'reject' });
}

export function parseDateString(value: string, now: Date) {
  try {
    const today = Temporal.Instant.fromEpochMilliseconds(now.getTime())
      .toZonedDateTimeISO(Temporal.Now.timeZoneId())
      .toPlainDate();
    const day = resolveDay(value, today);
    return new Date(day.year, day.month - 1, day.day);
  } catch {
    return null;
  }
}

function zonedStart(input: CalendarEventInput, now: Date) {
  const zone = input.timeZone || Temporal.Now.timeZoneId();
  const current = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(zone);
  const time = parseTimeString(input.time);
  if (!time) throw new RangeError('Invalid time');
  const day = resolveDay(input.date, current.toPlainDate());
  let local = day.toPlainDateTime(time);
  if (Temporal.PlainDateTime.compare(local, current.toPlainDateTime()) < 0) {
    if (!/^today$/i.test(input.date)) throw new RangeError('Past event');
    local = local.add({ days: 1 });
  }
  return local.toZonedDateTime(zone, { disambiguation: 'reject' });
}

export function resolveEventStart(input: CalendarEventInput, now = new Date()) {
  return new Date(zonedStart(input, now).epochMilliseconds);
}

export function buildIcsCalendar(input: CalendarEventInput, now = new Date()) {
  return calendar(input, now).ics;
}

function calendar(input: CalendarEventInput, now: Date) {
  const start = zonedStart(input, now);
  const end = start.add({ minutes: input.durationMinutes ?? DEFAULT_DURATION_MINUTES });
  // UTC instants keep elapsed duration exact even across a clock change.
  const startStamp = 'DTSTART:' + toIcsUtcTime(new Date(start.epochMilliseconds));
  const endStamp = 'DTEND:' + toIcsUtcTime(new Date(end.epochMilliseconds));

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Voxelle//Voice Assistant//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${start.epochMilliseconds}-${Math.random().toString(36).slice(2, 10)}@voxelle`,
    `DTSTAMP:${toIcsUtcTime(now)}`,
    startStamp,
    endStamp,
    `SUMMARY:${escapeIcsText(input.title || 'Untitled event')}`,
    `DESCRIPTION:${escapeIcsText(`Invite drafted by Voxelle (${input.date} ${input.time})`)}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ];
  // RFC 5545 requires CRLF line endings.
  return { start, ics: lines.join('\r\n') + '\r\n' };
}
