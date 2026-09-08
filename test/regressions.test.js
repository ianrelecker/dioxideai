const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(root, name), 'utf8');

test('search settings controls are exposed', () => {
  const html = read('index.html');

  assert.match(html, /id="autoWebSearchToggle"/);
  assert.match(html, /id="searchResultLimitInput"/);
});

test('analytics controls and defaults are opt-in', () => {
  const html = read('index.html');

  assert.doesNotMatch(html, /id="shareAnalyticsToggle" checked/);
  assert.doesNotMatch(html, /id="tutorialAnalyticsCheckbox" checked/);
});

test('deep research shelf and attachment accessibility are not forcibly hidden', () => {
  const html = read('index.html');
  const css = read('styles.css');

  assert.match(html, /id="attachmentHint"/);
  assert.match(html, /id="attachBtn"[\s\S]*aria-describedby="attachmentHint"/);
  assert.match(html, /id="promptInput"[\s\S]*aria-describedby="attachmentHint"/);
  assert.doesNotMatch(css, /#deepResearchShelf\s*\{\s*display:\s*none\s*!important/);
});
