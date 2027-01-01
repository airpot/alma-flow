import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const original = ['transitions.mjs','review.mjs','schedule.mjs','dispatch-deficit.mjs','business-tasks.mjs','workspace-reader.mjs','receipts.mjs','autonomy.mjs','handoff.mjs','entry.mjs', 'supervisor.mjs', 'jobs.mjs', 'continuity.mjs', 'bridge.mjs', 'catalog.mjs', 'context.mjs', 'desktop.mjs', 'exchange.mjs', 'ledger.mjs', 'main.mjs', 'manifest.json', 'metrics.mjs', 'portfolio.mjs', 'relay.mjs', 'reminder.mjs', 'transfer.mjs', 'tweetnacl.cjs', 'tweetnacl.LICENSE', 'view.mjs', 'wake.mjs'];
original.push('business-auth.mjs', 'triage.mjs');
const rootFiles = new Set([...original, 'README.md', 'CHANGELOG.md', 'THIRD_PARTY.md', '.gitignore', '.gitattributes', 'package.json']);
const allowed = /^(?:setup\/[^/]+\.mjs|agents\/profiles\.json|presets\/[^/]+\.json|skills\/flow-[^/]+\/SKILL\.md|templates\/[^/]+\.md|scripts\/[^/]+\.mjs|tests\/[^/]+\.test\.mjs|docs\/[^/]+\.md)$/;
const directories = /^(?:setup|agents|presets|skills|skills\/flow-[^/]+|templates|scripts|tests|docs)$/;

export function inspect(root) {
  const issues = [];
  const files = new Map();
  function visit(relative = '') {
    const absolute = path.join(root, ...relative.split('/').filter(Boolean));
    let stat;
    try { stat = fs.lstatSync(absolute); } catch { issues.push(`Cannot inspect ${relative || 'root'}`); return; }
    if (stat.isSymbolicLink()) { issues.push(`Symbolic link: ${relative || 'root'}`); return; }
    if (stat.isDirectory()) {
      if (relative && !directories.test(relative)) { issues.push(`Unexpected directory: ${relative}`); return; }
      let entries;
      try { entries = fs.readdirSync(absolute); } catch { issues.push(`Cannot read directory: ${relative || 'root'}`); return; }
      for (const name of entries.sort()) if (relative || (name !== '.git' && name !== 'local')) visit(relative ? `${relative}/${name}` : name);
    } else if (stat.isFile()) {
      if (!rootFiles.has(relative) && !allowed.test(relative)) { issues.push(`Unexpected file: ${relative}`); return; }
      try { files.set(relative, fs.readFileSync(absolute, 'utf8')); } catch { issues.push(`Cannot read file: ${relative}`); }
    } else issues.push(`Unexpected file type: ${relative}`);
  }
  visit();
  for (const name of original) if (!files.has(name)) issues.push(`Missing file: ${name}`);
  function json(name) {
    if (!files.has(name)) { issues.push(`Missing file: ${name}`); return null; }
    try { return JSON.parse(files.get(name)); } catch { issues.push(`Invalid JSON: ${name}`); return null; }
  }
  const manifest = json('manifest.json');
  if (manifest && (typeof manifest.id !== 'string' || !manifest.id || typeof manifest.version !== 'string' || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(manifest.version) || manifest.main !== 'main.mjs' || !files.has(manifest.main))) issues.push('Invalid manifest identity, version or entry point');
  const data = json('agents/profiles.json');
  const profiles = Array.isArray(data) ? data : data?.profiles;
  if (!Array.isArray(profiles) || profiles.length !== 11) issues.push('Expected 11 agent profiles');
  else {
    const ids = new Set(profiles.map(p => p?.id).filter(id => typeof id === 'string' && id));
    if (ids.size !== 11) issues.push('Agent IDs must be unique and nonempty');
    let edges = 0;
    for (const p of profiles) {
      const targets = p?.delegatesTo ?? [];
      if (!Array.isArray(targets)) { issues.push('Invalid agent relationships'); continue; }
      const seen = new Set();
      for (const target of targets) {
        edges++;
        if (!ids.has(target) || target === p.id || seen.has(target)) issues.push('Invalid agent relationship');
        seen.add(target);
      }
    }
    if (edges !== 9) issues.push('Expected 9 agent relationships');
  }
  if ([...files.keys()].filter(n => /^skills\/flow-[^/]+\/SKILL\.md$/.test(n)).length !== 8) issues.push('Expected 8 skills');
  if ([...files.keys()].filter(n => /^templates\/[^/]+\.md$/.test(n)).length !== 5) issues.push('Expected 5 templates');
  for(const name of ['setup/wizard.mjs','setup/team.mjs','setup/skills.mjs','presets/author.json','README.md','THIRD_PARTY.md','package.json'])if(!files.has(name))issues.push(`Missing file: ${name}`);
  if(manifest?.id!=='alma-flow'||manifest?.version!==json('package.json')?.version)issues.push('Unexpected ID or package version');
  if(typeof manifest?.version==='string'&&files.has('main.mjs')){
    const main=files.get('main.mjs'),tag=manifest.version.split('.').slice(0,2).join('.');
    if(!main.includes(`register('health',()=>({version:'${manifest.version}'`))issues.push('Health version differs from manifest');
    if(!main.includes(`const marker = '[Alma flow v${tag}]'`))issues.push('Prompt marker differs from manifest');
    for(const [name,content] of files)if(name.endsWith('.mjs'))for(const hit of content.matchAll(/\?v=([A-Za-z0-9._-]+)/g))if(hit[1]!==manifest.version)issues.push(`Module cache version ${hit[1]} in ${name}, expected ${manifest.version}`);
  }
  const checks = [
    ['personal path', /(?:[A-Za-z]:[\\/](?:Users|Documents and Settings)[\\/][^\\/\s"']+|\/(?:Users|home)\/[^/\s"']+)/i],
    ['private key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/],
    ['credential', /(?:api[_-]?key|access[_-]?token|pass\x77ord|secret)["']?\s*[:=]\s*["']?[A-Za-z0-9_./+\-=]{16,}/i],
    ['credential prefix', /\b(?:gh[pousr]_|github_pat_|sk[-_])[a-z0-9_-]{16,}/i],
    ['data identifier', /\b[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\b/i],
    ['unresolved marker', /\{\{\s*[A-Z][A-Z0-9_]{2,}[^}]*\}\}/i],
  ];
  for (const [name, content] of files) {
    for (const [label, pattern] of checks) {
      if (pattern.test(content)) issues.push(`${label}: ${name}`);
    }
  }
  return issues;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const issues = inspect(process.cwd());
  if (issues.length) { for (const issue of issues) console.error(issue); process.exitCode = 1; }
  else console.log('Verification passed');
}
