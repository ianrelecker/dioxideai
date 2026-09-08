const test = require('node:test');
const assert = require('node:assert/strict');

const {
  buildBaseSystemPrompt,
  canRunSupplementalSearch,
  cancelRequestControl,
  clampSearchLimit,
  completeAnalyticsSend,
  createAttachmentSnapshot,
  createLastWriteWinsUpdater,
  createRequestControl,
  extractDirectiveQuery,
  isAnalyticsConsentCurrent,
  isInteractionBusy,
  persistAttachmentConsumption,
  releaseRequestControl,
  removeConsumedAttachments,
  replaceRequestController,
  shouldStartWebSearch,
  shouldUseWebSearch,
  updateAttachmentsTransaction,
} = require('../app-helpers');

test('extractDirectiveQuery captures the requested subject', () => {
  assert.deepEqual(extractDirectiveQuery('Fetch the article about macOS Electron security'), {
    detected: true,
    query: 'macOS Electron security',
  });
  assert.deepEqual(extractDirectiveQuery('Get me this information:\nlatest Ollama release'), {
    detected: true,
    query: 'latest Ollama release',
  });
  assert.deepEqual(extractDirectiveQuery('Fetch information about TypeScript: enums vs unions'), {
    detected: true,
    query: 'TypeScript: enums vs unions',
  });
  assert.deepEqual(extractDirectiveQuery('Fetch this page: https://example.com/releases?id=3'), {
    detected: true,
    query: '',
  });
  assert.deepEqual(extractDirectiveQuery('budget information about a kitchen remodel'), {
    detected: false,
    query: '',
  });
  assert.deepEqual(extractDirectiveQuery('Please forget information about that meeting'), {
    detected: false,
    query: '',
  });
});

test('search result limits preserve valid values and clamp invalid ranges', () => {
  assert.equal(clampSearchLimit(6), 6);
  assert.equal(clampSearchLimit(0), 1);
  assert.equal(clampSearchLimit(99), 12);
  assert.equal(clampSearchLimit(Number.NaN, 10), 10);
});

test('request cancellation survives controller replacement', () => {
  const requests = new Map();
  const control = createRequestControl(requests, 'request-1');
  const first = control.controller;

  assert.equal(cancelRequestControl(control), true);
  const second = replaceRequestController(control);

  assert.notEqual(second, first);
  assert.equal(first.signal.aborted, true);
  assert.equal(second.signal.aborted, true);
  assert.equal(requests.get('request-1'), control);
  assert.equal(canRunSupplementalSearch(true, control), false);
  assert.equal(canRunSupplementalSearch(false, { cancelled: false }), false);
  assert.equal(canRunSupplementalSearch(true, { cancelled: false }), true);
  assert.equal(releaseRequestControl(requests, 'request-1', control), true);
  assert.equal(requests.has('request-1'), false);
});

test('automatic search is limited to fresh or explicit web requests', () => {
  assert.equal(shouldUseWebSearch('Write a short poem about rain'), false);
  assert.equal(shouldUseWebSearch('How do closures work in JavaScript?'), false);
  assert.equal(shouldUseWebSearch('What is the latest Electron release?'), true);
  assert.equal(shouldUseWebSearch('Search the web for local model benchmarks'), true);
  assert.equal(shouldUseWebSearch('summarize the current document'), false);
  assert.equal(shouldUseWebSearch('update this paragraph'), false);
  assert.equal(shouldUseWebSearch('what is happening in this function?'), false);
  assert.equal(shouldUseWebSearch('budget information about a kitchen remodel'), false);
  assert.equal(shouldUseWebSearch('current weather in Toronto'), true);
  assert.equal(shouldUseWebSearch("today's score for the Blue Jays"), true);
  assert.equal(shouldUseWebSearch('what is happening'), true);
  assert.equal(shouldUseWebSearch("what's happening today"), true);
  assert.equal(shouldUseWebSearch('current events'), true);

  assert.equal(shouldStartWebSearch({ autoEnabled: true, prompt: 'Draft a thank-you note' }), false);
  assert.equal(shouldStartWebSearch({ autoEnabled: true, prompt: 'weather today' }), true);
  assert.equal(shouldStartWebSearch({
    autoEnabled: true,
    directiveDetected: true,
    directiveQuery: 'Electron release notes',
    prompt: 'Fetch the article about Electron release notes',
  }), true);
  assert.equal(shouldStartWebSearch({
    autoEnabled: false,
    directiveDetected: true,
    directiveQuery: 'Electron release notes',
    prompt: 'latest Electron release',
  }), false);
});

test('disabled web search is not advertised to the model', () => {
  assert.doesNotMatch(buildBaseSystemPrompt(false), /\[\[search:/);
  assert.match(buildBaseSystemPrompt(false), /Web search is disabled/);
  assert.match(buildBaseSystemPrompt(true), /\[\[search:/);
});

test('stale analytics flushes cannot remove replacement queue entries', () => {
  const oldEvent = { name: 'old' };
  const newEvent = { name: 'new' };

  assert.deepEqual(completeAnalyticsSend([oldEvent], oldEvent, 2, 2, true), []);
  assert.deepEqual(completeAnalyticsSend([newEvent], oldEvent, 1, 3, true), [newEvent]);
  assert.deepEqual(completeAnalyticsSend([oldEvent], oldEvent, 2, 2, false), [oldEvent]);
  assert.equal(isAnalyticsConsentCurrent(4, 4, false), true);
  assert.equal(isAnalyticsConsentCurrent(4, 5, false), false);
  assert.equal(isAnalyticsConsentCurrent(4, 4, true), false);
});

test('rapid analytics enable then disable persists the last choice', async () => {
  const persisted = [];
  const update = createLastWriteWinsUpdater(async (enabled) => {
    if (enabled) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    persisted.push(enabled);
    return { shareAnalytics: enabled };
  });

  const enable = update(true);
  const disable = update(false);
  const [enableResult, disableResult] = await Promise.all([enable, disable]);

  assert.equal(enableResult.current, false);
  assert.equal(disableResult.current, true);
  assert.deepEqual(persisted, [true, false]);
  assert.equal(disableResult.result.shareAnalytics, false);
  assert.equal(isAnalyticsConsentCurrent(1, 2, false), false);
});

test('attachment consumption only succeeds after persistence', async () => {
  const attachments = [{ id: 'one' }];
  await assert.rejects(
    persistAttachmentConsumption(attachments, async () => ({ success: false, error: 'disk full' })),
    /disk full/
  );
  assert.deepEqual(attachments, [{ id: 'one' }]);
  await assert.doesNotReject(
    persistAttachmentConsumption(attachments, async () => ({ success: true }))
  );
});

test('attachment snapshots only remove the exact consumed version', () => {
  const original = [{ id: 'one' }, { id: 'two' }];
  const snapshot = createAttachmentSnapshot(original, 4, 'chat-1');

  assert.deepEqual(removeConsumedAttachments(original, snapshot, 4, 'chat-1'), []);
  assert.deepEqual(removeConsumedAttachments([...original, { id: 'three' }], snapshot, 5, 'chat-1'), [
    { id: 'one' },
    { id: 'two' },
    { id: 'three' },
  ]);
  assert.equal(isInteractionBusy({ isSubmitting: true, isStreaming: false }), true);
  assert.equal(isInteractionBusy({ isSubmitting: false, isStreaming: false }), false);
});

test('attachment cache transaction rolls back after persistence failure', async () => {
  const previous = [{ id: 'old' }];
  const chat = { attachments: previous };

  await assert.rejects(
    updateAttachmentsTransaction(chat, [], async () => {
      throw new Error('disk full');
    }),
    /disk full/
  );
  assert.equal(chat.attachments, previous);

  await updateAttachmentsTransaction(chat, [], async () => {});
  assert.deepEqual(chat.attachments, []);
});
