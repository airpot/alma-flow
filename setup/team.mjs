import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, chmod, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const clone = value => structuredClone(value);
const canonical = (value, key = '') => {
  if (Array.isArray(value)) {
    const items = value.map(item => canonical(item));
    return key === 'profiles' ? items.sort((a, b) => String(a.id).localeCompare(String(b.id))) : items;
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k], k)]));
  return value;
};
const equal = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

export function planTeam(agents, profiles, { mode = 'merge', models = {}, previous = null } = {}) {
  if (!['merge', 'replace'].includes(mode) || !Array.isArray(agents?.profiles) || !Array.isArray(profiles)) throw new Error('Invalid team input');
  const ids = new Set();
  for (const role of profiles) {
    if (!role || typeof role.id !== 'string' || !role.id || ids.has(role.id) || own(role, 'model')) throw new Error('Invalid profile');
    ids.add(role.id);
  }
  if (new Set(agents.profiles.map(role => role.id)).size !== agents.profiles.length) throw new Error('Duplicate current profile');
  const next = clone(agents), changes = [], conflicts = [];
  for (const profile of profiles) {
    const index = next.profiles.findIndex(role => role.id === profile.id);
    const current = index < 0 ? null : next.profiles[index];
    const prior = previous?.profiles?.find(role => role.id === profile.id);
    if (current && mode === 'merge' && (!prior || !equal(current, prior))) {
      conflicts.push(profile.id);
      continue;
    }
    const updated = { ...current, ...clone(profile) };
    if (own(models, profile.id)) {
      if (typeof models[profile.id] !== 'string') throw new Error('Invalid model');
      updated.model = models[profile.id];
    }
    if (!equal(current, updated)) {
      changes.push(profile.id);
      if (index < 0) next.profiles.push(updated); else next.profiles[index] = updated;
    }
  }
  next.enabled = true;
  next.allowSubagentDelegation = true;
  next.subagents = true;
  return { next, changes, conflicts };
}

// The injected writer has no compare-and-swap operation. Callers must stop other
// settings writers during apply and rollback; rereads only detect visible drift.
export function createTeamManager({ read, write, storagePath }) {
  if (typeof read !== 'function' || typeof write !== 'function' || typeof storagePath !== 'string') throw new Error('Invalid manager input');
  const dir = join(storagePath, 'team-private');
  const file = join(dir, 'state.json');
  let busy = false;
  async function locked(fn) {
    if (busy) throw new Error('Team operation already running');
    busy = true;
    try { return await fn(); } finally { busy = false; }
  }
  async function secure() {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (process.platform === 'win32') {
      const exec = promisify(execFile);
      const { stdout } = await exec(join(process.env.SystemRoot, 'System32', 'whoami.exe'), ['/user', '/fo', 'csv', '/nh']);
      const sid = stdout.match(/S-1-(?:\d+-)+\d+/)?.[0];
      if (!sid) throw new Error('Cannot establish private storage permissions');
      await exec(join(process.env.SystemRoot, 'System32', 'icacls.exe'), [dir, '/inheritance:r', '/grant:r', `*${sid}:(OI)(CI)F`]);
    } else {
      await chmod(dir, 0o700);
      if (((await stat(dir)).mode & 0o777) !== 0o700) throw new Error('Cannot establish private storage permissions');
    }
  }
  async function load() {
    try {
      const value = JSON.parse(await readFile(file, 'utf8'));
      const { checksum, ...body } = value;
      if (checksum !== digest(body) || body.version !== 1) throw new Error('Invalid team backup');
      return body;
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async function save(body) {
    await secure();
    const temp = join(dir, `state-${randomUUID()}.tmp`);
    try {
      await writeFile(temp, JSON.stringify({ ...body, checksum: digest(body) }), { mode: 0o600, flag: 'wx', flush: true });
      if (process.platform !== 'win32') {
        await chmod(temp, 0o600);
        if (((await stat(temp)).mode & 0o777) !== 0o600) throw new Error('Cannot protect backup');
      }
      await rename(temp, file);
    } finally { await unlink(temp).catch(() => {}); }
  }
  async function recover(state, current) {
    if (!state?.pending) return state;
    if (state.pending.rollback && equal(current, state.pending.after)) {
      await unlink(file);
      return null;
    }
    if (equal(current, state.pending.after)) {
      state.previous = state.pending.baseline;
      state.original = state.pending.original;
      state.managed = state.pending.managed;
      state.pending = null;
      await save(state);
      return state;
    }
    if (equal(current, state.pending.before)) {
      state.pending = null;
      await save(state);
      return state;
    }
    throw new Error('Interrupted operation requires manual recovery');
  }
  async function preview(profiles, options = {}) {
    return locked(async () => {
      const current = await read();
      const state = await recover(await load(), current);
      const previous = state?.previous && { profiles: state.previous.profiles.filter(role => state.managed.includes(role.id)) };
      const plan = planTeam(current, profiles, { ...options, previous });
      return { changes: plan.changes, conflicts: plan.conflicts, expected: digest({ current, next: plan.next }) };
    });
  }
  async function apply(profiles, options = {}, expected) {
    return locked(async () => {
      let current = await read();
      let state = await recover(await load(), current);
      const previous = state?.previous && { profiles: state.previous.profiles.filter(role => state.managed.includes(role.id)) };
      const plan = planTeam(current, profiles, { ...options, previous });
      if (expected !== digest({ current, next: plan.next })) throw new Error('Preview is stale');
      if (equal(current, plan.next)) return { changes: plan.changes, conflicts: plan.conflicts, written: false };
      if (!state) state = { version: 1, original: clone(current), previous: null, managed: [], pending: null };
      // Skipped local edits are not new installation baselines, even if a different role changed.
      const baseline = clone(plan.next), original = clone(state.original);
      for (const id of state.managed) {
        if (plan.changes.includes(id)) continue;
        const prior = state.previous.profiles.find(r => r.id === id);
        baseline.profiles = baseline.profiles.filter(r => r.id !== id);
        if (prior) baseline.profiles.push(prior);
      }
      for (const id of plan.changes) {
        if (state.managed.includes(id)) continue;
        const existing = current.profiles.find(r => r.id === id);
        original.profiles = original.profiles.filter(r => r.id !== id);
        if (existing) original.profiles.push(clone(existing));
      }
      state.pending = { before: clone(current), after: clone(plan.next), original, baseline, managed: [...new Set([...state.managed, ...plan.changes])] };
      await save(state);
      if (!equal(await read(), current)) throw new Error('Settings changed before write');
      await write(clone(plan.next));
      if (!equal(await read(), plan.next)) throw new Error('Settings readback mismatch');
      state.previous = baseline;
      state.original = original;
      state.managed = state.pending.managed;
      state.pending = null;
      await save(state);
      return { changes: plan.changes, conflicts: plan.conflicts, written: true };
    });
  }
  async function rollback() {
    return locked(async () => {
      const current = await read();
      const state = await recover(await load(), current);
      if (!state?.previous) return { written: false };
      const next = clone(current);
      const before = state.original, after = state.previous;
      const beforeMap = new Map(before.profiles.map(role => [role.id, role]));
      const afterMap = new Map(after.profiles.map(role => [role.id, role]));
      for (const [id, applied] of afterMap) {
        if (!state.managed.includes(id)) continue;
        const old = beforeMap.get(id);
        if (equal(old, applied)) continue;
        const index = next.profiles.findIndex(role => role.id === id);
        if (index < 0) throw new Error('Managed role drifted');
        const role = next.profiles[index];
        if (!old) {
          if (!equal(role, applied)) throw new Error('Managed role drifted');
          next.profiles.splice(index, 1);
          continue;
        }
        for (const key of new Set([...Object.keys(old), ...Object.keys(applied)])) {
          if (equal(old[key], applied[key]) && own(old, key) === own(applied, key)) continue;
          if (!equal(role[key], applied[key]) || own(role, key) !== own(applied, key)) throw new Error('Managed role drifted');
          if (own(old, key)) role[key] = clone(old[key]); else delete role[key];
        }
      }
      for (const key of ['enabled', 'allowSubagentDelegation', 'subagents']) {
        if (equal(before[key], after[key]) && own(before, key) === own(after, key)) continue;
        if (!equal(current[key], after[key]) || own(current, key) !== own(after, key)) throw new Error('Settings drifted');
        if (own(before, key)) next[key] = clone(before[key]); else delete next[key];
      }
      state.pending = { before: clone(current), after: clone(next), rollback: true };
      await save(state);
      if (!equal(await read(), current)) throw new Error('Settings changed before rollback');
      await write(clone(next));
      if (!equal(await read(), next)) throw new Error('Rollback readback mismatch');
      await unlink(file);
      return { written: true };
    });
  }
  async function status() {
    return locked(async () => {
      const state = await load();
      return { installed: Boolean(state?.previous), recoveryRequired: Boolean(state?.pending) };
    });
  }
  return { preview, apply, rollback, status };
}
