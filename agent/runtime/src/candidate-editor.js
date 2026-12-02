import {renderMarkdown} from './markdown.js';
import {candidateAdvice} from './candidate-advice.js';
import {knowledgeOnlyNote} from './article-body.js';

export function createCandidateEditor({get, api, announce, onSaved, onPrepare, isBusy}) {
  let detail = null, saving = false, loading = false, trigger = null;
  const dialog = get('candidate-dialog'), form = get('candidate-form');
  const error = e => {get('candidate-error').textContent = ({
    candidate_version_changed: '笔记已在其他页面更新。输入仍保留，请重新打开最新版本。',
    candidate_review_conflict: '笔记或会话状态已变化，未保存；请稍后重试。',
    candidate_snapshot_changed: '网站已更新，输入仍保留，请重新打开最新内容。',
    candidate_sync_required: '暂时无法确认网站版本，可以先保存笔记。',
    candidate_content_required: '请先选择知识分类，再整理成稿。',
    invalid_candidate_references: '参考链接请使用不含账号凭据的完整 HTTPS 地址；也可以留空。',
    invalid_candidate_placement: '归类与当前结构不一致，请重新选择。',
    candidate_architecture_review_required: '请确认按现有架构归档；架构建议另行讨论。',
    authentication_required: '请重新登录工作台。',
  })[e.message] || '暂时无法保存，请保留输入，稍后重试。';};
  const option = (value, label) => {const el = document.createElement('option'); el.value = value; el.textContent = label; return el;};
  function articleOptions(selected = '') {
    const domain = get('candidate-domain').value, select = get('candidate-article');
    select.replaceChildren(option('', '尚未指定'));
    for (const article of detail.articles.filter(a => a.primary_domain === domain)) select.append(option(article.id, article.title));
    select.value = [...select.options].some(o => o.value === selected) ? selected : '';
    controls();
  }
  function controls() {
    for (const field of form.querySelectorAll('input,textarea,select,button')) field.disabled = saving || loading;
    get('candidate-save').textContent = saving ? '正在保存…' : '保存笔记';
    get('candidate-save').disabled = saving || loading || !detail; get('candidate-export').hidden = !detail || loading;
    get('candidate-prepare').disabled = saving || loading || !detail || !get('candidate-article').value || !get('candidate-domain').value;
  }
  function preview() {get('candidate-preview').replaceChildren(renderMarkdown(get('candidate-body').value || '尚无正文。', document));}
  async function open(id, source) {
    if (isBusy() || loading || saving) return;
    trigger = source; detail = null; loading = true; get('candidate-error').textContent = '';
    get('candidate-fields').hidden = true; get('candidate-loading').hidden = false; dialog.showModal(); controls();
    try {
      detail = await api('/api/candidates/' + id);
      const c = detail.candidate, placement = JSON.parse(c.placement_json);
      get('candidate-title').value = c.title; get('candidate-body').value = knowledgeOnlyNote(c.draft_markdown);
      get('candidate-domain').replaceChildren(option('', '尚未归类'), ...detail.domains.map(d => option(d.id, d.title)));
      get('candidate-domain').value = placement.primary_domain || ''; articleOptions(placement.article_id || '');
      get('candidate-organization').replaceChildren(candidateAdvice(document, c));
      get('candidate-architecture-resolution').hidden = placement.organization?.status !== 'architecture_review';
      get('candidate-architecture-reviewed').checked = false;
      get('candidate-references').value = (detail.references || []).join('\n');
      get('candidate-reference-details').open = false;
      get('candidate-version').textContent = '学习笔记 · v' + c.version;
      get('candidate-export').href = '/api/candidates/' + c.id + '/export?version=' + c.version;
      get('candidate-fields').hidden = false; preview();
    } catch (e) {error(e);}
    finally {loading = false; get('candidate-loading').hidden = true; controls(); get(detail ? 'candidate-title' : 'candidate-cancel').focus();}
  }
  get('candidate-domain').onchange = () => articleOptions();
  get('candidate-article').onchange = controls;
  get('candidate-body').oninput = preview;
  get('candidate-cancel').onclick = () => {if (!saving) dialog.close();};
  dialog.addEventListener('cancel', e => {if (saving) e.preventDefault();});
  dialog.addEventListener('close', () => {
    const replacement = detail && [...get('candidates').querySelectorAll('button[data-candidate-id]')].find(b => b.dataset.candidateId === detail.candidate.id);
    (trigger?.isConnected ? trigger : replacement || get('close-candidates')).focus();
  });
  form.onsubmit = async event => {
    event.preventDefault(); if (saving || !detail || isBusy()) return;
    const prepare = event.submitter?.id === 'candidate-prepare', prior = detail.candidate;
    const placement = JSON.parse(prior.placement_json);
    const references = [...new Set(get('candidate-references').value.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
    const unchanged = get('candidate-title').value.trim() === prior.title && get('candidate-body').value === prior.draft_markdown &&
      (get('candidate-domain').value || null) === placement.primary_domain && (get('candidate-article').value || null) === placement.article_id &&
      JSON.stringify(references) === JSON.stringify(detail.references || []);
    const ready = prepare || unchanged && prior.status === 'ready' && prior.placement_view.selection_is_current;
    const body = {version: prior.version, snapshot_revision: detail.snapshot_revision,
      title: get('candidate-title').value, draft_markdown: get('candidate-body').value,
      primary_domain: get('candidate-domain').value || null, article_id: get('candidate-article').value || null,
      status: ready ? 'ready' : 'drafting', evidence: null, references, inclusion_confirmed: ready};
    if (!get('candidate-architecture-resolution').hidden) body.architecture_reviewed = get('candidate-architecture-reviewed').checked;
    saving = true; controls(); get('candidate-error').textContent = ''; let next = null;
    try {
      const saved = await api('/api/candidates/' + prior.id, 'PATCH', body); next = saved.candidate; onSaved(next);
      announce('笔记已保存。'); dialog.close();
    } catch (e) {error(e);}
    finally {saving = false; controls();}
    if (prepare && next) await onPrepare(next);
  };
  return {open};
}
