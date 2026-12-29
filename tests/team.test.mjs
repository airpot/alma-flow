import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planTeam, createTeamManager } from '../setup/team.mjs';

const template = [{ id: 'alpha', builtIn: true, name: 'New', prompt: 'new', delegatesTo: [], enabled: true }];
const original = { enabled: false, allowSubagentDelegation: false, profiles: [{ id: 'other', name: 'Other' }] };

test('merge adds missing roles and preserves unmanaged roles', () => {
  const result = planTeam(original, template);
  assert.deepEqual(result.changes, ['alpha']);
  assert.deepEqual(result.conflicts, []);
  assert.equal(result.next.profiles[0].name, 'Other');
  assert.equal(result.next.enabled, true);
  assert.equal(result.next.allowSubagentDelegation, true);
});

test('merge detects unmanaged and drifted roles; replace preserves local fields', () => {
  const current = { profiles: [{ id: 'alpha', builtIn: true, name: 'Local', model: 'local', extra: 4 }] };
  assert.deepEqual(planTeam(current, template).conflicts, ['alpha']);
  assert.deepEqual(planTeam(current, template, { previous: { profiles: [{ id: 'alpha', name: 'old' }] } }).conflicts, ['alpha']);
  const replaced = planTeam(current, template, { mode: 'replace' });
  assert.equal(replaced.next.profiles[0].model, 'local');
  assert.equal(replaced.next.profiles[0].extra, 4);
  assert.equal(replaced.next.profiles[0].name, 'New');
  assert.deepEqual(planTeam(replaced.next, template, { previous: replaced.next }).changes, []);
});

test('preview binds apply; rollback preserves unrelated later edits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'team-test-'));
  try {
    let state = structuredClone(original), writes = 0;
    const manager = createTeamManager({ storagePath: dir, read: async () => structuredClone(state), write: async value => { state = structuredClone(value); writes++; } });
    const p = await manager.preview(template);
    await manager.apply(template, {}, p.expected);
    assert.equal(writes, 1);
    const again = await manager.preview(template);
    await manager.apply(template, {}, again.expected);
    assert.equal(writes, 1);
    state.profiles[0].name = 'Later';
    await manager.rollback();
    assert.equal(state.profiles[0].name, 'Later');
    assert.equal(state.profiles.some(x => x.id === 'alpha'), false);
    assert.equal(state.enabled, false);
    assert.equal(JSON.stringify(await manager.status()).includes('Later'), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('stale preview and changed managed role never overwrite data', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'team-test-'));
  try {
    let state = structuredClone(original), writes = 0;
    const manager = createTeamManager({ storagePath: dir, read: async () => structuredClone(state), write: async value => { state = structuredClone(value); writes++; } });
    const p = await manager.preview(template);
    state.extra = 1;
    await assert.rejects(manager.apply(template, {}, p.expected));
    assert.equal(writes, 0);
    const fresh = await manager.preview(template);
    await manager.apply(template, {}, fresh.expected);
    state.profiles.find(x => x.id === 'alpha').prompt = 'user edit';
    await assert.rejects(manager.rollback());
    assert.equal(writes, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});


test('an unmanaged role stays unmanaged after another role is installed', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'team-test-'));
  try {
    let state = { profiles: [{ id: 'alpha', builtIn: true, name: 'Local' }] };
    const roles = [...template, { id: 'beta', name: 'Added' }];
    const manager = createTeamManager({ storagePath: dir, read: async () => structuredClone(state), write: async value => { state = structuredClone(value); } });
    const first = await manager.preview(roles);
    assert.deepEqual(first.conflicts, ['alpha']);
    await manager.apply(roles, {}, first.expected);
    const next = await manager.preview(roles);
    assert.deepEqual(next.conflicts, ['alpha']);
    assert.equal(state.profiles[0].name, 'Local');
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('write failure after commit is recovered on next preview', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'team-test-'));
  try {
    let state = structuredClone(original), fail = true;
    const manager = createTeamManager({ storagePath: dir, read: async () => structuredClone(state), write: async value => { state = structuredClone(value); if (fail) { fail = false; throw new Error('connection lost'); } } });
    const first = await manager.preview(template);
    await assert.rejects(manager.apply(template, {}, first.expected));
    assert.equal((await manager.status()).recoveryRequired, true);
    const next = await manager.preview(template);
    assert.deepEqual(next.changes, []);
    assert.equal((await manager.status()).recoveryRequired, false);
    await manager.rollback();
    assert.deepEqual(state, original);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('upgrade does not adopt a local edit or delete a later unrelated profile on restore', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'flow-升级 测试-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let state=structuredClone(original);
  const m=createTeamManager({storagePath:dir,read:async()=>structuredClone(state),write:async v=>{state=structuredClone(v);state.profiles.reverse()}});
  const apply=async roles=>{const p=await m.preview(roles);return m.apply(roles,{},p.expected)};
  await apply(template);assert.equal(state.subagents,true);
  state.profiles.find(p=>p.id==='alpha').prompt='local';
  state.profiles.push({id:'unrelated',name:'Keep'});
  const expanded=[...template,{id:'beta',name:'New role'}];
  assert.deepEqual((await apply(expanded)).conflicts,['alpha']);
  assert.deepEqual((await m.preview(expanded)).conflicts,['alpha']);
  await assert.rejects(m.rollback());
  state.profiles.find(p=>p.id==='alpha').prompt='new';await m.rollback();
  assert.deepEqual(state.profiles.map(p=>p.id).sort(),['other','unrelated']);
});