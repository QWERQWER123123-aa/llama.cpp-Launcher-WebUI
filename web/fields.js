import { $, all, action, esc, icon, modal, number, plain } from './ui.js';

const specs = {
  ctx:['上下文长度','所有并发槽位共享的 Token 上限，0 表示按模型设置。越长占用的显存越多。'],
  layers:['GPU 卸载层数','选择自动适配显存、全部层或指定层数。设为 0 可使用 CPU 推理。'],
  threads:['CPU 线程数','生成时的 CPU 线程数，默认采用物理核心数。'],
  parallel:['并发请求数','同时处理的最大请求数。并发增加时，单个请求可用的上下文可能减少。'],
  flash:['Flash Attention','使用优化的注意力内核，自动模式由 llama.cpp 根据后端和模型决定。'],
  batch:['逻辑批量大小','每次提交处理的最大 Token 数。'],
  ubatch:['物理批量大小','单个计算批次的上限，不得超过逻辑批量。'],
  cacheK:['K 缓存类型'],cacheV:['V 缓存类型','量化 V 缓存需要 Flash Attention。'],
  loadMode:['模型加载方式'], kvOffload:['KV 缓存卸载','将 KV 缓存放到 GPU，关闭可降低显存占用。'],
  warmup:['启动预热','加载模型后先执行一次空推理。'],jinja:['Jinja 对话模板','使用模型提供的模板组织对话消息。'],
  mode:['运行模式'], temp:['温度 · Temperature'],topK:['Top K'],topP:['Top P'],minP:['Min P'],penalty:['重复惩罚 · Repeat Penalty'],
  predict:['最大生成长度','-1 表示不限制生成 Token 数。'],
  host:['监听地址'],port:['API 端口'],alias:['模型别名（模型 ID）'],key:['API 密钥'],
};
const names={auto:'自动',on:'开启',off:'关闭',all:'全部',chat:'对话与文本生成',embedding:'向量嵌入',rerank:'重排序',
  '127.0.0.1':'仅本机 · 127.0.0.1','0.0.0.0':'局域网 · 0.0.0.0',none:'常规读取',mmap:'内存映射 · mmap',mlock:'内存锁定 · mlock',
  'mmap+mlock':'内存映射和锁定 · mmap + mlock',dio:'直接读取 · Direct I/O'};
const steps={temp:.01,topP:.01,minP:.01,penalty:.01};
const presets={ctx:[0,2048,4096,8192,16384,32768,65536,131072,262144],layers:['auto','all','0','8','16','24','32','48','64']};
const opt=(value,label=names[value]||value)=>`<option value="${value}">${label}</option>`;
const labelFor=(key,value)=>value===0?'跟随模型':key==='layers'?(names[value]|| (value==='0'?'0 · 仅 CPU':value+' 层')):number(value);
const numeric=(k,attrs='')=>`<input aria-label="${specs[k][0]}" type="number" min="${limits[k][0]}" max="${limits[k][1]}" step="${steps[k]||1}" data-bind="${k}" ${attrs}>`;
const choicesFor=k=>`<select data-bind="${k}" id="field-${k}">${choices[k].map(v=>opt(v)).join('')}</select>`;
const field=(k,widget,help=false,wide=false)=>`<div class="field${wide?' wide':''}"><label for="field-${k}">${specs[k][0]}</label>${widget}${help&&specs[k][1]?`<small>${specs[k][1]}</small>`:''}</div>`;
const simple=(k,help=false)=>field(k,choices[k]?choicesFor(k):numeric(k,`id="field-${k}"`),help);
const toggle=k=>`<label class="switch"><span>${specs[k][0]}<small>${specs[k][1]}</small></span><input type="checkbox" data-bind="${k}"></label>`;
const slider=(k,max)=>field(k,`<div class="input-row range-row"><input type="range" min="0" max="${max}" step="${steps[k]||1}" data-range="${k}" aria-label="调节${specs[k][0]}">${numeric(k,`id="field-${k}"`)}</div>`);
const layerInput=`<div class="input-row"><select id="field-layers" data-layer-mode>${opt('auto')}${opt('all')}${opt('manual','自定义')}</select><input type="number" aria-label="自定义 GPU 层数" data-custom min="0" max="9999"></div>`;
export const pathField=(k,label,value,placeholder,local=false)=>`<div class="field wide"><label for="${local?'local':'path'}-${k}">${label}</label><div class="input-row">
  <input type="text" autocomplete="off" id="${local?'local':'path'}-${k}" ${local?'':'data-bind="'+k+'"'} value="${esc(value)}" placeholder="${placeholder}">
  ${k==='model'&&!local?action('choose','选择模型',false,'folder'):action('browse-'+k,'浏览',false,'folder')}</div></div>`;
let config, limits, choices, changed;

function quickWidget(key,label) {
  if(presets[key]) return `<select data-quick="${key}" aria-label="${label}"></select>`;
  if(key==='flash') return `<div class="segments" role="group" aria-label="${label}">${choices.flash.map(v=>`<button data-flash="${v}">${names[v]}</button>`).join('')}</div>`;
  const step=(dir,sym,text)=>`<button data-step="${key}" data-dir="${dir}" aria-label="${text}${label}">${icon(sym)}</button>`;
  return `<div class="stepper">${step(-1,'minus','减少')}${numeric(key)}${step(1,'plus','增加')}</div>`;
}

export function initFields(state, settings, onChange) {
  config=state; changed=onChange;
  ({limits,choices}=settings);
  $('#modelFields').innerHTML=pathField('model','GGUF 模型文件','','输入完整路径，或从本机选择 GGUF 文件')+
    pathField('mmproj','多模态投影文件（可选）','','选择与视觉模型匹配的 mmproj.gguf')+simple('mode');
  $('#inferenceFields').innerHTML=simple('ctx',true)+field('layers',layerInput,true)+simple('threads',true)+simple('parallel',true)+simple('batch',true)+simple('ubatch',true)+simple('flash');
  $('#cacheFields').innerHTML=simple('cacheK')+simple('cacheV',true)+field('loadMode',choicesFor('loadMode'),false,true)+toggle('kvOffload')+toggle('warmup')+toggle('jinja');
  $('#samplingFields').innerHTML=slider('temp',2)+slider('topK',200)+slider('topP',1)+slider('minP',1)+slider('penalty',2)+simple('predict',true);
  $('#apiFields').innerHTML=simple('host')+simple('port')+field('alias','<input id="field-alias" data-bind="alias" maxlength="128" placeholder="local-model" spellcheck="false">',false,true)+
    field('key',`<div class="input-row"><input id="field-key" type="password" autocomplete="new-password" maxlength="256" placeholder="留空表示免密（仅本机）" data-bind="key">${plain('reveal','eye','显示密钥')}${plain('copy-key','copy','复制密钥')}${action('generate','生成')}</div>`,false,true);
  $('#quickRows').innerHTML=['ctx','layers','threads','parallel','flash'].map(k=>{
    const [label,hint]=specs[k];
    return `<div class="quick-row"><span>${label}<button class="help" title="${hint}" aria-label="${label}说明" data-help="${k}">${icon('help')}</button></span><div class="quick-control">${quickWidget(k,label)}</div></div>`;
  }).join('');
  for (const el of all('[data-bind]')) el.oninput=()=>{
    const key=el.dataset.bind;
    const value=el.type==='checkbox'?el.checked:el.type==='number'?(el.value===''?null:el.valueAsNumber):el.value;
    update(key,value,el);
  };
  for (const el of all('[data-range]')) el.oninput=()=>update(el.dataset.range,el.valueAsNumber);
  for (const el of all('[data-step]')) el.onclick=()=>{
    const k=el.dataset.step,[min,max]=limits[k];
    update(k,Math.min(max,Math.max(min,(config[k]||0)+Number(el.dataset.dir))));
  };
  for (const el of all('[data-flash]')) el.onclick=()=>update('flash',el.dataset.flash);
  for (const el of all('[data-help]')) el.onclick=()=>{
    const [label,hint]=specs[el.dataset.help];
    modal(label,`<p>${hint}</p>`,action('close','知道了',true));
  };
  for (const el of all('[data-quick]')) el.onchange=()=>{
    const k=el.dataset.quick;
    if(el.value!=='custom') return update(k,k==='ctx'?Number(el.value):el.value);
    sync(k);
    const [min,max]=limits[k]||[0,9999];
    modal('自定义'+specs[k][0],`<input id="customNumber" type="number" required min="${min}" max="${max}" value="${Number(config[k])||0}" aria-label="${specs[k][0]}"><p class="hint">${specs[k][1]}</p>`,action('close','取消')+'<button class="primary" id="applyNumber">确定</button>');
    const input=$('#customNumber'); input.select();
    $('#applyNumber').onclick=()=>{
      if(!input.reportValidity()) return;
      update(k,k==='ctx'?input.valueAsNumber:String(input.valueAsNumber));
      $('#modal').close();
    };
    input.onkeydown=e=>{ if(e.key==='Enter') $('#applyNumber').click(); };
  };
  $('[data-layer-mode]').onchange=e=>{
    update('layers',e.target.value==='manual'?'0':e.target.value);
    if(e.target.value==='manual') $('[data-custom]').select();
  };
  $('[data-custom]').oninput=e=>update('layers',e.target.value,e.target);
  syncAll();
}
export function update(key,value,source=null) {
  config[key]=value;
  sync(key,source);
  changed();
}
export function syncAll() {
  Object.keys(config).forEach(k=>sync(k));
}
function sync(k,source=null) {
  const value=config[k];
  for(const el of all(`[data-bind="${k}"]`)) {
    if(el===source) continue;
    if(el.type==='checkbox') el.checked=value;
    else el.value=value??'';
  }
  const range=$(`[data-range="${k}"]`);
  if(range) {
    range.value=value??0;
    range.style.setProperty('--fill',100*range.value/range.max+'%');
  }
  const quick=$(`[data-quick="${k}"]`);
  if(quick) {
    const list=[...presets[k]];
    if(!list.includes(value)) list.push(value);
    quick.innerHTML=list.map(v=>opt(v,v===''||v==null?'待输入':esc(labelFor(k,v)))).join('')+opt('custom','自定义…');
    quick.value=String(value);
  }
  if(k==='layers') {
    const manual=!['auto','all'].includes(value);
    $('[data-layer-mode]').value=manual?'manual':value;
    const custom=$('[data-custom]');
    custom.hidden=!manual;
    if(source!==custom) custom.value=manual?value:'';
  }
  if(k==='flash') all('[data-flash]').forEach(b=>b.setAttribute('aria-pressed',b.dataset.flash===value));
  if(k==='host') {
    $('#security').textContent=value==='0.0.0.0'?'将监听所有 IPv4 网卡。请设置至少 16 位密钥，仅在可信局域网中使用。其他设备需将 127.0.0.1 替换为本机局域网 IP。':'仅允许本机客户端访问。设置密钥后，请使用 Authorization: Bearer 方式认证。';
  }
}
