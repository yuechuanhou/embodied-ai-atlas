import {ApiError, epoch, hex40, hex64, readText, record, requireValue, sha256, uid} from './common.js';

export const REPOSITORY = 'yuechuanhou/embodied-ai-atlas';
export const SITE = 'https://www.yuechuanhou.com/embodied-ai-atlas/';
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9_.:-]{0,127}$/.test(value) && !/\s/.test(value);
export function validateSnapshot(snapshot, manifest) {
  requireValue(snapshot?.schema_version === 1 && hex40(snapshot.revision) && snapshot.revision === manifest.revision &&
    hex64(snapshot.contract_digest) && snapshot.contract_digest === manifest.contract_digest &&
    Array.isArray(snapshot.articles) && snapshot.articles.length > 0 && snapshot.articles.length <= 1000 &&
    Array.isArray(snapshot.topics) && Array.isArray(snapshot.domains) && record(snapshot.architecture), 503, 'invalid_snapshot');
  const articles = new Set(), topics = new Set(), domains = new Set(snapshot.domains.map(d => d.id));
  for (const article of snapshot.articles) {
    requireValue(id(article.id) && !articles.has(article.id) && domains.has(article.primary_domain) &&
      typeof article.markdown === 'string' && typeof article.text === 'string' && typeof article.title === 'string' &&
      Array.isArray(article.sections) && hex64(article.content_digest), 503, 'invalid_article');
    articles.add(article.id);
    const anchors = new Set();
    for (const section of article.sections) {
      requireValue(typeof section.anchor === 'string' && section.anchor.length <= 300 && !anchors.has(section.anchor) &&
        typeof section.title === 'string' && typeof section.text === 'string', 503, 'invalid_section');
      anchors.add(section.anchor);
    }
  }
  for (const topic of snapshot.topics) {
    requireValue(id(topic.id) && !topics.has(topic.id) && articles.has(topic.article) &&
      (!topic.anchor || snapshot.articles.find(a => a.id === topic.article).sections.some(s => s.anchor === topic.anchor)), 503, 'invalid_topic');
    topics.add(topic.id);
  }
  requireValue(snapshot.articles.length === manifest.articles && snapshot.topics.length === manifest.topics, 503, 'snapshot_count_mismatch');
}

export async function activeSnapshot(db) {
  const active = await db.prepare("SELECT revision,payload_json FROM knowledge_snapshots WHERE status='active'").first();
  return active?.payload_json ? JSON.parse(active.payload_json) : null;
}

export function createKnowledgeSync(fetchImpl) {
  async function github(path, env) {
    const headers = {'User-Agent': 'Atlas-private-agent', 'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28'};
    if (env.GITHUB_READ_TOKEN) headers.Authorization = 'Bearer ' + env.GITHUB_READ_TOKEN;
    const response = await fetchImpl('https://api.github.com/repos/' + REPOSITORY + path,
      {headers, redirect: 'manual', signal: AbortSignal.timeout(8000)});
    return JSON.parse(await readText(response, 300_000));
  }
  async function publicText(path) {
    return readText(await fetchImpl(SITE + path, {headers: {'Cache-Control': 'no-cache'},
      redirect: 'manual', signal: AbortSignal.timeout(8000), cf: {cacheTtl: 0}}));
  }
  return async function synchronize(env, force = false) {
    const db = env.DB, now = epoch(), token = uid();
    const prior = await db.prepare('SELECT * FROM runtime_sync WHERE id=1').first();
    if (!force && prior.checked_at > now - 60) return activeSnapshot(db);
    const lease = await db.prepare('UPDATE runtime_sync SET lock_token=?,lock_until=? WHERE id=1 AND lock_until<=? RETURNING id')
      .bind(token, now + 120, now).first();
    if (!lease) return activeSnapshot(db);
    let repoHead = null;
    try {
      const branch = await github('/branches/main', env); repoHead = branch.commit?.sha;
      requireValue(hex40(repoHead), 503, 'invalid_repository_head');
      const manifestText = await publicText('knowledge-manifest.json');
      const manifest = JSON.parse(manifestText), manifestHash = await sha256(manifestText);
      requireValue(manifest.schema_version === 1 && hex40(manifest.revision) && hex64(manifest.index_sha256) &&
        hex64(manifest.contract_digest) && manifest.index_path === 'knowledge-index.' + manifest.index_sha256 + '.json', 503, 'invalid_manifest');
      const known = await db.prepare('SELECT * FROM knowledge_snapshots WHERE revision=?').bind(manifest.revision).first();
      if (known) requireValue(known.manifest_digest === manifestHash, 503, 'revision_collision');
      if (!known?.payload_json) {
        // The artifact's self-reported SHA alone is not deployment evidence.
        const runs = await github('/actions/runs?head_sha=' + manifest.revision + '&branch=main&status=success&per_page=10', env);
        const run = runs.workflow_runs.find(r => r.head_sha === manifest.revision && r.head_branch === 'main' &&
          r.path === '.github/workflows/deploy-pages.yml' && r.conclusion === 'success' && ['push', 'workflow_dispatch'].includes(r.event));
        requireValue(run && Number.isSafeInteger(run.id), 503, 'deployment_not_verified');
        const jobs = await github('/actions/runs/' + run.id + '/jobs?per_page=100', env);
        requireValue(jobs.jobs.some(job => job.name === 'deploy' && job.conclusion === 'success'), 503, 'deployment_not_successful');
        const body = await publicText(manifest.index_path);
        requireValue(await sha256(body) === manifest.index_sha256, 503, 'index_digest_mismatch');
        const snapshot = JSON.parse(body); validateSnapshot(snapshot, manifest);
        for (const article of snapshot.articles) requireValue(await sha256(article.markdown) === article.content_digest, 503, 'article_digest_mismatch');
        // Catch a Pages rollout between fetching its manifest and its index.
        requireValue(await publicText('knowledge-manifest.json') === manifestText, 503, 'deployment_changed_during_sync');
        await db.prepare("INSERT INTO knowledge_snapshots(revision,manifest_digest,contract_digest,status,imported_at,payload_json) VALUES(?,?,?,'staging',?,?) ON CONFLICT(revision) DO UPDATE SET payload_json=excluded.payload_json")
          .bind(manifest.revision, manifestHash, manifest.contract_digest, now, body).run();
      }
      const activationTime = epoch();
      const guard = 'EXISTS(SELECT 1 FROM runtime_sync WHERE id=1 AND lock_token=? AND lock_until>=?)';
      const results = await db.batch([
        db.prepare('UPDATE runtime_sync SET lock_until=? WHERE id=1 AND lock_token=? AND lock_until>=? RETURNING id').bind(activationTime + 120, token, activationTime),
        db.prepare("UPDATE knowledge_snapshots SET status='retired' WHERE status='active' AND revision!=? AND " + guard).bind(manifest.revision, token, activationTime),
        db.prepare("UPDATE knowledge_snapshots SET status='active',activated_at=? WHERE revision=? AND " + guard).bind(now, manifest.revision, token, activationTime),
        db.prepare('UPDATE runtime_sync SET repo_head=?,published_revision=?,checked_at=?,error_code=NULL,lock_token=NULL,lock_until=0 WHERE id=1 AND lock_token=? AND lock_until>=?')
          .bind(repoHead, manifest.revision, now, token, activationTime),
      ]);
      requireValue(results[0].results.length === 1 && results[2].meta.changes === 1, 503, 'sync_lease_lost');
    } catch (error) {
      await db.prepare('UPDATE runtime_sync SET repo_head=COALESCE(?,repo_head),checked_at=?,error_code=?,lock_token=NULL,lock_until=0 WHERE id=1 AND lock_token=?')
        .bind(repoHead, epoch(), error instanceof ApiError ? error.code : 'sync_unavailable', token).run();
    }
    return activeSnapshot(db);
  };
}

const normalized = text => text.normalize('NFKC').toLowerCase();
export function queryTerms(query) {
  const ignored = new Set(['如何', '什么', '一个', '学习', '知识', '了解', '帮我', '这个', '当前', '网站', '介绍',
    '解释', '这一', '一段', '这段', '段落', '一下', 'explain', 'this', 'that', 'section', 'please', 'what', 'does', 'mean', 'the', 'it',
    'how', 'why', 'is', 'are', 'was', 'were', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'with', 'from', 'can', 'could', 'would', 'should', 'do', 'did', 'tell', 'about', 'work', 'works', 'between']);
  const focusedQuery = normalized(query).replace(/为什么|是什么|什么是|有什么|怎么样|怎么|如何|哪些|什么|一个|学习|知识|了解|帮我|这个|当前|网站|介绍|解释|这一|一段|这段|段落|一下|关系|影响|不同/g, ' ');
  return [...new Set((focusedQuery.match(/[a-z][a-z0-9_-]{1,}|[\u3400-\u9fff]{2,}/g) || []).flatMap(t =>
    /^[a-z]/.test(t) ? [t] : Array.from({length: t.length - 1}, (_, i) => t.slice(i, i + 2))))]
    .filter(t => !ignored.has(t)).sort((a, b) => Number(/^[a-z]/.test(b)) - Number(/^[a-z]/.test(a))).slice(0, 64);
}
const has = (text, term) => /^[a-z0-9_-]{2,3}$/.test(term) ? new RegExp('(^|[^a-z0-9])' + term + '($|[^a-z0-9])').test(text) : text.includes(term);

// Every excerpt is one contiguous slice of the original source. Prefer a window
// around actual query hits rather than the beginning of a long section.
function matchedExcerpt(value, terms, length = 1200) {
  if (value.length <= length) return value;
  const body = normalized(value), positions = new Set([0]);
  for (const term of terms) {
    let at = body.indexOf(term), count = 0;
    while (at !== -1 && count++ < 4 && positions.size < 48) {
      positions.add(Math.max(0, Math.min(value.length - length, at - Math.min(240, Math.floor(length / 4)))));
      at = body.indexOf(term, at + term.length);
    }
  }
  let start = 0, best = -1;
  for (const position of positions) {
    const window = normalized(value.slice(position, position + length));
    const score = terms.reduce((sum, term) => sum + (has(window, term) ? Math.min(term.length, 8) : 0), 0);
    if (score > best) {start = position; best = score;}
  }
  return value.slice(start, start + length);
}

export function excerptForQuery(value, query, length = 1200) {
  return matchedExcerpt(value, queryTerms(query), length);
}

function sourceFor(snapshot, article, section, topic, terms, score = 0, retrievalKind = 'matched') {
  const anchor = section.anchor;
  return {source_id: article.id + (anchor ? ':' + anchor : ''), article_id: article.id,
    topic_id: topic?.id || article.id, anchor, title: section.title, primary_domain: article.primary_domain,
    revision: snapshot.revision, excerpt: matchedExcerpt(section.text, terms), content_digest: article.content_digest,
    score, retrieval_kind: retrievalKind,
    url: SITE + '?page=' + encodeURIComponent(article.id) + (anchor ? '#' + encodeURIComponent(anchor) : '')};
}

export function search(snapshot, query, limit = 6, context = {}) {
  const focusedTopic = snapshot.topics.find(t => t.id === context.topic_id);
  const focusedArticle = context.article_id || focusedTopic?.article;
  const focusedAnchor = context.anchor || focusedTopic?.anchor || null;
  const perspective = snapshot.architecture?.reading_domains?.find(d=>'reading:' + d.id === context.view);
  const terms = queryTerms(query);
  const hits = [];
  for (const article of snapshot.articles) {
    for (const section of [{anchor: null, title: article.title, text: article.text}, ...article.sections]) {
      const topic = snapshot.topics.find(t => t.article === article.id && t.anchor === section.anchor);
      const identity = normalized([topic?.title, ...(topic?.aliases || [])].join(' '));
      const title = normalized([section.title, identity].join(' '));
      const body = normalized(section.text);
      const score = terms.reduce((sum, term) => sum + (has(title, term) ? (/^[a-z]/.test(term) ? 80 : 12) : 0) +
        (has(identity, term) ? (/^[a-z]/.test(term) ? 80 : 12) : 0) +
        (has(body, term) ? (/^[a-z]/.test(term) ? 24 : 3) : 0), 0) +
        (article.id === focusedArticle && section.anchor === focusedAnchor ? 12 : 0);
      if (!score) continue;
        const inView = perspective?.entries.some(e=>e.article===article.id);
        hits.push(sourceFor(snapshot, article, section, topic, terms, score + (inView ? 1 : 0)));
    }
  }
  const sectionArticles = new Set(hits.filter(hit => hit.anchor).map(hit => hit.article_id));
  const ranked = hits.filter(hit => hit.anchor || !sectionArticles.has(hit.article_id))
    .sort((a, b) => b.score - a.score || (a.source_id < b.source_id ? -1 : a.source_id > b.source_id ? 1 : 0));
  const unique = ranked.filter((hit, index) => !ranked.slice(0, index).some(prior => prior.article_id === hit.article_id &&
    prior.excerpt === hit.excerpt));
  const selected = [], counts = new Map();
  // Reserve room for different articles without throwing away strong additional
  // sections when there are no other relevant articles.
  for (const hit of unique) {
    if (selected.length === limit) break;
    if ((counts.get(hit.article_id) || 0) >= 2) continue;
    selected.push(hit); counts.set(hit.article_id, (counts.get(hit.article_id) || 0) + 1);
  }
  for (const hit of unique) {
    if (selected.length === limit) break;
    if (!selected.includes(hit)) selected.push(hit);
  }
  return selected;
}

const relationMeanings = {
  depends_on: 'from depends on to', enables: 'from enables to',
  part_of: 'from is part of to', compares_with: 'from is compared with to',
};
function topicLocation(snapshot, topicId) {
  const topic = snapshot.topics.find(t => t.id === topicId);
  const article = topic && snapshot.articles.find(a => a.id === topic.article);
  if (!article || topic.anchor && !article.sections.some(s => s.anchor === topic.anchor)) return null;
  return {topic_id: topic.id, title: topic.title, article_id: article.id, anchor: topic.anchor || null,
    url: SITE + '?page=' + encodeURIComponent(article.id) + (topic.anchor ? '#' + encodeURIComponent(topic.anchor) : '')};
}

export function learningRetrieval(snapshot, query, context = {}) {
  const sources = search(snapshot, query, 4, context), connections = [], seen = new Set();
  const seeds = new Set(sources.slice(0, 3).filter(source => source.score >= sources[0].score / 2).map(source => source.topic_id));
  // Only one hop from relevant hits. Reading a different article does not force
  // unrelated graph neighbors into a question with explicit keyword matches.
  for (const seed of seeds) {
    for (const relation of (Array.isArray(snapshot.relations) ? snapshot.relations : [])) {
      if (!record(relation) || !Object.hasOwn(relationMeanings, relation.type) || relation.from !== seed && relation.to !== seed) continue;
      const key = relation.from + ':' + relation.type + ':' + relation.to;
      const from = topicLocation(snapshot, relation.from), to = topicLocation(snapshot, relation.to);
      if (!from || !to || from.topic_id === to.topic_id || seen.has(key) || connections.length >= 4) continue;
      seen.add(key); connections.push({from, type: relation.type, to, meaning: relationMeanings[relation.type]});
    }
  }
  const terms = queryTerms(query);
  let added = 0;
  for (const connection of connections) {
    for (const location of [connection.from, connection.to]) {
      if (sources.length >= 6 || added >= 2 || seeds.has(location.topic_id)) continue;
      const sourceId = location.article_id + (location.anchor ? ':' + location.anchor : '');
      if (sources.some(source => source.source_id === sourceId)) continue;
      const article = snapshot.articles.find(a => a.id === location.article_id);
      const section = location.anchor ? article.sections.find(s => s.anchor === location.anchor) :
        {anchor: null, title: article.title, text: article.text};
      if (!section?.text) continue;
      sources.push(sourceFor(snapshot, article, section, {id: location.topic_id}, terms, 0, 'related'));
      added++;
    }
  }
  return {sources, connections};
}

export function readingContext(value, snapshot) {
  if (value === undefined || value === null) return {};
  requireValue(record(value) && Object.keys(value).every(k => ['article_id', 'topic_id', 'anchor', 'view'].includes(k)), 400, 'invalid_reading_context');
  const result = {};
  if (value.article_id) {
    const article = snapshot.articles.find(a => a.id === value.article_id); requireValue(article, 400, 'unknown_article');
    result.article_id = article.id;
    if (value.anchor) { requireValue(article.sections.some(s => s.anchor === value.anchor), 400, 'unknown_anchor'); result.anchor = value.anchor; }
  }
  if (value.topic_id) {
    const topic = snapshot.topics.find(t => t.id === value.topic_id);
    requireValue(topic && (!result.article_id || topic.article === result.article_id), 400, 'unknown_topic'); result.topic_id = topic.id;
  }
  if (value.view) {
    const [kind, key] = String(value.view).split(':');
    if (['reading','path','research'].includes(kind)) {
      const group = (kind === 'reading' ? snapshot.architecture.reading_domains : snapshot.architecture.reading_paths)
        ?.find(d=>d.id===key);
      const valid = kind === 'research' ? key === 'index' && snapshot.architecture.research_topics :
        group && Array.isArray(group.entries);
      requireValue(valid && value.view === kind + ':' + key, 400, 'unknown_view');
      // A removed route must not strand an open draft or invalidate the article.
      const target = result.article_id || snapshot.topics.find(t=>t.id===result.topic_id)?.article;
      if (!target || (kind === 'research' ? snapshot.articles.some(a=>a.id===target && a.primary_domain==='industry') :
        group.entries.some(e=>e.article===target))) result.view = value.view;
      return result;
    }
    const views = {stage: snapshot.architecture.lifecycle, loop: snapshot.architecture.loops,
      context: snapshot.architecture.contexts, domain: snapshot.domains};
    requireValue(Object.hasOwn(views, kind) && views[kind]?.some(v => v.id === key) && value.view === kind + ':' + key, 400, 'unknown_view'); result.view = value.view;
  }
  return result;
}
