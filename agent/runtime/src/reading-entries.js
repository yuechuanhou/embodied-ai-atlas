import {canonical, requireValue, sha256, text} from './common.js';

export const READING_PATH = 'content/architecture.json';
const REGISTRY_IDS = ['math', 'computing', 'data', 'ai', 'robotics', 'systems-eng'];

// files is the trusted result of newArticleFiles or an already verified Markdown
// change. Never seed this function from a candidate's proposed JSON bytes.
export async function withReadingEntries(files, snapshot, articleId, domainIds) {
  if (domainIds === undefined) return files;
  requireValue(Array.isArray(domainIds) && domainIds.length && domainIds.length <= REGISTRY_IDS.length &&
    new Set(domainIds).size === domainIds.length && domainIds.every(id => REGISTRY_IDS.includes(id)),
  409, 'invalid_reading_domains');
  const manifest = files.find(f => f.path === 'content/manifest.json');
  const article = (manifest ? JSON.parse(manifest.after_utf8).pages : snapshot.articles).find(a => a.id === articleId);
  requireValue(article && !['industry','reference'].includes(article.primary_domain) &&
    snapshot.domains.some(d => !d.auxiliary && d.id === article.primary_domain), 409, 'invalid_reading_article');

  const before = snapshot.proposal_context?.[READING_PATH];
  const pending = files.find(f => f.path === READING_PATH);
  requireValue(typeof before === 'string' && (!pending || pending.before_utf8 === before), 409, 'proposal_before_changed');
  const architecture = JSON.parse(pending ? pending.after_utf8 : before);
  const domains = architecture.reading_domains;
  requireValue(Array.isArray(domains) && domains.length === REGISTRY_IDS.length &&
    REGISTRY_IDS.every(id => domains.some(d => d.id === id)) &&
    canonical(domains) === canonical(snapshot.architecture?.reading_domains) &&
    (!pending || canonical(domains) === canonical(JSON.parse(before).reading_domains)),
  409, 'proposal_before_changed');

  let changed = false;
  for (const domain of domains) {
    requireValue(Array.isArray(domain.entries) && text(domain.summary, 500) &&
      domain.entries.filter(entry => entry.article === articleId).length <= 1, 409, 'invalid_reading_domains');
    const index = domain.entries.findIndex(entry => entry.article === articleId);
    const selected = domainIds.includes(domain.id);
    if (selected === (index !== -1)) continue; // Keep curated anchors, reasons and order.
    if (selected) domain.entries.push({article: articleId, reason: domain.summary});
    else domain.entries.splice(index, 1);
    changed = true;
  }
  if (!changed) return files;
  const file = {path: READING_PATH, before_utf8: before, before_sha256: await sha256(before),
    after_utf8: JSON.stringify(architecture, null, 2) + '\n', addition: ''};
  return pending ? files.map(f => f === pending ? file : f) : [...files, file];
}
