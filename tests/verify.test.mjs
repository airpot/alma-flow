import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inspect } from '../scripts/verify.mjs';

test('missing candidate is reported without throwing', t => {
  t.mock.method(fs, 'lstatSync', () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); });
  assert.ok(inspect('/virtual-candidate').includes('Cannot inspect root'));
});

test('reject unexpected files, symlinks and embedded sensitive content', t => {
  const inputs = new Map([
    ['README.md', 'api_key = "' + 'x'.repeat(32) + '"'],
    ['CHANGELOG.md', 'C:' + '/Users/' + 'somebody/private'],
    ['THIRD_PARTY.md', '-----BEGIN ' + 'PRIVATE KEY-----'],
    ['main.mjs', '{' + '{TODO}}'],
    ['view.mjs', 'gh' + 'p_' + 'Z'.repeat(36)],
    ['.env','private'],['link','']
  ]);
  t.mock.method(fs, 'lstatSync', p => ({isDirectory:()=>String(p).endsWith('candidate'),isFile:()=>true,isSymbolicLink:()=>String(p).endsWith('link')}));
  t.mock.method(fs, 'readdirSync', () => [...inputs.keys()]);
  t.mock.method(fs, 'readFileSync', p => inputs.get(String(p).split(/[\\/]/).at(-1)));
  const issues=inspect('candidate');
  for(const file of inputs.keys())assert.ok(issues.some(x=>x.endsWith(': '+file)),file);
  assert(!issues.some(x=>x.includes('x'.repeat(32))));
});

test('root local workspace directory is not part of the release package', t => {
  const norm = p => String(p).replace(/\\/g, '/');
  t.mock.method(fs, 'lstatSync', p => ({
    isDirectory: () => norm(p) === 'candidate' || norm(p) === 'candidate/local',
    isFile: () => norm(p) === 'candidate/README.md',
    isSymbolicLink: () => false,
  }));
  t.mock.method(fs, 'readdirSync', () => ['local', 'README.md']);
  t.mock.method(fs, 'readFileSync', () => 'plain text');
  const issues = inspect('candidate');
  assert.ok(!issues.some(x => /local/.test(x)), issues.join('\n'));
});
