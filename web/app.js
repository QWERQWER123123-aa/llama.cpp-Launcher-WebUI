import { $, all, esc, number, baseName, icon, action, mark, modal, toast, copy, control } from './ui.js';
import { initFields, syncAll, pathField, update } from './fields.js';
import { initCharts, renderMonitor, renderStats, renderTable } from './charts.js';

const config={};
const phases={stopped:'未启动',loading:'加载中',running:'运行中',stopping:'停止中',error:'启动异常'};
const closeButton=action('close','取消');
const defaultRefresh=1;
let settings, saved, engine={phase:'stopped'}, busy=false, connected=false, browsing=false;
let view='dashboard', span='24h', page=1, failed=false, logs=[], lastTable='', scrollToCalls=false;
let pollTimer, revision=0, refresh=Number(localStorage.getItem('refresh'))||defaultRefresh;
let modelAction='', models=[];
const changed=()=>Object.keys(config).some(k=>saved[k]!==config[k]);
const target=()=>engine.active||config;
const url=()=>`http://127.0.0.1:${target().port??'—'}/v1`;
const setHTML=(el,html)=>{ if(el.innerHTML!==html) el.innerHTML=html; };

function theme(mode) {
  document.documentElement.dataset.theme=mode;
  localStorage.setItem('theme',mode);
  const btn=$('[data-action=theme]');
  btn.innerHTML=icon(mode==='light'?'moon':'sun');
  btn.title=mode==='light'?'切换到深色主题':'切换到浅色主题';
}
function connection(available) {
  connected=available;
  $('#disconnected').hidden=available;
  $('#connection').classList.toggle('live',available);
  $('#connection span').textContent=available?'已连接':'连接中断';
  $('#connection').title=available?'已连接本地控制面板':'控制面板离线';
}
function clock(seconds) {
  return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(n=>String(n).padStart(2,'0')).join(':');
}
function updateScreen() {
  const dirty=changed(), on=!!engine.active, running=engine.phase==='running', loading=engine.phase==='loading';
  const inactive=busy||!connected||engine.phase==='stopping';
  const info=target();
  for(const el of all('#phase,#apiStatus')) {
    el.className='badge '+engine.phase;
    setHTML(el,`<b class="dot"></b><span>${phases[engine.phase]}</span>`);
  }
  $('#modelName').textContent=baseName(info.model)||'未选择模型';
  $('.model-link').title=info.model||'选择 GGUF 模型';
  for(const el of all('[data-url]')) el.textContent=url();
  $('.uptime').hidden=!on;
  $('#uptime').textContent=clock(engine.uptime||0);
  $('.uptime').title='进程 ID：'+engine.pid;
  for(const el of all('[data-power],[data-launch]')) {
    const stop=el.hasAttribute('data-power')&&on;
    el.disabled=inactive||(!stop&&loading);
    el.classList.toggle('stop',stop);
    el.dataset.action=stop?'stop':on?'restart':'start';
    const label=engine.phase==='stopping'?'停止中…':stop?'停止服务':on?'重启服务':'启动服务';
    setHTML(el,icon(stop?'stop':on?'restart':'play')+label);
  }
  const restart=$('.hero-buttons [data-action=restart]');
  restart.hidden=!running; restart.disabled=inactive;
  for(const button of all('[data-action=save]')) button.disabled=busy||!connected;
  $('#moreConfig').hidden=dirty; $('#quickSave').hidden=!dirty;
  const stateMsg=dirty?'有未保存的更改':engine.pending?'配置已保存，重启服务后生效':'配置已同步';
  for(const el of all('.save-status')) {
    el.textContent=stateMsg;
    el.classList.toggle('dirty',dirty||engine.pending);
  }
  const banner=$('#engineAlert');
  const message=engine.error ? `${esc(engine.error)}<a href="#logs">查看日志</a>`:
    !settings.binaryFound?'未找到 llama-server 程序。<button data-action="choose-binary">手动选择程序</button>':
    on&&(dirty||engine.pending)?'当前服务仍在使用原配置，更改会在重启后生效。<a href="#config">查看参数</a>':'';
  banner.hidden=!message;
  banner.classList.toggle('error',!!engine.error);
  setHTML(banner,message);
  if(view==='api') example();
}

function example() {
  const {alias,mode,host}=target(), secured=engine.active?engine.active.secured:!!config.key;
  $('#apiModel').textContent=alias;
  const endpoint={chat:'/chat/completions',embedding:'/embeddings',rerank:'/rerank'}[mode];
  const body={model:alias,...(mode==='chat'?{messages:[{role:'user',content:'你好'}],max_tokens:128}:
    mode==='embedding'?{input:'示例文本'}:{query:'天气',documents:['今天晴天','一杯咖啡']})};
  const python=$('#exampleType').value==='Python';
  const payload=JSON.stringify(body,null,2);
  const auth=secured?'    headers={"Authorization": "Bearer " + os.environ["LLAMA_API_KEY"]},\n':'';
  const code=python?`${secured?'import os\n':''}import requests\n\nr = requests.post(\n    "${url()+endpoint}",\n${auth}    json=${payload.replaceAll('\n','\n    ')},\n    timeout=180,\n)\nr.raise_for_status()\nprint(r.json())`:
    `curl '${url()+endpoint}' \\\n  -H 'Content-Type: application/json' \\\n${secured?'  -H "Authorization: Bearer $LLAMA_API_KEY" \\\n':''}  -d '${payload.replaceAll("'", "'\\''")}'`;
  if($('#example').textContent!==code) $('#example').textContent=code;
  $('#exampleHelp').textContent=(engine.active?'显示当前运行配置。':'启动服务后可调用。')+
    (python?'需安装 requests。':'使用 Bash 执行。')+(secured?'先设置 LLAMA_API_KEY 环境变量。':'')+
    (host==='0.0.0.0'?'远程访问时替换为局域网 IP。':'');
}

function showHistory(history) {
  const full=view==='api';
  if(full) $('#rowCount').textContent=`共 ${number(history.total)} 条记录 · ${engine.inflight} 条进行中`;
  const key=JSON.stringify([view,history]);
  if(lastTable===key) return;
  lastTable=key;
  renderTable($(full?'#calls':'#recent'),history);
  if(full) {
    page=history.page;
    $('#page').textContent=`${page} / ${Math.max(1,Math.ceil(history.total/20))}`;
    $('[data-action=prev]').disabled=page<=1;
    $('[data-action=next]').disabled=page*20>=history.total;
  }
}
function filteredLogs() {
  const level=$('#level').value, q=$('#search').value.trim().toLowerCase();
  return logs.filter(row=>(!level||row.kind===level)&&(!q||row.message.toLowerCase().includes(q)));
}
function renderLogs() {
  const rows=filteredLogs(), el=$('#console');
  const before=el.scrollTop;
  el.innerHTML=rows.map(l=>`<div class="line ${l.kind}"><time>${l.time}</time><b>${l.kind.toUpperCase()}</b><span>${esc(l.message)}</span></div>`).join('')||'<p class="hint">没有符合条件的日志</p>';
  $('#lineCount').textContent=`显示 ${rows.length} / ${logs.length} 行`;
  el.scrollTop=$('#follow').checked?el.scrollHeight:before;
}
function downloadLogs() {
  const text=filteredLogs().map(l=>`${l.time} ${l.kind.toUpperCase()}  ${l.message}`).join('\r\n');
  if(!text) return toast('没有可导出的日志');
  const a=document.createElement('a');
  a.href=URL.createObjectURL(new Blob(['\uFEFF',text],{type:'text/plain;charset=utf-8'}));
  a.download=`llama-server-${Date.now()}.log`; a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
}

async function poll() {
  clearTimeout(pollTimer);
  const id=++revision;
  const request=view==='dashboard'?{span,history:'recent'}:view==='api'?{history:'all',page,failed}:
    view==='logs'?{logs:true,lastLog:logs.at(-1)?.id}:{};
  try {
    const response=await control('state',request);
    if(id!==revision) return;
    connection(true);
    engine=response.engine;
    updateScreen();
    if(view==='dashboard') {
      renderMonitor(response.monitor);
      renderStats(response.stats);
    }
    if(response.history) showHistory(response.history);
    if(response.logs) { logs=response.logs; renderLogs(); }
    if(scrollToCalls) { $('#history').scrollIntoView(); scrollToCalls=false; }
  } catch(err) {
    if(id!==revision) return;
    console.error(err);
    connection(false);
    updateScreen();
  } finally {
    if(id===revision) pollTimer=setTimeout(poll,document.hidden?5000:engine.phase==='loading'?500:refresh*1000);
  }
}
function route() {
  const name=location.hash.slice(1).split('/')[0];
  view=['dashboard','config','api','logs'].includes(name)?name:'dashboard';
  if($('#modal').open) $('#modal').close();
  for(const el of all('.view')) el.hidden=el.id!==view;
  for(const a of all('[data-page]')) {
    if(a.dataset.page===view) {
      a.setAttribute('aria-current','page');
      document.title='LlamaDeck · '+a.textContent;
    } else a.removeAttribute('aria-current');
  }
  scrollToCalls=location.hash==='#api/history';
  if(scrollToCalls) { page=1; failed=false; mark(all('[data-filter]'),$('[data-filter=all]')); }
  if(view==='logs') renderLogs();
  if(view!=='api') hideKey();
  if(!scrollToCalls) window.scrollTo(0,0);
  updateScreen();
  poll();
}

async function persist(name, checkBinary=false) {
  if(busy) return;
  if(['start','restart'].includes(name)) {
    if(!settings.binaryFound) return chooseBinary();
    if(!config.model.trim()) return chooseModel(name);
  }
  busy=true;
  updateScreen();
  const resetAll=name==='reset-all';
  const draft={...config};
  try {
    const payload=name==='stop'?{}:{config:resetAll?settings.defaults:draft,checkBinary};
    const response=await control(resetAll?'save':name,payload);
    engine=response.engine;
    settings.binaryFound=response.binaryFound;
    if(name!=='stop') {
      saved=settings.config=response.config;
      // Preserve any changes made while waiting for the process to exit.
      for(const key in config) if(config[key]===draft[key]) config[key]=saved[key];
      syncAll();
      if(resetAll) {
        hideKey();
        refresh=defaultRefresh;
        localStorage.removeItem('refresh');
        theme('dark');
      }
    }
    if($('#modal').open) $('#modal').close();
    if(resetAll) toast(engine.pending?'已恢复默认设置，运行中的服务仍使用原配置':'已恢复并保存全部默认设置');
    else toast(name==='stop'?'服务已停止':name==='save'?(engine.pending?'已保存，重启服务后生效':'配置已保存'):'正在加载模型，请等待服务就绪');
    if(name==='start'||name==='restart') location.hash='dashboard';
  } finally {
    busy=false;
    updateScreen();
    poll();
  }
}
function chooseModel(next='') {
  modelAction=next;
  modal(icon('cube')+'选择模型',pathField('model','模型文件路径',config.model,'选择文件或粘贴本机 GGUF 完整路径',true)+
    `<div><div class="panel-head"><span>本地模型</span><button class="text-link" data-action="rescan">${icon('restart')}重新扫描</button></div>
      <div class="file-list" id="modelList"></div></div>`,
    closeButton+action('apply-model',next?(next==='start'?'选择并启动':'选择并重启'):'使用此模型',true));
  $('#local-model').oninput=highlightModel;
  renderModels();
  return rescan();
}
function highlightModel() {
  all('[data-model-index]').forEach(el=>el.classList.toggle('selected',models[el.dataset.modelIndex]===$('#local-model').value));
}
function renderModels() {
  if(!$('#modelList')) return;
  models=[...new Set([...settings.models,...(config.model?[config.model]:[])])];
  $('#modelList').innerHTML=models.map((file,i)=>`<button data-model-index="${i}">${icon('cube')}<span>${esc(baseName(file))}<small>${esc(file)}</small></span></button>`).join('')||
    '<p class="hint">未扫描到 GGUF 文件<br>可将模型放入 models 目录，或点击「浏览」选择其他目录中的文件。</p>';
  highlightModel();
}
async function rescan() {
  settings.models=await control('models');
  renderModels();
}
async function browse(field) {
  if(browsing) return toast('请在系统窗口中完成文件选择');
  browsing=true;
  const input=$('#local-'+field);
  const btn=$(`[data-action=browse-${field}]`);
  const original=btn.innerHTML;
  btn.textContent='选择中…';
  try {
    const result=await control('browse',{field});
    if(!result) return;
    if(input) {
      if(!input.isConnected||!$('#modal').open) return;
      input.value=result;
      input.dispatchEvent(new Event('input'));
    } else update(field,result);
  } finally { browsing=false; btn.innerHTML=original; }
}
function chooseBinary() {
  const executable=baseName(settings.defaults.binary);
  modal(icon('folder')+'手动选择 llama-server',`
    <div class="binary-notice">
      <p>未在项目目录中找到以下程序：</p>
      <code>llama.cpp_Release/${esc(executable)}</code>
    </div>
    ${pathField('binary','程序路径',settings.binaryFound?config.binary:'',`粘贴 ${executable} 的完整路径`,true)}
    <p class="bad" id="binaryError" role="alert" hidden></p>
    <p class="hint">${settings.binaryFound?'已填入上次保存的路径，可直接确认或重新选择。':'点击「浏览」选择本机文件，或粘贴完整路径。'}请只使用可信来源的程序。</p>`,
    action('close',settings.binaryFound?'取消':'稍后选择')+action('apply-binary','确认选择',true,'check'));
  const input=$('#local-binary');
  input.oninput=()=>$('#binaryError').hidden=true;
  input.onkeydown=e=>{ if(e.key==='Enter'&&!e.isComposing) $('[data-action=apply-binary]').click(); };
  input.focus();
}
async function applyBinary(button) {
  if(busy||browsing) return;
  const input=$('#local-binary'), error=$('#binaryError');
  const path=input.value.trim();
  busy=button.disabled=true;
  try {
    if(!path) throw new Error('请选择程序文件或输入完整路径');
    const response=await control('binary',{path});
    config.binary=saved.binary=response.config.binary;
    settings.binaryFound=response.binaryFound;
    engine=response.engine;
    if(button.isConnected) $('#modal').close();
    toast(engine.pending?'程序路径已保存，重启服务后生效':'已确认并保存程序路径');
  } catch(err) {
    error.textContent=err.message;
    error.hidden=false;
    input.focus();
  } finally {
    busy=button.disabled=false;
    updateScreen();
    poll();
  }
}
function showSettings() {
  modal(icon('settings')+'面板设置',`
    <div id="panelFields">
      ${pathField('binary','llama-server 程序路径',config.binary,'输入完整路径',true)}
      <div class="field"><label for="refresh">面板刷新间隔</label><select id="refresh">${[1,2,5].map(n=>`<option value="${n}" ${n===refresh?'selected':''}>${n} 秒</option>`).join('')}</select></div>
      <p class="hint">每次打开面板时优先识别项目中 llama.cpp_Release 目录下的程序。保存时会一并保存当前模型、启动参数和本地 API 设置。</p>
    </div>
    <div id="resetWarning" hidden>
      <p>确认后将立即保存默认设置，清空模型路径和 API 密钥，重置程序路径、启动参数和本地 API 设置，并恢复深色主题与 1 秒刷新间隔。</p>
      <p class="hint">未保存的修改将丢失。模型文件和调用记录会保留。</p>
      <p class="banner" id="activeResetNotice" hidden>运行中的服务将继续使用原模型、端口和密钥，直至停止。</p>
    </div>`,
    `<div id="panelActions" class="actions">${action('ask-reset-all','恢复默认设置',false,'reset')+closeButton+action('save-settings','保存配置',true)}</div>
     <div id="resetActions" class="actions" hidden>${action('cancel-reset-all','取消')}<button class="primary stop" data-action="confirm-reset-all">确认恢复</button></div>`);
}
function resetPrompt(show) {
  $('#modalTitle').innerHTML=show?icon('reset')+'恢复全部默认设置？':icon('settings')+'面板设置';
  $('#panelFields').hidden=$('#panelActions').hidden=show;
  $('#resetWarning').hidden=$('#resetActions').hidden=!show;
  $('#activeResetNotice').hidden=!engine.active;
  $(show?'[data-action=cancel-reset-all]':'[data-action=ask-reset-all]').focus();
}
function hideKey() {
  $('#field-key').type='password';
  const button=$('[data-action=reveal]');
  button.innerHTML=icon('eye');
  button.title='显示密钥'; button.setAttribute('aria-label',button.title);
}
async function handle(name,btn) {
  if(name.startsWith('browse-')) return browse(name.slice(7));
  switch(name) {
    case 'theme': return theme(document.documentElement.dataset.theme==='dark'?'light':'dark');
    case 'settings': return showSettings();
    case 'choose-binary': return chooseBinary();
    case 'apply-binary': return applyBinary(btn);
    case 'ask-reset-all': return resetPrompt(true);
    case 'cancel-reset-all': return resetPrompt(false);
    case 'confirm-reset-all': {
      btn.disabled=true;
      try { await persist('reset-all'); }
      finally { btn.disabled=false; }
      break;
    }
    case 'save-settings': {
      const old=config.binary;
      const interval=Number($('#refresh').value);
      config.binary=$('#local-binary').value;
      try {
        await persist('save',true);
        localStorage.setItem('refresh',interval); refresh=interval;
      } catch(err) { config.binary=old; updateScreen(); throw err; }
      break;
    }
    case 'choose': return chooseModel();
    case 'apply-model': {
      const path=$('#local-model').value.trim().replace(/^"|"$/g,'');
      if(!path.toLowerCase().endsWith('.gguf')) return toast('请选择 .gguf 模型文件',true);
      update('model',path);
      if(modelAction) return persist(modelAction);
      $('#modal').close();
      if(view==='dashboard') toast('已选择模型，启动时将自动保存');
      break;
    }
    case 'rescan': await rescan(); return toast(`扫描到 ${settings.models.length} 个模型`);
    case 'close': return $('#modal').close();
    case 'start':case 'stop':case 'save':case 'restart': return persist(name);
    case 'copy-url': return copy(url());
    case 'copy-id': return copy(target().alias);
    case 'copy-code': return copy($('#example').textContent);
    case 'copy-key': return config.key?copy(config.key):toast('尚未设置密钥');
    case 'reveal':
      if($('#field-key').type==='text') return hideKey();
      $('#field-key').type='text';btn.innerHTML=icon('hide');
      btn.title='隐藏密钥'; btn.setAttribute('aria-label',btn.title);
      break;
    case 'generate': {
      const bytes=crypto.getRandomValues(new Uint8Array(24));
      update('key','sk-'+Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join(''));
      hideKey(); toast('已生成新密钥，保存并启动服务后生效');
      break;
    }
    case 'preview': {
      const cmd=await control('preview',{config});
      modal(icon('code')+'启动命令预览',`<pre id="command">${esc(cmd)}</pre><p class="hint">推理进程使用自动分配的内部端口。外部客户端请连接本地 API 端口 ${config.port}。鉴权密钥不会显示在命令行中。</p>`,action('close','关闭')+action('copy-preview','复制预览',true,'copy'));
      break;
    }
    case 'copy-preview': return copy($('#command').textContent);
    case 'reset':return modal('恢复默认参数','<p>恢复推理、缓存、运行模式和采样参数。保留程序与模型路径、本地 API 设置，保存后生效。</p>',closeButton+action('confirm-reset','恢复默认',true));
    case 'confirm-reset':
      for(const k of Object.keys(settings.defaults)) if(!['model','binary','mmproj','host','port','key','alias'].includes(k)) config[k]=settings.defaults[k];
      syncAll(); updateScreen(); $('#modal').close(); break;
    case 'test': {
      btn.disabled=true;
      try {
        const result=await control('test');
        toast('连接成功 · '+result.model); poll();
      } finally { btn.disabled=false; }
      break;
    }
    case 'download':return downloadLogs();
    case 'prev':case 'next':page+=name==='next'?1:-1; scrollToCalls=true; poll(); break;
  }
}

function listen() {
  window.addEventListener('hashchange',route);
  window.addEventListener('beforeunload',e=>{ if(changed()){e.preventDefault();e.returnValue='';} });
  document.addEventListener('visibilitychange',()=>{ if(!document.hidden) poll(); else hideKey(); });
  document.addEventListener('click',event=>{
    const button=event.target.closest('button');
    if(!button||button.disabled) return;
    const d=button.dataset;
    if(d.action) handle(d.action,button).catch(err=>toast(err.message||'操作失败，请检查连接',true));
    if(d.modelIndex!==undefined) { $('#local-model').value=models[d.modelIndex]; highlightModel(); }
    if(d.span) { span=d.span; mark(all('[data-span]'),button); poll(); }
    if(d.filter) { failed=d.filter==='failed'; page=1; mark(all('[data-filter]'),button); poll(); }
  });
  $('#modal').onclose=()=>{
    $('#modalBody').replaceChildren();
    if($('#modal #toast')) $('#toast').hidden=true;
  };
  $('#exampleType').onchange=example;
  $('#level').onchange=renderLogs;
  $('#search').oninput=renderLogs;
  $('#follow').onchange=renderLogs;
}
async function init() {
  try { settings=await control('init'); }
  catch(err) {
    connection(false);
    $('#loading').textContent='无法连接本地启动器，正在重试…';
    setTimeout(init,3000); return;
  }
  saved=settings.config;
  Object.assign(config,saved);
  initFields(config,settings,updateScreen);
  initCharts();
  listen();
  $('#loading').hidden=true;
  $('#workspace').hidden=false;
  connection(true);
  route();
  if(!settings.bundledFound) chooseBinary();
}
all('[data-icon]').forEach(el=>el.outerHTML=icon(el.dataset.icon));
theme(localStorage.getItem('theme')==='light'?'light':'dark');
init();
