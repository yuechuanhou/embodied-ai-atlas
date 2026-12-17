import {record, requireValue} from './common.js';
import {SITE} from './knowledge.js';
import {organizationView} from './candidate-organization.js';
import {reviewIsCurrent, reviewSnapshots} from './review-basis.js';
import {selectionIsCurrent} from './candidate-selection.js';
import {classifyReading} from './reading-classification.js';

// Presentation metadata belongs to the session, never to the model's context.
export function sessionTitle(session, firstQuestion = '') {
  const summary = session.summary_json ? JSON.parse(session.summary_json) : null;
  if (record(summary) && typeof summary.title === 'string' && summary.title.trim()) return summary.title;
  const text = firstQuestion.replace(/\s+/gu, ' ').trim();
  return text ? Array.from(text).slice(0, 40).join('') + (Array.from(text).length > 40 ? '…' : '') : '新对话';
}

export function validatedTitle(body) {
  requireValue(record(body) && Object.keys(body).length === 1 && typeof body.title === 'string' &&
    !/[\u0000-\u001f\u007f]/u.test(body.title), 400, 'invalid_session_title');
  const title = body.title.trim().replace(/\s+/gu, ' ');
  requireValue(title.length > 0 && Array.from(title).length <= 80, 400, 'invalid_session_title');
  return title;
}

export function sessionPinned(session) {
  const summary = session.summary_json ? JSON.parse(session.summary_json) : null;
  return record(summary) ? summary.pinned === true : false;
}

export function validatedSessionPatch(body) {
  requireValue(record(body) && Object.keys(body).length > 0 &&
    Object.keys(body).every(key => ['title', 'pinned'].includes(key)), 400, 'invalid_session_patch');
  const patch = {};
  if (Object.hasOwn(body, 'title')) patch.title = validatedTitle({title: body.title});
  if (Object.hasOwn(body, 'pinned')) {
    requireValue(typeof body.pinned === 'boolean', 400, 'invalid_session_patch');
    patch.pinned = body.pinned;
  }
  return patch;
}

export function candidateView(candidate, snapshot, historicalSnapshot = null, architectureSnapshot = historicalSnapshot) {
  const placement = JSON.parse(candidate.placement_json);
  // Suggestions never rewrite a saved target, the owner's draft or its review basis.
  const reading = snapshot?.architecture?.reading_domains?.length ? classifyReading(snapshot, candidate, placement) : null;
  const article = snapshot?.articles.find(a => a.id === placement.article_id);
  const domain = snapshot?.domains.find(d => d.id === placement.primary_domain);
  const articleLink = (a, anchor) => SITE + '?page=' + encodeURIComponent(a.id) + (anchor ? '#' + encodeURIComponent(anchor) : '');
  return {...candidate, placement_view: {
    ...(reading ? {reading_domains: reading.reading_domains, reading_reason: reading.reason,
      reading_labels: reading.reading_domains.map(id => snapshot.architecture.reading_domains.find(d => d.id === id)?.name || id),
      reading_article_id: reading.article_id, reading_primary_domain: reading.primary_domain,
      reading_manual: placement.reading_manual === true, reading_needs_review: !!reading.needs_review} : {}),
    domain: domain ? {id: domain.id, title: domain.name || domain.title || domain.id} : null,
    article: article ? {id: article.id, title: article.title, url: articleLink(article)} : null,
    // These are reference topics in the target article, not assigned candidate topics.
    article_topics: article ? snapshot.topics.filter(t => t.article === article.id).map(t => ({
      id: t.id, title: t.title, url: articleLink(article, t.anchor),
    })) : [],
    topics_assigned: false,
    organization: organizationView(placement, snapshot, candidate.version, architectureSnapshot),
    unresolved: !!((placement.article_id && !article) || (placement.primary_domain && !domain)),
    domain_mismatch: !!(article && domain && article.primary_domain !== domain.id),
    snapshot_revision: snapshot?.revision || null,
    source_is_current: !!snapshot && candidate.source_revision === snapshot.revision,
    owner_edited: placement.owner_edited === true,
    review_is_current: reviewIsCurrent(candidate, snapshot, historicalSnapshot),
    selection_is_current: selectionIsCurrent(candidate, snapshot),
  }};
}

export async function candidateViews(db, candidates, snapshot) {
  const historical = await reviewSnapshots(db, candidates, snapshot);
  return candidates.map(candidate => {
    const placement = JSON.parse(candidate.placement_json);
    return candidateView(candidate, snapshot, historical.get(placement.review?.snapshot_revision),
      historical.get(placement.organization_resolution?.snapshot_revision));
  });
}
