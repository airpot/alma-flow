import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const skills = ['intake', 'requirements', 'design', 'review', 'development', 'acceptance', 'delivery', 'recovery'];
const templates = ['prd', 'design', 'acceptance', 'decision', 'delivery'];
const read = path => readFile(new URL(`../${path}`, import.meta.url), 'utf8');

test('skills have discoverable English metadata and Chinese guidance', async () => {
  for (const skill of skills) {
    const text = await read(`skills/flow-${skill}/SKILL.md`);
    assert.match(text, new RegExp(`^---\\r?\\nname: flow-${skill}\\r?\\ndescription: Use when [^\\r\\n]+\\r?\\n---`));
    assert.match(text, /[\u4e00-\u9fff]/);
    assert.match(text, /授权/);
  }
});

test('templates are usable blank documents', async () => {
  for (const template of templates) {
    const text = await read(`templates/${template}.md`);
    assert.match(text, /^# .+/);
    assert.match(text, /待填写/);
    assert.doesNotMatch(text, /https?:\/\/|[A-Za-z]:[\\/]|\b[0-9a-f]{8}-[0-9a-f-]{27,}\b/i);
  }
});

test('handoffs distinguish acceptance, authorization, delivery and recovery', async () => {
  const [requirements, acceptance, delivery, recovery] = await Promise.all([
    read('skills/flow-requirements/SKILL.md'), read('skills/flow-acceptance/SKILL.md'),
    read('skills/flow-delivery/SKILL.md'), read('skills/flow-recovery/SKILL.md'),
  ]);
  assert.match(requirements, /条件/);
  assert.match(acceptance, /独立/);
  assert.match(delivery, /凭据/);
  assert.match(delivery, /原始授权/);
  assert.match(recovery, /回退/);
});
