import {canonical, epoch, requireValue, sha256, uid} from './common.js';
import {publicProjection} from './publication-projection.js';

// Renewal belongs to the existing job and PR. A fresh immutable version records the
// current website base; the previous version and approval remain in the audit trail.
export async function reviewRenewal(db, owner, row, detail, snapshot, config, api) {
  const old = detail.proposal, saved = row.result.pr;
  requireValue(row.input.release_scope === 'merge_and_deploy' && old.publication.release_scope === 'merge_and_deploy' &&
    row.result.phase === 'pr_open' && !row.result.pending_action && saved && row.status !== 'running' &&
    row.input.configuration_digest === await sha256(canonical(config)), 409, 'publication_renewal_unavailable');
  const approval = await db.prepare('SELECT * FROM approvals WHERE id=? AND owner_id=?').bind(row.approval_id, owner).first();
  requireValue(approval && approval.revoked_at === null && approval.expires_at <= epoch() &&
    approval.proposal_id === old.proposal_id && approval.proposal_version === old.proposal_version &&
    approval.patch_digest === old.patch_digest && approval.release_scope === 'merge_and_deploy', 409, 'publication_renewal_unavailable');
  const sync = await db.prepare('SELECT * FROM runtime_sync WHERE id=1').first();
  const candidate = await db.prepare('SELECT version,status,placement_json FROM knowledge_candidates WHERE id=? AND owner_id=?').bind(detail.review.candidate_id, owner).first();
  const latest = await db.prepare('SELECT MAX(proposal_version) AS n FROM proposal_versions WHERE owner_id=? AND proposal_id=?').bind(owner, old.proposal_id).first();
  requireValue(snapshot && !sync.error_code && !sync.lock_token && sync.repo_head === snapshot.revision && sync.published_revision === snapshot.revision &&
    latest.n === old.proposal_version && candidate?.status === 'ready' && candidate.version === detail.review.candidate_version && (JSON.parse(candidate.placement_json).held_through_version || 0)<old.proposal_version, 409, 'publication_basis_changed');
  requireValue(snapshot.contract_digest === old.contract_digest || snapshot.proposal_context?.['agent/publication_gate.py'], 409, 'publication_basis_changed');
  const next = {...old, proposal_version: old.proposal_version + 1, base_commit: snapshot.revision,
    published_revision: snapshot.revision, index_revision: snapshot.revision, contract_digest: snapshot.contract_digest};
  delete next.patch_digest;
  next.patch_digest = await sha256(canonical(next));
  const fresh = await publicProjection({...detail, proposal: next}, snapshot);
  const previous = row.input.public;
  requireValue(fresh.title === previous.title && fresh.body === previous.body && canonical(fresh.files || [fresh.file]) === canonical(previous.files || [previous.file]),
    409, 'publication_scope_changed');
  const target = {...fresh, branch: previous.branch, commit_message: previous.commit_message};
  delete target.public_digest;
  const pr = await api.renewalHead(previous, saved, target, Object.keys(snapshot.proposal_context || {}));
  target.public_digest = await sha256(canonical(target));
  const digest = await sha256(canonical({approval: row.approval_id, next: next.patch_digest, projection: target.public_digest, head: pr.head, pr: pr.number}));
  return {next, target, pr, digest};
}

export async function confirmRenewal(db, owner, row, detail, review, key) {
  const {next, target, pr, digest} = review, now = epoch(), approval = uid(), request = uid();
  const previous = detail.proposal, candidate = detail.review.candidate_id;
  const input = {...row.input, version: next.proposal_version, patch_digest: next.patch_digest, public: target,
    renewed_from: previous.proposal_version, renewal_digest: digest};
  const result = {...row.result, head: pr.head, pr, phase: 'pr_open', pending_action: null};
  const guard = db.prepare(`INSERT INTO runtime_commit_guards(request_id,valid) SELECT ?,CASE WHEN
    EXISTS(SELECT 1 FROM jobs WHERE id=? AND owner_id=? AND version=? AND approval_id=? AND status!='running')
    AND EXISTS(SELECT 1 FROM approvals WHERE id=? AND owner_id=? AND revoked_at IS NULL AND expires_at<=?)
    AND EXISTS(SELECT 1 FROM knowledge_candidates WHERE id=? AND owner_id=? AND version=? AND status='ready')
    AND (SELECT MAX(proposal_version) FROM proposal_versions WHERE proposal_id=? AND owner_id=?)=?
    AND EXISTS(SELECT 1 FROM runtime_sync WHERE id=1 AND repo_head=? AND published_revision=? AND error_code IS NULL AND lock_token IS NULL)
    THEN 1 ELSE 0 END`).bind(request, row.id, owner, row.version, row.approval_id, row.approval_id, owner, now,
      candidate, owner, detail.review.candidate_version, previous.proposal_id, owner, previous.proposal_version, next.base_commit, next.base_commit);
  try {
    await db.batch([
      db.prepare(`INSERT INTO runtime_requests(id,owner_id,session_id,input_digest,status,created_at,updated_at)
        SELECT ?,owner_id,session_id,?,'completed',?,? FROM knowledge_candidates WHERE id=? AND owner_id=?`).bind(request, digest, now, now, candidate, owner),
      guard,
      db.prepare('INSERT INTO proposal_versions(proposal_id,proposal_version,owner_id,schema_version,patch_digest,base_commit,contract_digest,release_scope,envelope_json,created_at) VALUES(?,?,?,1,?,?,?,?,?,?)')
        .bind(next.proposal_id, next.proposal_version, owner, next.patch_digest, next.base_commit, next.contract_digest, input.release_scope, canonical(next), now),
      db.prepare('INSERT INTO proposal_candidates(proposal_id,proposal_version,candidate_id,owner_id) VALUES(?,?,?,?)').bind(next.proposal_id, next.proposal_version, candidate, owner),
      db.prepare('UPDATE approvals SET revoked_at=? WHERE id=? AND owner_id=? AND revoked_at IS NULL').bind(now, row.approval_id, owner),
      db.prepare('INSERT INTO approvals(id,proposal_id,proposal_version,owner_id,patch_digest,base_commit,contract_digest,release_scope,created_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?)')
        .bind(approval, next.proposal_id, next.proposal_version, owner, next.patch_digest, next.base_commit, next.contract_digest, input.release_scope, now, now+3600),
      db.prepare("UPDATE jobs SET approval_id=?,idempotency_key=?,input_json=?,result_json=?,version=version+1,updated_at=?,status='succeeded',milestone='pr_open',error_code=NULL WHERE id=? AND owner_id=?")
        .bind(approval, key, canonical(input), canonical(result), now, row.id, owner),
      db.prepare('DELETE FROM runtime_commit_guards WHERE request_id=?').bind(request),
      db.prepare('DELETE FROM runtime_requests WHERE id=? AND owner_id=?').bind(request, owner),
    ]);
  } catch (error) {
    const saved = await db.prepare('SELECT input_json FROM jobs WHERE id=? AND owner_id=?').bind(row.id, owner).first();
    if (!saved || JSON.parse(saved.input_json).renewal_digest !== digest) throw error;
  }
  return next.proposal_version;
}
