import assert from 'node:assert/strict';
import {randomUUID, createHash} from 'node:crypto';
import {exportPKCS8, generateKeyPair} from 'jose';
import {harness, hash} from './helpers.js';
import {comparisonArticles} from '../src/article-placement.js';

const keys = await generateKeyPair('RS256', {extractable: true});
const privateKey = await exportPKCS8(keys.privateKey);
export const config = {enabled: true, repository: 'yuechuanhou/embodied-ai-atlas', repository_id: '1464728578', owner_id: '115120514', app_id: '4001', installation_id: '4002'};
function apiVersion(options) {
  const headers = options.headers;
  // Undici can expose raw alternating names/values or a HeadersInit object.
  const pairs = Array.isArray(headers) && typeof headers[0] === 'string'
    ? Array.from({length: headers.length / 2}, (_, i) => [headers[2 * i], headers[2 * i + 1]]) : headers;
  return new Headers(pairs).get('x-github-api-version');
}
export async function publicationFixture(t, bindings = {}, change = {}) {
  const prefix = '/repos/' + config.repository, base = 'a'.repeat(40), head = 'c'.repeat(40), blob = 'd'.repeat(40);
  const writes = [], reads = [], mergeSha = 'f'.repeat(40);
  const objects = new Map(), newFiles = new Map();
  let refHead = base;
  let branch = null, file = null, message = null, pr = null;
  let currentHead = head, mergeBase = base;
  const syncedHead = '9'.repeat(40);
  const h = await harness({MODEL_PROVIDER: 'anthropic', MODEL_NAME: 'synthetic-test-model', MODEL_API_KEY: 'synthetic-model-secret',
    DAILY_CALL_LIMIT: '10', DAILY_TOKEN_LIMIT: '1000000', PUBLICATION_CONFIG: JSON.stringify(config), PUBLICATION_APP_PRIVATE_KEY: privateKey, ...bindings}, (mock, world) => {
    world.publication = {writes, reads, checks: 'pending', ...change};
    const value = result => ({statusCode: 200, data: JSON.stringify(result)});
    mock.get('https://api.github.com').intercept({method: 'POST', path: '/app/installations/4002/access_tokens'}).reply(options => {
      world.httpCalls++;
      reads.push({path: options.path, body: options.body, body_type: typeof options.body, body_class: options.body?.constructor?.name}); return value({token: 'synthetic-publication-token', expires_at: new Date(Date.now() + 3600000).toISOString()});
    }).persist();
    mock.get('https://api.github.com').intercept({method: 'GET', path: prefix}).reply(() => {world.httpCalls++; return value({full_name: config.repository, private: false, id: Number(config.repository_id), owner: {id: Number(config.owner_id)}, default_branch: 'main', ...world.publication.repository});}).persist();
    const pull = options => {
      const result = {number: 41, html_url: 'https://github.com/' + config.repository + '/pull/41', state: 'open', merged: false, draft: false, mergeable: true, mergeable_state: 'clean',
        head: {sha: currentHead, ref: branch, repo: {id: Number(config.repository_id)}}, base: {ref: 'main', sha: mergeBase, repo: {id: Number(config.repository_id)}}, ...pr, ...world.publication.pull};
      // Match the real breaking change instead of always supplying the old field.
      if (apiVersion(options) === '2026-03-10') delete result.merge_commit_sha;
      return result;
    };
    world.githubRead = options => {
      const path = options.path.slice(prefix.length); reads.push({path, api_version: apiVersion(options)});
      if (path.startsWith('/git/ref/heads/')) return branch ? value({object: {sha: change.newArticle ? refHead : file ? currentHead : base}}) : {statusCode: 404, data: '{}'};
      if (path.startsWith('/contents/')) {
        const name = path.split('?')[0].slice('/contents/'.length), revision = new URL('https://fixture.test' + path).searchParams.get('ref');
        const article = world.snapshot.articles.find(a => 'content/' + a.file === name);
        const contents = change.newArticle ? ([head,syncedHead,mergeSha].includes(revision) ? newFiles.get(name) : article?.markdown ?? world.snapshot.proposal_context[name]) : [head, syncedHead, mergeSha].includes(revision) ? file : article.markdown;
        if (contents === undefined) return {statusCode: 404, data: '{}'};
        return value({type: 'file', path: name, sha: blob, encoding: 'base64', content: Buffer.from(contents).toString('base64'),
          ...(revision === mergeSha ? world.publication.mergeFile : {})});
      }
      if (path === '/git/commits/' + base || path === '/git/commits/' + world.main && world.main !== mergeSha) return value({sha: path.split('/').at(-1), tree: {sha: blob}});
      if (path === '/git/commits/' + mergeSha) return value({sha: mergeSha, parents: [{sha: mergeBase}, {sha: currentHead}],
        tree: {sha: blob}, ...world.publication.mergeCommit});
      if (path === '/git/commits/' + currentHead) return value({sha: currentHead, tree: {sha: blob}});
      if (path === '/compare/' + mergeSha + '...' + world.main) return value({status: 'ahead',
        base_commit: {sha: mergeSha}, merge_base_commit: {sha: mergeSha}, ...world.publication.ancestry});
      if (path === '/compare/' + base + '...' + world.main) return value({status: 'ahead', files: world.publication.maintenanceFiles || [{filename: 'agent/publication_gate.py'}]});
      if (path === '/compare/' + mergeBase + '...' + syncedHead) return value({files: change.newArticle ? [...newFiles.keys()].map(filename => ({filename,status:filename.endsWith('.md') ? 'added' : 'modified'})) : [{filename: world.publication.filePath, status: 'modified'}]});
      if (path === '/commits/' + syncedHead) return value({sha: syncedHead, parents: [{sha: head}, {sha: mergeBase}]});
      if (path === '/commits/' + mergeSha) return value({sha: mergeSha, parents: [{sha: mergeBase}, {sha: currentHead}], files: [{filename: world.publication.filePath, status: 'modified'}]});
      if (path === '/commits/' + head) return value({sha: head, parents: [{sha: base}], commit: {message}, files: change.newArticle ? [...newFiles.keys()].map(filename => ({filename,status: filename.endsWith('.md') ? 'added' : 'modified'})) : [{filename: world.publication.filePath, status: 'modified'}], ...world.publication.commit});
      if (path.startsWith('/pulls?')) return value(pr ? [pull(options)] : []);
      if (path === '/pulls/41') return value(pull(options));
      if (path.startsWith('/actions/runs?event=pull_request')) return value({total_count: 1, workflow_runs: [{id: 9001, event: 'pull_request', path: '.github/workflows/check.yml',
        head_sha: currentHead, head_branch: branch, head_repository: {id: Number(config.repository_id)}, pull_requests: [{number: 41}],
        status: world.publication.checks === 'pending' ? 'in_progress' : 'completed', conclusion: world.publication.checks === 'failed' ? 'failure' : 'success', ...world.publication.run}]});
      if (path === '/actions/runs/9001/jobs?filter=latest&per_page=100') return value({total_count: 3, jobs: ['check', 'Validate private runtime from a clean checkout', 'Validate Orbit knowledge change'].map(name =>
        ({name, status: 'completed', conclusion: 'success', head_sha: currentHead, ...(name === 'Validate Orbit knowledge change' ? world.publication.job : {})}))});
      return null;
    };
    for (const method of ['POST','PUT','PATCH']) mock.get('https://api.github.com').intercept({method, path: new RegExp('^' + prefix + '/')}).reply(options => ({
      statusCode: world.publication.rejectAt === options.path.slice(prefix.length) ? 403 : 200,
      data: async () => {
        world.httpCalls++;
        const body = await new Response(options.body).json(), path = options.path.slice(prefix.length); writes.push({method, path, body});
        const s = world.publication;
        if (s.beforeWrite) await s.beforeWrite(path);
        if (s.rejectAt === path) return JSON.stringify({message: 'private upstream diagnostic'});
        let result;
        if (path === '/git/refs') {assert.equal(body.sha, world.main); branch = body.ref.slice('refs/heads/'.length); result = {ref: body.ref, object: {sha: base}};}
        else if (path === '/git/blobs') {const content = Buffer.from(body.content,'base64').toString(), sha = createHash('sha1').update(content).digest('hex'); objects.set(sha,content); result = {sha};}
        else if (path === '/git/trees') {assert.equal(body.base_tree,blob); for (const entry of body.tree) {assert.equal(entry.mode,'100644'); assert.equal(entry.type,'blob'); newFiles.set(entry.path,objects.get(entry.sha));} result = {sha:blob};}
        else if (path === '/git/commits') {assert.deepEqual(body.parents,[base]); message = body.message; file = [...newFiles].find(([p]) => p.endsWith('.md'))[1]; result = {sha:head};}
        else if (path.startsWith('/git/refs/heads/')) {assert.equal(method,'PATCH'); assert.deepEqual(body,{sha:head,force:false}); refHead = head; result = {object:{sha:head}};}
        else if (path.startsWith('/contents/')) {assert.equal(body.branch, branch); assert.equal(body.sha, blob); file = Buffer.from(body.content, 'base64').toString(); message = body.message;
          world.publication.filePath = path.slice('/contents/'.length); result = {commit: {sha: head}};}
        else if (path === '/pulls/41/update-branch') {assert.equal(body.expected_head_sha, currentHead); mergeBase = world.main; currentHead = syncedHead; refHead = syncedHead; result = {message: 'Updating'};}
        else if (path === '/pulls/41/merge') {assert.deepEqual(body, {sha: currentHead, merge_method: 'merge'}); pr = {...pr, merged: true, state: 'closed', merge_commit_sha: mergeSha}; world.main = mergeSha; result = {merged: true, sha: mergeSha};}
        else if (path === '/pulls') {assert.equal(body.head, branch); assert.equal(body.base, 'main'); pr = {title: body.title, body: body.body}; result = pull(options);}
        else assert.fail('unexpected GitHub mutation');
        if (s.loseAt === path) return '{';
        if (s.changeMainAt === path) world.main = 'e'.repeat(40);
        return JSON.stringify(result);
      },
    })).persist();
  });
  t.after(h.dispose); await h.sync();
  const session = await h.session(), owner = (await h.db.prepare('SELECT owner_id FROM sessions WHERE id=?').bind(session).first()).owner_id;
  const candidate = randomUUID(), article = h.world.snapshot.articles.find(a => a.id === 'sensors-and-estimation');
  await h.db.prepare("INSERT INTO knowledge_candidates(id,owner_id,session_id,title,dedup_key,status,evidence_status,draft_markdown,placement_json,source_revision,created_at,updated_at) VALUES(?,?,?,?,?,'researching','insufficient',?,'{}',?,1,1)")
    .bind(candidate, owner, session, 'Synthetic private title', randomUUID(), 'Synthetic private draft.', h.world.snapshot.revision).run();
  const saved = await h.request('/api/candidates/' + candidate, {method: 'PATCH', body: {version: 1, snapshot_revision: h.world.snapshot.revision,
    title: 'Synthetic private title', draft_markdown: 'Synthetic private draft.', primary_domain: article.primary_domain, article_id: change.newArticle ? null : article.id, status: 'ready',
    ...(change.simple ? {evidence: null, inclusion_confirmed: true, references: change.references || []} :
      {evidence: {kind: 'experience', reference: 'Private source record must not be published', supports: 'Synthetic private evidence scope', owner_confirmed: true}})}});
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  h.world.modelResponse = {decision: 'extend', narrative: 'concept', addition_markdown: '## Synthetic publicly reviewed addition\n\nA bounded synthetic public observation.\n',
    reason: 'Private model reason must not be published', editorial_notes: 'Private editorial notes must not be published'};
  if (change.newArticle) {
    const candidateRow = await h.db.prepare('SELECT * FROM knowledge_candidates WHERE id=?').bind(candidate).first();
    h.world.modelResponse = {...h.world.modelResponse, decision:'new_article', reading_domains:['robotics'],
      assessment:{target_article_id:null,canonical_topic_id:null,same_topic:false,independent_topic:true,sufficient_material:true,has_increment:true,conflict:false,migration_required:false,
        compared_article_ids:comparisonArticles(h.world.snapshot,candidateRow,null).map(a=>a.id)},
      new_article:{slug:'synthetic-new-mechanism',title:'Synthetic new mechanism',summary:'A bounded synthetic mechanism.',tags:['synthetic'],
        relations:[{type:'related',target:article.id,reason:'Shares a stated measurement interface.'}],views:[{id:'loop_step:execution:sense',reason:'Provides observations to the execution loop.'}]}};
  }
  if(change.correction) {
    const row=await h.db.prepare('SELECT * FROM knowledge_candidates WHERE id=?').bind(candidate).first();
    const original=article.markdown.split('\n').find((line,i,all)=>line.length>10 && /^[\p{L}]/u.test(line) && !/[<>|\[\]\\`]/u.test(line) && !all[i-1]?.trim() && !all[i+1]?.trim());
    assert(original,'a regular source paragraph is available');
    h.world.modelResponse={...h.world.modelResponse,decision:'correct',new_article:null,
      addition_markdown:'A corrected synthetic measurement condition.',
      conflict_review:{outcome:'narrow',original,material:'Synthetic private draft.',reason:'The example limits the scope.'},
      assessment:{target_article_id:article.id,canonical_topic_id:null,same_topic:true,independent_topic:false,sufficient_material:true,has_increment:true,conflict:true,migration_required:false,compared_article_ids:comparisonArticles(h.world.snapshot,row,article).map(a=>a.id)}};
  }
  const generated = await h.request('/api/candidates/' + candidate + '/proposals', {method: 'POST', body: {request_id: randomUUID(), candidate_version: 2, snapshot_revision: h.world.snapshot.revision, release_scope: change.releaseScope || 'open_pr'}});
  assert.equal(generated.status, 200, JSON.stringify(generated.data));
  const route = '/api/proposals/' + candidate + '/publication';
  const read = () => h.request(route + '?version=1');
  const preview = await read(); assert.equal(preview.status, 200, JSON.stringify(preview.data));
  const body = {...preview.data.binding, public_digest: preview.data.preview.public_digest,
    ...(change.simple ? {content_confirmed: true} : {technical_reviewed: true, editorial_reviewed: true}),
    public_scope_confirmed: true, release_scope: change.releaseScope || 'open_pr'};
  return {...h, mergeSha, deploy: () => {
    if (change.newArticle) {
      const projection = preview.data.preview, id = 'synthetic-new-mechanism';
      h.world.snapshot.articles.push({id,file:id+'.md',title:'Synthetic new mechanism',primary_domain:article.primary_domain,
        markdown:projection.file.after_utf8,text:projection.file.after_utf8,content_digest:hash(projection.file.after_utf8),sections:[]});
      h.world.snapshot.topics.push({id,title:'Synthetic new mechanism',article:id});
    } else if (preview.data.preview.file.path.endsWith('.md')) {
      const a = h.world.snapshot.articles.find(a => a.id === article.id);
      a.markdown = preview.data.preview.file.after_utf8; a.content_digest = hash(a.markdown);
    }
    for (const f of preview.data.preview.files || []) {
      if (f.path.endsWith('.json')) h.world.snapshot.proposal_context[f.path] = f.after_utf8;
      if (f.path === 'content/architecture.json')
        h.world.snapshot.architecture.reading_domains = JSON.parse(f.after_utf8).reading_domains;
    }
    h.world.snapshot.revision = mergeSha;
  }, candidate, sessionId: session, owner, article, path: route, preview: preview.data, body, read,
    start: (data = body, options = {}) => h.request(route, {method: 'POST', body: data, ...options})};
}
