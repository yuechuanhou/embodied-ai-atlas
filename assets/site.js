(() => {
  'use strict';
  const DATA = JSON.parse(document.getElementById('atlas-data').textContent);
  const PAGES = DATA.pages, ARCH = DATA.architecture;
  const byId = Object.fromEntries(PAGES.map(p => [p.id, p]));
  const sections = Object.fromEntries(DATA.sections.map(s => [s.id, s]));
  const stageById = Object.fromEntries(ARCH.lifecycle.map(s => [s.id, s]));
  const loopById = Object.fromEntries(ARCH.loops.map(l => [l.id, l]));
  const contextById = Object.fromEntries(ARCH.contexts.map(c => [c.id, c]));
  const topicById = Object.fromEntries(DATA.topics.map(t => [t.id, t]));
  const app = document.getElementById('app');
  const agentName = DATA.site.agent_name || 'Orbit';
  const readerMode = new URLSearchParams(location.search).get('atlas_reader') === '1' && window.parent !== window;
  let visibleAnchor = '';
  let sidebarOpen = false, searchOpen = false, searchResults = [], searchSelected = 0;
  const groupState = new Map(), positions = new Map();
  let searchOpener = null;
  const narrowScreen = () => typeof matchMedia === 'function' && matchMedia('(max-width: 800px)').matches;
  const readPreference = (key,fallback) => {try{return localStorage.getItem(key) ?? fallback;}catch(_){return fallback;}};
  let sidebarCollapsed = readPreference('atlasSidebarCollapsed','true') === 'true';
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const eattr = esc;
  const linkView = (view,id) => '?view=' + encodeURIComponent(view) + '&id=' + encodeURIComponent(id);
  const linkArticle = (id,context,anchor) =>
    '?page=' + encodeURIComponent(id) + (context ? '&context=' + encodeURIComponent(context) : '') +
    (anchor ? '#' + encodeURIComponent(anchor) : '');
  const getTheme = () => { try { return localStorage.getItem('atlasTheme') || 'light'; } catch (_) { return 'light'; } };
  let activeTheme=getTheme();
  const setTheme = t => { activeTheme=t;document.documentElement.setAttribute('data-theme',t); try {localStorage.setItem('atlasTheme',t);}catch (_){} };
  setTheme(activeTheme);

  // A portable export may be opened under file:, blob: or in a sandboxed preview.
  // Keep its internal routes in the fragment so navigation never reloads the file.
  const standalone = document.documentElement.hasAttribute?.('data-standalone');
  const localBase = 'https://atlas.invalid/';
  let memoryRoute = '';
  function currentUrl() {
    if (!standalone) return new URL(location.href);
    const local = memoryRoute || (location.hash.startsWith('#?') ? location.hash.slice(1) : location.search + location.hash);
    return new URL(local,localBase);
  }
  const currentHash = () => {try{return decodeURIComponent(currentUrl().hash.slice(1));}catch(_){return '';}};
  const viewLinks = {home:'?page=home',knowledge:'?view=knowledge',learning:'?view=learning',research:'?view=research'};
  const viewNames = {home:'System',knowledge:'Knowledge',learning:'Learning',research:'Research'};
  const pageTitles={home:'Embodied AI Atlas',knowledge:'Knowledge Domains',learning:'Learning Paths',research:'Research Index'};
  const reading = Object.fromEntries(ARCH.reading_domains.map(d=>[d.id,d]));
  const paths = Object.fromEntries(ARCH.reading_paths.map(p=>[p.id,p]));
  const research = PAGES.filter(p=>p.primary_domain==='industry');
  const references = PAGES.filter(p=>p.primary_domain==='reference');
  const perspectives = id => ARCH.reading_domains.flatMap(domain=>{
    const entry=domain.entries.find(e=>e.article===id);
    return entry ? [{domain,entry}] : [];
  });
  const headingTitle = e => byId[e.article].toc.find(h=>h.id===e.anchor)?.title || byId[e.article].title;
  const namesFor = p => perspectives(p.id).map(x=>x.domain.name).join(' · ') || sections[p.primary_domain].name;
  const known = (map,id) => Object.hasOwn(map,id);
  const routes = {stage:stageById,loop:loopById,domain:sections,context:contextById,reading};
  function route() {
    const params = currentUrl().searchParams;
    const page = params.get('page');
    if (page && known(byId,page)) {
      const ctx = params.get('context') || '';
      return {type:'article',id:page,context:articleInContext(page,ctx) ? ctx : ''};
    }
    const view=params.get('view'),id=params.get('id');
    if(known(viewLinks,view))return {type:view};
    if(known(routes,view)&&known(routes[view],id))return {type:view,id};
    return {type:'home'};
  }
  const unique = ids => [...new Set(ids)].filter(id => byId[id]);
  const stageArticleIds = stage => unique(stage.topics.flatMap(t => t.articles));
  const articlesForStage = id => stageArticleIds(stageById[id]);
  const articleInContext = (id, ctx) => {
    if (!ctx) return false;
    const [kind,v,...extra]=ctx.split(':');
    if(!v||extra.length||!known(byId,id))return false;
    if(kind==='reading')return known(reading,v)&&reading[v].entries.some(e=>e.article===id);
    if(kind==='path')return known(paths,v)&&paths[v].entries.some(e=>e.article===id);
    if(kind==='research')return v==='index'&&research.some(p=>p.id===id);
    if(!['loop','stage','context'].includes(kind)||!known(routes[kind],v))return false;
    if (kind === 'stage' && stageById[v]) return articlesForStage(v).includes(id);
    if (kind === 'loop' && loopById[v]) return loopById[v].steps.some(step => step.articles.includes(id));
    if (kind === 'context' && contextById[v]) return contextById[v].articles.includes(id);
    return false;
  };
  const navContext = r => ['stage','loop','context','reading'].includes(r.type) ? r.type + ':' + r.id : '';
  const articleLink = (p,ctx,anchor) => linkArticle(p.id,ctx && articleInContext(p.id,ctx) ? ctx : '',anchor);
  const viewLabel = ctx => {
    const [kind,id] = ctx.split(':');
    return kind === 'stage' && stageById[id] ? id + ' · ' + stageById[id].title
      : kind === 'loop' && loopById[id] ? loopById[id].title
      : kind === 'context' && contextById[id] ? contextById[id].title
      : kind==='reading' ? reading[id].name : kind==='path' ? paths[id].title
      : kind==='research' ? '研究案例' : '';
  };
  const viewHref = ctx => {const [type,id] = ctx.split(':');return type==='path'?viewLinks.learning : type==='research'?viewLinks.research : linkView(type,id);};
  const card = (title,body,url,extra='') =>
    '<a class="atlas-card" href="' + eattr(url) + '"><span class="atlas-card-title">' + esc(title) +
    '</span><span class="atlas-card-body">' + esc(body || '') +
    '</span>' + (extra ? '<small>' + esc(extra) + '</small>' : '') + '</a>';
  const articleCards = (ids,ctx='',empty='此主题目前没有单独收录的文章；以后可随学习自然扩展。') => {
    const pages=unique(ids).map(id => byId[id]);
    if (!pages.length) return '<p class="empty-hint">' + esc(empty) + '</p>';
    return '<div class="atlas-card-grid">' + pages.map(p => card(p.title,p.summary,articleLink(p,ctx),namesFor(p))).join('') + '</div>';
  };
  const knowledgeEntries=(entries,ctx='')=>{
    if(!entries?.length)return '<p class="empty-hint">保留主题位置 · 尚未收录专文</p>';
    return '<ul class="knowledge-rows">'+entries.map(entry=>{
      const p=byId[entry.article];
      return '<li><a href="'+eattr(articleLink(p,ctx,entry.anchor))+'">'+esc(entry.title)+'</a><p>'+esc(entry.reason||p.summary)+
        '</p><small>'+esc(namesFor(p))+'</small></li>';
    }).join('')+'</ul>';
  };
  const heading = (k,title,subtitle) =>
    '<div class="section-heading"><div><div class="section-kicker">' + esc(k) +
    '</div><h2>' + esc(title) + '</h2>' + (subtitle ? '<p>' + esc(subtitle) + '</p>' : '') + '</div></div>';
  const blocks = items => '<div class="atlas-card-grid">' + items.join('') + '</div>';

  const vectors={
    menu:'M4 6h16M4 12h16M4 18h16',
    search:'M20 20l-5-5M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Z',
    theme:'M19 15a8 8 0 0 1-10-11 8.5 8.5 0 1 0 10 11Z',
    right:'M4 12h16m-6-6 6 6-6 6',back:'M20 12H4m6-6-6 6 6 6',
    math:'M3 13h4l3 7 5-16h6M15 12l6 6m0-6-6 6',
    computing:'M6 6h12v12H6zM10 10h4v4h-4zM9 3v3m6-3v3M9 18v3m6-3v3M3 9h3m-3 6h3m12-6h3m-3 6h3',
    data:'M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0Zm0 0v12c0 4 16 4 16 0V6M4 12c0 4 16 4 16 0',
    ai:'M6 8l6-4 6 4v8l-6 4-6-4zM6 8l6 4 6-4m-6 4v8M3 6l3 2m12 8 3 2m0-12-3 2M6 16l-3 2',
    robotics:'M3 21h13m-11 0 2-9m5 9-2-9m1-3 5-4m2 2-7 5M17 3l3 1 1 3-2 2M11 10a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z',
    'systems-eng':'M9 3h6v5H9zM3 16h6v5H3zm12 0h6v5h-6zM12 8v4m-6 4v-4h12v4'
  };
  const icon = (id,size=18) => '<svg aria-hidden="true" width="'+size+'" height="'+size+'" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round"><path d="'+vectors[id]+'"/></svg>';
  const brandMark = '<svg class="brand-glyph" viewBox="0 0 64 64" aria-hidden="true"><use href="#atlas-brand-mark"></use></svg>';
  function activeView(r){
    if(known(viewLinks,r.type))return r.type;
    if(r.type==='reading'||r.type==='domain')return r.id==='industry'?'research':'knowledge';
    if(r.type!=='article')return 'home';
    if(r.context.startsWith('path:'))return 'learning';
    if(/^(stage|loop|context):/.test(r.context))return 'home';
    return byId[r.id].primary_domain==='industry'?'research':'knowledge';
  }
  function sidebar(r) {
    const origin = r.type==='article'?r.context:navContext(r);
    const grouped = [
      ['System Overview',ARCH.lifecycle.map(s=>[s.id+'　'+s.en,linkView('stage',s.id)]),r.type==='home'||origin.startsWith('stage:')],
      ['Core Loops',ARCH.loops.map(l=>[l.title,linkView('loop',l.id)]),origin.startsWith('loop:')],
      ['Knowledge Domains',ARCH.reading_domains.map(d=>[d.en,linkView('reading',d.id)]),activeView(r)==='knowledge'],
      ['Learning Paths',ARCH.reading_paths.map(p=>[p.en,viewLinks.learning+'#path-'+p.id]),activeView(r)==='learning'],
      ['Explore by Context',ARCH.contexts.map(c=>[c.title,linkView('context',c.id)]),origin.startsWith('context:')],
      ['Research & Reference',[[pageTitles.research,viewLinks.research],...references.map(p=>[p.title,linkArticle(p.id)]),
        ['Atlas Architecture','https://github.com/yuechuanhou/embodied-ai-atlas/blob/main/ARCHITECTURE.md']],activeView(r)==='research']
    ];
    return '<aside class="sidebar" id="sidebar" aria-label="知识导航">'+
      '<button class="icon-btn sidebar-close" data-nav-toggle aria-label="关闭导航">×</button>'+
      '<a class="brand" href="?page=home">'+brandMark+'<span class="brand-title">Embodied AI Atlas</span></a>'+
      '<div class="v02-nav">'+grouped.map(([name,links,opened])=>
        '<details class="nav-group" data-group="'+eattr(name)+'"'+((groupState.get(name)??opened)?' open':'')+'><summary>'+esc(name)+'</summary>'+
        links.map(([label,url])=>{
          const current=url===(viewLinks[r.type]||linkView(r.type,r.id));
          const source=origin&&url===viewHref(origin);
          return '<a href="'+eattr(url)+'" class="nav-link'+(current?' active':'')+(source?' nav-source':'')+'"'+
            (current?' aria-current="page"':'')+'>'+esc(label)+'</a>';
        }).join('')+'</details>').join('')+'</div>'+
      '<div class="sidebar-foot">v'+esc(DATA.site.version)+' · '+esc(DATA.site.asOf)+'</div></aside>'+
      '<div id="sidebar-scrim" class="sidebar-scrim"></div>';
  }
  function topbar(r) {
    const active=activeView(r);
    const nav=Object.entries(viewLinks).map(([k,href])=>'<a href="'+href+'" lang="en"'+(active===k?' aria-current="'+(r.type===k?'page':'location')+'"':'')+'>'+viewNames[k]+'</a>').join('');
    return '<header class="topbar"><div class="topbar-left">'+
      '<button class="icon-btn" id="nav-toggle" data-nav-toggle aria-controls="sidebar" aria-expanded="false" aria-label="Show navigation">'+icon('menu',20)+'</button>'+
      '<a class="wordmark" href="?page=home">'+brandMark+'<span>Embodied AI Atlas</span></a></div>'+
      '<nav class="primary-nav" aria-label="全站导航">'+nav+'</nav>'+
      '<div class="top-actions"><button class="search-trigger" id="open-search" aria-label="搜索">'+icon('search')+'<span>搜索</span><kbd>/</kbd></button>'+
      '<button class="icon-btn" id="theme-button" aria-label="切换深浅色">'+icon('theme',20)+'</button>'+
      (DATA.private_agent_origin?'<a id="open-private-agent" class="private-agent-link" href="'+eattr(DATA.private_agent_origin)+'" rel="noopener noreferrer" aria-label="向 '+eattr(agentName)+' 提问">'+brandMark+'<span>'+esc(agentName)+'</span></a>':'')+
      '</div></header>';
  }

  function syncNavigation(focusDrawer=false) {
    const sidebar=document.getElementById('sidebar'),button=document.getElementById('nav-toggle');
    if(!sidebar||!button)return;
    const narrow=narrowScreen(),visible=narrow?sidebarOpen:!sidebarCollapsed;
    sidebar.hidden=!visible;
    sidebar.toggleAttribute('inert',!visible);
    sidebar.classList.toggle('open',narrow&&visible);
    app.querySelector('.app-shell').classList.toggle('sidebar-collapsed',!narrow&&sidebarCollapsed);
    document.getElementById('sidebar-scrim').classList.toggle('open',narrow&&visible);
    button.setAttribute('aria-expanded',String(visible));
    button.setAttribute('aria-label',visible?'Hide navigation':'Show navigation');
    document.body.style.overflow=(searchOpen||(narrow&&visible))?'hidden':'';
    document.querySelector('.workspace')?.toggleAttribute('inert',narrow&&visible);
    requestAnimationFrame(drawLifecycleEdges);
    if(focusDrawer&&narrow&&visible)sidebar.querySelector('button')?.focus();
  }
  function closeNavigation() {
    sidebarOpen=false;syncNavigation();document.getElementById('nav-toggle')?.focus();
  }
  function trapFocus(event,container) {
    if(event.key!=='Tab')return;
    const items=[...container.querySelectorAll('a[href],button,input,summary,[tabindex="0"]')].filter(x=>{
      const closed=x.closest('details:not([open])');
      return !x.disabled&&!x.closest('[inert],[hidden]')&&(!closed||x===closed.querySelector('summary'));
    });
    if(!items.length)return;
    const index=items.indexOf(document.activeElement);
    if(event.shiftKey&&(index<=0)){event.preventDefault();items.at(-1).focus();}
    else if(!event.shiftKey&&(index===items.length-1||index<0)){event.preventDefault();items[0].focus();}
  }

  function lifecycleDiagram() {
    const subtitles={
      '01':'任务、场景与验收',
      '02':'本体、硬件与系统架构',
      '03':'感知、决策与动作执行',
      '04':'数据、训练与能力改进',
      '05':'集成、部署与运行诊断',
      '06':'效果验证与改进归因'
    };
    const node=id=>'<a class="life-node" data-stage="'+id+'" href="'+eattr(linkView('stage',id))+'"><span class="life-num">'+id+
      '</span><div><strong lang="en">'+esc(stageById[id].en)+'</strong><small>'+esc(subtitles[id])+'</small></div></a>';
    return '<div class="lifecycle-map" role="group" aria-label="Embodied Intelligence Lifecycle" aria-describedby="lifecycle-description">'+
      '<p class="crosscut-caption">贯穿全程<span aria-hidden="true"> · </span><span>Systems Engineering</span><span aria-hidden="true"> · </span><span>Verification &amp; Validation</span></p>'+
      '<div class="lifecycle-network" id="lifecycle-network"><svg class="lifecycle-edges" aria-hidden="true" focusable="false"></svg>'+
      '<div class="lifecycle-nodes"><div class="feedback-stages" id="feedback-stages" role="group" aria-label="Stages 01 through 05">'+node('01')+node('02')+
      '<div class="life-pair">'+node('03')+node('04')+'</div>'+node('05')+'</div>'+node('06')+'</div>'+
      '<span class="feedback-caption" id="feedback-caption">Feedback to 01–05</span></div>'+
      '<p id="lifecycle-description" class="atlas-note">各环节可以并行推进，评估结果可反馈到前五个环节。</p></div>';
  }
  function drawLifecycleEdges(){
    const network=document.getElementById('lifecycle-network');if(!network)return;
    const svg=network.querySelector('svg'),box=network.getBoundingClientRect();if(!box.width)return;
    const pos={};
    for(const el of network.querySelectorAll('[data-stage]')){
      const b=el.getBoundingClientRect();pos[el.dataset.stage]={x:b.x-box.x,y:b.y-box.y,w:b.width,h:b.height};
    }
    if(Object.keys(pos).length!==6)return;
    const top=id=>[pos[id].x+pos[id].w/2,pos[id].y-4];
    const bottom=id=>[pos[id].x+pos[id].w/2,pos[id].y+pos[id].h+4];
    const path=(d,kind='system',both=false)=>'<path class="edge '+kind+'" d="'+d+'" marker-end="url(#arrow-'+kind+')"'+(both?' marker-start="url(#arrow-'+kind+')"':'')+'/>';
    let paths='';
    const a=pos['03'],b=pos['04'],stacked=Math.abs(a.y-b.y)>=20;
    const edges=stacked?[['01','02'],['02','03'],['04','05'],['05','06']]:[['01','02'],['02','03'],['02','04'],['03','05'],['04','05'],['05','06']];
    for(const [from,to] of edges){
      const f=bottom(from),t=top(to),mid=(f[1]+t[1])/2;
      paths+=path('M '+f.join(' ')+' V '+mid+' H '+t[0]+' V '+t[1]);
    }
    if(!stacked)paths+=path('M '+(a.x+a.w+7)+' '+(a.y+a.h/2)+' H '+(b.x-7),'coupling',true);
    else paths+=path('M '+(a.x+a.w/2)+' '+(a.y+a.h+5)+' V '+(b.y-5),'coupling',true);
    const group=network.querySelector('#feedback-stages').getBoundingClientRect();
    const bracketX=Math.max(24,Math.min(...['01','02','03','04','05'].map(id=>pos[id].x))-22);
    const groupTop=group.y-box.y+3,groupBottom=group.bottom-box.y-3;
    const groupMid=(groupTop+groupBottom)/2,railX=Math.max(8,bracketX-28);
    paths+='<path class="feedback-bracket" d="M '+(bracketX+9)+' '+groupTop+' H '+bracketX+' V '+groupBottom+' H '+(bracketX+9)+'"/>';
    const last=bottom('06'),floor=box.height-11;
    paths+=path('M '+last.join(' ')+' V '+floor+' H '+railX+' V '+groupMid+' H '+(bracketX-3),'feedback');
    const caption=document.getElementById('feedback-caption');
    caption.style.left=((last[0]+railX)/2)+'px';caption.style.top=floor+'px';
    svg.setAttribute('viewBox','0 0 '+box.width+' '+box.height);
    svg.innerHTML='<defs>'+['system','coupling','feedback'].map(kind=>'<marker id="arrow-'+kind+'" markerWidth="5" markerHeight="5" refX="4.5" refY="2.5" orient="auto-start-reverse"><path d="M0 0 L5 2.5 L0 5 Z" class="arrow-'+kind+'"/></marker>').join('')+'</defs>'+paths;
  }
  function domainGrid(){
    return '<div class="domain-grid">'+ARCH.reading_domains.map(d=>
      '<a class="domain-card" href="'+eattr(linkView('reading',d.id))+'"><span class="domain-meta">'+icon(d.id,24)+
      '<span>'+d.entries.length+' 篇</span></span><h3 lang="en">'+esc(d.en)+'</h3><p>'+esc(d.name)+' · '+esc(d.summary)+'</p></a>'
    ).join('')+'</div>';
  }
  function home() {
    return '<main class="page-container atlas-home">'+
      '<section class="home-hero"><div><div class="eyebrow">A Living Robotics Knowledge Atlas</div>'+
      '<h1 lang="en">Embodied AI, <em>connected.</em></h1><p class="home-description">理解完整系统，探索核心机制，连接技术知识。</p></div>'+
      '<div class="hero-actions"><a class="btn-primary" href="#lifecycle">探索系统地图</a><a class="btn-secondary" href="#domains">浏览知识领域</a></div></section>'+
      '<section id="lifecycle">'+heading('SYSTEM OVERVIEW','The Embodied Intelligence Lifecycle','')+lifecycleDiagram()+'</section>'+
      '<section id="loops">'+heading('CORE MECHANISMS','Explore Core Loops','从三个反馈机制理解机器人怎样执行、学习和持续改进。')+
      '<div class="loop-card-grid">'+ARCH.loops.map(l=>card(l.title,l.question,linkView('loop',l.id),l.steps.map(step=>step.title).join(' · '))).join('')+'</div></section>'+
      '<section id="domains">'+heading('Knowledge',pageTitles.knowledge,'从不同领域进入同一篇文章，各自从相关章节开始读。')+domainGrid()+'</section>'+
      '<section>'+heading('Practice','Explore by Context','围绕实际问题，连接不同领域的知识。')+blocks(ARCH.contexts.map(c=>card(c.title,c.description,linkView('context',c.id))))+'</section>'+
      '<footer class="atlas-foot">Embodied AI Atlas　·　v'+esc(DATA.site.version)+'<a href="?page=reading-list">论文与资料</a><a href="?page=glossary">术语速查</a></footer></main>';
  }
  const titleBlock=(label,title,desc,action='')=>'<div class="heading-row"><div>'+
    (label?'<div class="eyebrow">'+esc(label)+'</div>':'')+'<h1 lang="en">'+esc(title)+'</h1><p>'+esc(desc)+'</p></div>'+action+'</div>';
  const searchBox=()=>'<button class="wide-search" data-quick-search>'+icon('search',20)+'搜索文章、术语与章节<kbd>/</kbd></button>';
  function knowledgePage(){
    const tech=PAGES.filter(p=>!['industry','reference'].includes(p.primary_domain));
    // New articles from the existing writer remain visible before they are curated.
    const unlisted=tech.filter(p=>!perspectives(p.id).length);
    return '<main class="page-container reading-index">'+titleBlock('Technical Library',pageTitles.knowledge,'六个领域，'+tech.length+' 篇技术文章。按学习目标选择入口，直达相关章节。',searchBox())+
      '<section id="domains">'+domainGrid()+'</section>'+
      '<section>'+heading('Quick Access','Featured Topics')+'<div class="topic-strip">'+
      ['flow-matching','action-representation','ik','vio','reinforcement-learning','world-model'].map(id=>{
        const t=topicById[id];return '<a href="'+eattr(linkArticle(t.article,'',t.anchor))+'">'+esc(t.title)+icon('right',15)+'</a>';
      }).join('')+'</div></section>'+
      (unlisted.length?'<section>'+heading('More','Additional Articles')+articleCards(unlisted.map(p=>p.id))+'</section>':'')+
      '<section>'+heading('Resources','Reference Library')+articleCards(references.map(p=>p.id))+'</section></main>';
  }
  function readingPage(id){
    const d=reading[id],ctx='reading:'+id;
    return '<main class="page-container reading-index"><a class="return-line" href="?view=knowledge" data-return-source>'+icon('back',16)+'全部知识领域</a>'+
      titleBlock('',d.en,d.name+' · '+d.summary,searchBox())+
      '<nav class="domain-tabs" aria-label="切换领域">'+ARCH.reading_domains.map(x=>'<a href="'+eattr(linkView('reading',x.id))+'"'+(x.id===id?' aria-current="page"':'')+'>'+esc(x.name)+'</a>').join('')+'</nav>'+
      '<div class="reading-list">'+(d.entries.length?d.entries.map((entry,i)=>{
        const p=byId[entry.article],url=articleLink(p,ctx,entry.anchor);
        return '<a class="reading-line" data-entry="'+eattr(p.id)+'" href="'+eattr(url)+'"><span class="ordinal">'+String(i+1).padStart(2,'0')+'</span>'+
            '<div><h2>'+esc(p.title)+'</h2><p>'+esc(!entry.anchor && entry.reason===d.summary?p.summary:entry.reason)+'</p></div>'+
            '<span class="start-at">'+esc(entry.anchor?headingTitle(entry):'阅读全文')+icon('right',16)+'</span></a>';
      }).join(''):'<p class="empty-hint">暂未收录</p>')+'</div></main>';
  }
  function learningPage(){
    return '<main class="page-container reading-index">'+titleBlock('Guided Reading',pageTitles.learning,'按目标串联已有文章。可以从任一步开始，读完再回到这里。')+
      '<div class="paths">'+ARCH.reading_paths.map(path=>'<section id="path-'+eattr(path.id)+'" class="path-sheet"><div class="overline">阅读示例　/　'+path.entries.length+' 节</div>'+
        '<h2 lang="en">'+esc(path.en)+'</h2><p>'+esc(path.goal)+'</p><p class="start-note">'+esc(path.start)+'</p><ol>'+
        path.entries.map(e=>'<li><a href="'+eattr(articleLink(byId[e.article],'path:'+path.id,e.anchor))+'"><strong>'+esc(e.title)+'</strong><span>'+esc(e.reason)+'</span></a></li>').join('')+
        '</ol><div class="apply"><b>应用问题</b>'+esc(path.question)+'</div></section>').join('')+'</div></main>';
  }
  const relatedTopics=id=>(ARCH.research_topics[id]||[]).map(t=>topicById[t]);
  const topicLink=t=>'<a href="'+eattr(linkArticle(t.article,'',t.anchor))+'">'+esc(t.title)+'</a>';
  function researchPage(){
    const overview=byId['industry-landscape'];
    return '<main class="page-container reading-index">'+titleBlock('Industry Studies',pageTitles.research,'按机构与模型比较数据来源、训练方式和实验条件。版本与数据口径见各篇原文。',searchBox())+
      '<div class="research-summary"><a href="'+eattr(articleLink(overview,'research:index'))+'"><b>'+esc(overview.title)+'</b> '+icon('right')+'</a><a href="?page=reading-list">论文与官方资料索引</a></div>'+
      '<div class="research-grid">'+research.filter(p=>p.id!==overview.id).map(p=>{
        const links=relatedTopics(p.id);
        return '<section><a class="case-link" href="'+eattr(articleLink(p,'research:index'))+'"><h2>'+esc(p.title)+icon('right',17)+'</h2><p>'+esc(p.summary)+'</p></a>'+
        (links.length?'<div class="case-topics">相关原理　'+links.map(topicLink).join('')+'</div>':'')+'</section>';
      }).join('')+'</div></main>';
  }

  const pageShell = (label,title,summary,body) =>
    '<main class="page-container atlas-index-page"><div class="view-header"><div class="article-category">' +
    esc(label) + '</div><h1>' + esc(title) + '</h1><p>' + esc(summary) +
    '</p></div>' + body + '</main>';
  function stagePage(id) {
    const s=stageById[id],ctx='stage:'+id;
    let body = '<p class="role-note">'+esc(s.summary)+'</p><section>' + heading('System Role','Key Responsibilities') +
      '<div class="stage-topics">' + s.topics.map(t =>
        '<div class="stage-topic"><div class="stage-topic-title"><span>' + esc(t.id) + '</span><h3>' +
        esc(t.en) + '</h3><small>'+esc(t.title)+'</small></div>' + knowledgeEntries(t.entries,ctx) + '</div>').join('') +
      '</div></section><section>' + heading('CROSS-SYSTEM CONNECTIONS','How this stage connects') +
      blocks(s.connections.map(c => card(stageById[c.to].en,c.label,linkView('stage',c.to),'Stage '+c.to))) +
      '</section><section>' + heading('ASSOCIATED LOOPS','Participating mechanisms') +
      blocks(s.loops.map(l => card(loopById[l].title,loopById[l].question,linkView('loop',l)))) + '</section>';
    if(id==='06')body += '<p class="atlas-note">评估结果可以反馈到任务、本体、执行、学习或集成环节。</p>';
    return pageShell('System / Stage '+id,s.en,s.title+' · '+s.question,body);
  }
  function loopPage(id) {
    const l=loopById[id],ctx='loop:'+id;
    let body='<section>' + heading('MECHANISM','Process & Feedback','从任一步骤进入相关知识，再沿反馈关系理解完整机制。') +
      '<nav class="loop-overview" aria-label="Loop mechanism">'+l.steps.map((step,i)=>'<a href="#loop-step-'+esc(step.id)+'"><small>'+String(i+1).padStart(2,'0')+'</small>'+esc(step.title)+'</a>').join('')+'<span class="loop-overview-feedback">↺ '+esc(l.feedback)+'</span></nav><div class="loop-steps">' + l.steps.map((s,i) =>
        '<div class="loop-step" id="loop-step-'+eattr(s.id)+'"><div class="loop-step-title"><span>' + String(i+1).padStart(2,'0') +
        '</span><div><h3>' + esc(s.title) + '</h3><p>' + esc(s.detail) + '</p></div></div>' +
        knowledgeEntries(s.entries,ctx) + '</div>').join('') + '</div>' +
      '<div class="loop-return">↺ &nbsp; ' + esc(l.feedback) + '</div></section>' +
      '<section>' + heading('SYSTEM PARTICIPATION','Related Lifecycle Stages') +
      blocks(l.stages.map(sid => card('Stage '+sid+' · '+stageById[sid].en,stageById[sid].question,linkView('stage',sid)))) +
      '</section><section>' + heading('INTERACTIONS','Cross-Loop Connections') +
      blocks(l.interactions.map(c => card(loopById[c.to].title,c.label,linkView('loop',c.to)))) + '</section>';
    return pageShell('CORE LOOP / '+id.toUpperCase(),l.title,l.question,body);
  }
  function domainPage(id) {
    const s=sections[id],articles=PAGES.filter(p=>p.primary_domain===id);
    let body='<section>' + heading('CANONICAL ARTICLES','Knowledge in this domain',
      '浏览本领域已经收录的文章与技术主题。') +
      articleCards(articles.map(p=>p.id)) + '</section>';
    const subtopics=DATA.topics.filter(t=>t.kind==='section' && t.primary_domain===id);
    if(subtopics.length) body += '<section>' + heading('SECTION-LEVEL TOPICS','Concepts within existing articles',
      '直接进入文章中对应的技术章节。') +
      blocks(subtopics.map(t => card(t.title,'Canonical section in '+byId[t.article].title,
        linkArticle(t.article,'',t.anchor),'Topic: '+t.id))) + '</section>';
    return pageShell('KNOWLEDGE DOMAIN / '+s.eyebrow,s.name,
      articles.length+' 篇文章 · 按技术机制组织的领域目录',body);
  }
  function contextPage(id) {
    const c=contextById[id];
    const body='<section>'+heading('CROSS-DOMAIN ENTRIES','Relevant Knowledge',
      '选择与你当前问题相关的知识入口。') +
      articleCards(c.articles,'context:'+id)+'</section>';
    return pageShell('PROFESSIONAL CONTEXT',c.title,c.description,body);
  }

  const relationLabels = {
    depends_on:['Depends on','Foundation for'],
    part_of:['Part of','Contains'],
    enables:['Enables','Enabled by'],
    compares_with:['Compare with','Compare with'],
    illustrated_by:['Illustrated by','Illustrates'],
    related:['Related','Related']
  };
  function connectionsForArticle(articleId) {
    const ids=new Set(DATA.topics.filter(t=>t.article===articleId).map(t=>t.id));
    const links=[];
    for(const r of DATA.relations) {
      const source=topicById[r.from], target=topicById[r.to];
      if(!source||!target) continue;
      if(ids.has(r.from))
        links.push({source,topic:target,label:relationLabels[r.type]?.[0] || r.type});
      else if(ids.has(r.to))
        links.push({source:target,topic:source,label:relationLabels[r.type]?.[1] || r.type});
    }
    const seen=new Set();
    return links.filter(x=>{const key=x.source.id+'::'+x.topic.id+'::'+x.label;if(seen.has(key))return false;seen.add(key);return true;});
  }
  function focusForArticle(articleId,ctx) {
    if(!articleInContext(articleId,ctx))return null;
    const anchor=currentHash();
    const [kind,id]=ctx.split(':');
    const relevant=kind==='reading'?reading[id].entries:kind==='path'?paths[id].entries:[];
    const entry=relevant.find(e=>e.article===articleId&&(!anchor||anchor===e.anchor));
    if(entry)return {...entry,view:ctx};
    const section=byId[articleId].toc.find(t=>t.id===anchor);
    if(section)return {view:ctx,reason:'当前阅读章节：'+section.title,anchor};
    const explicit=DATA.focus.find(f=>f.article===articleId && f.view===ctx);
    if(explicit)return explicit;
    return {view:ctx,reason:'这篇文章与当前视角相关。可以阅读完整原文，并探索相邻系统环节。',anchor:null};
  }
  function articlePage(id,ctx) {
    const p=byId[id],s=sections[p.primary_domain],focus=focusForArticle(id,ctx);
    const conn=connectionsForArticle(id);
    const matches=[
      ...ARCH.lifecycle.filter(stage=>stageArticleIds(stage).includes(id)).map(stage=>({name:'Stage '+stage.id+' · '+stage.en,url:linkView('stage',stage.id)})),
      ...ARCH.loops.filter(loop=>loop.steps.some(step=>step.articles.includes(id))).map(loop=>({name:loop.title,url:linkView('loop',loop.id)})),
      ...ARCH.contexts.filter(c=>c.articles.includes(id)).map(c=>({name:c.title,url:linkView('context',c.id)}))
    ];
    const categories=perspectives(id);
    const primary=categories.find(x=>ctx==='reading:'+x.domain.id)||categories[0];
    const parent=primary?linkView('reading',primary.domain.id):s.id==='industry'?viewLinks.research:viewLinks.knowledge;
    const parentTitle=primary?primary.domain.en:s.id==='industry'?pageTitles.research:'Reference Library';
    const crumbs='<nav class="breadcrumbs" aria-label="阅读位置"><a href="?page=home">Atlas</a><span>/</span><a class="breadcrumb-domain" href="'+eattr(parent)+'">'+esc(parentTitle)+'</a><span>/</span><strong>'+esc(p.title)+'</strong></nav>';
    const fromDomain=ctx.startsWith('reading:');
    const fromPath=ctx.startsWith('path:');
    const returnLabel=fromDomain?'返回领域':fromPath?'返回学习路径':viewLabel(ctx);
    const returnLink=ctx?'<a class="return-source" data-return-source href="'+eattr(viewHref(ctx))+'" title="'+eattr(viewLabel(ctx))+'">'+icon('back',15)+esc(returnLabel)+'</a>':'';
    const switches=categories.map(({domain,entry})=>'<a data-perspective="'+eattr(domain.id)+'" href="'+eattr(articleLink(p,'reading:'+domain.id,entry.anchor))+'"'+
      (ctx==='reading:'+domain.id?' aria-current="location"':'')+' title="'+eattr(entry.reason)+'">'+esc(domain.name)+'</a>').join('');
    const bar='<div class="reading-bar">'+(returnLink||'<a href="'+eattr(parent)+'">'+icon('back',15)+esc(primary?'领域':'目录')+'</a>')+
      (switches?'<nav aria-label="切换阅读视角">'+switches+'</nav>':'')+'</div>';
    const sourceHead=ctx&&!fromDomain&&!fromPath?'<div class="context-head context-actions">Viewing from <a href="'+
      eattr(viewHref(ctx))+'" data-return-source>'+esc(viewLabel(ctx))+'</a></div>':'';
    const focusBlock=focus&&ctx!=='research:index'?'<div class="context-focus">'+sourceHead+'<p>'+esc(focus.reason)+'</p>'+
      '<div class="context-actions">'+(focus.anchor?'<a href="#'+eattr(focus.anchor)+'" data-toc="'+eattr(focus.anchor)+'">阅读对应章节 ↓</a>':'')+
      '<a href="'+eattr(linkArticle(id))+'">从头阅读</a></div></div>':'';
    const tocLinks=p.toc.filter(t=>t.level===2||t.level===3).map(t=>'<a class="toc-link '+(t.id===(focus&&focus.anchor)?'focus-link':'')+
      (t.level===3?' sub':'')+'" href="#'+eattr(t.id)+'" data-toc="'+eattr(t.id)+'">'+esc(t.title)+'</a>').join('')+
      '<div class="toc-divider"></div>';
    const aside='<aside class="toc-panel" aria-label="Article contents"><div class="toc-label">ON THIS PAGE</div>'+tocLinks+'</aside>';
    const mobileToc='<details class="inline-toc"><summary>On this page</summary><nav aria-label="Article contents">'+tocLinks+'</nav></details>';
    const technical=conn.length?'<section class="related-block"><div class="related-title">KNOWLEDGE RELATIONS / BACKLINKS</div><div class="relation-grid">'+
      conn.map(x=>'<div class="relation-chip"><a href="'+eattr(linkArticle(x.source.article,'',x.source.anchor))+'">'+esc(x.source.title)+
      '</a><small>'+esc(x.label)+'</small><a href="'+eattr(linkArticle(x.topic.article,'',x.topic.anchor))+'"><strong>'+esc(x.topic.title)+'</strong></a></div>').join('')+'</div></section>':'';
    const system=matches.length?'<section class="related-block"><div class="related-title">SYSTEM CONNECTIONS</div><div class="related-links">'+
      matches.map(x=>'<a class="related-link" href="'+eattr(x.url)+'">'+esc(x.name)+' ↗</a>').join('')+'</div></section>':'';
    const cases=research.filter(c=>relatedTopics(c.id).some(t=>t.article===p.id));
    const bridges=relatedTopics(id).map(topicLink).concat(cases.map(c=>'<a href="'+eattr(articleLink(c,'research:index'))+'">'+esc(c.title)+'</a>'));
    const bridgeBlock=bridges.length?'<section class="related-block"><div class="related-title">'+(cases.length?'RESEARCH CASES':'RELATED PRINCIPLES')+'</div><div class="topic-strip">'+bridges.join('')+'</div></section>':'';
    const path=fromPath?paths[ctx.split(':')[1]]:null;
    const step=path?.entries.findIndex(e=>e.article===id&&(!e.anchor||e.anchor===currentHash()));
    const next=step>=0?path.entries[step+1]:null;
    const forward=next?'<a href="'+eattr(linkArticle(next.article,ctx,next.anchor))+'">下一节　'+esc(next.title)+' →</a>':
      ctx&&viewHref(ctx)===parent?'':'<a href="'+eattr(parent)+'">浏览 '+esc(parentTitle)+'</a>';
    const pager='<nav class="article-return" aria-label="继续阅读">'+returnLink+forward+'</nav>';
    return '<main class="page-container article-layout"><div class="article-main">'+bar+'<div class="article-top">'+crumbs+
      '<h1>'+esc(p.title)+'</h1><div class="article-summary">'+esc(p.summary)+'</div>' +
      '<div class="article-meta"><span>'+esc(p.maturity)+'</span><span class="meta-dot"></span><span>'+
      Math.max(2,Math.ceil(p.words/480))+' min read</span><span class="meta-dot"></span>'+
      p.tags.map(t=>'<span class="article-tag">'+esc(t)+'</span>').join('')+'</div></div>' +
      focusBlock + mobileToc + '<article class="content-body">'+p.html.replace(/<table>([\s\S]*?)<\/table>/g,'<div class="table-wrap"><table>$1</table></div>')+
      '</article>'+pager+bridgeBlock+technical+system+'</div>'+aside+'</main>';
  }

  function applyReadingFocus(r) {
    document.querySelectorAll?.('.reading-focus').forEach(el=>el.classList.remove('reading-focus'));
    if(r.type!=='article')return;
    const anchor=currentHash();
    const focus=focusForArticle(r.id,r.context);
    const target=document.getElementById(anchor || focus?.anchor || '');
    const heading=target?.matches?.('h2,h3,h4')?target:target?.closest?.('h2,h3,h4');
    if(heading)heading.classList.add('reading-focus');
  }
  function restoreReadingPosition(y) {
    requestAnimationFrame(()=>{
      if(typeof y==='number'){window.scrollTo({top:y,behavior:'instant'});return;}
      const anchor=currentHash();
      if(anchor)document.getElementById(anchor)?.scrollIntoView({behavior:'instant',block:'start'});
      else window.scrollTo({top:0,behavior:'instant'});
    });
  }
  function render(options={}) {
    const r=route(); sidebarOpen=false;
    const rootPages={home,knowledge:knowledgePage,learning:learningPage,research:researchPage};
    const detailPages={stage:stagePage,loop:loopPage,domain:domainPage,context:contextPage,reading:readingPage,article:articlePage};
    const content=known(rootPages,r.type)?rootPages[r.type]():detailPages[r.type](r.id,r.context);
    app.innerHTML='<div class="app-shell">'+sidebar(r)+'<div class="workspace">'+topbar(r)+content+'</div></div>';
    const title=pageTitles[r.type]||(r.type==='article'?byId[r.id].title:routes[r.type][r.id].en||routes[r.type][r.id].name||routes[r.type][r.id].title);
    document.title=r.type==='home'?title:title+' · Embodied AI Atlas';
    syncNavigation();applyReadingFocus(r); visibleAnchor = '';
    if(DATA.private_agent_origin && !standalone && r.type==='article') for(const heading of app.querySelectorAll('.content-body h2[id],.content-body h3[id]')) {
      const ask=document.createElement('button'); ask.type='button'; ask.className='orbit-section-ask'; ask.dataset.orbitAsk=heading.id;
      ask.textContent='问 '+agentName;ask.setAttribute('aria-label','向 '+agentName+' 询问这一节');heading.append(ask);
    }
    if(options.moveFocus){const h=app.querySelector('main h1');h?.setAttribute('tabindex','-1');h?.focus({preventScroll:true});}
    restoreReadingPosition(options.scroll);
    notifyAgentContext();
    notifyReader('context');
  }
  function notifyAgentContext(){
    if(!DATA.agent_preview)return;
    const current=route();
    let anchor=currentHash();
    const heading=current.type==='article'?document.getElementById(anchor)?.closest('h1,h2,h3,h4,h5,h6'):null;
    anchor=heading?.id||'';
    const topic=current.type==='article'?DATA.topics.find(t=>t.article===current.id&&t.anchor===anchor):null;
    document.dispatchEvent(new CustomEvent('atlas:reading-context',{detail:{...current,anchor,topic_id:topic?.id||null}}));
  }
  function readingData(anchor) {
    const current=route(),context={};
    if(current.type==='article') {
      context.article_id=current.id;
      if(anchor===undefined)anchor=visibleAnchor||currentHash();
      anchor=document.getElementById(anchor)?.closest?.('h2[id],h3[id]')?.id||anchor;
      if(byId[current.id].toc.some(h=>h.id===anchor)) {context.anchor=anchor;const topic=DATA.topics.find(t=>t.article===current.id&&t.anchor===anchor);if(topic)context.topic_id=topic.id;}
      // While the v0.3 writer is active, new source routes travel only in reader_url.
      if(/^(stage|loop|context):/.test(current.context))context.view=current.context;
    } else if(['stage','loop','context','domain'].includes(current.type))context.view=current.type+':'+current.id;
    return context;
  }
  function readerLocation() {const url=new URL(location.href);url.searchParams.delete('atlas_reader');return url.href;}
  function notifyReader(type,anchor,top) {
    if(!readerMode||!DATA.private_agent_origin)return;
    const context=readingData(anchor),article=byId[context.article_id];
    const label=article?article.title+(context.anchor?' · '+(article.toc.find(h=>h.id===context.anchor)?.title||context.anchor):''):'Atlas · '+(context.view||'系统总览');
    const selected=type==='ask' && article ? window.getSelection()?.toString().trim().slice(0,1400) : '';
    window.parent.postMessage({channel:'atlas-reader',version:1,type,context,label,url:readerLocation(),...(selected?{selected_text:selected}:{}),...(Number.isFinite(top)?{top}:{})},DATA.private_agent_origin);
  }
  function askOrbit(event,anchor) {
    if(standalone||location.protocol==='file:'){
      event.preventDefault();
      const dialog=document.createElement('dialog');
      dialog.className='orbit-notice';
      dialog.setAttribute('aria-labelledby','orbit-note-title');
      dialog.innerHTML='<h2 id="orbit-note-title">Orbit · 私人工作台</h2>'+
        '<p>当前为离线阅读版。打开线上 Orbit 需单独登录，不会传送本地文件路径或当前阅读内容。</p>'+
        '<form method="dialog"><a target="_blank" rel="noopener noreferrer" href="'+eattr(DATA.private_agent_origin)+'">打开线上 Orbit ↗</a><button autofocus>继续阅读</button></form>';
      dialog.addEventListener('close',()=>dialog.remove(),{once:true});
      document.body.appendChild(dialog);
      dialog.showModal();
      return;
    }
    const context=readingData(anchor);
    if(readerMode) {event.preventDefault();notifyReader('ask',anchor,anchor?document.getElementById(anchor)?.getBoundingClientRect().bottom:80);return;}
    const url=DATA.private_agent_origin+'/#'+encodeURIComponent(JSON.stringify({...context,mode:'companion',reader_url:readerLocation()}));
    const link=event.target.closest('#open-private-agent');if(link)link.href=url;else location.assign(url);
  }
  function rememberPosition() {
    if(!standalone&&location.protocol==='file:')return;
    const current=currentUrl();
    positions.set(current.href,window.scrollY);
    if(current.hash)positions.set(current.origin+current.pathname+current.search,window.scrollY);
    try{history.replaceState({...history.state,atlasScroll:window.scrollY},'',location.href);}catch(_){}
  }
  function linkTarget(a){
    const raw=a.getAttribute('href');
    return standalone&&/^[?#]/.test(raw)?new URL(raw,currentUrl()):new URL(a.href,location.href);
  }
  function navigate(url,restore=false) {
    if(!standalone&&url.pathname!==location.pathname)return;
    if(!standalone&&location.protocol==='file:'){location.href=url.href;return;}
    if(readerMode)url.searchParams.set('atlas_reader','1');
    rememberPosition();
    const samePage=url.search===currentUrl().search;
    const scroll=restore?positions.get(url.href)??positions.get(url.origin+url.pathname+url.search):undefined;
    if(standalone) {
      const local=(url.search||'?page=home')+url.hash;
      try{history.pushState({atlasScroll:scroll},'','#'+local);memoryRoute='';}
      catch(_){memoryRoute=local;}
    } else history.pushState({atlasScroll:scroll},'',url.href);
    if(samePage&&url.hash&&!route().context?.startsWith('path:')){
      applyReadingFocus(route());restoreReadingPosition();notifyAgentContext();notifyReader('context');
    } else render({moveFocus:true,scroll});
  }

  const topicsByArticle=Object.fromEntries(PAGES.map(p=>[p.id,DATA.topics.filter(t=>t.article===p.id)]));
  const containsTerm=(text,term)=>/^[a-z0-9_-]{1,3}$/.test(term)
    ? new RegExp('(^|[^a-z0-9])'+term+'($|[^a-z0-9])').test(text)
    : text.includes(term);
  let searchScope='';
  const findResults=q=>{
    const query=q.trim().toLowerCase(),terms=query.split(/\s+/),results=[];
    const matches=text=>terms.filter(t=>containsTerm(text.toLowerCase(),t)).length;
    const candidates=searchScope?reading[searchScope].entries.map(e=>byId[e.article]):PAGES;
    if(!query)return candidates.slice(0,7).map(p=>({p,hits:[],score:0}));
    for(const p of candidates){
      const label=[namesFor(p),...perspectives(p.id).map(x=>x.domain.en)].join(' ');
      let score=matches(p.title)*20+matches(p.tags.join(' '))*10+matches(p.summary)*6+matches(p.search_text||'')+matches(label)*3;
      const hits=[];
      for(const h of p.toc){
        const t=topicsByArticle[p.id].find(t=>t.anchor===h.id);
        const aliases=t?[t.title,t.id,...(t.aliases||[])]:[];
        const n=matches([h.title,...aliases].join(' '));
        if(n)hits.push({title:t?.title||h.title,anchor:h.id,score:30*n+(aliases.some(a=>a.toLowerCase()===query)?30:0)});
      }
      hits.sort((a,b)=>b.score-a.score);
      if(score||hits.length)results.push({p,hits,score:score+(hits[0]?.score||0)});
    }
    results.sort((a,b)=>b.score-a.score);
    const rows=results.slice(0,20);
    if(!searchScope){
      for(const s of ARCH.lifecycle){
        const children=s.topics.filter(t=>matches([t.en,t.title,...t.aliases||[]].join(' ')));
        if(children.length||matches([s.title,s.en,...s.aliases||[]].join(' ')))
          rows.push({stage:s,children});
      }
    }
    return rows;
  };
  function selectSearchResult(index){
    if(!searchResults.length)return;
    searchSelected=(index+searchResults.length)%searchResults.length;
    searchResults.forEach((el,i)=>{
      el.classList.toggle('selected',i===searchSelected);
      if(i===searchSelected)el.setAttribute('aria-current','true');else el.removeAttribute('aria-current');
    });
    searchResults[searchSelected]?.scrollIntoView?.({block:'nearest'});
  }
  function updateSearch(q) {
    const rows=findResults(q);
    const list=document.getElementById('search-results');if(!list)return;
    list.innerHTML=rows.length?rows.map(({p,hits,stage,children})=>{
      if(stage)return '<div class="search-row"><a href="'+eattr(linkView('stage',stage.id))+'"><small>系统职责　'+stage.id+'</small><strong>'+esc(stage.en)+'</strong><p>'+esc(children.map(t=>t.title).join(' · ')||stage.question)+'</p></a></div>';
      const ctx=searchScope?'reading:'+searchScope:'';
      const dest=hits[0]?.anchor||(searchScope?reading[searchScope].entries.find(e=>e.article===p.id).anchor:'');
      const link=articleLink(p,ctx,dest);
      return '<div class="search-row"><a href="'+eattr(link)+'"><small>'+esc(namesFor(p))+'</small><strong>'+esc(p.title)+'</strong>'+
        '<p>'+esc(hits[0]?.title||p.summary)+'</p></a>'+
        hits.slice(1).map(h=>'<a class="search-hit" href="'+eattr(articleLink(p,ctx,h.anchor))+'">'+esc(h.title)+'</a>').join('')+'</div>';
    }).join(''):'<div class="search-no-results">没有匹配的内容，试试其他关键词。</div>';
    searchResults=[...list.querySelectorAll('a')];searchSelected=0;
    searchResults.forEach((a,i)=>a.dataset.searchResult=i);
    if(searchResults.length){searchResults[0].classList.add('selected');searchResults[0].setAttribute('aria-current','true');}
    document.getElementById('search-status').textContent=rows.length+' 条结果';
  }
  function openSearch(scope=''){
    if(searchOpen)return;
    searchScope=scope;
    if(DATA.agent_preview)document.dispatchEvent(new CustomEvent('atlas:other-dialog'));
    if(sidebarOpen)closeNavigation();
    searchOpen=true;searchOpener=document.activeElement===document.body?document.getElementById('open-search'):document.activeElement;
    const overlay=document.createElement('div');overlay.id='search-overlay';overlay.className='search-backdrop';
    overlay.innerHTML='<div class="search-modal" role="dialog" aria-modal="true" aria-label="Search knowledge">'+
      '<div class="search-box"><input id="search-input" type="search" aria-label="Search articles and topics" placeholder="'+(scope?'在'+eattr(reading[scope].name)+'中搜索':'搜索 VIO、逆运动学、Flow Matching…')+'"/>'+
      '<button class="search-close" id="close-search" aria-label="Close search">×</button></div>'+
      '<div class="search-results" id="search-results"></div><div class="search-footer"><span id="search-status" role="status" aria-live="polite"></span><span>↑ ↓ select · Enter open · Esc close</span></div></div>';
    document.body.appendChild(overlay);app.setAttribute('inert','');document.body.style.overflow='hidden';
    const input=document.getElementById('search-input');
    input.addEventListener('input',()=>updateSearch(input.value));input.focus();updateSearch('');
  }
  function closeSearch(restoreFocus=true){
    document.getElementById('search-overlay')?.remove();searchOpen=false;app.removeAttribute('inert');syncNavigation();
    if(restoreFocus)(searchOpener?.isConnected?searchOpener:document.getElementById('open-search'))?.focus();
  }
  app.addEventListener('toggle',event=>{
    if(event.target.matches?.('.nav-group'))groupState.set(event.target.dataset.group,event.target.open);
  },true);
  app.addEventListener('click',event=>{
    const privateLink=event.target.closest('#open-private-agent');
    if(privateLink){askOrbit(event);return;}
    const sectionAsk=event.target.closest('[data-orbit-ask]');if(sectionAsk){askOrbit(event,sectionAsk.dataset.orbitAsk);return;}
    if(event.target.closest('[data-quick-search]')){const r=route();openSearch(r.type==='reading'?r.id:'');return;}
    if(event.target.closest('#open-search')){openSearch();return;}
    if(event.target.closest('#theme-button')){setTheme(activeTheme==='light'?'dark':'light');if(readerMode&&DATA.private_agent_origin)window.parent.postMessage({channel:'atlas-reader',version:1,type:'theme',theme:activeTheme},DATA.private_agent_origin);return;}
    if(event.target.closest('[data-nav-toggle]')){
      if(narrowScreen()){
        if(sidebarOpen)closeNavigation();else{sidebarOpen=true;syncNavigation(true);}
      }else{
        sidebarCollapsed=!sidebarCollapsed;
        try{localStorage.setItem('atlasSidebarCollapsed',String(sidebarCollapsed));}catch(_){}
        syncNavigation();document.getElementById('nav-toggle')?.focus();
      }
      return;
    }
    if(event.target.closest('#sidebar-scrim')){closeNavigation();return;}
    const a=event.target.closest('a');
    if(!a||event.defaultPrevented||event.metaKey||event.ctrlKey||event.altKey||event.shiftKey||event.button!==0)return;
    const url=linkTarget(a);
    if(standalone?url.origin===new URL(localBase).origin:url.origin===location.origin&&url.pathname===location.pathname){
      if(!standalone&&location.protocol==='file:')return;
      event.preventDefault();navigate(url,a.hasAttribute('data-return-source'));
    }
  });
  document.addEventListener('click',event=>{
    if(!searchOpen)return;
    if(event.target.id==='search-overlay'||event.target.closest('#close-search')){closeSearch();return;}
    const a=event.target.closest('#search-overlay a');
    if(a&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey&&event.button===0){
      if(!standalone&&location.protocol==='file:'){closeSearch(false);return;}
      event.preventDefault();const u=linkTarget(a);closeSearch(false);navigate(u);
    }
  });
  document.addEventListener('keydown',event=>{
    if(searchOpen){
      const overlay=document.getElementById('search-overlay');
      if(event.key==='Escape'){event.preventDefault();closeSearch();return;}
      trapFocus(event,overlay);
      if(event.target.id==='search-input'){
        if(event.key==='Enter'&&searchResults.length){
          event.preventDefault();const target=document.querySelectorAll('#search-results a')[searchSelected];
          if(target){const url=linkTarget(target);closeSearch(false);navigate(url);}
        }else if((event.key==='ArrowDown'||event.key==='ArrowUp')&&searchResults.length){
          event.preventDefault();selectSearchResult(searchSelected+(event.key==='ArrowDown'?1:-1));
        }
      }
      return;
    }
    if(sidebarOpen&&narrowScreen()){
      if(event.key==='Escape'){event.preventDefault();closeNavigation();return;}
      trapFocus(event,document.getElementById('sidebar'));return;
    }
    const editing=event.target.closest?.('input,textarea,select,[contenteditable="true"]');
    if(!editing&&((event.key==='/')||(event.key.toLowerCase()==='k'&&(event.metaKey||event.ctrlKey)))){
      event.preventDefault();openSearch();
    }
  });
  window.addEventListener('popstate',event=>render({scroll:event.state?.atlasScroll,moveFocus:true}));
  window.addEventListener('pagehide',rememberPosition);
  window.addEventListener('hashchange',()=>{applyReadingFocus(route());notifyAgentContext();notifyReader('context');});
  if(readerMode&&DATA.private_agent_origin) {
    window.addEventListener('message',event=>{
      if(event.source!==window.parent||event.origin!==DATA.private_agent_origin)return;
      const data=event.data;if(!data||data.channel!=='atlas-reader'||data.version!==1)return;
      if(data.type==='theme'&&['light','dark'].includes(data.theme)){setTheme(data.theme);return;}
      if(data.type!=='navigate'||typeof data.url!=='string'||data.url.length>3000)return;
      let url;try{url=new URL(data.url);}catch(_){return;}
      if(url.origin!==location.origin||url.pathname!==location.pathname||url.username||url.password)return;
      if([...url.searchParams.keys()].some(k=>!['page','view','id','context','atlas_reader'].includes(k)))return;
      navigate(url);
    });
    let scheduled=false;
    window.addEventListener('scroll',()=>{if(scheduled)return;scheduled=true;requestAnimationFrame(()=>{scheduled=false;if(route().type!=='article')return;
      const headings=[...app.querySelectorAll('.content-body h2[id],.content-body h3[id]')];let next=headings[0]?.id||'';
      for(const heading of headings)if(heading.getBoundingClientRect().top<=160)next=heading.id;
      if(next!==visibleAnchor){visibleAnchor=next;notifyReader('context',next);}
    });},{passive:true});
  }
  if(DATA.agent_preview){
    document.addEventListener('atlas:context-request',notifyAgentContext);
    document.addEventListener('atlas:agent-navigate',event=>{
      const action=event.detail;
      if(action?.type==='open_topic'&&topicById[action.topic_id]){
        const topic=topicById[action.topic_id];
        navigate(new URL(linkArticle(topic.article,'',topic.anchor),location.href));
      }else if(action?.type==='open_article'&&byId[action.article_id]){
        const page=byId[action.article_id];
        if(action.anchor&&!page.toc.some(h=>h.id===action.anchor))return;
        navigate(new URL(linkArticle(page.id,'',action.anchor),location.href));
      }
    });
  }
  if(typeof matchMedia==='function')matchMedia('(max-width: 800px)').addEventListener('change',()=>{sidebarOpen=false;syncNavigation();});
  window.addEventListener('resize',()=>requestAnimationFrame(drawLifecycleEdges));
  history.scrollRestoration='manual';
  render();
  notifyReader('ready');
})();
