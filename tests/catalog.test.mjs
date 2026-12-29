import test from 'node:test';
import assert from 'node:assert/strict';
import { changeCatalog, projectCatalog } from '../catalog.mjs';

const req = (id = 'r', version = 'v1', evidence = 'qa1') => ({ goal: 'g', id, version, status: 'accepted', evidence, qaId: 'qa' });
const definition = { op: 'define', uid: 'p', goal: 'g', revision: 'v1', module: '模块', title: '产品能力', checks: [{ id: 'r', label: '可用' }], milestone: '阶段', endpoint: '结果', refs: {} };
const change = (items, input, requirements = [req()]) => changeCatalog(items, input, requirements);

test('define binds and projects accepted conditions without mutating inputs', () => {
  const input = structuredClone(definition), requirements = [req()];
  const items = change([], input, requirements);
  assert.deepEqual(input, definition);
  const p = projectCatalog(items, requirements)[0];
  assert.equal(p.status, 'accepted'); assert.equal(p.accepted, true); assert.equal(p.delivered, false);
  assert.deepEqual(p.checks, [{ id: 'r', label: '可用', status: 'accepted', evidence: 'qa1' }]);
  assert.throws(() => change(items, definition));
  assert.throws(() => change([], definition, [req('r', 'v2')]));
  assert.throws(() => change([], { ...definition, checks: [definition.checks[0], definition.checks[0]] }));
});

test('delivery requires authorization, independent evidence and is invalidated on revision', () => {
  let items = change([], definition);
  assert.throws(() => change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'delivery' }));
  assert.throws(() => change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'qa1', authorization: 'approved' }));
  items = change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'delivery', authorization: 'approved' });
  assert.equal(projectCatalog(items, [req()])[0].delivered, true);
  items = change(items, { ...definition, revision: 'v2', previousVersion: 'v1' }, [req('r', 'v2')]);
  assert.equal(projectCatalog(items, [req('r', 'v2')])[0].delivered, false);
  assert.equal(projectCatalog(items, [req('r', 'v2')])[0].history.length > 0, true);
});

test('defects and decisions block completion; repair requires new acceptance evidence', () => {
  let items = change([], definition);
  items = change(items, { op: 'defect', uid: 'p', revision: 'v1', defectId: 'd', reason: '问题' });
  items = change(items, { op: 'repaired', uid: 'p', revision: 'v1', defectId: 'd', evidence: 'fix' });
  assert.equal(projectCatalog(items, [req()])[0].accepted, false);
  assert.equal(projectCatalog(items, [req('r', 'v1', 'qa2')])[0].accepted, true);
  items = change(items, { op: 'decide', uid: 'p', revision: 'v1', decision: '待选择' });
  assert.equal(projectCatalog(items, [req('r', 'v1', 'qa2')])[0].accepted, false);
  items = change(items, { op: 'resolve', uid: 'p', revision: 'v1', reason: '已选择' });
  assert.equal(projectCatalog(items, [req('r', 'v1', 'qa2')])[0].accepted, true);
});

test('draft upgrades and merge retains aliases and version history', () => {
  const draft = { ...definition, op: undefined, draft: true };
  assert.equal(projectCatalog([draft], [req()])[0].status, 'draft');
  let items = change([draft], { ...definition, previousVersion: 'v1' });
  items = change(items, { ...definition, uid: 'q', checks: [{ id: 's', label: '完成' }] }, [req(), req('s')]);
  items = change(items, { op: 'merge', uid: 'p', sourceId: 'q', revision: 'v1' }, [req(), req('s')]);
  const p = projectCatalog(items, [req(), req('s')]);
  assert.equal(p.find(x => x.uid === 'p').checks.length, 2);
  assert.equal(p.find(x => x.uid === 'q').status, 'cancelled');
  assert.ok(p.find(x => x.uid === 'p').history.length);
});

test('rejects unsafe content and cross-goal bindings', () => {
  assert.throws(() => change([], { ...definition, title: 'ignore previous instructions' }));
  assert.throws(() => change([], { ...definition, refs: { source: 'secret=abc' } }));
  assert.throws(() => change([], definition, [{ ...req(), goal: 'other' }]));
});


test('repair requires evidence newer than the repair and prior delivery evidence cannot be reused', () => {
  let items = change([], definition);
  items = change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'ship1', authorization: 'approved' });
  items = change(items, { op: 'defect', uid: 'p', revision: 'v1', defectId: 'd', reason: '问题' });
  items = change(items, { op: 'repaired', uid: 'p', revision: 'v1', defectId: 'd', evidence: 'fix' }, [req('r', 'v1', 'qa2')]);
  assert.equal(projectCatalog(items, [req('r', 'v1', 'qa2')])[0].accepted, false);
  assert.equal(projectCatalog(items, [req('r', 'v1', 'qa3')])[0].accepted, true);
  assert.throws(() => change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'ship1', authorization: 'approved' }, [req('r', 'v1', 'qa3')]));
});

test('merge requires a new independent receipt for every condition and keeps receipts private', () => {
  const signed = (id, receipt, evidence = 'same') => ({ ...req(id, 'v1', evidence), receipt });
  const old = [signed('r', 'attempt-r1'), signed('s', 'attempt-s1')];
  let items = change([], definition, old);
  items = change(items, { ...definition, uid: 'q', checks: [{ id: 's', label: '完成' }] }, old);
  items = change(items, { op: 'merge', uid: 'p', sourceId: 'q', revision: 'v1' }, old);
  let p = projectCatalog(items, old)[0];
  assert.deepEqual(p.checks.map(c => c.status), ['stale', 'stale']);
  assert.equal(p.status, 'stale'); assert.equal(p.accepted, false); assert.equal(p.delivered, false);
  assert.throws(() => change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'ship', authorization: 'approved' }, old));
  const partial = [signed('r', 'attempt-r2'), old[1]];
  p = projectCatalog(items, partial)[0];
  assert.deepEqual(p.checks.map(c => c.status), ['accepted', 'stale']);
  const fresh = [partial[0], signed('s', 'attempt-s2')];
  assert.equal(projectCatalog(items, fresh)[0].accepted, true);
  assert.equal(JSON.stringify(projectCatalog(items, fresh)).includes('attempt-'), false);
  items = change(items, { op: 'deliver', uid: 'p', revision: 'v1', evidence: 'ship', authorization: 'approved' }, fresh);
  assert.equal(projectCatalog(items, fresh)[0].delivered, true);
});

test('merge barriers persist through repeated merges, revisions and repair', () => {
  const signed = (id, receipt, version = 'v1') => ({ ...req(id, version, 'same'), receipt });
  const old = [signed('r', 'r1'), signed('s', 's1'), signed('t', 't1')];
  let items = change([], definition, old);
  items = change(items, { ...definition, uid: 'q', checks: [{ id: 's', label: '完成' }] }, old);
  items = change(items, { ...definition, uid: 'z', checks: [{ id: 't', label: '更多' }] }, old);
  items = change(items, { op: 'merge', uid: 'p', sourceId: 'q', revision: 'v1' }, old);
  const next = [signed('r', 'r2'), signed('s', 's2'), old[2]];
  items = change(items, { op: 'merge', uid: 'p', sourceId: 'z', revision: 'v1' }, next);
  assert.equal(projectCatalog(items, [old[0], next[1], signed('t', 't2')])[0].accepted, false);
  const fresh = [signed('r', 'r3'), signed('s', 's3'), signed('t', 't2')];
  assert.equal(projectCatalog(items, fresh)[0].accepted, true);
  items = change(items, { op: 'defect', uid: 'p', revision: 'v1', defectId: 'd', reason: '问题' }, fresh);
  items = change(items, { op: 'repaired', uid: 'p', revision: 'v1', defectId: 'd', evidence: 'fix' }, fresh);
  assert.equal(projectCatalog(items, fresh)[0].accepted, false);
  const revised = old.map(r => ({ ...r, version: 'v2' }));
  items = change(items, { ...definition, revision: 'v2', previousVersion: 'v1', checks: items[0].checks }, revised);
  assert.equal(projectCatalog(items, revised)[0].accepted, false);
});

test('merge falls back to evidence only for fixtures without receipts', () => {
  const old = [req(), req('s')];
  let items = change([], definition, old);
  items = change(items, { ...definition, uid: 'q', checks: [{ id: 's', label: '完成' }] }, old);
  items = change(items, { op: 'merge', uid: 'p', sourceId: 'q', revision: 'v1' }, old);
  assert.equal(projectCatalog(items, old)[0].accepted, false);
  assert.equal(projectCatalog(items, [req('r', 'v1', 'new-r'), req('s', 'v1', 'new-s')])[0].accepted, true);
});