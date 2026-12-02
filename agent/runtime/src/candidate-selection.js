import {canonical, epoch, requireValue, sha256} from './common.js';
import {basisIsCurrent} from './review-basis.js';

// Selection records the Owner's choice of material, never source verification
// or permission to publish. All publication approvals remain separate.
export function selectionIsCurrent(candidate, snapshot) {
  const placement = JSON.parse(candidate.placement_json), selection = placement.selection;
  return !!selection && candidate.status === 'ready' && selection.candidate_version === candidate.version &&
    Number.isSafeInteger(selection.selected_at) && selection.selected_at >= 0 && selection.selected_at <= epoch() &&
    basisIsCurrent(placement, selection, snapshot);
}

export async function selectedMaterial(candidate, snapshot) {
  requireValue(selectionIsCurrent(candidate, snapshot), 409, 'proposal_content_required');
  const placement = JSON.parse(candidate.placement_json), selection = placement.selection;
  const contentDigest = await sha256(canonical({title: candidate.title, markdown: candidate.draft_markdown,
    article_id: placement.article_id, primary_domain: placement.primary_domain, snapshot_revision: selection.snapshot_revision}));
  requireValue(contentDigest === selection.draft_digest, 409, 'proposal_content_required');
  return {kind: 'owner_selected', candidate_id: candidate.id, candidate_version: candidate.version,
    content_digest: contentDigest, selected_at: selection.selected_at, references: placement.references || []};
}
