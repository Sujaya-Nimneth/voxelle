'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { generateId } from '@/lib/ids';
import { HistoryStore, type ConversationMeta } from '@/lib/history';
import type { Message } from '@/types/types';

export type { ConversationMeta };

export function useConversations() {
  const [storageWarning, setStorageWarning] = useState(false);
  const [store] = useState(() => new HistoryStore(() => setStorageWarning(true)));
  const [conversations, setConversations] = useState<ConversationMeta[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const current = useRef<string | null>(null);

  useEffect(() => {
    const { index, id } = store.hydrate();
    current.current = id;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- hydrate local history
    setActiveId(id);
    setConversations(index);
    const sync = () => setConversations(store.index());
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [store]);

  const persistActive = useCallback(
    (messages: Message[]) => {
      if (current.current && !messages.some((m) => m.isStreaming)) {
        setConversations(store.save(current.current, messages));
      }
    },
    [store]
  );

  const readActive = useCallback((id?: string) => store.read(id ?? current.current ?? ''), [store]);
  const switchTo = useCallback(
    (id: string) => {
      current.current = id;
      setActiveId(id);
      store.select(id);
    },
    [store]
  );

  const createNew = useCallback(() => {
    const now = Date.now();
    const id = generateId();
    setConversations(store.add({ id, title: 'New conversation', createdAt: now, updatedAt: now }));
    switchTo(id);
    return id;
  }, [store, switchTo]);

  const remove = useCallback(
    (id: string) => {
      setConversations(store.remove(id));
    },
    [store]
  );

  return {
    conversations,
    activeId,
    readActive,
    persistActive,
    switchTo,
    createNew,
    remove,
    storageWarning,
  };
}
