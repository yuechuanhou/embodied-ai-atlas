import {importPKCS8, SignJWT} from 'jose';
import {ApiError, canonical, epoch, exactKeys, hex40, record, readText, requireValue, sha256} from './common.js';
import {PUBLIC_REPOSITORY, REQUIRED_PUBLIC_CHECKS, publicationFiles} from './publication-projection.js';

// Publication recovery requires PR.merge_commit_sha, removed in API 2026-03-10.
// Keep this supported schema until recovery has another verified merge identifier.
// https://docs.github.com/en/rest/about-the-rest-api/breaking-changes
const GITHUB_API_VERSION = '2022-11-28';
const numeric = value => typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
export function publicationConfiguration(env) {
  if (!env.PUBLICATION_CONFIG) return null;
  let c; try {c = JSON.parse(env.PUBLICATION_CONFIG);} catch {throw new ApiError(503, 'publication_configuration_invalid');}
  requireValue(record(c), 503, 'publication_configuration_invalid');
  if (c.enabled === false) return null;
  const keys = ['enabled', 'repository', 'repository_id', 'owner_id', 'app_id', 'installation_id'];
  requireValue(exactKeys(c, keys) && Object.keys(c).length === keys.length && c.enabled === true && c.repository === PUBLIC_REPOSITORY &&
    c.repository_id === '1464728578' && c.owner_id === '115120514' && ['app_id','installation_id'].every(key => numeric(c[key])) &&
    typeof env.PUBLICATION_APP_PRIVATE_KEY === 'string' && env.PUBLICATION_APP_PRIVATE_KEY.startsWith('-----BEGIN PRIVATE KEY-----'), 503, 'publication_configuration_invalid');
  return c;
}
const encode = value => btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join(''));
const decode = value => new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(atob(value.replace(/\s/g, '')), ch => ch.charCodeAt(0)));

export function createPublicationGitHub(fetchImpl = fetch) {
  const tokens = new Map();
  async function raw(path, token, method = 'GET', body, missing = false) {
    let response;
    try {response = await fetchImpl('https://api.github.com' + path, {method, redirect: 'manual', signal: AbortSignal.timeout(12000),
      headers: {Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': GITHUB_API_VERSION,
        'User-Agent': 'Orbit-Atlas-publication', ...(method === 'GET' ? {'Cache-Control': 'no-cache'} : {}), ...(body ? {'Content-Type': 'application/json'} : {})}, ...(body ? {body: JSON.stringify(body)} : {})});}
    catch {throw new ApiError(503, method === 'GET' ? 'publication_github_unavailable' : 'publication_outcome_unknown');}
    if (missing && response.status === 404) return null;
    requireValue(response.ok, 503, method === 'GET' ? 'publication_github_unavailable' : 'publication_write_rejected');
    try {return JSON.parse(await readText(response, 1000000));}
    catch {throw new ApiError(503, method === 'GET' ? 'publication_github_unavailable' : 'publication_outcome_unknown');}
  }
  async function client(env, c) {
    const key = await sha256(canonical(c) + env.PUBLICATION_APP_PRIVATE_KEY);
    let saved = tokens.get(key);
    if (!saved || saved.until < epoch() + 60) {
      const signing = await importPKCS8(env.PUBLICATION_APP_PRIVATE_KEY, 'RS256');
      const jwt = await new SignJWT({}).setProtectedHeader({alg: 'RS256'}).setIssuer(c.app_id).setIssuedAt(epoch() - 30).setExpirationTime(epoch() + 480).sign(signing);
      const value = await raw('/app/installations/' + c.installation_id + '/access_tokens', jwt, 'POST',
        {repository_ids: [Number(c.repository_id)], permissions: {contents: 'write', pull_requests: 'write', actions: 'read'}});
      requireValue(typeof value.token === 'string' && value.token.length >= 10 && Date.parse(value.expires_at) > Date.now() + 60000, 503, 'publication_github_unavailable');
      saved = {token: value.token, until: Date.parse(value.expires_at) / 1000};
      if (tokens.size > 2) tokens.clear(); tokens.set(key, saved);
    }
    const api = (suffix, method = 'GET', body, missing = false) => raw('/repos/' + PUBLIC_REPOSITORY + suffix, saved.token, method, body, missing);
    const repo = await api('');
    requireValue(repo.full_name === PUBLIC_REPOSITORY && repo.private === false && String(repo.id) === c.repository_id &&
      String(repo.owner?.id) === c.owner_id && repo.default_branch === 'main', 503, 'publication_repository_mismatch');
    return api;
  }
  return {
    async connect(env, c) {
      const api = await client(env, c);
      // Commit-addressed objects are immutable. Reuse their verification only
      // within this connection; live refs, PR state and CI are always reread.
      const verifiedHeads = new Set();
      async function branch(name) {const r = await api('/git/ref/heads/' + name, 'GET', undefined, true); return r?.object?.sha || null;}
      async function verifyHead(p, head) {
        requireValue(hex40(head) && head !== p.base_commit, 409, 'publication_head_mismatch');
        const key = canonical({head, base: p.base_commit, parent: p.sync_parent || null, message: p.commit_message,
          files: publicationFiles(p).map(({path,before_sha256,after_sha256}) => ({path,before_sha256,after_sha256}))});
        if (verifiedHeads.has(key)) return;
        const commit = await api('/commits/' + head);
        if (p.sync_parent) {
          requireValue(commit.sha === head && commit.parents?.length === 2 && commit.parents[0].sha === p.sync_parent &&
            commit.parents[1].sha === p.base_commit, 409, 'publication_head_mismatch');
          const delta = await api('/compare/' + p.base_commit + '...' + head);
          requireValue(exactChanges(delta.files, p),
            409, 'publication_head_mismatch');
        } else requireValue(commit.sha === head && commit.parents?.length === 1 && commit.parents[0].sha === p.base_commit &&
          commit.commit?.message === p.commit_message && exactChanges(commit.files, p), 409, 'publication_head_mismatch');
        for (const expected of publicationFiles(p)) await verifyFile(expected, head, 'publication_head_mismatch');
        verifiedHeads.add(key);
      }
      function exactChanges(files, p) {
        const expected = publicationFiles(p);
        return Array.isArray(files) && files.length === expected.length && new Set(files.map(f => f.filename)).size === files.length &&
          expected.every(e => files.some(f => f.filename === e.path && f.status === (e.before_sha256 === null ? 'added' : 'modified')));
      }
      async function verifyFile(expected, revision, code) {
        const file = await api('/contents/' + expected.path + '?ref=' + revision);
        requireValue(file.type === 'file' && file.path === expected.path && file.encoding === 'base64' && typeof file.content === 'string' &&
          await sha256(decode(file.content)) === expected.after_sha256, 409, code);
      }
      function verifyPR(pr, p, head) {
        requireValue(Number.isSafeInteger(pr.number) && pr.number > 0 && pr.head?.sha === head && pr.head.ref === p.branch &&
          String(pr.head.repo?.id) === c.repository_id && pr.base?.ref === 'main' && String(pr.base.repo?.id) === c.repository_id &&
          pr.title === p.title && pr.body === p.body && pr.html_url === 'https://github.com/' + PUBLIC_REPOSITORY + '/pull/' + pr.number,
        409, 'publication_pr_mismatch');
        return {number: pr.number, url: pr.html_url, state: pr.state, merged: !!pr.merged, head};
      }
      async function merged(p, saved) {
        const pr = await api('/pulls/' + saved.number), view = verifyPR(pr, p, saved.head);
        if (!view.merged) return null;
        requireValue(hex40(pr.merge_commit_sha), 409, 'publication_merge_revision_invalid');
        // Fixed Git objects identify the entire tree without relying on rendered merge diffs.
        const commit = await api('/git/commits/' + pr.merge_commit_sha);
        requireValue(commit.sha === pr.merge_commit_sha && commit.parents?.length === 2 &&
          commit.parents[0].sha === p.base_commit && commit.parents[1].sha === saved.head,
          409, 'publication_merge_parents_mismatch');
        const head = await api('/git/commits/' + saved.head);
        requireValue(head.sha === saved.head && hex40(head.tree?.sha) && commit.tree?.sha === head.tree.sha,
          409, 'publication_merge_tree_mismatch');
        await verifyHead(p, saved.head);
        for (const file of publicationFiles(p)) await verifyFile(file, pr.merge_commit_sha, 'publication_merge_content_mismatch');
        return pr.merge_commit_sha;
      }
      return {
        async main() {const r = await api('/branches/main'); requireValue(hex40(r.commit?.sha), 503, 'publication_github_unavailable'); return r.commit.sha;},
        branch,
        async containsRevision(mergedRevision, publishedRevision) {
          requireValue(hex40(mergedRevision) && hex40(publishedRevision), 409, 'publication_merge_revision_invalid');
          if (mergedRevision === publishedRevision) return true;
          const comparison = await api('/compare/' + mergedRevision + '...' + publishedRevision);
          return comparison.status === 'ahead' && comparison.base_commit?.sha === mergedRevision &&
            comparison.merge_base_commit?.sha === mergedRevision;
        },
        async before(p) {
          if (p.files) {
            for (const expected of p.files) {
              const file = await api('/contents/' + expected.path + '?ref=' + p.base_commit, 'GET', undefined, true);
              if (expected.before_sha256 === null) requireValue(file === null, 409, 'publication_before_changed');
              else requireValue(file?.type === 'file' && file.path === expected.path && file.encoding === 'base64' && typeof file.content === 'string' &&
                await sha256(decode(file.content)) === expected.before_sha256, 409, 'publication_before_changed');
            }
            const commit = await api('/git/commits/' + p.base_commit);
            requireValue(commit.sha === p.base_commit && hex40(commit.tree?.sha), 409, 'publication_before_changed');
            return commit.tree.sha;
          }
          const file = await api('/contents/' + p.file.path + '?ref=' + p.base_commit);
          requireValue(file.type === 'file' && file.path === p.file.path && hex40(file.sha) && file.encoding === 'base64' &&
            typeof file.content === 'string' && await sha256(decode(file.content)) === p.file.before_sha256, 409, 'publication_before_changed');
          return file.sha;
        },
        async createBranch(p) {const r = await api('/git/refs', 'POST', {ref: 'refs/heads/' + p.branch, sha: p.base_commit});
          requireValue(r.ref === 'refs/heads/' + p.branch && r.object?.sha === p.base_commit, 503, 'publication_outcome_unknown');},
        async commit(p, beforeSha, guard) {
          if (p.files) {
            const tree = [];
            for (const file of p.files) {
              if (guard) await guard();
              const blob = await api('/git/blobs', 'POST', {content: encode(file.after_utf8), encoding: 'base64'});
              requireValue(hex40(blob.sha), 503, 'publication_outcome_unknown');
              tree.push({path: file.path, mode: '100644', type: 'blob', sha: blob.sha});
            }
            if (guard) await guard();
            const createdTree = await api('/git/trees', 'POST', {base_tree: beforeSha, tree});
            requireValue(hex40(createdTree.sha), 503, 'publication_outcome_unknown');
            if (guard) await guard();
            const commit = await api('/git/commits', 'POST', {message: p.commit_message, tree: createdTree.sha, parents: [p.base_commit]});
            requireValue(hex40(commit.sha), 503, 'publication_outcome_unknown');
            await verifyHead(p, commit.sha);
            if (guard) await guard();
            requireValue(await this.main() === p.base_commit && await branch(p.branch) === p.base_commit, 409, 'publication_basis_changed');
            const moved = await api('/git/refs/heads/' + p.branch, 'PATCH', {sha: commit.sha, force: false});
            requireValue(moved.object?.sha === commit.sha, 503, 'publication_outcome_unknown');
            return commit.sha;
          }
          const r = await api('/contents/' + p.file.path, 'PUT', {branch: p.branch, sha: beforeSha, content: encode(p.file.after_utf8), message: p.commit_message});
          requireValue(hex40(r.commit?.sha), 503, 'publication_outcome_unknown'); await verifyHead(p, r.commit.sha); return r.commit.sha;
        },
        async renewalHead(previous, saved, target, rulePaths) {
          const original = previous.sync_parent || saved.head;
          const originalBase = JSON.parse(previous.commit_message.split('Atlas-Publication: ')[1]).base_commit;
          await verifyHead({...previous, base_commit: originalBase, sync_parent: null}, original);
          requireValue(await this.main() === target.base_commit, 409, 'publication_basis_changed');
          const head = await branch(previous.branch);
          const pr = await api('/pulls/' + saved.number);
          const view = verifyPR(pr, previous, head);
          // An open PR can retain its earlier base SHA until its branch is synchronized.
          // The live main ref above and exact content checks below bind the renewal.
          requireValue(view.state === 'open' && !view.merged && !pr.draft,
            409, 'publication_pr_mismatch');
          if (target.base_commit !== originalBase) {
            const comparison = await api('/compare/' + originalBase + '...' + target.base_commit);
            requireValue(comparison.status === 'ahead' && Array.isArray(comparison.files) && comparison.files.length < 300 &&
              comparison.files.every(file => [file.filename, file.previous_filename].filter(Boolean).every(name =>
                !rulePaths.includes(name) || name === 'agent/publication_gate.py')), 409, 'publication_basis_changed');
            if (head === original) {
              await this.before(target);
              return {...view, sync_required: true};
            }
            target.sync_parent = original;
          }
          requireValue(target.sync_parent || head === original, 409, 'publication_head_changed');
          await verifyHead(target, head);
          await this.before(target);
          return view;
        },
        async synchronizePR(pr, base) {
          requireValue(await this.main() === base, 409, 'publication_basis_changed');
          await api('/pulls/' + pr.number + '/update-branch', 'PUT', {expected_head_sha: pr.head});
        },
        verifyHead,
        merged,
        async merge(p, saved, guard) {
          const status = await this.status(p, saved);
          requireValue(status.checks === 'passed' && await this.main() === p.base_commit, 409, 'publication_merge_not_ready');
          const pr = await api('/pulls/' + saved.number);
          verifyPR(pr, p, saved.head);
          requireValue(pr.base.sha === p.base_commit && pr.mergeable === true && pr.mergeable_state === 'clean' && pr.draft === false,
            409, 'publication_merge_not_ready');
          // No bypass, rebase, ref update or merge queue. GitHub enforces the
          // live branch rules; the head SHA also closes the head-update race.
          if (guard) await guard();
          requireValue(await this.main() === p.base_commit, 409, 'publication_basis_changed');
          const result = await api('/pulls/' + saved.number + '/merge', 'PUT', {sha: saved.head, merge_method: 'merge'});
          requireValue(result.merged === true && hex40(result.sha), 503, 'publication_outcome_unknown');
          const actual = await merged(p, saved);
          requireValue(actual === result.sha, 409, 'publication_merge_mismatch');
          return actual;
        },
        async open(p, head) {return verifyPR(await api('/pulls', 'POST', {head: p.branch, base: 'main', title: p.title, body: p.body, draft: false}), p, head);},
        async find(p, head) {const list = await api('/pulls?state=all&head=' + encodeURIComponent('yuechuanhou:' + p.branch) + '&per_page=100');
          requireValue(Array.isArray(list) && list.length <= 1, 409, 'publication_pr_ambiguous');
          return list.length ? verifyPR(list[0], p, head) : null;},
        async status(p, saved) {
          const currentHead = await branch(p.branch); requireValue(currentHead === saved.head, 409, 'publication_head_changed');
          await verifyHead(p, saved.head);
          const pr = await api('/pulls/' + saved.number), view = verifyPR(pr, p, saved.head);
          if (view.merged) return {...view, checks: 'merged_externally', merge_allowed: false};
          if (view.state !== 'open') return {...view, checks: 'closed', merge_allowed: false};
          if (await this.main() !== p.base_commit) return {...view, checks: 'base_changed', merge_allowed: false};
          const runs = await api('/actions/runs?event=pull_request&head_sha=' + saved.head + '&per_page=100');
          requireValue(Array.isArray(runs.workflow_runs) && runs.total_count <= 100, 503, 'publication_github_unavailable');
          const matches = runs.workflow_runs.filter(run => run.path === '.github/workflows/check.yml' && run.event === 'pull_request' &&
            run.head_sha === saved.head && run.head_branch === p.branch && String(run.head_repository?.id) === c.repository_id &&
            run.pull_requests?.some(item => item.number === saved.number));
          matches.sort((a, b) => b.id - a.id); const run = matches[0];
          if (!run) return {...view, checks: 'awaiting_ci', merge_allowed: false};
          if (run.status !== 'completed') return {...view, checks: 'pending', merge_allowed: false};
          if (run.conclusion !== 'success') return {...view, checks: 'failed', merge_allowed: false};
          const jobs = await api('/actions/runs/' + run.id + '/jobs?filter=latest&per_page=100');
          requireValue(Array.isArray(jobs.jobs) && jobs.total_count <= 100, 503, 'publication_github_unavailable');
          const passed = REQUIRED_PUBLIC_CHECKS.every(name => {const found = jobs.jobs.filter(job => job.name === name);
            return found.length === 1 && found[0].status === 'completed' && found[0].conclusion === 'success' && found[0].head_sha === saved.head;});
          return {...view, checks: passed ? 'passed' : 'failed', run_id: String(run.id), merge_allowed: false};
        },
      };
    },
  };
}
