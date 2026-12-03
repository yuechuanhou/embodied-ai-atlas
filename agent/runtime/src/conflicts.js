import {marked} from 'marked';

const str = {type:'string'};
const fields = properties => ({type:'object',additionalProperties:false,required:Object.keys(properties),properties});
const optional = properties => ({anyOf:[{type:'null'},fields(properties)]});
export const noticeSchema = optional({article_id:str, original:str, other:str, reason:str});
export const conflictSchema = optional({outcome:{type:'string',enum:['keep_both','keep_original','replace','narrow','unresolved']},
  original:str, material:str, reason:str});

export const conflictPolicy = '先比较对象、版本、时间、定义和使用条件。不同条件可并存。旧文或新材料均无优先权，模型记忆不是证据，未提及不等于明确否定。只在直接依据支持时保留较准确表述；反例只能收窄过强结论。双方依据不足时保存疑点与需要确认的具体信息。';
export function correctionRequested(question) {
  if(question.startsWith('「') && question.includes('」\n'))question=question.slice(question.lastIndexOf('」\n')+2);
  return !/^(?:不要|不用|先别|别|假设|如果|假如)|[？?]/u.test(question.trim()) &&
    /^(?:(?:请|麻烦|能否|帮我|请帮我|我想|我发现|我觉得)\s*)*(?:(?:把|将).{0,180}(?:改成|改为|改一下|修正|更正)|(?:这(?:里|句|段|句话|一段)|原文|文章里).{0,70}(?:写错|有误|应改|不对|不准确|过时)|(?:纠正|纠错|修正|更正|修改|改一下)(?:一下)?(?:这|原文|文章|上面|该)|correct\b|replace\b)/iu.test(question.trim());
}

// Accept only a retrievable Atlas quote and a distinct claim actually supplied
// this turn. Model memory and invented quotations cannot produce a notice.
export function groundedNotice(notice, sources, question, selected) {
  if (!notice || ![notice.original,notice.other,notice.reason].every(s=>typeof s==='string' && s.trim().length && s.length<=2000) ||
      notice.original.trim()===notice.other.trim()) return null;
  const source=sources.find(s=>s.article_id===notice.article_id && s.excerpt.includes(notice.original));
  if (!source || ![question,selected,...sources.map(s=>s.excerpt)].some(s=>s?.includes(notice.other))) return null;
  return {article_id:source.article_id,title:source.title,url:source.url,original:notice.original,other:notice.other,reason:notice.reason};
}

export function correctedParagraph(markdown, original, replacement) {
  const plain = line => typeof line==='string' && line.trim()===line && line.length>0 && line.length<=2000 &&
    !/[\u0000-\u001f\u007f<>|\[\]\\`]/u.test(line) && !/^(?:[#>*_~!:+-]|\d+[.)]\s)/u.test(line);
  if (!plain(original) || !plain(replacement) || original===replacement) return null;
  const lines=markdown.split('\n'), index=lines.indexOf(original);
  if (index<=0 || lines[index-1].trim() || lines[index+1]?.trim() || lines.lastIndexOf(original)!==index) return null;
  const paragraph=(source,line)=>marked.lexer(source).some(t=>t.type==='paragraph' && t.raw.trimEnd()===line);
  if (!paragraph(markdown,original)) return null;
  lines[index]=replacement;
  const after=lines.join('\n');
  return paragraph(after,replacement) ? after : null;
}
