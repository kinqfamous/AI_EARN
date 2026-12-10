import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import Module from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(path.join(root, 'src/components/NotificationMessage.tsx'), 'utf8');
const bell = readFileSync(path.join(root, 'src/components/NotificationBell.tsx'), 'utf8');
const require = createRequire(import.meta.url);
const originalResolve = Module._resolveFilename;
const originalTsLoader = require.extensions['.tsx'];
Module._resolveFilename = function (specifier, ...args) {
  return originalResolve.call(this, specifier.startsWith('@/') ? path.join(root, 'src', specifier.slice(2)) + '.tsx' : specifier, ...args);
};
require.extensions['.tsx'] = (module, filename) => {
  const compiled = ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } });
  module._compile(compiled.outputText, filename);
};
const { NotificationMessage } = require('../src/components/NotificationMessage.tsx');

function markup(message) {
  return renderToStaticMarkup(React.createElement(NotificationMessage, { message }));
}

test('one and multiple plain URLs are rendered as links while surrounding text is preserved', () => {
  assert.equal(markup('Read https://aiearn.chat/roadmap now.'), '<span>Read <a href="https://aiearn.chat/roadmap">https://aiearn.chat/roadmap</a> now.</span>');
  const html = markup('Visit https://aiearn.chat/roadmap and https://example.org/news');
  assert.equal((html.match(/<a /g) || []).length, 2);
  assert.ok(html.includes('Visit '));
  assert.ok(html.includes(' and '));
});

test('AI EARN links stay same-tab and external links open safely in a new tab', () => {
  const internal = markup('https://www.aiearn.chat/roadmap?from=bell#timeline');
  assert.match(internal, /href="https:\/\/www\.aiearn\.chat\/roadmap\?from=bell#timeline"/);
  assert.doesNotMatch(internal, /target=/);
  const external = markup('https://example.org/article?topic=ai#overview');
  assert.match(external, /target="_blank" rel="noopener noreferrer"/);
  assert.match(external, /topic=ai#overview/);
});

test('Markdown links from the composer example display as one clickable link', () => {
  const html = markup('Explore it here: [https://aiearn.chat/roadmap](https://aiearn.chat/roadmap)');
  assert.equal(html, '<span>Explore it here: <a href="https://aiearn.chat/roadmap">https://aiearn.chat/roadmap</a></span>');
});

test('punctuation is excluded while query strings and fragments are retained', () => {
  const html = markup('Open (https://example.org/path?x=1&y=two#section), then continue.');
  assert.match(html, /href="https:\/\/example\.org\/path\?x=1&amp;y=two#section"/);
  assert.ok(html.includes('section</a>), then continue.'));
});

test('plain text, line breaks, and unsafe protocols remain inert and intact', () => {
  assert.equal(markup('First line\n  second line'), '<span>First line\n  second line</span>');
  const html = markup('Keep javascript:alert(1) and data:text/html,test as text.');
  assert.doesNotMatch(html, /<a /);
  assert.ok(html.includes('javascript:alert(1)'));
  assert.ok(html.includes('data:text/html,test'));
});

test('message links are outside the button that opens and marks a notification', () => {
  assert.ok(bell.includes('className="notification-item-open" onClick={() => void openNotification(item)}'));
  assert.ok(bell.includes('</button><NotificationMessage className="notification-message" message={item.message}/>'));
  assert.doesNotMatch(bell, /<article[^>]*onClick=/);
});

test('broadcast preview and announcement dialog use the shared link renderer', () => {
  const app = readFileSync(path.join(root, 'src/components/App.tsx'), 'utf8');
  const admin = readFileSync(path.join(root, 'src/components/admin/AdminNotificationPanel.tsx'), 'utf8');
  assert.ok(app.includes('<NotificationMessage className="announcement-message" message={selected.message}/>'));
  assert.ok(admin.includes('<NotificationMessage className="broadcast-notification-message" message={message.trim()}/>'));
  assert.ok(source.includes("parsed.protocol !== 'http:' && parsed.protocol !== 'https:'"));
});

test.after(() => {
  Module._resolveFilename = originalResolve;
  require.extensions['.tsx'] = originalTsLoader;
  delete require.cache[require.resolve('../src/components/NotificationMessage.tsx')];
});
