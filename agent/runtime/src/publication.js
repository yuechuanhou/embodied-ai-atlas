import {confirmRenewal, reviewRenewal} from './publication-renewal.js';
import {ApiError, canonical, epoch, exactKeys, json, readJSONRequest, requireValue, sha256, uid} from './common.js';
import {proposalDetail} from './proposal-preparation.js';
import {candidateDetail, candidateFor} from './candidate-review.js';
import {publicProjection, publicationFiles} from './publication-projection.js';
import {selectedMaterial} from './candidate-selection.js';
import {createPublicationGitHub, publicationConfiguration} from './publication-github.js';

const binding = proposal => ({version: proposal.proposal_version, patch_digest: proposal.patch_digest});
const jobKey = (owner, p) => sha256('open_public_pr:' + owner + ':' + p.proposal_id + ':' + p.proposal_version + ':' + p.patch_digest);
const parse = row => ({...row, input: JSON.parse(row.input_json), result: JSON.parse(row.result_json)});

export function createPublication({fetchImpl = fetch, synchronize, github = createPublicationGitHub(fetchImpl)} = {}) {
  const syncRow = db => db.prepare('SELECT * FROM runtime_sync WHERE id=1').first();
  async function context(env, owner, id, version, force) {
    const snapshot = await synchronize(env, force), sync = await syncRow(env.DB);
    const detail = await proposalDetail(env.DB, owner, id, version, snapshot, sync);
    const latest = await env.DB.prepare('SELECT MAX(proposal_version) AS n FROM proposal_versions WHERE proposal_id=? AND owner_id=?').bind(id, owner).first();
    detail.stale ||= latest.n !== version;
    return {snapshot, detail};
  }
  async function rowFor(db, owner, proposal) {
    const row = await db.prepare("SELECT * FROM jobs WHERE owner_id=? AND kind='publish' AND idempotency_key=?").bind(owner, await jobKey(owner, proposal)).first();
    return row ? parse(row) : null;
  }
  async function save(db, row, result, {status = row.status, milestone = row.milestone, error = null} = {}) {
    const saved = await db.prepare('UPDATE jobs SET result_json=?,status=?,milestone=?,error_code=?,updated_at=? WHERE id=? AND owner_id=? AND version=? RETURNING *')
      .bind(canonical(result), status, milestone, error, epoch(), row.id, row.owner_id, row.version).first();
    requireValue(saved, 409, 'publication_task_changed'); return parse(saved);
  }
  async function allowed(env, owner, proposal, row, c) {
    const review = JSON.parse(proposal.publication.review_note), now = epoch();
    // The proposal was integrity-checked at entry and versions are immutable.
    // Recheck every mutable prerequisite in one query before each remote write,
    // rather than rereading the complete snapshot and proposal for each blob.
    const approval = await env.DB.prepare(`SELECT a.*,j.version AS job_version,j.status AS job_status,
      (EXISTS(SELECT 1 FROM proposal_versions p WHERE p.proposal_id=? AND p.owner_id=? AND p.proposal_version=? AND p.patch_digest=?)
       AND NOT EXISTS(SELECT 1 FROM proposal_versions p WHERE p.proposal_id=? AND p.owner_id=? AND p.proposal_version>?)
       AND EXISTS(SELECT 1 FROM knowledge_candidates k WHERE k.id=? AND k.owner_id=? AND k.version=? AND k.status='ready' AND COALESCE(json_extract(k.placement_json,'$.held_through_version'),0)<a.proposal_version)
       AND EXISTS(SELECT 1 FROM runtime_sync s WHERE s.id=1 AND s.repo_head=? AND s.published_revision=? AND s.checked_at>=? AND s.error_code IS NULL AND s.lock_token IS NULL)
       AND EXISTS(SELECT 1 FROM knowledge_snapshots s WHERE s.status='active' AND s.revision=? AND s.contract_digest=?)) AS basis_current
      FROM jobs j LEFT JOIN approvals a ON a.id=j.approval_id AND a.owner_id=j.owner_id
      WHERE j.id=? AND j.owner_id=? AND j.approval_id=?`)
      .bind(proposal.proposal_id, owner, proposal.proposal_version, proposal.patch_digest,
        proposal.proposal_id, owner, proposal.proposal_version, review.candidate_id, owner, review.candidate_version,
        proposal.base_commit, proposal.base_commit, now - 60, proposal.base_commit, proposal.contract_digest,
        row.id, owner, row.approval_id).first();
    requireValue(approval?.basis_current === 1 && proposal.patch_digest === row.input.patch_digest &&
      row.input.configuration_digest === await sha256(canonical(c)), 409, 'publication_basis_changed');
    requireValue(approval && approval.revoked_at === null && approval.created_at <= epoch() && approval.expires_at > epoch() &&
      approval.proposal_id === proposal.proposal_id && approval.proposal_version === proposal.proposal_version &&
      approval.patch_digest === proposal.patch_digest && approval.base_commit === proposal.base_commit &&
      approval.contract_digest === proposal.contract_digest && approval.release_scope === proposal.publication.release_scope && approval.release_scope === (row.input.release_scope || 'open_pr'), 409, 'publication_approval_expired');
    requireValue(approval.job_version === row.version && approval.job_status === 'running', 409, 'publication_task_changed');
  }
  async function execute(env, c, owner, proposal, initial) {
    let row = initial;
    const claimed = await env.DB.prepare("UPDATE jobs SET status='running',version=version+1,attempts=attempts+1,updated_at=? WHERE id=? AND owner_id=? AND version=? AND status IN ('queued','waiting_owner','blocked') RETURNING *")
      .bind(epoch(), row.id, owner, row.version).first();
    if (!claimed) return;
    row = parse(claimed);
    try {
      const api = await github.connect(env, c), p = row.input.public;
      async function write(action, nextPhase, call) {
        await allowed(env, owner, proposal, row, c);
        requireValue(await api.main() === p.base_commit, 409, 'publication_basis_changed');
        row = await save(env.DB, row, {...row.result, pending_action: action});
        const value = await call();
        row = await save(env.DB, row, {...row.result, phase: nextPhase, pending_action: null,
          ...(nextPhase === 'commit_created' ? {head: value} : {}), ...(nextPhase === 'pr_open' ? {pr: value} : {})});
      }
      if (row.result.phase === 'approved') {
        requireValue(await api.branch(p.branch) === null, 409, 'publication_branch_exists');
        const beforeSha = await api.before(p);
        row = await save(env.DB, row, {...row.result, before_blob_sha: beforeSha});
        await write('branch', 'branch_created', () => api.createBranch(p));
      }
      if (row.result.phase === 'branch_created') {
        requireValue(await api.branch(p.branch) === p.base_commit, 409, 'publication_head_changed');
        await write('commit', 'commit_created', () => api.commit(p, row.result.before_blob_sha, () => allowed(env, owner, proposal, row, c)));
      }
      if (row.result.phase === 'commit_created') {
        requireValue(await api.branch(p.branch) === row.result.head, 409, 'publication_head_changed');
        await api.verifyHead(p, row.result.head);
        const existing = await api.find(p, row.result.head);
        if (existing) row = await save(env.DB, row, {...row.result, phase: 'pr_open', pending_action: null, pr: existing});
        else await write('pr', 'pr_open', () => api.open(p, row.result.head));
      }
      if (row.result.phase === 'pr_open') {
        await save(env.DB, row, row.result, {status: 'succeeded', milestone: 'pr_open'});
      }
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'publication_outcome_unknown';
      // Retain the pending action even after an HTTP rejection. Reconciliation
      // is read-only; absence alone cannot prove a remote write never happened.
      await save(env.DB, row, row.result, {status: 'blocked', error: code}).catch(() => {});
    }
  }
  async function deployment(env, row) {
    const snapshot = await synchronize(env, true), sync = await syncRow(env.DB), revision = row.result.merge_sha;
    if (sync.error_code) return {row, state: 'deploying'};
    if (!snapshot || snapshot.revision !== sync.repo_head || sync.published_revision !== sync.repo_head)
      return {row, state: 'deploying'};
    if (snapshot.revision !== revision) {
      const config = publicationConfiguration(env);
      if (!config || row.input.configuration_digest !== await sha256(canonical(config))) return {row, state: 'configuration_changed'};
      const api = await github.connect(env, config);
      if (!await api.containsRevision(revision, snapshot.revision)) return {row, state: 'deployment_changed'};
    }
    const target = snapshot.articles.find(a => 'content/' + a.file === row.input.public.file.path);
    requireValue(target?.content_digest === row.input.public.file.after_sha256, 409, 'publication_index_mismatch');
    for (const file of publicationFiles(row.input.public).filter(f => f.path.endsWith('.json'))) {
      const actual = snapshot.proposal_context?.[file.path];
      requireValue(typeof actual === 'string' && await sha256(actual) === file.after_sha256, 409, 'publication_index_mismatch');
    }
    row = await save(env.DB, row, {...row.result, phase: 'indexed', published_revision: snapshot.revision}, {status: 'succeeded', milestone: 'indexed'});
    return {row, state: 'published'};
  }
  async function release(env, c, initial, api) {
    let row = initial;
    const claimed = await env.DB.prepare("UPDATE jobs SET status='running',version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=? AND status='succeeded' RETURNING *")
      .bind(epoch(), row.id, row.owner_id, row.version).first();
    if (!claimed) return {row, state: 'creating'};
    row = parse(claimed);
    try {
      const {detail} = await context(env, row.owner_id, row.input.proposal_id, row.input.version, true);
      await allowed(env, row.owner_id, detail.proposal, row, c);
      requireValue(row.input.release_scope === 'merge_and_deploy', 409, 'publication_release_scope_required');
      row = await save(env.DB, row, {...row.result, pending_action: 'merge'});
      const revision = await api.merge(row.input.public, row.result.pr, () => allowed(env, row.owner_id, detail.proposal, row, c));
      row = await save(env.DB, row, {...row.result, phase: 'merged', merge_sha: revision, pending_action: null}, {status: 'succeeded', milestone: 'merged'});
      return await deployment(env, row);
    } catch (error) {
      const code = error instanceof ApiError ? error.code : 'publication_outcome_unknown';
      const result = code === 'publication_merge_not_ready' ? {...row.result, pending_action: null} : row.result;
      row = await save(env.DB, row, result, {status: code === 'publication_merge_not_ready' ? 'succeeded' : 'blocked', error: code});
      return {row, state: row.result.pending_action ? 'outcome_unknown' : code};
    }
  }
  async function refresh(env, c, row) {
    if (!c || row.input.configuration_digest !== await sha256(canonical(c))) return {row, state: 'configuration_changed'};
    if (row.status === 'running' && row.updated_at > epoch() - 120) return {row, state: 'creating'};
    try {
      const api = await github.connect(env, c), p = row.input.public;
      if (row.result.phase === 'indexed') return {row, state: 'published'};
      if (row.result.phase === 'merged') return await deployment(env, row);
      if (row.result.pending_action === 'merge') {
        const revision = await api.merged(p, row.result.pr);
        if (!revision) return {row, state: 'outcome_unknown'};
        const adopted = await env.DB.prepare("UPDATE jobs SET result_json=?,status='succeeded',milestone='merged',error_code=NULL,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=? RETURNING *")
          .bind(canonical({...row.result, phase: 'merged', merge_sha: revision, pending_action: null}), epoch(), row.id, row.owner_id, row.version).first();
        requireValue(adopted, 409, 'publication_task_changed');
        return await deployment(env, parse(adopted));
      }
      if (row.result.pending_action) {
        const head = await api.branch(p.branch); let result = row.result;
        if (result.pending_action === 'branch' && head === p.base_commit) result = {...result, phase: 'branch_created', pending_action: null};
        else if (result.pending_action === 'commit' && head && head !== p.base_commit) {
          await api.verifyHead(p, head); result = {...result, phase: 'commit_created', pending_action: null, head};
        } else if (result.pending_action === 'pr' && head === result.head) {
          await api.verifyHead(p, head); const pr = await api.find(p, head);
          if (pr) result = {...result, phase: 'pr_open', pending_action: null, pr};
        }
        if (result.pending_action) return {row, state: 'outcome_unknown'};
        // A version increment prevents a terminated/late writer resuming the old lease.
        const adopted = await env.DB.prepare("UPDATE jobs SET result_json=?,status=?,milestone=?,error_code=NULL,version=version+1,updated_at=? WHERE id=? AND owner_id=? AND version=? RETURNING *")
          .bind(canonical(result), result.pr ? 'succeeded' : 'waiting_owner', result.pr ? 'pr_open' : 'approved', epoch(), row.id, row.owner_id, row.version).first();
        requireValue(adopted, 409, 'publication_task_changed'); row = parse(adopted);
      }
      if (row.result.pr) {
        const pr = await api.status(p, row.result.pr);
        row = await save(env.DB, row, {...row.result, pr}, {status: 'succeeded', milestone: pr.checks === 'passed' ? 'checks_passed' : 'pr_open', error: ['failed','closed','base_changed'].includes(pr.checks) ? 'publication_' + pr.checks : null});
        if (pr.checks === 'passed' && row.input.release_scope === 'merge_and_deploy') return await release(env, c, row, api);
        return {row, state: pr.checks};
      }
      return {row, state: row.error_code || (row.status === 'running' ? 'outcome_unknown' : 'awaiting_resume')};
    } catch (error) {
      const state = error instanceof ApiError ? error.code : 'publication_github_unavailable';
      if (row.result.pending_action === 'merge' || row.result.phase === 'merged')
        row = await save(env.DB, row, row.result, {status: 'blocked', error: state}).catch(() => row);
      return {row, state};
    }
  }
  async function read(env, owner, id, version, {force = false, refreshRemote = true} = {}) {
    const {snapshot, detail} = await context(env, owner, id, version, force);
    let config = null, configurationError = null;
    try {config = publicationConfiguration(env);} catch {configurationError = 'publication_configuration_invalid';}
    let preview = !detail.stale ? await publicProjection(detail, snapshot) : null;
    let renewal = null;
    let row = await rowFor(env.DB, owner, detail.proposal), state = configurationError || (config ? 'private_review' : 'not_configured');
    if (row) {
      if (row.input.renewal_digest && !detail.stale) preview = row.input.public;
      const approval = row.input.release_scope === 'merge_and_deploy' && row.result.phase === 'pr_open' && !row.result.pending_action &&
        await env.DB.prepare('SELECT revoked_at,expires_at FROM approvals WHERE id=? AND owner_id=?').bind(row.approval_id, owner).first();
      if (config && approval && approval.revoked_at === null && approval.expires_at <= epoch()) {
        try {
          const api = await github.connect(env, config);
          const review = await reviewRenewal(env.DB, owner, row, detail, snapshot, config, api);
          preview = review.target;
          renewal = {digest: review.digest, base: review.next.base_commit, head: review.pr.head, sync_required: !!review.pr.sync_required};
          state = renewal.sync_required ? 'renewal_sync_required' : 'renewal_required';
        } catch (error) {state = error instanceof ApiError ? error.code : 'publication_github_unavailable';}
      } else if (refreshRemote) ({row, state} = await refresh(env, config, row));
      else state = row.result.pr ? 'pending' : row.error_code || 'creating';
    }
    let resumable = false;
    if (row && !detail.stale && !row.result.pr && !row.result.pending_action && row.status !== 'running' && config &&
      row.input.configuration_digest === await sha256(canonical(config))) {
      const a = await env.DB.prepare('SELECT expires_at,revoked_at FROM approvals WHERE id=? AND owner_id=?').bind(row.approval_id, owner).first();
      resumable = !!a && a.revoked_at === null && a.expires_at > epoch();
    }
    return {enabled: !!config, status: state, stale: detail.stale && !renewal && !['published','deploying'].includes(state), preview, renewal,
      binding: binding(detail.proposal), release_scope: detail.proposal.publication.release_scope, resume_available: resumable, merge_available: false,
      ...(row ? {merge_revision: row.result.merge_sha || null, published_revision: row.result.published_revision || null, job_id: row.id, phase: row.result.phase, pr: row.result.pr || null, error_code: row.error_code} : {})};
  }
  async function start(env, owner, id, body) {
    const fields = ['version','patch_digest','public_digest','technical_reviewed','editorial_reviewed','content_confirmed','public_scope_confirmed','resume','release_scope'];
    requireValue(exactKeys(body, fields) && Number.isSafeInteger(body.version) && body.version > 0 &&
      (body.content_confirmed === true || body.technical_reviewed === true && body.editorial_reviewed === true) && body.public_scope_confirmed === true &&
      (body.resume === undefined || typeof body.resume === 'boolean'), 400, 'publication_review_required');
    const c = publicationConfiguration(env); requireValue(c, 409, 'publication_not_configured');
    const {snapshot, detail} = await context(env, owner, id, body.version, true), proposal = detail.proposal;
    requireValue(!detail.stale && proposal.patch_digest === body.patch_digest, 409, 'publication_basis_changed');
    requireValue((body.release_scope || 'open_pr') === proposal.publication.release_scope, 400, 'publication_release_scope_required');
    const preview = await publicProjection(detail, snapshot);
    requireValue(preview.public_digest === body.public_digest, 409, 'publication_scope_changed');
    let row = await rowFor(env.DB, owner, proposal);
    if (row) {
      if (body.resume === true) {
        requireValue(!row.result.pending_action && !row.result.pr && row.status !== 'running', 409, 'publication_reconcile_required');
        await execute(env, c, owner, proposal, row);
      }
      return read(env, owner, id, body.version);
    }
    requireValue(!body.resume, 409, 'publication_task_not_found');
    const candidate = await candidateFor(env.DB, detail.review.candidate_id, owner);
    const reviewed = await candidateDetail(env.DB, candidate, snapshot);
    if (proposal.material_selection) requireValue(canonical(await selectedMaterial(candidate, snapshot)) === canonical(proposal.material_selection), 409, 'proposal_content_required');
    else requireValue(reviewed.candidate.placement_view.review_is_current && reviewed.evidence && candidate.status === 'ready', 409, 'proposal_evidence_required');
    const now = epoch(), jobId = uid(), approvalId = uid(), key = await jobKey(owner, proposal);
    const input = {proposal_id: id, version: body.version, patch_digest: proposal.patch_digest,
      release_scope: proposal.publication.release_scope, configuration_digest: await sha256(canonical(c)), public: preview};
    try {
      await env.DB.batch([
        // The existing assertion table is FK-bound to runtime_requests. Both
        // temporary rows are created and removed inside this same transaction.
        env.DB.prepare("INSERT INTO runtime_requests(id,owner_id,session_id,input_digest,status,created_at,updated_at) VALUES(?,?,?,?,'completed',?,?)")
          .bind(jobId, owner, candidate.session_id, key, now, now),
        env.DB.prepare("INSERT INTO runtime_commit_guards(request_id,valid) SELECT ?,CASE WHEN EXISTS(SELECT 1 FROM knowledge_candidates WHERE id=? AND owner_id=? AND version=? AND status='ready' AND COALESCE(json_extract(placement_json,'$.held_through_version'),0)<?) AND NOT EXISTS(SELECT 1 FROM proposal_versions WHERE proposal_id=? AND owner_id=? AND proposal_version>?) AND EXISTS(SELECT 1 FROM runtime_sync WHERE id=1 AND repo_head=? AND published_revision=? AND error_code IS NULL AND lock_token IS NULL) AND (SELECT COUNT(*) FROM jobs WHERE owner_id=? AND kind='publish' AND created_at>=?)<10 THEN 1 ELSE 0 END")
          .bind(jobId, candidate.id, owner, detail.review.candidate_version, body.version, id, owner, body.version, proposal.base_commit, proposal.base_commit, owner, now - 86400),
        env.DB.prepare("INSERT INTO approvals(id,proposal_id,proposal_version,owner_id,patch_digest,base_commit,contract_digest,release_scope,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .bind(approvalId, id, body.version, owner, proposal.patch_digest, proposal.base_commit, proposal.contract_digest, proposal.publication.release_scope, now, now + (proposal.publication.release_scope === 'merge_and_deploy' ? 3600 : 900)),
        env.DB.prepare("INSERT INTO jobs(id,owner_id,kind,approval_id,idempotency_key,execution_id,status,milestone,input_json,result_json,created_at,updated_at) VALUES(?,?,'publish',?,?,?,'queued','approved',?,?,?,?)")
          .bind(jobId, owner, approvalId, key, preview.branch, canonical(input), canonical({phase: 'approved', pending_action: null}), now, now),
        env.DB.prepare('DELETE FROM runtime_commit_guards WHERE request_id=?').bind(jobId),
        env.DB.prepare('DELETE FROM runtime_requests WHERE id=? AND owner_id=?').bind(jobId, owner),
      ]);
    } catch {
      row = await rowFor(env.DB, owner, proposal);
      requireValue(row, 409, 'publication_task_not_created');
      return read(env, owner, id, body.version);
    }
    row = await rowFor(env.DB, owner, proposal);
    await execute(env, c, owner, proposal, row);
    // Polling/cron will check CI; avoid repeating all GitHub reads in the write request.
    return read(env, owner, id, body.version, {refreshRemote: !preview.files});
  }
  async function scheduled(env) {
    const c = publicationConfiguration(env); if (!c) return;
    // Pending/finished merges only reconcile reads, even after approval expiration.
    // No GitHub write is replayed. Legacy open_pr tasks remain excluded.
    const row = await env.DB.prepare("SELECT * FROM jobs WHERE kind='publish' AND json_extract(input_json,'$.release_scope')='merge_and_deploy' AND (json_extract(result_json,'$.phase')='merged' OR json_extract(result_json,'$.pending_action')='merge' OR (EXISTS (SELECT 1 FROM approvals a WHERE a.id=jobs.approval_id AND a.owner_id=jobs.owner_id AND a.revoked_at IS NULL AND a.expires_at>?) AND (error_code IS NULL OR error_code='publication_merge_not_ready') AND milestone!='indexed')) ORDER BY updated_at,id LIMIT 1")
      .bind(epoch()).first();
    if (row) await refresh(env, c, parse(row));
  }
  return {read, start, scheduled, async route({request, env, owner, pathname, searchParams}) {
    const renewalRoute = pathname.match(/^\/api\/proposals\/([a-f0-9-]{36})\/publication\/(renew|sync-branch)$/);
    if (renewalRoute) {
      requireValue(request.method === 'POST', 405, 'method_not_allowed');
      const body = await readJSONRequest(request), id = renewalRoute[1];
      requireValue(exactKeys(body, ['version','patch_digest','digest','confirmed']) && Number.isSafeInteger(body.version) &&
        body.version > 0 && body.confirmed === true && /^[0-9a-f]{64}$/.test(body.digest), 400, 'publication_review_required');
      const config = publicationConfiguration(env);
      requireValue(config, 409, 'publication_not_configured');
      const {detail, snapshot} = await context(env, owner, id, body.version, true);
      requireValue(detail.proposal.patch_digest === body.patch_digest, 409, 'publication_scope_changed');
      const row = await rowFor(env.DB, owner, detail.proposal);
      if (!row) {
        const existing = await env.DB.prepare("SELECT input_json FROM jobs WHERE owner_id=? AND kind='publish' AND json_extract(input_json,'$.proposal_id')=? AND json_extract(input_json,'$.renewal_digest')=?").bind(owner, id, body.digest).first();
        requireValue(existing, 409, 'publication_task_changed');
        return json({version: JSON.parse(existing.input_json).version});
      }
      const api = await github.connect(env, config);
      const review = await reviewRenewal(env.DB, owner, row, detail, snapshot, config, api);
      requireValue(body.digest === review.digest, 409, 'publication_scope_changed');
      if (renewalRoute[2] === 'sync-branch') {
        requireValue(review.pr.sync_required, 409, 'publication_task_changed');
        await api.synchronizePR(review.pr, review.next.base_commit);
        return json({requested: true});
      }
      requireValue(!review.pr.sync_required, 409, 'publication_branch_sync_required');
      return json({version: await confirmRenewal(env.DB, owner, row, detail, review, await jobKey(owner, review.next))});
    }
    const scopeRoute = pathname.match(/^\/api\/proposals\/([a-f0-9-]{36})\/release-scope$/);
    if (scopeRoute) {
      requireValue(request.method === 'POST', 405, 'method_not_allowed');
      const body = await readJSONRequest(request);
      requireValue(exactKeys(body, ['version','patch_digest','release_scope']) && Number.isSafeInteger(body.version) && body.version > 0 &&
        ['open_pr','merge_and_deploy'].includes(body.release_scope), 400, 'publication_release_scope_required');
      const {detail} = await context(env, owner, scopeRoute[1], body.version, true), p = detail.proposal;
      requireValue(!detail.stale && p.patch_digest === body.patch_digest && !await rowFor(env.DB, owner, p), 409, 'publication_basis_changed');
      if (p.publication.release_scope === body.release_scope) return json({version: p.proposal_version});
      const next = {...p, proposal_version: p.proposal_version + 1, publication: {...p.publication, release_scope: body.release_scope}};
      delete next.patch_digest; next.patch_digest = await sha256(canonical(next));
      // Private scope selection creates an immutable version, never an approval
      // or model call. An existing public task cannot be upgraded this way.
      const saved = await env.DB.batch([
        env.DB.prepare("INSERT INTO proposal_versions(proposal_id,proposal_version,owner_id,schema_version,patch_digest,base_commit,contract_digest,release_scope,envelope_json,created_at) SELECT ?,?,?,1,?,?,?,?,?,? WHERE (SELECT MAX(proposal_version) FROM proposal_versions WHERE proposal_id=? AND owner_id=?)=?")
          .bind(p.proposal_id, next.proposal_version, owner, next.patch_digest, p.base_commit, p.contract_digest, body.release_scope, canonical(next), epoch(), p.proposal_id, owner, p.proposal_version),
        env.DB.prepare('INSERT INTO proposal_candidates(proposal_id,proposal_version,candidate_id,owner_id) SELECT ?,?,?,? WHERE changes()=1')
          .bind(p.proposal_id, next.proposal_version, detail.review.candidate_id, owner),
      ]);
      requireValue(saved[0].meta.changes === 1, 409, 'publication_basis_changed');
      return json({version: next.proposal_version});
    }
    const match = pathname.match(/^\/api\/proposals\/([a-f0-9-]{36})\/publication$/);
    if (!match) return null;
    if (request.method === 'GET') {
      const version = Number(searchParams.get('version'));
      requireValue(Number.isSafeInteger(version) && version > 0 && version <= 1000000, 400, 'invalid_proposal_version');
      return json(await read(env, owner, match[1], version));
    }
    if (request.method === 'POST') return json(await start(env, owner, match[1], await readJSONRequest(request)));
    throw new ApiError(405, 'method_not_allowed');
  }};
}
