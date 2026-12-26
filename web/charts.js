import { $, all, esc, icon, number, mark } from './ui.js';

const devices = [
  ['cpu','CPU 使用率','accent'], ['memory','内存占用','blue'],
  ['gpu','GPU 使用率','purple'], ['vram','显存占用','amber'],
];
const metrics = ['请求次数','Token 用量','平均耗时','成功率'];
const units = ['','','ms','%'];
const gb = size => (size / 2**30).toFixed(1);
const fmt = (v, digits=1) => v === null ? '—' : number(Number(v.toFixed(digits)));
const compact = v => v >= 1e9 ? fmt(v/1e9)+'B' : v >= 1e6 ? fmt(v/1e6)+'M' : v >= 1e4 ? fmt(v/1e3)+'K' : number(v);
const gradient = id => `<defs><linearGradient id="${id}" x1="0" x2="0" y1="0" y2="1"><stop stop-color="currentColor" stop-opacity=".28"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>`;
const point = (x,y) => `<circle cx="${x}" cy="${y}" r="6" opacity=".13" fill="currentColor"/><circle cx="${x}" cy="${y}" r="2.9" fill="currentColor"/>`;
const stroke = d => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`;

function spark(el, key, values) {
  const svg = $('.spark',el);
  if (!values.length) { svg.innerHTML=''; return; }
  const lo = Math.min(...values), hi = Math.max(...values);
  const span = Math.max(hi-lo, ['memory','vram'].includes(key) ? .6 : 8);
  const coords = values.map((v,i) => [3+144*i/Math.max(1,values.length-1), 32-48*(v-(lo+hi)/2)/span]);
  let path='M'+coords[0];
  for (let i=1; i<coords.length; i++) {
    const [x,y]=coords[i], [px,py]=coords[i-1];
    const mid=(x+px)/2;
    path+=` C${mid} ${py} ${mid} ${y} ${x} ${y}`;
  }
  const [x,y]=coords.at(-1);
  svg.innerHTML=gradient('g'+key)+`<path d="${path} V66 H3Z" fill="url(#g${key})"/>`+stroke(path)+point(x,y);
  el.title=`最近 ${values.length} 秒 · ${fmt(lo,2)}% – ${fmt(hi,2)}%`;
}

export function renderMonitor(monitor) {
  const {history,cpu,gpu} = monitor;
  const current=history.at(-1);
  if (!current) return;
  const cpuLabel = cpu.replace(/^\d+\w{2} Gen /,'').replace(/\((R|TM)\)/gi,'').split(' @')[0].trim();
  const labels={cpu:cpuLabel, gpu:gpu || '未检测到 NVIDIA GPU',
    memory:`${gb(current.ramUsed)} / ${gb(current.ramTotal)} GB`,
    vram:current.vramTotal?`${gb(current.vramUsed)} / ${gb(current.vramTotal)} GB`:'显存数据不可用'};
  for (const [key] of devices) {
    const el=$('#meter-'+key), v=current[key];
    $('strong',el).innerHTML=v==null?'—':`${Math.round(v)}<small>%</small>`;
    $('p',el).textContent=labels[key];
    $('p',el).title=key==='cpu'?cpu:labels[key];
    const series=history.map(s=>s[key]);
    spark(el,key,series.slice(series.lastIndexOf(null)+1));
  }
}

let stats, metric=0, plotInfo;
export function initCharts() {
  $('#monitors').innerHTML=devices.map(([k,label,tone])=>`<article class="meter panel" id="meter-${k}" style="--tone:var(--${tone})">
    <div class="meter-name"><i>${icon(k)}</i>${label}</div><strong>—</strong><p>正在采样…</p>
    <svg class="spark" viewBox="0 0 150 66" preserveAspectRatio="none" aria-hidden="true"></svg></article>`).join('');
  $('#totals').innerHTML=metrics.map((label,i)=>`<button data-metric="${i}" aria-pressed="${i===0}" title="查看${label}趋势"><span>${label}</span><b>—</b></button>`).join('');
  all('[data-metric]').forEach((b,i)=>b.onclick=()=>{
    metric=i;
    mark(all('[data-metric]'),b);
    drawPlot();
  });
  new ResizeObserver(drawPlot).observe($('#plot'));
  $('#plot').addEventListener('pointermove',hover);
  $('#plot').addEventListener('pointerleave',endHover);
  $('#plot').addEventListener('pointerup',e=>{ if(e.pointerType==='touch') endHover(); });
}

export function renderStats(value) {
  const totals=[value.count,value.tokens,value.ms,value.count?Number((100-100*value.failed/value.count).toFixed(1)):null];
  all('#totals b').forEach((el,i)=>{
    el.innerHTML=compact(totals[i])+`<small>${units[i]}</small>`;
    el.title=number(totals[i])+units[i];
  });
  const redraw=!stats || Math.floor(stats.start/60)!==Math.floor(value.start/60) ||
    stats.step!==value.step || JSON.stringify(stats.values)!==JSON.stringify(value.values);
  stats=value;
  if (redraw) drawPlot();
}
function tickTime(ts, day=false) {
  const d=new Date(ts*1000);
  const pad=n=>String(n).padStart(2,'0');
  return day?`${d.getMonth()+1}/${d.getDate()}`:`${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function drawPlot() {
  const el=$('#graph'), w=el.clientWidth, h=el.clientHeight;
  if(!stats || !w || !h) return;
  endHover();
  const data=stats.values.map(row=>row[metric]);
  const peak=Math.max(0,...data), magnitude=10**Math.floor(Math.log10(Math.max(1,peak/4)));
  const tick=metric===3?25:Math.max(1,Math.ceil(peak/4/magnitude))*magnitude;
  const left=Math.max(24,compact(tick*4).length*7+12), right=w-7, top=12,bottom=h-27;
  const x=i=>left+(right-left)*i/(data.length-1), y=v=>bottom-(bottom-top)*v/(tick*4);
  let html=gradient('fillGraph');
  for (let i=0;i<=4;i++) {
    html+=`<text x="0" y="${y(i*tick)+4}">${compact(i*tick)}</text><path class="gridline" d="M${left},${y(i*tick)}H${right}"/>`;
  }
  const count=w>600?6:w>410?4:3;
  const timeAt=i=>stats.start+stats.step*(i+1)-1;
  for (let i=0;i<=count;i++) {
    const index=Math.round(i*(data.length-1)/count);
    const label=i===count?'现在':tickTime(timeAt(index),stats.step>3600);
    html+=`<text x="${x(index)}" y="${h-3}" text-anchor="${i===0?'start':i===count?'end':'middle'}">${label}</text>`;
  }
  let path='',first=0;
  for (let i=0;i<data.length;i++) {
    if(data[i]==null) continue;
    if(!path) { first=i; path=`M${x(i)} ${y(data[i])}`; }
    else {
      const mid=(x(i-1)+x(i))/2;
      path+=` C${mid} ${y(data[i-1])} ${mid} ${y(data[i])} ${x(i)} ${y(data[i])}`;
    }
    if(data[i+1]==null) {
      html+=`<path d="${path} V${bottom} H${x(first)} Z" fill="url(#fillGraph)"/>`+stroke(path)+point(x(i),y(data[i]));
      path='';
    }
  }
  el.style.color='var(--accent)';
  el.setAttribute('aria-label',metrics[metric]+'趋势');
  el.innerHTML=html+'<g id="cursor"></g>';
  plotInfo={left,right,x,y,top,bottom,data};
}
function endHover() {
  $('#tooltip').hidden=true;
  if($('#cursor')) $('#cursor').replaceChildren();
}
function hover(event) {
  if(!plotInfo) return;
  const {left,right,x,y,top,bottom,data}=plotInfo;
  const px=event.clientX-$('#plot').getBoundingClientRect().left;
  const i=Math.max(0,Math.min(data.length-1,Math.round((px-left)/(right-left)*(data.length-1))));
  $('#cursor').innerHTML=`<path stroke="var(--muted)" stroke-dasharray="3 4" d="M${x(i)} ${top}V${bottom}"/>`+(data[i]!=null?point(x(i),y(data[i])):'');
  const tip=$('#tooltip'), start=stats.start+stats.step*i;
  tip.hidden=false;
  tip.innerHTML=`<span>${stats.step>3600?tickTime(start,true)+' ':''}${tickTime(start)} – ${tickTime(start+stats.step)}</span>${metrics[metric]}　${fmt(data[i],2)} ${units[metric]}`;
  tip.style.left=(x(i)>right/2?Math.max(0,x(i)-tip.offsetWidth-10):x(i)+10)+'px';
}

export function renderTable(target, history) {
  const titles=['时间','请求路径','模型','状态码','输入 Token','输出 Token','生成速度','耗时'];
  const rows=history.rows.map(row=>{
    const d=new Date(row.ts*1000);
    const date=`${tickTime(row.ts,true)} ${d.toTimeString().slice(0,8)}`;
    return `<tr><td>${date}</td><td class="code">${esc(row.path)}</td><td title="${esc(row.model)}">${esc(row.model)}</td>
      <td class="${row.status<400?'ok':'bad'}">${row.status}</td><td>${number(row.input)}</td><td>${number(row.output)}</td>
      <td>${row.tps==null?'—':number(row.tps)+' tok/s'}</td><td>${row.ms===0?'&lt;1':number(row.ms)} ms</td></tr>`;
  }).join('');
  target.innerHTML=`<table><thead><tr>${titles.map(t=>`<th>${t}</th>`).join('')}</tr></thead><tbody>${rows||`<tr><td class="empty" colspan="${titles.length}">暂无调用记录</td></tr>`}</tbody></table>`;
}
