import {isAuto} from './transitions.mjs?v=3.4.0';
const time = value => typeof value === 'number' ? value : Date.parse(value);
const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const same = (a, b) => ['project', 'goal', 'id', 'attempt', 'version'].every(k => a[k] === b[k]);

export function receiptIdentityMatches(source, item, owner, run = false) {
  const equal = (value, expected) => value === undefined || value === expected;
  return [source.threadId, source.parentThreadId, source.parent?.threadId].every(v => equal(v, owner)) &&
    [source.agent_id, source.agentId, source.role, source.parent?.agent_id, source.parent?.agentId, source.parent?.role].every(v => equal(v, item.role)) &&
    [source.attempt, source.flowAttempt].every(v => equal(v, item.attempt)) && equal(source.version, item.version) &&
    [source.taskId, source.task_id, source.instance, ...(run ? [source.id] : [])].every(v => equal(v, item.instance)) &&
    equal(source.project, item.project) && equal(source.goal, item.goal) && (run || equal(source.id, item.id));
}

function shellNotices(text) {
  if(typeof text!=='string'||text.length>1000000)return [];
  const lines=text.replace(/\r\n/g,'\n').split('\n');
  if(lines.shift()!=='<system-reminder>A background task you started has finished while you were idle:'||
     !/^Retrieve .*<\/system-reminder>$/.test(lines.pop()??''))return [];
  const body=lines.join('\n');
  if(!body.startsWith('  • [')||/<\/?system-reminder>/i.test(body))return [];
  const rows=body.split(/\n(?=  • \[)/),ids=[];
  for(const row of rows){
    const match=/^  • \[(shell|agent)\] "([\s\S]{0,256}?)"\s*\(id: ([^\s)]+)\) (✅ succeeded|❌ failed)(?: \([^\r\n()]+\))?(?:; read full output with (BashOutput|TaskOutput)(?: — last output: [\s\S]*)?)?\s*$/.exec(row);
    if(!match||/\(id:|  • \[/.test(match[2]))return [];
    if(match[1]==='shell'&&(!match[5]||match[5]==='BashOutput')&&new RegExp('^'+uuid+'$','i').test(match[3]))ids.push({id:match[3],title:match[2],success:match[4].startsWith('✅')});
  }
  return ids;
}

export async function reconcileReceipts({ owner, thread, runs = [], ledger, jobs, version, now = Date.now(), dryRun = false }) {
  const result = { notices: 0, observed: 0, unmatched: 0, terminals: 0 };
  if (!owner || thread?.id !== owner || !Array.isArray(thread?.metadata?.activePath) || !Array.isArray(thread.messages) || typeof ledger !== 'function' || !jobs) return result;
  const status = await ledger(owner, { action: 'status' });
  if (!status?.ok || !Array.isArray(status.items)) return result;
  const items = status.items;
  const pending = structuredClone(await jobs.list(owner)).filter(row => version === undefined || row.version === version);
  const launches = new Map();
  const terminals = [];
  for (const messageId of new Set(thread.metadata.activePath)) {
    const messages = thread.messages.filter(m => m.id === messageId);
    if (messages.length !== 1) continue;
    const saved = messages[0], at = time(saved.createdAt);
    if (saved.message?.role !== 'assistant' || !Array.isArray(saved.message.parts) || !Number.isFinite(at) || at > time(now)) continue;
    for (const part of saved.message.parts) {
      if(part.type==='tool-Bash'&&part.state==='output-available'&&part.output?.background===true&&part.output.bash_id&&typeof part.output.command==='string')launches.set(part.output.bash_id,part.output.command);
      const id = part?.input?.bash_id;
      if (part?.type !== 'tool-BashOutput' || part.state !== 'output-available' || typeof id !== 'string' || !new RegExp('^' + uuid + '$', 'i').test(id) || part.output?.bash_id !== id || part.output.running !== false || !Number.isInteger(part.output.exitCode)) continue;
      if ([part.output.threadId, part.output.parentThreadId, part.output.parent?.threadId].some(v => v !== undefined && v !== owner)) continue;
      if(part.output.timedOut||part.output.signal||part.output.status==='failed'&&part.output.exitCode===0)continue;
      const readAt=time(part.executionStartedAt??at);
      if(!Number.isFinite(readAt)||readAt>time(now))continue;
      if (!terminals.some(t => t.id === id && t.at === readAt && t.exitCode === part.output.exitCode)) terminals.push({ id, at:readAt, exitCode: part.output.exitCode });
    }
  }
  for (const terminal of terminals) {
    const rows = pending.filter(row => row.bashId === terminal.id);
    const row = rows.length === 1 && rows[0];
    const matched = row && items.filter(item => same(item, row) && item.role === 'main' && item.instance === owner && !item.attemptInvalidated && item.attempts?.some(a => a.attempt === row.attempt && a.version === row.version && a.trustedBinding === true && a.instance === owner && Number.isFinite(time(a.startedAt)) && terminal.at >= time(a.startedAt)));
    if (!row || !Number.isFinite(time(row.startedAt)) || terminal.at < time(row.startedAt) || terminal.at < time(row.lastRunningAt ?? (row.status === 'running' ? row.updatedAt : row.startedAt)) || matched?.length !== 1 || terminals.filter(t => t.id === terminal.id).length !== 1) { result.unmatched++; continue; }
    const alreadyFailed=row.finishedAt&&row.status==='failed'&&row.exitCode===terminal.exitCode&&terminal.exitCode!==0;
    if(!alreadyFailed&&(row.finishedAt||!['running','unknown','notice'].includes(row.status))) {result.unmatched++;continue;}
    const recovered=!alreadyFailed&&(dryRun||await jobs.recoverTerminal(owner,{...row,at:terminal.at,exitCode:terminal.exitCode}));
    if(recovered){result.terminals++;row.finishedAt=new Date(terminal.at).toISOString();}
    if(!dryRun&&(recovered||alreadyFailed)&&isAuto(matched[0])){
      const item=matched[0], correction=item.status==='DONE'&&terminal.exitCode!==0;
      await ledger(owner,{action:correction?'correctAutoTerminal':'observe',project:item.project,goal:item.goal,id:item.id,version:item.version,attempt:item.attempt,instance:item.instance,reason:terminal.exitCode===0?'succeeded':'failed',bashId:terminal.id,boundReceipt:true});
    }
  }
  for (const messageId of new Set(thread.metadata.activePath)) {
    const messages = thread.messages.filter(m => m.id === messageId);
    if (messages.length !== 1) continue;
    const saved = messages[0];
    if (saved?.metadata?.source !== 'background-resume' || saved.metadata.automated !== true || saved.message?.role !== 'user' || !Array.isArray(saved.message.parts) || saved.message.parts.length !== 1 || saved.message.parts[0]?.type !== 'text') continue;
    const at = time(saved.createdAt);
    if (!Number.isFinite(at) || at > time(now)) continue;
    for (const {id,title,success} of shellNotices(saved.message.parts[0].text)) {
      if(launches.has(id)&&launches.get(id).replace(/\r\n/g,'\n').slice(0,80)!==title)continue;
      const rows = pending.filter(row => row.bashId === id && !row.finishedAt && ['running', 'unknown'].includes(row.status) && at >= time(row.startedAt));
      const row = rows.length === 1 && rows[0];
      const matched = row && items.filter(item => same(item, row) && item.role === 'main' && item.instance === owner && !item.attemptInvalidated && item.attempts?.some(a => a.attempt === row.attempt && a.version === row.version && a.trustedBinding === true && a.instance === owner && Number.isFinite(time(a.startedAt)) && at >= time(a.startedAt)));
      if (!matched || matched.length !== 1) { result.unmatched++; continue; }
      if (dryRun || await jobs.notice(owner, row)) { result.notices++; row.status = 'notice'; }
    }
  }
  if (!Array.isArray(runs)) return result;
  for (const run of runs) {
    if (run?.parentThreadId !== owner || !['completed', 'failed'].includes(run.state)) continue;
    const start = time(run.startedAt), end = time(run.updatedAt);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || end > time(now)) continue;
    const matches = items.filter(item => (version === undefined || item.version === version) && item.instance === run.id && !item.attemptInvalidated && (['RUNNING', 'WAITING'].includes(item.status) || item.status === 'UNKNOWN' && item.reason === 'task_output_error') && !item.observed && item.attempts?.some(a => a.attempt === item.attempt && a.version === item.version && a.instance === run.id && a.trustedBinding === true && Number.isFinite(time(a.dispatchedAt)) && Number.isFinite(time(a.startedAt)) && time(a.dispatchedAt) <= start && start <= time(a.startedAt) && time(a.startedAt) <= end));
    const bindings = items.flatMap(item => (item.attempts || []).filter(a => a.instance === run.id));
    const marker = run.flowAttempt ?? run.attempt;
    const markedBindings = typeof marker === 'string' ? bindings.filter(a => a.attempt === marker && a.trustedBinding === true) : [];
    if (matches.length !== 1 || (bindings.length !== 1 && (markedBindings.length !== 1 || marker !== matches[0].attempt)) || runs.filter(r => r?.id === run.id).length !== 1) { result.unmatched++; continue; }
    const item = matches[0];
    if (!receiptIdentityMatches(run, item, owner, true)) { result.unmatched++; continue; }
    if (dryRun) { result.observed++; continue; }
    const observed = await ledger(owner, { action: 'observe', project: item.project, goal: item.goal, id: item.id, attempt: item.attempt, version: item.version, instance: item.instance, reason: run.state === 'completed' ? 'succeeded' : 'failed', trustedTaskOutput: true });
    if (observed?.ok && !observed.duplicate) result.observed++;
  }
  return result;
}
