import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const relevant = new Map([
  ['src/app/page.tsx', '/'],
  ['src/app/layout.tsx', '/'],
  ['src/app/roadmap/page.tsx', '/roadmap'],
  ['src/lib/roadmap/content.ts', '/roadmap'],
  ['src/lib/roadmap/published.ts', '/roadmap'],
]);

function changedPaths(base, head) {
  const output = execFileSync('git', ['diff', '--name-status', '--no-renames', base, head, '--', ...relevant.keys()], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const paths = new Set();
  for (const line of output.split('\n')) {
    if (!line) continue;
    const [status, file] = line.split('\t');
    const path = relevant.get(file);
    if (path && ['A', 'M', 'D'].includes(status)) paths.add(path);
  }
  return [...paths];
}

export default {
  async onSuccess() {
    // Only notify after a published production deploy. No local build or preview calls.
    if (process.env.NETLIFY !== 'true' || process.env.CONTEXT !== 'production') return;
    const base = process.env.CACHED_COMMIT_REF;
    const head = process.env.COMMIT_REF;
    const token = process.env.INDEXNOW_DEPLOY_TOKEN;
    if (!base || !head || base === head || !token) return;
    let paths;
    try { paths = changedPaths(base, head); }
    catch { console.info('[indexnow-deploy] skipped: commit comparison unavailable'); return; }
    if (!paths.length) return;

    const eventId = `deploy-${createHash('sha256').update(`${base}:${head}`).digest('hex').slice(0, 32)}`;
    try {
      const response = await fetch('https://aiearn.chat/api/admin/indexnow', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ action: 'deploy_changes', eventId, paths }),
        signal: AbortSignal.timeout(8000),
      });
      console.info('[indexnow-deploy]', { result: response.ok ? 'accepted' : 'rejected', status: response.status, count: paths.length });
    } catch {
      // The deploy is already live; notification failure must not change deploy status.
      console.info('[indexnow-deploy]', { result: 'failed', code: 'NOTIFICATION_UNAVAILABLE', count: paths.length });
    }
  },
};
