import {ApiError} from './common.js';

// The owner can type a verification request or send the editable query from a
// conflict notice. Neither model output, history nor imported text enables search.
export function verificationQuery(message) {
  const request=message.trim();
  if (/^(?:联网核实|查资料核实|核实|查证)(?:功能|流程|机制|的|是|和|与|指|怎么|如何|会|需要|是否)/u.test(request))return null;
  const match=/^(?:(?:请|麻烦|帮我|请帮我)\s*)*(?:联网核实|查资料核实|核实一下|核实|查证一下|查证)(?:[：:\s，,]*)([^\n]*)$/u.exec(message.trim());
  return match ? match[1].trim().slice(0,1800) : null;
}
export const verificationInstructions = '用中文核实用户指定的争议。调用网页检索，优先采用原始论文、作者资料、官方文档。说明对象、条件和来源能直接支持的结论。依据不足就保留待定。只在引用来源处给出有依据的判断，不披露私有信息、不提出或执行发布操作。';
export function researchResult(result,provider) {
  const anthropic=provider==='anthropic';
  const blocks=anthropic ? result.content || [] : (result.output || []).flatMap(item=>item.content || []);
  const evidence=[];
  const searched=anthropic ? blocks.some(b=>b.type==='web_search_tool_result' && Array.isArray(b.content) && b.content.some(x=>x.type==='web_search_result')) :
    result.output?.some(x=>x.type==='web_search_call' && x.status==='completed');
  for(const b of blocks) {
    for(const c of b.citations || b.annotations || []) {
      if(!['web_search_result_location','url_citation'].includes(c.type))continue;
      try {
        const u=new URL(c.url);
        if(u.protocol==='https:' && !u.username && !u.password && !evidence.some(x=>x.url===u.href) && evidence.length<8)
          evidence.push({url:u.href,title:String(c.title || u.hostname).slice(0,200)});
      } catch {}
    }
  }
  if (!searched || !evidence.length) return {answer:'这次检索未取得可引用的资料，分歧保留待定。',references:[],candidate:null,cited_source_ids:[]};
  const answer=blocks.filter(b=>['text','output_text'].includes(b.type)).map(b=>b.text).join('\n\n').trim();
  if(!answer || answer.length>24000)throw new ApiError(502,'model_output_incomplete');
  return {answer,references:evidence,candidate:null,cited_source_ids:[]};
}
