import type { Message } from '@/types/types';
import { generateId } from './ids.ts';

export interface ConversationMeta {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
}

const indexKey = 'voxelle_conversations';
const legacyKey = 'voxelle_chat_history';
const activeKey = 'voxelle_active_conversation';
const threadKey = (id: string) => 'voxelle_conv_' + id;

export function titleFromMessages(messages: Message[]) {
  const title = messages.find((m) => m.role === 'user' && m.content.trim())?.content.trim();
  return title ? title.slice(0, 42) + (title.length > 42 ? '…' : '') : 'New conversation';
}

function validDate(timestamp: number) {
  return Number.isFinite(timestamp) && Number.isFinite(new Date(timestamp).getTime());
}

function clean(messages: Message[]) {
  return messages
    .filter((m) => m.role !== 'system')
    .slice(-50)
    .map(({ id, role, content, timestamp, image, hadImage, truncated }) => ({
      id,
      role,
      content,
      timestamp,
      hadImage: Boolean(image || hadImage) || undefined,
      truncated: truncated === true || undefined,
    }));
}

export class HistoryStore {
  private pending = new Map<string, Message[]>();
  private unsaved = new Map<string, ConversationMeta>();
  private warn: () => void;

  constructor(warn: () => void) {
    this.warn = warn;
  }

  private write(key: string, value: string) {
    try {
      localStorage.setItem(key, value);
      if (localStorage.getItem(key) === value) return true;
    } catch {
      /* Includes browsers with storage disabled. */
    }
    this.warn();
    return false;
  }

  private records<T extends { id: string }>(key: string, valid: (item: T) => boolean): T[] {
    try {
      const rows = JSON.parse(localStorage.getItem(key) ?? '[]');
      const seen = new Set<string>();
      if (Array.isArray(rows)) {
        return rows.filter((row) => {
          if (
            !row ||
            typeof row.id !== 'string' ||
            !row.id.trim() ||
            seen.has(row.id) ||
            !valid(row)
          ) {
            this.warn();
            return false;
          }
          seen.add(row.id);
          return true;
        });
      }
    } catch {
      /* Unreadable storage. */
    }
    this.warn();
    return [];
  }

  private messages(key: string) {
    return clean(
      this.records<Message>(
        key,
        (m) =>
          (m.role === 'assistant' || m.role === 'user') &&
          typeof m.content === 'string' &&
          validDate(m.timestamp)
      )
    );
  }

  read(id: string) {
    const messages = this.pending.get(id) ?? this.messages(threadKey(id));
    if (messages.at(-1)?.role !== 'user') return messages;
    // A reload can interrupt a request before any reply or error was saved.
    return [
      ...messages,
      {
        id: generateId(),
        role: 'system' as const,
        content: 'No saved reply. Retry the last message.',
        timestamp: Date.now(),
      },
    ];
  }

  index() {
    const stored = this.records<ConversationMeta>(
      indexKey,
      (c) => typeof c.title === 'string' && validDate(c.createdAt) && validDate(c.updatedAt)
    );
    return [...this.unsaved.values(), ...stored.filter((c) => !this.unsaved.has(c.id))];
  }

  private commit(index: ConversationMeta[]) {
    // Don't commit references to unverified message records.
    const ready = index.filter((c) => !this.unsaved.has(c.id) || !this.pending.has(c.id));
    if (!this.write(indexKey, JSON.stringify(ready))) return false;
    for (const c of ready) this.unsaved.delete(c.id);
    return true;
  }

  add(meta: ConversationMeta) {
    const next = [meta, ...this.index()];
    this.unsaved.set(meta.id, meta);
    this.commit(next);
    return next;
  }

  hydrate() {
    let index = this.index();
    let active: string | null = null;
    try {
      active = localStorage.getItem(activeKey);
    } catch {
      this.warn();
    }
    const legacy = this.messages(legacyKey);
    // A deterministic ID allows recovery after interruption between writes.
    if (legacy.length && !index.some((c) => c.id === 'legacy')) {
      const now = Date.now();
      const meta = {
        id: 'legacy',
        title: titleFromMessages(legacy),
        createdAt: now,
        updatedAt: now,
      };
      this.pending.set(meta.id, legacy);
      if (this.write(threadKey(meta.id), JSON.stringify(legacy))) this.pending.delete(meta.id);
      index = this.add(meta);
    }
    if (legacy.length && !this.unsaved.has('legacy') && this.messages(threadKey('legacy')).length) {
      try {
        localStorage.removeItem(legacyKey);
      } catch {
        this.warn();
      }
    }
    if (!index.length) {
      const now = Date.now();
      index = this.add({
        id: generateId(),
        title: 'New conversation',
        createdAt: now,
        updatedAt: now,
      });
    }
    return { index, id: index.find((c) => c.id === active)?.id ?? index[0].id };
  }

  select(id: string) {
    this.write(activeKey, id);
  }

  save(id: string, messages: Message[]) {
    const index = this.index();
    const target = index.find((c) => c.id === id);
    if (!target) {
      this.warn();
      return index;
    }
    const rows = clean(messages);
    if (!this.write(threadKey(id), JSON.stringify(rows))) {
      this.pending.set(id, rows);
      return index;
    }
    this.pending.delete(id);
    if (target.title === 'New conversation') target.title = titleFromMessages(rows);
    target.updatedAt = Date.now();
    this.commit(index);
    return index;
  }

  remove(id: string) {
    const index = this.index();
    const next = index.filter((c) => c.id !== id);
    if (!this.commit(next)) return index;
    this.unsaved.delete(id);
    this.pending.delete(id);
    try {
      localStorage.removeItem(threadKey(id));
      if (id === 'legacy') localStorage.removeItem(legacyKey);
    } catch {
      this.warn();
    }
    return next;
  }
}
