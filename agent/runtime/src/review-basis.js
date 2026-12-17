import {canonical, hex40, hex64} from './common.js';

// A source attestation concerns the draft and its reading context. It is not an
// approval to publish, and must not inherit the repository commit's lifetime.
export function reviewBasis(placement, snapshot) {
  if (!snapshot || !hex64(snapshot.contract_digest) || !Array.isArray(snapshot.domains) || !Array.isArray(snapshot.articles)) return null;
  const domain = snapshot.domains.find(d => !d.auxiliary && d.id === placement.primary_domain);
  if (!domain) return null;
  const article = placement.article_id ? snapshot.articles.find(a => a.id === placement.article_id) : null;
  if (placement.article_id && (!article || article.primary_domain !== domain.id || !hex64(article.content_digest))) return null;
  const manual = placement.reading_manual === true;
  if (manual && (!Array.isArray(placement.reading_domains) || !placement.reading_domains.length ||
      new Set(placement.reading_domains).size !== placement.reading_domains.length ||
      !placement.reading_domains.every(id => snapshot.architecture?.reading_domains?.some(d => d.id === id)))) return null;
  return {schema_version: manual ? 2 : 1, contract_digest: snapshot.contract_digest, primary_domain: domain.id,
    ...(manual ? {reading_domains: [...placement.reading_domains]} : {}),
    article: article ? {id: article.id, file: article.file, title: article.title,
      primary_domain: article.primary_domain, content_digest: article.content_digest} : null};
}

export function basisIsCurrent(placement, review, snapshot, historicalSnapshot = null) {
  if (!review || !hex40(review.snapshot_revision)) return false;
  if (placement.reading_manual && !review.basis) return false;
  const current = reviewBasis(placement, snapshot);
  // Legacy records have no material basis. Derive it only from their exact,
  // retained snapshot; a missing snapshot never silently becomes current.
  const original = review.basis || reviewBasis(placement,
    review.snapshot_revision === snapshot?.revision ? snapshot : historicalSnapshot);
  return !!current && !!original && canonical(current) === canonical(original);
}

export function reviewIsCurrent(candidate, snapshot, historicalSnapshot = null) {
  const placement = JSON.parse(candidate.placement_json), review = placement.review;
  return !!review && review.candidate_version === candidate.version && basisIsCurrent(placement, review, snapshot, historicalSnapshot);
}

export async function reviewSnapshots(db, candidates, snapshot) {
  const revisions = [...new Set(candidates.flatMap(candidate => {
    const placement = JSON.parse(candidate.placement_json); return [placement.review, placement.organization_resolution];
  })
    .filter(review => review && !review.basis && hex40(review.snapshot_revision) && review.snapshot_revision !== snapshot?.revision)
    .map(review => review.snapshot_revision))];
  const entries = await Promise.all(revisions.map(async revision => {
    const row = await db.prepare('SELECT revision,contract_digest,payload_json FROM knowledge_snapshots WHERE revision=?').bind(revision).first();
    try {
      const value = row?.payload_json ? JSON.parse(row.payload_json) : null;
      return [revision, value?.revision === revision && value.contract_digest === row.contract_digest ? value : null];
    } catch {return [revision, null];}
  }));
  return new Map(entries);
}
