import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const coin = readFileSync(new URL('../src/components/diamond-flip/GoldCoin.tsx', import.meta.url), 'utf8');
const styles = readFileSync(new URL('../src/components/diamond-flip/GoldCoin.module.css', import.meta.url), 'utf8');
const game = readFileSync(new URL('../src/components/diamond-flip/DiamondFlipPage.tsx', import.meta.url), 'utf8');

test('shared coin renders original Heads diamond and inverted Tails diamond with upright labels', () => {
  assert.match(coin, /styles\.heads[\s\S]*?<svg viewBox="0 0 80 80"><path d="M15 29 26 15h28/); // Front diamond stays unchanged.
  assert.match(coin, /styles\.tails[^>]*>[\s\S]*?<svg viewBox="0 0 80 80"><g transform="rotate\(180 40 40\)"><path d="M15 29 26 15h28/);
  assert.doesNotMatch(coin, /m14 24 15 13/);
  assert.match(coin, /<small>HEADS<\/small>/);
  assert.match(coin, /<small>TAILS<\/small>/);
  assert.match(styles, /\.tails\s*\{\s*transform:\s*rotateY\(180deg\);\s*\}/);
  assert.match(styles, /backface-visibility:\s*hidden/);
  assert.match(styles, /transform-style:\s*preserve-3d/);
  // Filters on this element flatten its 3D children and break reverse-face rendering.
  assert.doesNotMatch(styles.match(/\.coin\s*\{[^}]*\}/)?.[0] || '', /filter:/);
});

test('preview alternates the shared faces and settled coin uses the server-confirmed outcome', () => {
  assert.match(coin, /styles\[motion\]/);
  assert.match(styles, /\.select\s*\{\s*transition:\s*transform/);
  assert.match(styles, /@keyframes preview[\s\S]*rotateY\(180deg\)[\s\S]*rotateY\(360deg\)/);
  assert.match(game, /face=\{result\?\.outcome\|\|pending\?\.choice\|\|choice\}/);
  assert.match(coin, /face === 'heads' \? '2160deg' : '2340deg'/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\)/);
});
