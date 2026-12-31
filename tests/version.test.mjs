import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('仓库清单、包版本、健康返回、提示标记及模块缓存版本保持一致', () => {
 const root = path.join(import.meta.dirname, '..');
 const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
 const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
 assert.equal(pkg.version, manifest.version);
 const version = manifest.version, main = fs.readFileSync(path.join(root, 'main.mjs'), 'utf8');
 assert.ok(main.includes(`register('health',()=>({version:'${version}'`));
 assert.ok(main.includes(`const marker = '[Alma flow v${version.split('.').slice(0, 2).join('.')}]'`));
 for (const name of fs.readdirSync(root).filter(n => n.endsWith('.mjs'))) {
  for (const [, ref] of fs.readFileSync(path.join(root, name), 'utf8').matchAll(/\?v=([A-Za-z0-9._-]+)/g)) assert.equal(ref, version, `${name} 缓存引用 ${ref}`);
 }
});
