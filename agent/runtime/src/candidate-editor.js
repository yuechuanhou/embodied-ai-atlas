import {renderMarkdown} from './markdown.js';
import {candidateAdvice} from './candidate-advice.js';

export function createCandidateEditor({get, api, announce, onSaved, onPrepare, isBusy}) {
  let detail = null, saving = false, loading = false, trigger = null;
  const dialog = get('candidate-dialog'), form = get('candidate-form');
  const error = e => {get('candidate-error').textContent = ({candidate_version_changed: '候选已在其他页面更新。你的输入仍保留；请先复制需要的内容，再关闭并重新打开最新版本。',
    candidate_review_conflict: '候选或会话状态已变化，未保存。你的输入仍保留，请稍后重新打开核对。',
    candidate_snapshot_changed: '网站知识已更新，未保存。请保留输入，重新打开并对照最新内容。',
    candidate_sync_required: '暂时无法确认网站最新版本，可以先保存为「整理中」，稍后核对。',
    candidate_evidence_required: '这次还缺来源核对：请补充已阅读的资料或真实工程观察，并说明它支持哪些内容。未支持的笔记会继续保留。',
    candidate_evidence_placeholder: '请把测试占位文字换成真实来源和支持范围；尚未调用模型。',
    invalid_evidence_reference: '官方文档和论文请使用完整 HTTPS 链接，不包含账号凭据。',
    invalid_candidate_placement: '归属与当前知识结构不一致，请重新选择。',
    candidate_architecture_review_required: '这条候选需要先讨论归属。若你确认现有架构能容纳，请明确勾选按现有架构归档；此操作不会批准架构修改。',
    authentication_required: '请重新登录私人工作台。',
  })[e.message] || '暂时无法保存，请保留输入，稍后重试。';};
  const option = (value, label) => {const el = document.createElement('option'); el.value = value; el.textContent = label; return el;};
  function articleOptions(selected = '') {
    const domain = get('candidate-domain').value, select = get('candidate-article');
    select.replaceChildren(option('', '尚未指定 · 正式提案时决定'));
    for (const article of detail.articles.filter(a => a.primary_domain === domain)) select.append(option(article.id, article.title));
    select.value = [...select.options].some(o => o.value === selected) ? selected : '';
    get('candidate-prepare').disabled = saving || loading || !select.value || !domain;
  }
  function evidenceFields() {
    const enabled = !!get('candidate-evidence-kind').value;
    get('candidate-evidence-fields').hidden = !enabled;
    for (const id of ['candidate-reference', 'candidate-supports', 'candidate-confirm']) get(id).disabled = !enabled || saving;
    get('candidate-reference').required = false; get('candidate-supports').required = false; get('candidate-confirm').required = false;
    get('candidate-reference-label').textContent = get('candidate-evidence-kind').value === 'experience' ? '工程观察、条件与记录位置' : '已阅读来源的 HTTPS 链接';
  }
  function controls() {
    for (const field of form.querySelectorAll('input,textarea,select,button')) field.disabled = saving || loading;
    evidenceFields(); get('candidate-save').textContent = saving ? '正在保存…' : '保存私人笔记';
    get('candidate-save').disabled = saving || loading || !detail; get('candidate-export').hidden = !detail || loading;
    get('candidate-prepare').disabled = saving || loading || !detail || !get('candidate-article').value || !get('candidate-domain').value;
  }
  function preview() {get('candidate-preview').replaceChildren(renderMarkdown(get('candidate-body').value || '尚无正文。', document));}
  async function open(id, source) {
    if (isBusy() || loading || saving) return;
    trigger = source; detail = null; loading = true; get('candidate-error').textContent = '';
    get('candidate-fields').hidden = true; get('candidate-loading').hidden = false;
    dialog.showModal(); controls();
    try {
      detail = await api('/api/candidates/' + id);
      const c = detail.candidate, placement = JSON.parse(c.placement_json);
      get('candidate-title').value = c.title; get('candidate-body').value = c.draft_markdown;
      get('candidate-domain').replaceChildren(option('', '尚未归类'), ...detail.domains.map(d => option(d.id, d.title)));
      get('candidate-domain').value = placement.primary_domain || ''; articleOptions(placement.article_id || '');
      get('candidate-state').value = c.status; get('candidate-evidence-kind').value = detail.evidence?.kind || placement.source_draft?.kind || '';
      get('candidate-organization').replaceChildren(candidateAdvice(document, c));
      get('candidate-architecture-resolution').hidden = JSON.parse(c.placement_json).organization?.status !== 'architecture_review';
      get('candidate-architecture-reviewed').checked = false;
      get('candidate-reference').value = detail.evidence?.reference || placement.source_draft?.reference || ''; get('candidate-supports').value = detail.evidence?.metadata.supports || placement.source_draft?.supports || '';
      get('candidate-confirm').checked = !!detail.evidence && c.placement_view.review_is_current;
      get('candidate-source-details').open = !get('candidate-confirm').checked;
      get('candidate-source-summary').textContent = get('candidate-confirm').checked ? '来源已记录 · 相关依据未变，直接复用' : detail.evidence ? '来源已保留 · 请重新核对适用范围' : '补充一次来源 · 尚未核实';
      if (!detail.evidence && !placement.source_draft?.reference && detail.suggested_references?.length) {get('candidate-reference').value = detail.suggested_references[0];}
      get('candidate-version').textContent = '私人候选 v' + c.version + ' · 当前知识 ' + (detail.snapshot_revision?.slice(0, 8) || '尚未同步') +
        (c.placement_view.review_is_current ? ' · 来源核对仍有效' : placement.review ? ' · 相关入库依据需重新核对' : '');
      get('candidate-export').href = '/api/candidates/' + c.id + '/export?version=' + c.version;
      get('candidate-fields').hidden = false; preview();
    } catch (e) {error(e);}
    finally {loading = false; get('candidate-loading').hidden = true; controls(); get(detail ? 'candidate-title' : 'candidate-cancel').focus();}
  }
  get('candidate-domain').onchange = () => articleOptions();
  get('candidate-article').onchange = controls;
  get('candidate-evidence-kind').onchange = evidenceFields;
  get('candidate-body').oninput = preview;
  form.addEventListener('input', e => {if (e.target.id !== 'candidate-confirm') {get('candidate-confirm').checked = false; get('candidate-source-summary').textContent = '内容已变化 · 请核对来源范围';}});
  get('candidate-cancel').onclick = () => {if (!saving) dialog.close();};
  dialog.addEventListener('cancel', e => {if (saving) e.preventDefault();});
  dialog.addEventListener('close', () => {
    const replacement = detail && [...get('candidates').querySelectorAll('button[data-candidate-id]')].find(b => b.dataset.candidateId === detail.candidate.id);
    (trigger?.isConnected ? trigger : replacement || get('close-candidates')).focus();
  });
  form.onsubmit = async event => {
    event.preventDefault(); if (saving || !detail || isBusy()) return;
    const prepare = event.submitter?.id === 'candidate-prepare';
    if (prepare && (!get('candidate-evidence-kind').value || !get('candidate-reference').value.trim() || !get('candidate-supports').value.trim() || !get('candidate-confirm').checked)) {
      get('candidate-source-details').open = true; error(new Error('candidate_evidence_required')); get('candidate-evidence-kind').focus(); return;
    }
    const kind = get('candidate-evidence-kind').value;
    const body = {version: detail.candidate.version, snapshot_revision: detail.snapshot_revision,
      title: get('candidate-title').value, draft_markdown: get('candidate-body').value,
      primary_domain: get('candidate-domain').value || null, article_id: get('candidate-article').value || null,
      status: prepare ? 'ready' : get('candidate-state').value === 'ready' && !get('candidate-confirm').checked ? 'drafting' : get('candidate-state').value,
      ...(!get('candidate-confirm').checked ? {source_draft: {kind, reference: get('candidate-reference').value, supports: get('candidate-supports').value}} : {}),
      evidence: kind && get('candidate-confirm').checked ? {kind, reference: get('candidate-reference').value,
        supports: get('candidate-supports').value, owner_confirmed: get('candidate-confirm').checked} : null};
    if (!get('candidate-architecture-resolution').hidden) body.architecture_reviewed = get('candidate-architecture-reviewed').checked;
    saving = true; controls(); get('candidate-error').textContent = '';
    let next = null;
    try {const saved = await api('/api/candidates/' + detail.candidate.id, 'PATCH', body); next = saved.candidate; onSaved(saved.candidate);
      announce('私人候选已保存，尚未创建公开提案。'); dialog.close();}
    catch (e) {error(e);}
    finally {saving = false; controls();}
    if (prepare && next) await onPrepare(next);
  };
  return {open};
}
