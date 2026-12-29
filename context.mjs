// Pure decisions only: the caller obtains and authenticates the proof independently.
// All five binding values must be canonical host-provided identifiers; changing any
// value or reconnecting requires a fresh proof. No filesystem or service is queried.
// proof: {hostAuthenticated, binding, proxyAvailable, services}. Each service
// needs {available:true, verified:true, id}; contextMode also needs independently
// verified executionRoot and indexRoot equal to binding.root. Boolean attestations
// are only as trustworthy as the host code that supplies them.
export function routeContext(binding, proof) {
  const keys = ['workspace', 'host', 'root', 'baseline', 'candidate'];
  const bound = proof?.hostAuthenticated === true && keys.every(key =>
    typeof binding?.[key] === 'string' && binding[key].length > 0 &&
    binding[key] === proof?.binding?.[key]);
  const service = name => {
    const item = proof?.services?.[name];
    return bound && item?.available === true && item?.verified === true &&
      typeof item.id === 'string' && item.id.trim().length > 0 &&
      (name !== 'contextMode' || (item.executionRoot === binding.root && item.indexRoot === binding.root));
  };
  return {
    fallback: 'native',
    services: { contextMode: service('contextMode'), billionContext: service('billionContext') },
    model: proof?.proxyAvailable === false ? 'unavailable' : 'unknown',
    providerChange: false,
  };
}

// References are relative, pre-redacted identifiers, not log text or URLs. Their
// existence, contents and provenance must be checked independently by the caller.
const reference = value => typeof value === 'string' && value.length <= 256 &&
  /^[A-Za-z0-9_./-]+$/.test(value) && !value.startsWith('/') &&
  value.split('/').every(part => part && part !== '.' && part !== '..');

const categories = new Set(['assertion', 'timeout', 'error', 'exception', 'crash', 'setup', 'teardown', 'other']);
const count = value => Number.isSafeInteger(value) && value >= 0;

// Input: {exitCode,total,passed,failed,skipped,truncated,source,failures,
// timedOut,filtered}; failure: {category,path,line}. Invalid data returns only
// {valid:false,approved:false}; valid summaries are never acceptance decisions.
// Up to 20 failures are returned; omittedFailures records the rest. The caller
// must redact references before calling and verify them against the original.
export function summarizeEvidence(input) {
  const invalid = { valid: false, approved: false };
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid;
  const { exitCode, total, passed, failed, skipped, truncated, source, failures, timedOut, filtered } = input;
  if (!Number.isSafeInteger(exitCode) || ![total, passed, failed, skipped].every(count) ||
      passed + failed + skipped !== total || (exitCode === 0 && (failed > 0 || timedOut === true)) ||
      typeof truncated !== 'boolean' || typeof timedOut !== 'boolean' || typeof filtered !== 'boolean' ||
      !reference(source) || !Array.isArray(failures) || failures.length > failed || failures.length > 10000 ||
      !failures.every(item => item && typeof item === 'object' && categories.has(item.category) &&
        reference(item.path) && Number.isSafeInteger(item.line) && item.line > 0)) return invalid;
  return {
    valid: true, approved: false, exitCode, total, passed, failed, skipped, truncated, source,
    categories: failures.reduce((counts,{category})=>{counts[category]=(counts[category]??0)+1;return counts;},{}),
    failures: failures.slice(0, 20).map(({ category, path, line }) => ({ category, path, line })),
    omittedFailures: failures.length - Math.min(failures.length, 20), missingFailures: failed - failures.length,
    timedOut, filtered, sourceVerified: false, cost: null, duration: null,
  };
}
