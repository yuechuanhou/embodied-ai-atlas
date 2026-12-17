'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {JSDOM,VirtualConsole}=require('jsdom');
const html=fs.readFileSync('dist/index.html','utf8');
const payloadPattern=/(<script id="atlas-data" type="application\/json">)([\s\S]*?)(<\/script>)/;
const published=JSON.parse(html.match(payloadPattern)[2]);

// Only scenarios that need a particular placement opt into these fixtures.
// Other tests, including the complete navigation walk, use the built map verbatim.
const vla={article:'model-architecture',targets:{
  ai:{anchor:'flow-matching',topic_id:'flow-matching'},
  robotics:{anchor:'action-representation',topic_id:'action-representation'},
  'systems-eng':{anchor:'action-chunk-与实时执行'}
}};
const ikPlacement={article:'geometry-and-frames',targets:{robotics:{anchor:'ik-逆运动学',topic_id:'ik'}}};
const recipePlacement={article:'data-recipe',targets:{data:{anchor:'数据总量不是-training-sampling-ratio'}}};

function boot(path='?page=home',options={}){
  const errors=[];
  const virtualConsole=new VirtualConsole();
  virtualConsole.on('jsdomError',error=>errors.push(error.message));
  const version=published.site.version.split('.').slice(0,2).join('.');
  let source=options.standalone?fs.readFileSync('../Embodied_AI_Atlas_v'+version+'.html','utf8'):html;
  if(options.agentOrigin||options.placement)source=source.replace(payloadPattern,(_,open,json,close)=>{
    const payload=JSON.parse(json);
    if(options.agentOrigin)payload.private_agent_origin=options.agentOrigin;
    if(options.placement){
      const {article,targets}=options.placement;
      for(const domain of payload.architecture.reading_domains){
        domain.entries=domain.entries.filter(e=>e.article!==article);
        if(targets[domain.id])domain.entries.push({article,reason:'Test reading goal',...targets[domain.id]});
      }
    }
    return open+JSON.stringify(payload).replace(/</g,'\\u003c')+close;
  });
  const dom=new JSDOM(source,{url:(options.file?'file:///tmp/atlas.html':'https://atlas.example/embodied-ai-atlas/')+path,runScripts:'dangerously',virtualConsole,beforeParse(w){
    let y=0;
    Object.defineProperty(w,'scrollY',{get:()=>y});
    w.scrollTo=(value,second)=>{y=typeof value==='object'?value.top:second;};
    w.requestAnimationFrame=callback=>callback();
    w.HTMLElement.prototype.scrollIntoView=function(){w.lastScrolled=this.id;};
    w.matchMedia=()=>({matches:!!options.narrow,addEventListener(){}});
    if(options.parent)Object.defineProperty(w,'parent',{value:options.parent});
    if(options.collapsed!==undefined)w.localStorage.setItem('atlasSidebarCollapsed',String(options.collapsed));
  }});
  const w=dom.window,d=w.document;
  assert.deepEqual(errors,[]);
  const click=selector=>{const node=d.querySelector(selector);assert(node,selector);node.click();};
  const key=(node,value,extra={})=>{const event=new w.KeyboardEvent('keydown',{key:value,bubbles:true,cancelable:true,...extra});node.dispatchEvent(event);return event;};
  const search=value=>{click('#open-search');const input=d.getElementById('search-input');input.value=value;input.dispatchEvent(new w.Event('input',{bubbles:true}));return input;};
  return {dom,w,d,click,key,search};
}

test('private workbench handoff carries only canonical reading IDs in a fragment',()=>{
  const configured=published.private_agent_origin;
  assert.equal(!!boot().d.getElementById('open-private-agent'),!!configured,'A workbench link requires explicit configuration');
  const {d,w,dom}=boot('?page=sensors-and-estimation&context=stage%3A03#vio-visual-inertial-odometry',{agentOrigin:'https://agent.example.test'});
  const link=d.getElementById('open-private-agent');
  link.addEventListener('click',event=>event.preventDefault());link.click();
  const url=new URL(link.href),context=JSON.parse(decodeURIComponent(url.hash.slice(1)));
  assert.equal(url.origin,'https://agent.example.test');assert.equal(url.search,'');
  assert.deepEqual(context,{article_id:'sensors-and-estimation',anchor:'vio-visual-inertial-odometry',topic_id:'vio',view:'stage:03',mode:'companion',reader_url:'https://atlas.example/embodied-ai-atlas/?page=sensors-and-estimation&context=stage%3A03#vio-visual-inertial-odometry'});
  assert.equal(link.target,'');assert(link.textContent.includes('Orbit'));
  assert.equal(w.location.hostname,'atlas.example');assert.equal(link.rel,'noopener noreferrer');dom.window.close();
});

test('authenticated reader bridge accepts only the configured parent and never navigates outside Atlas',()=>{
  const parent=new JSDOM('',{url:'https://agent.example.test'}).window,messages=[];
  parent.postMessage=(data,origin)=>messages.push({data,origin});
  const ui=boot('?page=sensors-and-estimation&atlas_reader=1',{agentOrigin:'https://agent.example.test',parent});
  const send=(data,origin='https://agent.example.test',source=parent)=>ui.w.dispatchEvent(new ui.w.MessageEvent('message',{data:{channel:'atlas-reader',version:1,...data},origin,source}));
  assert(messages.some(m=>m.data.type==='ready'));assert(messages.every(m=>m.origin==='https://agent.example.test'));
  ui.d.querySelector('[data-orbit-ask]').click();assert(messages.some(m=>m.data.type==='ask'&&m.data.context.article_id==='sensors-and-estimation'));
  assert(messages.every(m=>!JSON.stringify(m.data).includes('session_id')));
  const before=ui.w.location.href;
  send({type:'navigate',url:'https://evil.example/embodied-ai-atlas/'});assert.equal(ui.w.location.href,before);
  send({type:'navigate',url:'https://atlas.example/embodied-ai-atlas/?page=data-recipe'},'https://evil.example');assert.equal(ui.w.location.href,before);
  send({type:'navigate',url:'https://atlas.example/embodied-ai-atlas/?page=data-recipe'},'https://agent.example.test',null);assert.equal(ui.w.location.href,before);
  send({type:'navigate',url:'https://atlas.example/embodied-ai-atlas/?page=data-recipe'});assert(ui.w.location.search.includes('page=data-recipe'));assert(ui.w.location.search.includes('atlas_reader=1'));
  send({type:'theme',theme:'dark'});assert.equal(ui.d.documentElement.dataset.theme,'dark');
  ui.dom.window.close();parent.close();
});

test('desktop sidebar hides, releases its column, persists and reopens',()=>{
  assert(boot().d.getElementById('sidebar').hidden,'First visit starts with navigation tucked away');
  const {d,w,click}=boot('?page=home',{collapsed:false});
  assert.equal(d.getElementById('sidebar').hidden,false);
  click('#nav-toggle');
  assert(d.getElementById('sidebar').hidden);
  assert(d.querySelector('.app-shell').classList.contains('sidebar-collapsed'));
  assert.equal(w.localStorage.getItem('atlasSidebarCollapsed'),'true');
  assert.equal(d.getElementById('nav-toggle').getAttribute('aria-expanded'),'false');
  click('#nav-toggle');assert.equal(d.getElementById('sidebar').hidden,false);
  const persisted=boot('?page=home',{collapsed:true});
  assert(persisted.d.getElementById('sidebar').hidden);
});

test('mobile drawer supports Escape, scrim, focus return and collapsed default',()=>{
  const {d,click,key}=boot('?page=home',{narrow:true});
  assert(d.getElementById('sidebar').hidden);
  click('#nav-toggle');
  assert.equal(d.getElementById('nav-toggle').getAttribute('aria-expanded'),'true');
  assert(d.querySelector('.workspace').hasAttribute('inert'));
  key(d.activeElement,'Escape');
  assert(d.getElementById('sidebar').hidden);
  assert.equal(d.activeElement.id,'nav-toggle');
  click('#nav-toggle');click('#sidebar-scrim');assert(d.getElementById('sidebar').hidden);
});

test('search traps focus, closes on button Enter and restores opener',()=>{
  const {d,w,key,search}=boot();
  const input=search('VIO');
  const trapped=key(input,'Tab',{shiftKey:true});
  assert(trapped.defaultPrevented);
  assert(d.activeElement.closest('#search-overlay'));
  assert(d.getElementById('app').hasAttribute('inert'));
  const before=w.location.href,close=d.getElementById('close-search');close.focus();
  const enter=key(close,'Enter');
  assert.equal(enter.defaultPrevented,false,'Close button Enter must not open a result');
  close.click();
  assert.equal(w.location.href,before);
  assert.equal(d.getElementById('search-overlay'),null);
  assert.equal(d.activeElement.id,'open-search');
});

test('search lists multiple Topics from one article and Chinese heading aliases',()=>{
  const {d,key,search}=boot();
  const input=search('FK IK');
  const links=[...d.querySelectorAll('#search-results a')];
  assert(links.some(x=>x.textContent.includes('Forward Kinematics')));
  assert(links.some(x=>x.textContent.includes('Inverse Kinematics')));
  input.value='逆运动学';input.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));
  assert(d.querySelector('#search-results a').textContent.includes('Inverse Kinematics'));
  input.value='no-match-zzzzzz';input.dispatchEvent(new d.defaultView.Event('input',{bubbles:true}));
  key(input,'ArrowDown');key(input,'Enter');assert(d.getElementById('search-overlay'));
  key(input,'Escape');assert.equal(d.getElementById('search-overlay'),null);
});

test('Enter on the search input opens the selected Topic and closes the modal',()=>{
  const {d,w,key,search}=boot();
  const input=search('VIO');key(input,'Enter');
  assert.equal(w.location.search,'?page=sensors-and-estimation');
  assert.equal(w.location.hash,'#vio-visual-inertial-odometry');
  assert(d.querySelector('h2.reading-focus'));
  assert.equal(d.getElementById('search-overlay'),null);
});

test('context reading retains full article, canonical breadcrumb and heading emphasis',()=>{
  const {d}=boot('?page=data-recipe&context=stage%3A06',{placement:recipePlacement});
  assert(d.querySelector('.breadcrumbs a[href="?view=reading&id=data"]'));
  assert(d.querySelector('.context-focus [data-return-source]'));
  assert(d.querySelector('.reading-focus').textContent.includes('一个成熟的判断框架'));
  assert(d.getElementById('一个可理解的三阶段结构'));
  assert(d.querySelector('.inline-toc summary'));
  assert.equal(d.querySelector('.article-pager'),null);
});

test('return to source restores its prior position',()=>{
  const {w,d,click}=boot('?view=stage&id=06');
  w.scrollTo({top:847});click('a[href="?page=data-recipe&context=stage%3A06"]');
  assert.equal(w.scrollY,0);
  click('.context-actions [data-return-source]');
  assert.equal(w.location.search,'?view=stage&id=06');assert.equal(w.scrollY,847);
  assert(d.querySelector('[aria-current="page"]'));
});

test('browser Back restores the previous view and scroll position',async()=>{
  const {w,click}=boot('?view=stage&id=06');
  w.scrollTo({top:503});click('a[href="?page=data-recipe&context=stage%3A06"]');
  await new Promise(resolve=>{w.addEventListener('popstate',()=>setTimeout(resolve,0),{once:true});w.history.back();});
  assert.equal(w.location.search,'?view=stage&id=06');assert.equal(w.scrollY,503);
});

test('same-article typed relations contain links to both endpoints',()=>{
  const {d}=boot('?page=geometry-and-frames');
  const relation=[...d.querySelectorAll('.relation-chip')].find(x=>x.textContent.includes('Inverse Kinematics')&&x.textContent.includes('Forward Kinematics'));
  assert(relation);assert.equal(relation.querySelectorAll('a').length,2);
  assert([...relation.querySelectorAll('a')].every(x=>x.hash));
});

test('home domain shortcut goes to the six reading domains',()=>{
  const {d,w,click}=boot();
  click('.hero-actions a[href="#domains"]');
  assert.equal(w.location.hash,'#domains');assert.equal(w.lastScrolled,'domains');
  assert.equal(d.querySelectorAll('#domains .domain-card').length,6);
});

test('all Loop overview links have real local targets',()=>{
  for(const id of ['execution','learning','engineering']){
    const {d}=boot('?view=loop&id='+id);
    const links=[...d.querySelectorAll('.loop-overview a')];assert.equal(links.length,5);
    for(const link of links)assert(d.getElementById(decodeURIComponent(link.hash.slice(1))),link.href);
  }
});

test('Stage Topic entries use the chosen section rather than the general Stage focus',()=>{
  const {d,click}=boot('?view=stage&id=03');
  click('.knowledge-rows a[href*="%E7%9B%B8%E6%9C%BA"]');
  assert(d.querySelector('.reading-focus').textContent.includes('相机内参和外参'));
  assert(d.querySelector('.context-focus').textContent.includes('当前阅读章节：相机内参和外参'));
  assert(d.getElementById('vio-visual-inertial-odometry'),'Complete article remains available');
});

test('short Latin abbreviations do not match inside unrelated words',()=>{
  const {d,search}=boot();search('VIO');
  assert.equal(d.querySelector('#search-results a[href="?page=company-pi"]'),null,'Behavior must not match VIO');
});

test('light and dark text colors retain 4.5:1 contrast on both reading surfaces',()=>{
  const css=fs.readFileSync('assets/site.css','utf8');
  const luminance=hex=>{
    const rgb=[0,2,4].map(i=>parseInt(hex.slice(i,i+2),16)/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4);
    return rgb.reduce((sum,x,i)=>sum+x*[.2126,.7152,.0722][i],0);
  };
  for(const block of css.split('}').slice(0,2)){
    const colors=Object.fromEntries([...block.matchAll(/--([a-z-]+):#([0-9a-f]{6})/g)].map(m=>[m[1],m[2]]));
    for(const text of ['ink','muted','faint','accent'])for(const surface of ['bg','paper']){
      const a=luminance(colors[text]),b=luminance(colors[surface]);
      assert((Math.max(a,b)+.05)/(Math.min(a,b)+.05)>=4.5,text+' on '+surface);
    }
  }
});

test('offline file links retain native navigation and theme toggles without storage',()=>{
  const {d,w,click}=boot('?page=home',{file:true});
  const link=d.querySelector('[data-stage="03"]');let intercepted;
  d.addEventListener('click',event=>{intercepted=event.defaultPrevented;event.preventDefault();},{once:true});
  link.dispatchEvent(new w.MouseEvent('click',{bubbles:true,cancelable:true,button:0}));
  assert.equal(intercepted,false,'File links must bypass restricted History API');
  assert.equal(link.search,'?view=stage&id=03');
  click('#theme-button');assert.equal(d.documentElement.getAttribute('data-theme'),'dark');
  click('#theme-button');assert.equal(d.documentElement.getAttribute('data-theme'),'light');
});

test('minimal map groups feedback targets 01–05 and retains all six Stage links',()=>{
  const {d}=boot();
  assert.deepEqual([...d.querySelectorAll('#feedback-stages [data-stage]')].map(x=>x.dataset.stage),['01','02','03','04','05']);
  assert.equal(d.querySelectorAll('.lifecycle-map [data-stage]').length,6);
  assert.equal(d.querySelector('[data-stage="06"]').closest('#feedback-stages'),null);
  assert(d.getElementById('feedback-caption').textContent.includes('01–05'));
  assert.equal(d.querySelector('[data-stage="03"]').search,'?view=stage&id=03');
});

test('transparent shared brand mark changes to light Tiffany in dark reading mode',()=>{
  const {d,w,click}=boot('?page=home',{collapsed:false});
  const mark=()=>d.querySelector('svg.brand-glyph');
  assert.equal(mark().querySelector('use').getAttribute('href'),'#atlas-brand-mark');
  assert(d.getElementById('atlas-brand-mark'));
  assert.equal(d.querySelector('.brand-dot'),null);
  assert.equal(w.getComputedStyle(mark()).backgroundColor,'rgba(0, 0, 0, 0)');
  assert.equal(w.getComputedStyle(mark()).color,'rgb(8, 120, 126)');
  click('#theme-button');
  assert.equal(w.getComputedStyle(mark()).color,'rgb(157, 225, 217)');
  assert.equal(w.getComputedStyle(mark()).backgroundColor,'rgba(0, 0, 0, 0)');
  click('#theme-button');
  assert.equal(w.getComputedStyle(mark()).color,'rgb(8, 120, 126)');
});

test('four primary views keep the learning path separate from the robot learning loop',()=>{
  const {d,w,click}=boot();
  assert.deepEqual([...d.querySelectorAll('.primary-nav a')].map(a=>a.search),
    ['?page=home','?view=knowledge','?view=learning','?view=research']);
  click('.primary-nav a[href="?view=knowledge"]');
  const payload=JSON.parse(d.getElementById('atlas-data').textContent);
  for(const domain of payload.architecture.reading_domains){
    assert(d.querySelector('main a[href="?view=reading&id='+domain.id+'"]'),domain.id);
  }
  click('.primary-nav a[href="?view=learning"]');
  const ik=[...d.querySelectorAll('main a')].find(a=>
    new URL(a.href).searchParams.get('page')==='geometry-and-frames'&&decodeURIComponent(a.hash)==='#ik-逆运动学');
  assert(ik,'Learning must offer the existing IK section');
  w.scrollTo({top:325});ik.click();
  assert.equal(d.querySelector('.reading-focus').id,'ik-逆运动学');
  click('main [data-return-source]');
  assert.equal(w.location.search,'?view=learning');
  assert.equal(w.scrollY,325);
  click('.primary-nav a[href="?view=research"]');
  const linked=new Set([...d.querySelectorAll('main a')].map(a=>new URL(a.href).searchParams.get('page')));
  const research=payload.pages.filter(p=>p.primary_domain==='industry');
  assert(research.length>=9);
  for(const p of research)assert(linked.has(p.id),p.id);
  w.close();
});

function checkReadingEntry({w,d,click},domain,entry,scroll){
  const article=published.pages.find(p=>p.id===entry.article);
  const selector='main a[data-entry="'+entry.article+'"]';
  const row=d.querySelector(selector);
  assert(row,domain.id+' / '+entry.article);
  assert.equal(row.querySelector('h2').textContent,article.title);
  const label=entry.anchor?article.toc.find(h=>h.id===entry.anchor).title:'阅读全文';
  assert.equal(row.querySelector('.start-at').textContent.trim(),label);
  w.scrollTo({top:scroll});
  w.lastScrolled=null;
  click(selector);
  const url=new URL(w.location.href);
  assert.equal(url.searchParams.get('page'),entry.article);
  assert.equal(url.searchParams.get('context'),'reading:'+domain.id);
  if(entry.anchor){
    assert.equal(decodeURIComponent(url.hash.slice(1)),entry.anchor);
    assert.equal(d.querySelector('.content-body .reading-focus').id,entry.anchor);
    assert.equal(w.lastScrolled,entry.anchor);
  }else{
    assert.equal(url.hash,'');
    assert.equal(w.scrollY,0);
    assert.equal(w.lastScrolled,null);
    assert.equal(d.querySelector('.content-body .reading-focus'),null);
    assert.equal(d.querySelector('.context-focus [data-toc]'),null);
  }
  assert.equal(d.querySelector('main h1').textContent,article.title);
  assert.equal(d.querySelectorAll('.reading-bar [data-return-source]').length,1);
  assert.equal(d.querySelector('.context-focus [data-return-source]'),null);
  assert.equal(d.querySelectorAll('.article-return a').length,1);
  const expected=d.createElement('article'),actual=d.querySelector('.content-body').cloneNode(true);
  expected.innerHTML=article.html;
  actual.querySelectorAll('.orbit-section-ask').forEach(button=>button.remove());
  assert.equal(actual.textContent,expected.textContent,article.id+' must retain the entire article');
  for(const item of article.toc)assert(d.getElementById(item.id),item.title);
  click('main [data-return-source]');
  assert.equal(w.location.search,'?view=reading&id='+domain.id);
  assert.equal(w.scrollY,scroll);
}

test('each published reading entry opens the correct location, keeps the full article and restores the list',()=>{
  const {w,d,click}=boot('?view=knowledge');
  const domains=published.architecture.reading_domains;
  const registry=JSON.parse(fs.readFileSync('content/architecture.json','utf8')).reading_domains;
  assert.deepEqual(domains,registry,'A build must retain every configured reading route');
  assert.deepEqual(domains.map(s=>s.id),['math','computing','data','ai','robotics','systems-eng']);
  const visited=new Set();
  for(const domain of domains){
    const path='?view=reading&id='+domain.id;
    click('main a[href="'+path+'"]');
    assert.deepEqual([...d.querySelectorAll('main a[data-entry]')].map(a=>a.dataset.entry),
      domain.entries.map(entry=>entry.article),domain.id);
    for(const entry of domain.entries){
      checkReadingEntry({w,d,click},domain,entry,240+visited.size*61);
      visited.add(domain.id+':'+entry.article);
    }
    click('.primary-nav a[href="?view=knowledge"]');
  }
  assert.equal(visited.size,registry.reduce((n,d)=>n+d.entries.length,0));
  w.close();
});

test('a whole-article entry has no implicit section, including after switching from a curated chapter',()=>{
  const placement={article:vla.article,targets:{ai:{},robotics:vla.targets.robotics}};
  const ui=boot('?view=reading&id=ai',{placement});
  checkReadingEntry(ui,{id:'ai'},{article:placement.article},326);
  ui.click('main [data-entry="model-architecture"]');
  ui.click('[data-perspective="robotics"]');
  assert.equal(ui.d.querySelector('.reading-focus').id,'action-representation');
  ui.click('[data-perspective="ai"]');
  assert.equal(ui.w.location.hash,'');
  assert.equal(ui.d.querySelector('.reading-focus'),null);
  assert.equal(ui.w.scrollY,0);
  ui.w.close();
});

test('VLA switches perspectives on a single article without losing other chapters',()=>{
  const {d,w,click}=boot('?page=model-architecture&context=reading%3Aai#flow-matching',{placement:vla});
  const body=d.querySelector('.content-body').textContent;
  for(const [domain,anchor] of [['robotics','action-representation'],['systems-eng','action-chunk-与实时执行'],['ai','flow-matching']]){
    click('[data-perspective="'+domain+'"]');
    const params=new URLSearchParams(w.location.search);
    assert.equal(params.get('page'),'model-architecture');
    assert.equal(params.get('context'),'reading:'+domain);
    assert.equal(d.querySelector('.reading-focus').id,anchor);
    assert.equal(d.querySelector('.content-body').textContent,body);
  }
  w.close();
});

test('search combines matching FK and IK links in one article row',()=>{
  const {d,w,search}=boot();
  search('FK IK');
  const rows=[...d.querySelectorAll('#search-results .search-row')].filter(row=>
    [...row.querySelectorAll('a')].some(a=>new URL(a.href).searchParams.get('page')==='geometry-and-frames'));
  assert.equal(rows.length,1);
  const destinations=[...rows[0].querySelectorAll('a')].map(a=>decodeURIComponent(a.hash));
  assert(destinations.includes('#fk-正运动学'));
  assert(destinations.includes('#ik-逆运动学'));
  w.close();
});

test('new reading views retain a return URL without sending unknown view IDs to Orbit',()=>{
  const {d,w}=boot('?page=model-architecture&context=reading%3Aai#flow-matching',{agentOrigin:'https://agent.example.test',placement:vla});
  const link=d.getElementById('open-private-agent');
  link.addEventListener('click',e=>e.preventDefault());
  link.click();
  const url=new URL(link.href);
  assert.equal(url.origin,'https://agent.example.test');
  assert.deepEqual(JSON.parse(decodeURIComponent(url.hash.slice(1))),{
    article_id:'model-architecture',anchor:'flow-matching',topic_id:'flow-matching',
    mode:'companion',reader_url:w.location.href
  });
  w.close();
});

test('legacy domain links still resolve separately from same-named reading domains',()=>{
  const {w,d}=boot('?view=domain&id=data');
  assert(d.querySelector('main h1').textContent.includes('具身数据工程'));
  assert(d.querySelector('main a[href*="page=data-recipe"]'));
  w.close();
});

test('standalone export navigates in place, restores its source and never shares a file URL',()=>{
  const {w,d,click}=boot('',{file:true,standalone:true,placement:vla});
  click('.primary-nav a[href="?view=knowledge"]');
  click('main a[href="?view=reading&id=ai"]');
  w.scrollTo({top:235});click('[data-entry="model-architecture"]');
  assert.equal(d.querySelector('.reading-focus').id,'flow-matching');
  assert.equal(w.location.pathname,'/tmp/atlas.html');
  assert.equal(w.location.search,'');
  assert(!d.querySelector('[data-orbit-ask]'));
  if(d.getElementById('open-private-agent')){
    w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
    click('#open-private-agent');
    const link=new URL(d.querySelector('.orbit-notice a').href);
    assert.equal(link.protocol,'https:');
    assert.equal(link.search+link.hash,'');
    assert.equal(w.location.protocol,'file:');
    d.querySelector('.orbit-notice').remove();
  }
  click('main [data-return-source]');
  // Opaque file origins can block pushState. Both history and its in-memory
  // fallback must restore the actual source list, not just change the URL.
  assert.equal(d.querySelector('main h1').textContent,'Artificial Intelligence');
  assert(d.querySelector('main [data-entry="model-architecture"]'));
  assert.equal(w.scrollY,235);
  w.close();
});

test('domain search filters other disciplines and retains the originating domain',()=>{
  const {w,d,click,key}=boot('?view=reading&id=robotics',{placement:ikPlacement});
  click('[data-quick-search]');
  const input=d.getElementById('search-input');
  input.value='逆运动学';input.dispatchEvent(new w.Event('input',{bubbles:true}));
  assert(!d.querySelector('#search-results a[href*="page=company-"]'));
  key(input,'Enter');
  assert.equal(d.querySelector('.reading-focus').id,'ik-逆运动学');
  click('main [data-return-source]');
  assert.equal(w.location.search,'?view=reading&id=robotics');
  w.close();
});

test('learning, system and domain routes point to the same IK section',()=>{
  for(const source of ['?view=learning','?view=stage&id=03','?view=reading&id=robotics']){
    const {w,d,click}=boot(source,source.includes('view=reading')?{placement:ikPlacement}:{});
    const link=[...d.querySelectorAll('main a')].find(a=>decodeURIComponent(a.hash)==='#ik-逆运动学');
    assert(link,source);
    link.click();
    assert.equal(new URL(w.location.href).searchParams.get('page'),'geometry-and-frames');
    assert.equal(d.querySelector('.reading-focus').id,'ik-逆运动学');
    click('main [data-return-source]');
    assert.equal(w.location.search,source);
    w.close();
  }
});

test('research links to a specific principle and the article links back to the case',()=>{
  const {w,d,click}=boot('?view=research');
  click('.research-grid a[href*="page=company-pi"]');
  click('.related-block a[href$="#flow-matching"]');
  assert.equal(d.querySelector('.reading-focus').id,'flow-matching');
  click('.related-block a[href*="page=company-pi"]');
  assert.equal(new URL(w.location.href).searchParams.get('page'),'company-pi');
  w.close();
});

test('System preserves the English hero, unframed lifecycle and quiet Chinese captions',()=>{
  const {w,d}=boot();
  assert.equal(d.querySelector('.home-hero h1').textContent,'Embodied AI, connected.');
  assert.equal(d.querySelector('main > #lifecycle h2').textContent,'The Embodied Intelligence Lifecycle');
  assert.equal(d.querySelector('main > #lifecycle + #loops h2').textContent,'Explore Core Loops');
  assert.equal(d.querySelector('.diagram-sheet'),null);
  const nodes=[...d.querySelectorAll('#lifecycle .life-node')];
  assert.deepEqual(nodes.map(a=>a.querySelector('strong').textContent),
    ['Requirements','Embodiment','Execution','Robot Learning','Integration','Evaluation']);
  assert(nodes.every(a=>/\p{Script=Han}/u.test(a.querySelector('small').textContent)));
  assert(d.querySelector('.crosscut-caption').textContent.includes('Verification & Validation'));
  assert.equal(d.querySelector('.feedback-caption').textContent,'Feedback to 01–05');
  w.close();
});

test('English view headings stay separate from authored titles and Chinese search aliases',()=>{
  const {w,d,click,search}=boot();
  const data=JSON.parse(d.getElementById('atlas-data').textContent);
  for(const [view,label] of [['knowledge','Knowledge Domains'],['learning','Learning Paths'],['research','Research Index']]){
    click('.primary-nav a[href="?view='+view+'"]');
    assert.equal(d.querySelector('main h1').textContent,label);
    assert.equal(d.title,label+' · Embodied AI Atlas');
  }
  for(const group of data.architecture.reading_domains){
    click('.primary-nav a[href="?view=knowledge"]');
    click('main a[href="?view=reading&id='+group.id+'"]');
    assert.equal(d.querySelector('main h1').textContent,group.en);
    assert(d.querySelector('.heading-row p').textContent.includes(group.name));
  }
  search('运动规划');
  click('#search-results a[href="?view=stage&id=03"]');
  assert.equal(d.querySelector('main h1').textContent,'Execution');
  assert([...d.querySelectorAll('.stage-topic-title h3')].some(h=>h.textContent==='Motion Planning'));
  const ik=[...d.querySelectorAll('main a')].find(a=>decodeURIComponent(a.hash)==='#ik-逆运动学');
  ik.click();
  assert.equal(d.querySelector('main h1').textContent,data.pages.find(p=>p.id==='geometry-and-frames').title);
  w.close();
});
