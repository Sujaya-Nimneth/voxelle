import test from 'node:test';
import assert from 'node:assert/strict';
import { HistoryStore } from '../src/lib/history.ts';

const legacy = 'voxelle_chat_history';
const row = { id: 'u', role: 'user' as const, timestamp: 10, content: 'hello', image: 'tiny' };

function setup() {
  const data = new Map([[legacy, JSON.stringify([row])]]);
  const errors: string[] = [];
  const storage = {
    fail: '',
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => data.delete(key),
    setItem(key: string, value: string) {
      if (key === this.fail) throw new Error('Quota');
      data.set(key, value);
    },
  };
  Object.assign(globalThis, { localStorage: storage });
  return { data, storage, errors, open: () => new HistoryStore(() => errors.push('warning')) };
}

for (const key of ['voxelle_conv_legacy', 'voxelle_conversations']) {
  test('migration recovers after failed write to ' + key, () => {
    const { data, storage, errors, open } = setup();
    storage.fail = key;
    const tab = open();
    assert.equal(tab.read(tab.hydrate().id)[0].content, 'hello');
    assert.ok(data.has(legacy));
    assert.ok(errors.length);
    storage.fail = '';
    const reload = open();
    assert.equal(reload.hydrate().index.length, 1);
    assert.equal(open().hydrate().index.length, 1);
    assert.equal(data.has(legacy), false);
    assert.equal(reload.read('legacy')[0].hadImage, true);
    assert.ok(!data.get('voxelle_conv_legacy')?.includes('tiny'));
  });
}

test('invalid records are skipped and retention applies to valid messages', () => {
  const { data, errors, open } = setup();
  data.set(
    legacy,
    JSON.stringify([
      ...Array.from({ length: 60 }, (_, i) => ({ ...row, id: String(i) })),
      null,
      {},
      { ...row, content: 2 },
      { ...row, role: 'unknown' },
    ])
  );
  const tab = open();
  const messages = tab.read(tab.hydrate().id);
  assert.equal(messages.filter((m) => m.role === 'user').length, 50);
  assert.equal(messages.at(-1)?.role, 'system');
  assert.equal(messages[0].id, '10');
  assert.ok(errors.length);
});

test('stale tab cannot overwrite another creation or resurrect a deleted thread', () => {
  const { open } = setup();
  const a = open(),
    b = open();
  const { id } = a.hydrate();
  b.hydrate();
  b.add({ id: 'other', title: 'Other', createdAt: 1, updatedAt: 1 });
  assert.equal(a.save(id, [row]).length, 2);
  b.remove(id);
  a.save(id, [row]);
  assert.deepEqual(
    open()
      .hydrate()
      .index.map((c) => c.id),
    ['other']
  );
});
