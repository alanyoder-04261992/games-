// Version numbers on the home tiles and the "update ready" check.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const games = path.join(root, 'public', 'games');
const registered = [...fs.readFileSync(path.join(games, 'index.js'), 'utf8').matchAll(/import\(\s*['"]\.\/([\w-]+)\/index\.js['"]\s*\)/g)].map((m) => m[1]);

test('every game has a version for its home tile', () => {
  assert.ok(registered.length >= 7);
  for (const folder of registered) {
    const src = fs.readFileSync(path.join(games, folder, 'index.js'), 'utf8');
    assert.match(src, /^\s*version:\s*'\d+\.\d+(\.\d+)?'/m, `public/games/${folder}/index.js needs version: '1.0' (bump it when you improve the game)`);
  }
});

// Every improvement announces itself with a one-time "New feature released" card (manifest
// `news`, shown by core/app.js). These are each game's versions from before that rule: once a
// game's version goes past its number here, its manifest needs news for the new version.
const VERSIONS_BEFORE_NEWS = {
  broadside: '2.0', 'chinese-checkers': '1.3', dogfight: '3.3', 'escape-grind': '2.8', euchre: '1.5',
  'four-in-a-row': '2.3', hexstead: '2.6', 'liars-dice': '1.3', pinochle: '1.4', rally: '2.7',
  roofline: '1.4', rook: '2.8', 'shed-tycoon': '1.2', 'spit-speed': '1.2',
};

test('every improved game announces what is new (manifest news for its version)', async () => {
  const { newer } = await import('../public/core/version.js');
  for (const folder of registered) {
    const src = fs.readFileSync(path.join(games, folder, 'index.js'), 'utf8');
    const version = src.match(/^\s*version:\s*'([\d.]+)'/m)?.[1];
    const news = src.match(/^\s*news:\s*\{([\s\S]*?)^\s*\},?\s*$/m)?.[1];
    const before = VERSIONS_BEFORE_NEWS[folder];
    const needed = !before || newer(version, before); // a game added from now on needs news too
    if (!needed && !news) continue;
    const file = `public/games/${folder}/index.js`;
    assert.ok(news, `${file} is now v${version}: add news: { id: '${version}', title: 'New in …', items: ['…'] } saying what's new (see CLAUDE.md)`);
    const id = news.match(/id:\s*'([^']+)'/)?.[1];
    assert.equal(id, version, `${file}: news.id is '${id}' but the game is v${version}. Rewrite the news items for v${version} and set id: '${version}'`);
    const items = news.match(/items:\s*\[([\s\S]*?)\]/)?.[1] || '';
    assert.match(items, /['"`]\s*\S/, `${file}: news needs at least one item`);
  }
});

test('stamp-build writes every game version into build.json', () => {
  const out = path.join(root, 'public', 'build.json');
  const before = fs.existsSync(out) ? fs.readFileSync(out) : null;
  try {
    execFileSync(process.execPath, [path.join(root, 'tools', 'stamp-build.mjs')], { env: { ...process.env, COMMIT_REF: 'abcdef1234567890', DEPLOY_ID: 'd1' }, stdio: 'ignore' });
    const info = JSON.parse(fs.readFileSync(out, 'utf8'));
    assert.equal(info.id, 'abcdef123456-d1');
    assert.deepEqual(Object.keys(info.games).sort(), registered.slice().sort());
    for (const v of Object.values(info.games)) assert.match(v, /^\d+\.\d+(\.\d+)?$/);
  } finally {
    if (before) fs.writeFileSync(out, before);
    else fs.rmSync(out, { force: true });
  }
});

test('version comparison', async () => {
  const { newer } = await import('../public/core/version.js');
  assert.ok(newer('1.8', '1.7'));
  assert.ok(newer('1.10', '1.9'));
  assert.ok(newer('2.0', '1.12'));
  assert.ok(newer('1.7.1', '1.7'));
  assert.ok(!newer('1.7', '1.7'));
  assert.ok(!newer('1.6', '1.7'));
});
