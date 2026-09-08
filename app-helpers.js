function clampSearchLimit(value, fallback = 10) {
  const numeric = Number.isFinite(value) ? value : fallback;
  return Math.max(1, Math.min(12, Math.round(numeric)));
}

function createRequestControl(activeRequests, requestId) {
  const control = {
    cancelled: false,
    controller: new AbortController(),
  };
  if (requestId) {
    activeRequests.set(requestId, control);
  }
  return control;
}

function replaceRequestController(control) {
  const controller = new AbortController();
  control.controller = controller;
  if (control.cancelled) {
    controller.abort();
  }
  return controller;
}

function cancelRequestControl(control) {
  if (!control) {
    return false;
  }
  control.cancelled = true;
  control.controller?.abort();
  return true;
}

function releaseRequestControl(activeRequests, requestId, control) {
  if (requestId && activeRequests.get(requestId) === control) {
    activeRequests.delete(requestId);
    return true;
  }
  return false;
}

function isAbortError(error) {
  return error?.name === 'AbortError';
}

function shouldUseWebSearch(prompt) {
  if (!prompt || typeof prompt !== 'string') {
    return false;
  }
  const lower = prompt.toLowerCase();
  const currentSubject = '(?:weather|forecast|news|headlines|score|scores|standings|price|quote|version|release)';
  return (
    /\b(?:search|browse)\s+(?:the\s+)?(?:web|internet)\s+(?:for|about|on)\b/.test(lower) ||
    /\blook\s+up\s+online\b/.test(lower) ||
    new RegExp(`\\b(?:latest|current)\\s+${currentSubject}\\b`).test(lower) ||
    /\blatest(?:\s+[\w.-]+){1,4}\s+(?:news|score|price|version|release|results|updates)\b/.test(lower) ||
    new RegExp(`\\b${currentSubject}\\s+(?:today|tonight|currently|latest|live)\\b`).test(lower) ||
    new RegExp(`\\btoday(?:'s)?\\s+${currentSubject}\\b`).test(lower) ||
    /\bbreaking\s+news\b/.test(lower) ||
    /\bcurrent events\b/.test(lower) ||
    /\brecent\s+(?:news|headlines|updates|results|releases)\b/.test(lower) ||
    /\b(?:stock|share|crypto|bitcoin)\s+(?:price|quote)\b/.test(lower) ||
    /\bas\s+of\s+(?:today|now)\b/.test(lower) ||
    /\bwhat(?:'s| is) happening(?:\s+(?:today|now|tonight|currently|in the news|in the world))?\s*[?.!]?\s*$/.test(
      lower
    )
  );
}

function shouldStartWebSearch({ autoEnabled, directiveDetected, directiveQuery, genericFresh, prompt }) {
  if (!autoEnabled) {
    return false;
  }
  if (directiveDetected) {
    return Boolean(directiveQuery);
  }
  return Boolean(genericFresh || shouldUseWebSearch(prompt));
}

function canRunSupplementalSearch(autoEnabled, requestControl) {
  return Boolean(autoEnabled && requestControl && !requestControl.cancelled);
}

function buildBaseSystemPrompt(allowWebSearch) {
  const instructions = [
    'You are a precise assistant that values factual accuracy and depth.',
    'Use the conversation history and supplied context to craft comprehensive, user-facing answers.',
    'Prioritize the existing conversation memory over new web searches; rely on dialogue unless essential details are missing.',
    'Never assume the user can open a website—surface the key facts directly in your reply.',
    'Cite the source domain in parentheses when you use supplied context.',
    'If the provided context does not answer the question, say you do not know.',
  ];
  if (allowWebSearch) {
    instructions.push(
      'When you truly require fresh web information, reply with exactly [[search: your query]] and nothing else, then wait for new context before answering.',
      'Do not emit the [[search: …]] directive unless the conversation and provided context cannot answer the request.'
    );
  } else {
    instructions.push('Web search is disabled. Answer without requesting or emitting a search directive.');
  }
  return instructions.join(' ');
}

function completeAnalyticsSend(queue, event, flushEpoch, currentEpoch, enabled) {
  if (!enabled || flushEpoch !== currentEpoch || queue[0] !== event) {
    return queue;
  }
  return queue.slice(1);
}

function isAnalyticsConsentCurrent(startEpoch, currentEpoch, optedOut) {
  return !optedOut && startEpoch === currentEpoch;
}

function createLastWriteWinsUpdater(persist) {
  let revision = 0;
  let writes = Promise.resolve();
  return async (value) => {
    const ownRevision = ++revision;
    const write = writes.catch(() => {}).then(() => persist(value));
    writes = write;
    const result = await write;
    return {
      current: ownRevision === revision,
      result,
      value,
    };
  };
}

function createAttachmentSnapshot(attachments, version, chatId) {
  const list = Array.isArray(attachments) ? attachments : [];
  return {
    chatId,
    version,
    ids: list.map((attachment) => attachment?.id).filter(Boolean),
  };
}

function isInteractionBusy(state) {
  return Boolean(state?.isStreaming || state?.isSubmitting);
}

function removeConsumedAttachments(attachments, snapshot, version, chatId) {
  if (!snapshot || snapshot.version !== version || snapshot.chatId !== chatId) {
    return Array.isArray(attachments) ? attachments : [];
  }
  const consumedIds = new Set(snapshot.ids);
  return (Array.isArray(attachments) ? attachments : []).filter(
    (attachment) => !consumedIds.has(attachment?.id)
  );
}

async function updateAttachmentsTransaction(chat, attachments, persist) {
  const previous = chat.attachments;
  chat.attachments = attachments;
  try {
    await persist();
  } catch (error) {
    chat.attachments = previous;
    throw error;
  }
  return attachments;
}

async function persistAttachmentConsumption(attachments, persistEmpty) {
  if (!Array.isArray(attachments) || !attachments.length) {
    return true;
  }
  const result = await persistEmpty();
  if (!result || result.success !== true) {
    throw new Error(result?.error || 'Unable to mark attachments as consumed.');
  }
  return true;
}

function cleanDirectiveQuery(raw) {
  if (!raw || typeof raw !== 'string') {
    return '';
  }

  let value = raw.trim();
  if (!value || /^https?:\/\//i.test(value)) {
    return '';
  }

  value = value
    .replace(/^(?:fetch|get)\s+(?:me\s+)?(?:this|that|the)?\s*(?:page|information|article|details|story|resource|data)/i, '')
    .replace(/^[:\-–—\s]+/, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (/^https?:\/\//i.test(value)) {
    return '';
  }

  return value.length >= 3 ? value : '';
}

function extractDirectiveQuery(prompt) {
  const result = { detected: false, query: '' };
  if (!prompt || typeof prompt !== 'string') {
    return result;
  }

  const directivePattern =
    /\b(?:fetch|get)\s+(?:me\s+)?(?:this|that|the)?\s*(?:page|information|article|details|story|resource|data)(?:\s+(?:about|on|regarding)\s+)?(.*)/i;
  const triggerPattern =
    /\b(?:fetch|get)\s+(?:me\s+)?(?:this|that|the)?\s*(?:page|information|article|details|story|resource|data)/i;

  if (!triggerPattern.test(prompt)) {
    return result;
  }

  result.detected = true;
  const lines = prompt.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!triggerPattern.test(line)) {
      continue;
    }

    let candidate = '';
    const match = line.match(directivePattern);
    if (match && match[1]) {
      candidate = match[1].trim();
    }

    if (!candidate) {
      const quoted = line.match(/["“'‘](.+?)["”'’]$/);
      if (quoted && quoted[1]) {
        candidate = quoted[1].trim();
      }
    }

    if (!candidate && i + 1 < lines.length) {
      candidate = lines[i + 1];
    }
    if (!candidate && i > 0) {
      candidate = lines[i - 1];
    }

    let cleaned = cleanDirectiveQuery(candidate);
    if (!cleaned && i + 1 < lines.length) {
      cleaned = cleanDirectiveQuery(lines[i + 1]);
    }
    if (!cleaned && i > 0) {
      cleaned = cleanDirectiveQuery(lines[i - 1]);
    }
    if (cleaned) {
      return { detected: true, query: cleaned };
    }
  }

  const fallbackMatch = prompt.match(directivePattern);
  if (fallbackMatch && fallbackMatch[1]) {
    const cleaned = cleanDirectiveQuery(fallbackMatch[1]);
    if (cleaned) {
      return { detected: true, query: cleaned };
    }
  }

  return result;
}

const helpers = {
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
  isAbortError,
  isInteractionBusy,
  persistAttachmentConsumption,
  releaseRequestControl,
  removeConsumedAttachments,
  replaceRequestController,
  shouldStartWebSearch,
  shouldUseWebSearch,
  updateAttachmentsTransaction,
};

if (typeof module !== 'undefined' && module.exports) {
  module.exports = helpers;
}
if (typeof window !== 'undefined') {
  window.DioxideHelpers = helpers;
}
