export const $ = (selector, root=document) => root.querySelector(selector);
export const all = (selector, root=document) => [...root.querySelectorAll(selector)];
export const esc = v => String(v??'').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const number = v => v == null ? '—' : v.toLocaleString('en-US');
export const baseName = s => s.split(/[/\\]/).at(-1);
const paths = {
  grid:'M4 3h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1V4q0-1 1-1Zm11 0h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1V4q0-1 1-1ZM4 14h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1v-5q0-1 1-1Zm11 0h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1v-5q0-1 1-1Z',
  sliders:'M3 6h3m4 0h11M8 4a2 2 0 1 0 .01 0M3 12h11m4 0h3m-5-2a2 2 0 1 0 .01 0M3 18h4m4 0h10M9 16a2 2 0 1 0 .01 0',
  cable:'M9 3h6v6H9ZM2 16h6v5H2Zm14 0h6v5h-6ZM12 9v4M5 16v-3h14v3',
  terminal:'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2Zm2 5 3 3-3 3m6 0h4',
  settings:'M9.5 4.7 10.2 2h3.6l.7 2.7 2.1 1.2 2.7-.7 1.8 3.1-2 2 .1 3 1.9 2-1.8 3.2-2.7-.7-2.1 1.3-.7 2.9h-3.6l-.7-2.9-2.1-1.3-2.7.7-1.8-3.2 1.9-2v-2.8l-1.9-2.2 1.8-3.1 2.7.7ZM15.3 12a3.3 3.3 0 1 0-6.6 0 3.3 3.3 0 1 0 6.6 0',
  sun:'M16.5 12a4.5 4.5 0 1 0-9 0 4.5 4.5 0 1 0 9 0M2 12h2m16 0h2M12 2v2m0 16v2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5',
  moon:'M20.7 14A9 9 0 0 1 10 3.2a9 9 0 1 0 10.7 10.8Z',
  cube:'M12 2 3 7v10l9 5 9-5V7ZM3 7l9 5 9-5M12 12v10',
  globe:'M22 12a10 10 0 1 0-20 0 10 10 0 1 0 20 0M2 12h20M12 2c-5.6 5.4-5.6 14.6 0 20 5.6-5.4 5.6-14.6 0-20Z',
  down:'m6 9 6 6 6-6',right:'m9 6 6 6-6 6',left:'m15 6-6 6 6 6',
  clock:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 6v6l4 2',
  copy:'M10 8h9q2 0 2 2v9q0 2-2 2h-9q-2 0-2-2v-9q0-2 2-2ZM3 16V5q0-2 2-2h11',
  play:'M6 4.8q0-1.9 1.8-.9l12 7q1.9 1.1 0 2.2l-12 7Q6 21 6 19.2Z',stop:'M5 5h14v14H5Z',
  restart:'M4 9a8.5 8.5 0 1 1 .5 7M4 3v6h6',reset:'M4 9a8.5 8.5 0 1 1 .5 7M4 3v6h6',
  history:'M3 12a9 9 0 1 1 2.4 6.1M3 6v6h6m3-5v5l3.5 2',
  activity:'M2 12h5l3-9 4 18 3-9h5',
  cpu:'M7 5h10q2 0 2 2v10q0 2-2 2H7q-2 0-2-2V7q0-2 2-2Zm2 4h6v6H9ZM9 2v3m6-3v3M9 19v3m6-3v3M2 9h3m-3 6h3m14-6h3m-3 6h3',
  memory:'M3 5h18q1 0 1 1v11q0 1-1 1h-7l-2-2-2 2H3q-1 0-1-1V6q0-1 1-1ZM6 9v3m4-3v3m4-3v3m4-3v3M5 18v2m4-2v2m6-2v2m4-2v2',
  gpu:'M2 4v16m0-14h18q2 0 2 2v7q0 2-2 2H2m4 0v3h11v-3m-5-5.5a3 3 0 1 0-6 0 3 3 0 1 0 6 0M16 10h2m-2 3h2',
  vram:'m12 2 10 5-10 5L2 7Zm-10 10 10 5 10-5M2 17l10 5 10-5',
  help:'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M9.4 9a2.7 2.7 0 1 1 4.2 2.3c-.9.6-1.6.8-1.6 2.2M12 17h.01',
  plus:'M5 12h14M12 5v14',minus:'M5 12h14',code:'M7 6 1 12l6 6M17 6l6 6-6 6m-3-15-4 18',
  check:'m4 12 5 5L20 6',x:'M5 5l14 14M19 5 5 19',
  folder:'M3 18V6q0-2 2-2h5l3 3h6q2 0 2 2v2M3 18l2-7h17l-2 7q-.4 2-2 2H5q-2 0-2-2Z',
  save:'M4 3h12l5 5v12q0 1-1 1H4q-1 0-1-1V4q0-1 1-1ZM8 3v6h7V3M7 21v-8h10v8',
  download:'M4 16v3q0 2 2 2h12q2 0 2-2v-3M12 3v12m-5-5 5 5 5-5',
  search:'M18 10.5a7.5 7.5 0 1 0-15 0 7.5 7.5 0 1 0 15 0M16 16l5 5',
  eye:'M2 12c5-9.5 15-9.5 20 0-5 9.5-15 9.5-20 0Zm13 0a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  hide:'M2 12Q4 8 7 7m4-2q7 0 11 7-1 3-4 5m-4 2Q6 20 2 12M3 3l18 18',
};
export function icon(name) {
  const fill = ['play','stop'].includes(name) ? 'fill="currentColor"' : '';
  return `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path ${fill} d="${paths[name]}"/></svg>`;
}
export const plain = (action, symbol, text) => `<button class="plain" data-action="${action}" title="${text}" aria-label="${text}">${icon(symbol)}</button>`;
export const action = (id, name, primary=false, sym='') => `<button class="${primary?'primary':'secondary'}" data-action="${id}">${sym?icon(sym):''}${name}</button>`;
export function mark(buttons, selected) {
  buttons.forEach(b => b.setAttribute('aria-pressed', b === selected));
}
export function modal(title, body, buttons) {
  $('#modalTitle').innerHTML = title;
  $('#modalBody').innerHTML = body;
  $('#modalActions').innerHTML = buttons;
  if (!$('#modal').open) $('#modal').showModal();
}
let toastTimer;
export function toast(message, error=false) {
  const el = $('#toast');
  ($('#modal').open ? $('#modal') : document.body).append(el);
  el.textContent = message;
  el.classList.toggle('error', error);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidden=true, error?5500:2600);
}
export async function copy(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制到剪贴板'); }
  catch { toast('无法访问剪贴板，请手动复制', true); }
}
export async function control(name, payload={}) {
  const response = await fetch('/control/'+name, {
    method:'POST', headers:{'Content-Type':'application/json','X-LlamaDeck':'1'},
    body:JSON.stringify(payload), signal:AbortSignal.timeout(name==='browse'?305000:20000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `请求失败 (${response.status})`);
  return result;
}
