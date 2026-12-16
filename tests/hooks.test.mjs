import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
registerHooks({
  resolve(s, ctx, next) {
    if (s.startsWith('@/'))
      return {
        url: pathToFileURL(process.cwd() + '/src/' + s.slice(2) + '.ts').href,
        shortCircuit: true,
      };
    if (s.startsWith('./') && ctx.parentURL?.includes('/src/hooks/') && !s.endsWith('.ts'))
      s += '.ts';
    return next(s, ctx);
  },
});
const { useAssistant } = await import('../src/hooks/useAssistant.ts');
const { window } = parseHTML('<html><body><main></main></body></html>');
Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
let data = new Map();
globalThis.localStorage = {
  getItem: (k) => data.get(k) ?? null,
  setItem(k, v) {
    data.set(k, v);
  },
  removeItem: (k) => data.delete(k),
};
const recognition = {};
let spoken = [],
  a,
  requests = [];
window.confirm = () => true;
window.SpeechRecognition = class {
  constructor() {
    Object.assign(recognition, { current: this });
  }
  start() {}
  stop() {}
  abort() {}
};
globalThis.SpeechSynthesisUtterance = class {
  constructor(text) {
    this.text = text;
  }
};
window.speechSynthesis = {
  getVoices: () => [],
  addEventListener() {},
  removeEventListener() {},
  cancel() {},
  speak(u) {
    spoken.push(u.text);
    u.onstart?.();
  },
};
let events = [
  { type: 'delta', text: 'Half a reply' },
  { type: 'error', message: 'Interrupted' },
  { type: 'done' },
];
globalThis.fetch = async (url, opt) => {
  requests.push(JSON.parse(opt.body));
  return new Response(events.map((x) => JSON.stringify(x)).join('\n') + '\n');
};
function Probe() {
  a = useAssistant();
  return null;
}
let root = createRoot(document.querySelector('main'));
const mount = () =>
  act(async () => {
    root.render(React.createElement(Probe));
  });
const waitForQueue = () =>
  act(async () => {
    await new Promise((r) => setTimeout(r, 80));
  });

test('voice sessions, interrupted streams, retries and uploads stay isolated', async (t) => {
  await mount();
  t.after(async () => {
    await act(async () => {
      root.unmount();
    });
  });
  await act(async () => {
    a.sendTextMessage('Test');
  });
  await waitForQueue();
  assert.equal(a.messages.at(-1).truncated, true);
  assert.deepEqual(spoken, []);
  events = [{ type: 'delta', text: 'Finished.' }, { type: 'done' }];
  await act(async () => {
    a.retryLastMessage();
  });
  await waitForQueue();
  assert.equal(requests.at(-1).messages.length, 1);
  assert.equal(a.status, 'speaking');
  await act(async () => {
    a.stopSpeaking();
  });
  assert.equal(a.status, 'idle');
  let resolveStream;
  Object.assign(navigator, {
    mediaDevices: { getUserMedia: () => new Promise((r) => (resolveStream = r)) },
  });
  let stopped = false;
  await act(async () => {
    a.toggleListening();
  });
  const old = recognition.current;
  const first = a.activeConversationId;
  await act(async () => {
    a.newConversation();
  });
  await act(async () => {
    a.switchConversation(first);
  });
  await act(async () => {
    resolveStream({
      getTracks: () => [
        {
          stop() {
            stopped = true;
          },
        },
      ],
    });
    old.onresult({ results: [{ isFinal: true, 0: { transcript: 'Late transcript' } }] });
    old.onerror({ error: 'network' });
  });
  assert.equal(stopped, true);
  assert.equal(a.sttError, null);
  assert.equal(a.isListening, false);
  assert.equal(requests.length, 2);
  await act(async () => {
    a.toggleListening();
  });
  await act(async () => {
    recognition.current.onerror({ error: 'not-allowed' });
  });
  assert.match(a.sttError, /denied/);
  let finish;
  globalThis.fetch = () => new Promise((r) => (finish = r));
  globalThis.Image = class {
    set src(value) {
      this.width = 10;
      this.height = 10;
      this.onload();
    }
  };
  await act(async () => {
    await a.setUploadedImage('A');
  });
  await act(async () => {
    a.toggleListening();
  });
  await act(async () => {
    a.sendTextMessage('typed override');
  });
  assert.equal(a.isListening, false);
  await act(async () => {
    a.toggleAutoSpeak();
    await a.setUploadedImage('B');
  });
  await act(async () => {
    finish(new Response(events.map((x) => JSON.stringify(x)).join('\n')));
  });
  await waitForQueue();
  assert.equal(a.uploadedImage, 'B');
  assert.deepEqual(spoken, ['Finished.']);
});

test('stop settles running tools and a late response cannot mutate the new thread', async (t) => {
  root = createRoot(document.querySelector('main'));
  await mount();
  t.after(async () => {
    await act(async () => root.unmount());
  });
  let stream;
  globalThis.fetch = async (_, options) =>
    new Response(
      new ReadableStream({
        start(controller) {
          stream = controller;
          options.signal.addEventListener('abort', () => controller.error(options.signal.reason));
        },
      })
    );
  await act(async () => {
    a.sendTextMessage('Cancel this');
  });
  await act(async () => {
    stream.enqueue(
      new TextEncoder().encode(
        '{"type":"tool","toolCall":{"id":"one","name":"calculate_expression","status":"executing","arguments":{}}}\n{"type":"delta","text":"part"}\n'
      )
    );
  });
  await act(async () => {
    a.speakMessage('previous reply');
  });
  assert.equal(a.status, 'processing');
  await act(async () => {
    a.stopGenerating();
  });
  assert.equal(a.messages.at(-1).truncated, true);
  assert.equal(a.toolEvents.at(-1).toolCall.status, 'failed');
  assert.equal(a.status, 'idle');
  let resolve;
  globalThis.fetch = () =>
    new Promise((r) => {
      resolve = r;
    });
  await act(async () => {
    a.sendTextMessage('switch');
  });
  await act(async () => {
    a.newConversation();
  });
  await act(async () => {
    resolve(new Response('{"type":"delta","text":"late"}\n{"type":"done"}'));
  });
  assert.deepEqual(a.messages, []);
  assert.deepEqual(a.toolEvents, []);
  globalThis.fetch = async () =>
    new Response('{}', { status: 429, headers: { 'Retry-After': '1' } });
  await act(async () => {
    a.sendTextMessage('rate limit');
  });
  assert.equal(a.retryBlocked, true);
  await act(async () => {
    assert.equal(a.sendTextMessage('wait'), false);
  });
});
