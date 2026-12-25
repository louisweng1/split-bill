// 各頁面共用的畫面小工具。

// 建立元素。文字一律當純文字放入，不會被當成 HTML。
export function h(tag, props = {}, ...kids) {
  const [name, ...cls] = tag.split('.');
  const el = document.createElement(name);
  if (cls.length) el.className = cls.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el && !k.startsWith('aria')) el[k] = v;
    else if (v != null) el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter(k => k != null && k !== false));
  return el;
}
export const local = {
  get(k, d) { try { return JSON.parse(localStorage.getItem('splitbill.' + k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem('splitbill.' + k, JSON.stringify(v)); } catch { /* 無痕模式可能不給存 */ } },
};
let toastTimer;
export function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), 3200);
}
