import { firebaseConfig } from './firebase-config.js';
import { computeExpense, balances, settle, categoryTotals, validateExpense } from './logic.js';
import { h, local, toast } from './ui.js';
import { PRESETS, presetUrl, shrink, isPhoto } from './covers.js';
import { BANKS, BANK_GROUPS, validateBank } from './banks.js';
import { CURRENCIES, loadRates } from './rates.js';

const $app = document.getElementById('app');
let store;

/* ---------- 小工具 ---------- */
const twd = n => 'NT$' + Math.abs(n).toLocaleString('zh-TW');
// 以分為單位的金額：整數元不顯示小數，否則固定顯示兩位。
const cash = c => 'NT$' + (c / 100).toLocaleString('zh-TW', { minimumFractionDigits: c % 100 ? 2 : 0, maximumFractionDigits: 2 });
const money = (n, c) => c === 'TWD' ? cash(Math.round(n * 100)) : c + ' ' + n.toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const today = () => new Date().toLocaleDateString('sv-SE');
async function copy(text, done) {
  try { await navigator.clipboard.writeText(text); return toast(done); } catch { /* LINE 等內建瀏覽器改用舊方法 */ }
  const t = h('textarea', { value: text, readOnly: true, style: 'position:fixed;top:0;opacity:0' });
  (document.querySelector('dialog[open]') || document.body).append(t);
  t.select();
  const ok = document.execCommand('copy');
  t.remove();
  if (ok) toast(done);
  else openDialog('請長按複製', () => h('textarea', { value: text, readOnly: true, rows: 10, style: 'width:100%;font:inherit' }));
}
function openDialog(title, build) {
  const d = h('dialog', { 'aria-label': title, onclose: () => d.remove() });
  const close = () => d.close();
  d.append(h('form', { noValidate: true, onsubmit: e => e.preventDefault() },
    h('div.row', { style: 'justify-content:space-between;margin-bottom:12px' },
      h('h2', {}, title), h('button', { type: 'button', onclick: close }, '關閉')),
    build(close), h('div', { style: 'height:20px' })));
  document.body.append(d);
  d.showModal();
  return d;
}

/* ---------- 首頁 ---------- */
function parseNames(s) {
  return [...new Set(s.split(/[\s,，、;；]+/).map(x => x.trim().slice(0, 20)).filter(Boolean))];
}
function home() {
  document.title = '分帳ㄛ';
  const name = h('input', { id: 'ledger-name', maxLength: 60, placeholder: '例如：東京跨年、週五火鍋', autocomplete: 'off' });
  const names = h('input', { id: 'ledger-members', maxLength: 600, placeholder: '例如：小明 阿華 佳佳', autocomplete: 'off' });
  const err = h('p.err', { role: 'alert' });
  const recent = local.get('recent', []);
  const create = e => {
    e.preventDefault();
    const list = parseNames(names.value);
    err.textContent = !name.value.trim() ? '請幫這本帳取個名字' : list.length < 2 ? '至少要有兩個人，名字之間用空格隔開' : list.length > 50 ? '最多 50 個人' : '';
    if (err.textContent) return;
    coverDialog('選一張封面', null, '選好就會建立帳本，之後隨時可以再換。', (cover, photo) => {
      location.hash = store.createLedger(name.value.trim(), list, cover, photo);
    });
  };
  $app.replaceChildren(
    h('header.top', {}, h('div.wrap.home', {},
      h('h1', {}, '誰先付都可以，最後一次算清楚'),
      h('p', {}, '開一本帳，把連結貼到群組，大家一起記。'))),
    h('main.wrap.stack', {},
      h('form.stack', { onsubmit: create },
        h('label', {}, '這次要分什麼帳', name),
        h('label', {}, '有哪些人（包含你自己，用空格隔開）', names),
        err, h('button.main', {}, '建立帳本')),
      recent.length > 0 && h('section', {}, h('h2', {}, '這台裝置開過的帳本'),
        h('ul.list', {}, recent.map(r => h('li', {}, h('button.item', { onclick: () => { location.hash = r.id; } }, h('b', {}, r.name), h('span', {}, '打開')))))),
      h('p.soft', {}, '匯率每天更新，來源：', h('a', { href: 'https://github.com/fawazahmed0/exchange-api', style: 'color:inherit' }, 'exchange-api'), '，備援：', h('a', { href: 'https://www.exchangerate-api.com', style: 'color:inherit' }, 'Rates By Exchange Rate API')),
      h('p.soft', {}, h('a', { href: 'admin.html', style: 'color:inherit' }, '管理頁'))));
}

/* ---------- 帳本 ---------- */
let S = null; // 目前開啟的帳本狀態

const memberName = id => S.ledger.members[id]?.name ?? '（未知）';
const memberIds = all => Object.entries(S.ledger.members).filter(([, m]) => all || !m.removed)
  .sort(([, a], [, b]) => a.order - b.order).map(([id]) => id);
// 預設分類固定寫在程式裡；自訂分類存在各帳本，所有人共用。
const PRESET = { food: '餐飲', transport: '交通', stay: '住宿', fun: '門票娛樂', shop: '購物', other: '其他' };
const customCats = () => Object.entries(S.ledger.categories || {}).sort(([, a], [, b]) => a.order - b.order);
const categoryIds = () => [...Object.keys(PRESET), ...customCats().filter(([, c]) => !c.removed).map(([id]) => id)];
const categoryName = id => PRESET[id] ?? S.ledger.categories?.[id]?.name ?? '未分類';
const live = rows => rows.filter(r => !r.deleted);
const link = () => location.href;

function openLedger(id) {
  S = { id, tab: 'expenses', me: local.get('me.' + id, ''), expenses: null, payments: null, logs: [], ledger: null, offline: false, rates: null };
  const mine = S;
  $app.replaceChildren(h('p.wait', {}, '載入帳本…'));
  const slow = setTimeout(() => {
    if (!mine.ledger && S === mine) $app.replaceChildren(h('p.wait', {}, '還連不上帳本，請確認網路。連上後會自動顯示。'));
  }, 10000);
  const refreshRates = () => loadRates().then(r => { if (S === mine) { S.rates = r; draw(); } });
  refreshRates();
  const onVisible = () => { if (!document.hidden) refreshRates(); };
  document.addEventListener('visibilitychange', onVisible);
  const stop = store.watch(id, part => {
    if (S !== mine) return;
    Object.assign(S, part);
    if (S.missing) {
      clearTimeout(slow);
      document.querySelectorAll('dialog').forEach(d => d.close());
      local.set('recent', local.get('recent', []).filter(r => r.id !== id));
      return $app.replaceChildren(h('div.wait', {}, h('p', {}, '找不到這本帳。可能是連結沒有複製完整，或帳本已經被刪除。'), h('a', { href: '#' }, '回首頁')));
    }
    if (!S.ledger || !S.expenses || !S.payments) return;
    clearTimeout(slow);
    if (!S.opened) {
      S.opened = true;
      if (!S.ledger.members[S.me]) S.me = '';
      if (!S.me) pickMe();
    }
    if (part.ledger) {
      document.title = S.ledger.name + '｜分帳ㄛ';
      local.set('recent', [{ id, name: S.ledger.name }, ...local.get('recent', []).filter(r => r.id !== id)].slice(0, 12));
    }
    draw();
  });
  return () => { stop(); clearTimeout(slow); document.removeEventListener('visibilitychange', onVisible); };
}

/* ---------- 封面 ---------- */
// 圖片元素只建立一次，重畫頁首時沿用同一個，才不會閃爍。
function syncCover() {
  const cover = S.ledger.cover || '';
  if (S.coverKey === cover) return;
  S.coverKey = cover;
  const mine = S;
  const show = src => {
    if (S !== mine || S.coverKey !== cover) return;
    S.coverEl = src ? h('img.cover', { alt: '', src, onerror: () => { if (S === mine && S.coverKey === cover) { S.coverEl = null; draw(); } } }) : null;
    draw();
  };
  if (cover.startsWith('p:')) S.coverEl = null, queueMicrotask(() => show(presetUrl(cover.slice(2))));
  else if (cover.startsWith('u:')) store.loadCover(S.id).then(d => show(isPhoto(d) ? d : null), () => { if (S === mine) S.coverKey = null; });
  else S.coverEl = null;
}
function renameLedger() {
  openDialog('修改帳本名稱', close => {
    const input = h('input', { id: 'new-name', maxLength: 60, value: S.ledger.name, autocomplete: 'off', enterKeyHint: 'done' });
    const err = h('p.err', { role: 'alert' });
    const save = () => {
      const name = input.value.trim(), old = S.ledger.name;
      if (!name) return void (err.textContent = '請輸入帳本名稱');
      close();
      if (name === old) return;
      store.renameLedger(S.id, name, { by: S.me, action: 'rename', title: `「${old}」改為「${name}」` });
      toast('帳本名稱已更新');
    };
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); save(); } });
    return h('div.stack', {}, h('label', {}, '帳本名稱', input), err,
      h('p.soft', {}, '同一本帳的人都會看到新名稱，邀請連結不會變。'),
      h('button.main', { type: 'button', id: 'save-name', onclick: save }, '儲存'));
  });
}
function pickCover() {
  coverDialog('換封面', S.ledger.cover || '', '有這本帳連結的人都看得到封面，也都能更換。', (cover, photo, title) => {
    store.saveCover(S.id, cover, photo, { by: S.me, action: 'cover', title });
    toast('封面已更新');
  });
}
/** 選照片的按鈕：縮小後交給 done。讀不出來時把原因寫在 err。 */
function photoButton(id, label, err, done, style = '.main') {
  const up = h('button' + style, { type: 'button', id: id + '-upload', onclick: () => file.click() }, label);
  const file = h('input', { id: id + '-file', type: 'file', accept: 'image/*', hidden: true, onchange: async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    err.textContent = '';
    up.disabled = true;
    up.textContent = '處理中…';
    try { done(await shrink(f)); } catch (e) {
      console.error(e);
      err.textContent = '這張照片讀不出來，請換一張 JPG 或 PNG。';
    }
    up.disabled = false;
    up.textContent = label;
  } });
  return h('div', { style: 'display:grid' }, up, file);
}
/** 選封面的視窗。now 是目前的封面（建立新帳本時為 null）；選定後呼叫 done(cover, 照片內容, 名稱)。 */
function coverDialog(heading, now, hint, done) {
  const d = openDialog(heading, close => {
    const set = (...picked) => {
      if (!d.open) return; // 照片處理到一半就關掉視窗，視為取消
      close();
      done(...picked);
    };
    const err = h('p.err', { role: 'alert' });
    const up = photoButton('cover', '上傳自己的照片', err, data => set('u:' + store.newId(8), data, '上傳照片'));
    return h('div.stack', {},
      up, err,
      h('p.soft', {}, hint),
      h('div.covers', {},
        h('button.plain', { type: 'button', id: 'cover-plain', 'aria-pressed': String(now === ''), onclick: () => set('', null, '黃色') }, h('span', {}, '黃色')),
        Object.entries(PRESETS).map(([id, name]) => h('button', { type: 'button', id: 'cover-' + id, 'aria-pressed': String(now === 'p:' + id), onclick: () => set('p:' + id, null, name) },
          h('img', { alt: '', src: presetUrl(id, true) }), h('span', {}, name)))),
      h('p.soft', {}, h('a', { href: 'https://github.com/louisweng1/split-bill/blob/main/covers/README.md', target: '_blank', rel: 'noopener', style: 'color:inherit' }, '風景照來源與授權')));
  });
}

function draw() {
  if (!S?.opened || S.missing) return;
  syncCover();
  const net = balances(memberIds(true), S.expenses, S.payments);
  const mine = net[S.me] || 0;
  const focus = document.activeElement?.id;
  const tab = (key, label) => h('button', { id: 'tab-' + key, role: 'tab', 'aria-selected': String(S.tab === key), onclick: () => { S.tab = key; draw(); } }, label);
  $app.replaceChildren(
    h('header.top' + (S.coverEl ? '.photo' : ''), {}, S.coverEl, h('div.wrap', {},
      h('div.row.bar', {}, h('a', { href: '#' }, '分帳ㄛ'), h('button', { id: 'share', onclick: () => copy(`「${S.ledger.name}」一起記帳：\n${link()}`, '已複製，貼到群組就能一起記') }, '複製邀請連結')),
      h('h1', {}, S.ledger.name),
      S.me && h('p.mine', {}, mine === 0 ? '你目前不用收也不用付' : [mine > 0 ? '你可以收回 ' : '你還要付 ', h('b.num', {}, twd(mine))]),
      h('div.row', {},
        h('button.text', { id: 'me', onclick: pickMe }, S.me ? `我是${memberName(S.me)}` : '選擇我是誰'),
        h('button.text', { id: 'members', onclick: manageMembers }, `成員 ${memberIds().length} 人`),
        h('button.text', { id: 'cover', onclick: pickCover }, '換封面'),
        h('button.text', { id: 'rename', onclick: renameLedger }, '改名稱'),
        S.offline && h('span.soft', {}, '離線中，連上網後會自動同步')),
      h('div.tabs', { role: 'tablist' }, tab('expenses', '支出'), tab('settle', '結算'), tab('stats', '統計'), tab('logs', '紀錄')))),
    h('main.wrap', {}, { expenses: viewExpenses, settle: viewSettle, stats: viewStats, logs: viewLogs }[S.tab](net)),
    S.tab === 'expenses' ? h('div.add', {}, h('button.main', { id: 'add', onclick: () => editExpense() }, '記一筆支出')) : '');
  if (focus && document.activeElement === document.body) document.getElementById(focus)?.focus({ preventScroll: true });
}

function viewExpenses() {
  const list = live(S.expenses).sort((a, b) => a.date < b.date ? 1 : a.date > b.date ? -1 : (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0));
  if (!list.length) return h('div.empty', {}, h('h2', {}, '還沒有支出'), h('p.soft', {}, '有人先付錢了嗎？按下面的按鈕記一筆。'));
  const total = list.reduce((s, e) => s + computeExpense(e).cents, 0);
  const days = Map.groupBy ? Map.groupBy(list, e => e.date) : list.reduce((m, e) => m.set(e.date, [...(m.get(e.date) || []), e]), new Map());
  return [
    h('p.soft', {}, `共 ${list.length} 筆，總計 ${cash(total)}`),
    [...days].map(([day, rows]) => h('section', {}, h('h3.day', {}, dayLabel(day)),
      h('ul.list', {}, rows.map(e => {
        const c = computeExpense(e);
        const n = Object.keys(c.shares).length;
        return h('li', {}, h('button.item', { id: 'e-' + e.id, onclick: () => editExpense(e) },
          h('b', {}, e.title), h('b.num', {}, cash(c.cents)),
          h('span.soft', {}, `${e.category ? categoryName(e.category) + '，' : ''}${memberName(e.payer)}先付，${n} 人分`),
          h('span.soft.num', {}, e.currency === 'TWD' ? (S.me ? `你的份 ${cash(c.shares[S.me] || 0)}` : '') : money(c.total, e.currency))));
      })))),
  ];
}
const dayLabel = d => {
  const date = new Date(d + 'T00:00');
  return isNaN(date) ? d : date.toLocaleDateString('zh-TW', { month: 'long', day: 'numeric', weekday: 'short' });
};

function viewSettle(net) {
  const moves = settle(net);
  const paid = live(S.payments).sort((a, b) => (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0));
  const spent = Object.fromEntries(memberIds(true).map(id => [id, 0]));
  for (const e of live(S.expenses)) for (const [id, v] of Object.entries(computeExpense(e).shares)) spent[id] = (spent[id] || 0) + v;
  const people = memberIds(true).filter(id => !S.ledger.members[id].removed || net[id] || spent[id]);
  const record = m => store.savePayment(S.id, store.newId(12), { ...m, deleted: false }, { by: S.me, action: 'paid', title: `${memberName(m.from)}轉給${memberName(m.to)} ${twd(m.amount)}` });
  return h('div.stack', {},
    h('section', {}, h('h2', {}, moves.length ? `再轉 ${moves.length} 次就結清` : live(S.expenses).length ? '全部結清了' : '還沒有帳要結'),
      h('ul.list', {}, moves.map(m => h('li.pay', {},
        h('span', {}, `${memberName(m.from)} 轉給 ${memberName(m.to)}`), h('span.num', {}, twd(m.amount)),
        h('button', { onclick: () => record(m) }, '已轉帳'))))),
    moves.length > 0 && h('button.main', { id: 'copy-settle', onclick: () => copy(settleText(moves), '已複製，可以貼到 LINE') }, '複製結算結果'),
    paid.length > 0 && h('section', {}, h('h2', {}, '已經轉帳'),
      h('ul.list', {}, paid.map(p => h('li.pay', {},
        h('span', {}, `${memberName(p.from)} 轉給 ${memberName(p.to)}`), h('span.num', {}, twd(p.amount)),
        h('button', { onclick: () => store.savePayment(S.id, p.id, { ...p, deleted: true }, { by: S.me, action: 'unpaid', title: `${memberName(p.from)}轉給${memberName(p.to)} ${twd(p.amount)}` }) }, '取消'))))),
    h('section', {}, h('h2', {}, '每個人的帳'),
      h('ul.list', {}, people.map(id => h('li.net', {},
        h('span', {}, memberName(id), h('br'), h('span.soft.num', {}, `花費 ${cash(spent[id])}`), h('br'),
          h('button.small', { id: 'bank-' + id, onclick: () => showBank(id) }, '匯款帳號')),
        h('b.num' + (net[id] > 0 ? '.in' : net[id] < 0 ? '.out' : ''), {}, net[id] > 0 ? `可收 ${twd(net[id])}` : net[id] < 0 ? `要付 ${twd(net[id])}` : '結清'))))),
      live(S.expenses).length > 0 && h('p.soft', { style: 'margin-top:12px' }, '每筆支出分攤到小數點後兩位，最後要付的金額無條件進位到整數，所以收款人可能會多收幾元零頭。'));
}
/* ---------- 匯款資訊 ---------- */
function showBank(id) {
  const name = memberName(id);
  openDialog(`${name}的匯款帳號`, () => {
    const box = h('div.stack', {}, h('p.soft', {}, '載入中…'));
    store.loadBank(S.id, id).then(b => {
      if (!b || (!b.account && !b.qr)) {
        return box.replaceChildren(h('p', {}, `${name}還沒有提供匯款資訊。`), h('p.soft', {}, `請${name}打開這本帳，點上方的「我是${name}」，再按「設定我的匯款帳號」。`));
      }
      box.replaceChildren(...[
        b.account && h('div', {}, h('p.soft', {}, '銀行代號'), h('p.bank.num', {}, b.bank, BANKS[b.bank] && h('span.soft', {}, '　' + BANKS[b.bank]))),
        b.account && h('div', {}, h('p.soft', {}, '銀行帳號'), h('p.bank.num', { id: 'bank-number' }, b.account)),
        b.account && h('button.main', { type: 'button', id: 'copy-account', onclick: () => copy(b.account, '已複製帳號') }, '複製帳號'),
        isPhoto(b.qr) && h('div', {}, h('p.soft', {}, 'QR Code'), h('img.qr', { alt: `${name}的收款 QR Code`, src: b.qr })),
        h('p.soft', {}, `${b.updatedAt?.toDate().toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) ?? ''} 由${b.by ? memberName(b.by) : '未選名字的人'}更新。轉帳前，請先跟${name}本人確認帳號。`),
      ].filter(Boolean));
    }).catch(e => { console.error(e); box.replaceChildren(h('p.err', {}, '讀不到匯款資訊，請確認網路後再試一次。')); });
    return box;
  });
}
/** 只從「我是○○」進入；先讀出目前內容，讀不到就不開，免得蓋掉原本的資料。 */
async function openMyBank() {
  const { id, me } = S;
  try {
    const old = await store.loadBank(id, me);
    if (S?.id === id && S.me === me) editBank(old?.account || old?.qr ? old : null);
  } catch (e) { console.error(e); toast('讀不到匯款資訊，請確認網路後再試一次'); }
}
function editBank(old) {
  const me = S.me;
  openDialog('我的匯款資訊', close => {
    let qr = old?.qr || '';
    const known = !old?.bank || !!BANKS[old.bank];
    const other = h('input', { id: 'bank-other', value: known ? '' : old.bank, inputMode: 'numeric', maxLength: 3, placeholder: '3 個數字，例如：775', autocomplete: 'off' });
    const otherLabel = h('label', {}, '自行輸入銀行代號', other);
    const bank = h('select', { id: 'bank-code', onchange: () => hint() },
      h('option', { value: '' }, '請選擇銀行'),
      Object.entries(BANK_GROUPS).map(([group, list]) => h('optgroup', { label: group }, Object.entries(list).map(([c, n]) => h('option', { value: c }, `${c} ${n}`)))),
      h('option', { value: 'other' }, '其他（農漁會等，自行輸入代號）'));
    bank.value = known ? old?.bank || '' : 'other';
    const hint = () => { otherLabel.hidden = bank.value !== 'other'; };
    const account = h('input', { id: 'bank-account', value: old?.account || '', inputMode: 'numeric', maxLength: 24, placeholder: '只填數字', autocomplete: 'off' });
    const err = h('p.err', { role: 'alert' }), preview = h('div');
    const drawQr = () => preview.replaceChildren(...(isPhoto(qr) ? [h('img.qr', { alt: '收款 QR Code 預覽', src: qr }), h('button.danger', { type: 'button', id: 'qr-remove', onclick: () => { qr = ''; drawQr(); } }, '移除 QR Code')] : []));
    const save = (data, title, done) => {
      store.saveBank(S.id, me, { ...data, by: me }, { by: me, action: 'bank', title });
      close();
      toast(done);
    };
    hint();
    drawQr();
    return h('div.stack', {},
      h('p.box', {}, '有這本帳連結的人都看得到這些資訊。請只填收款帳號，不要填密碼或身分證字號。'),
      h('label', {}, '銀行代號', bank), otherLabel,
      h('label', {}, '銀行帳號', account),
      h('div.stack', { style: 'gap:8px' }, h('p', { style: 'font-weight:600;font-size:15px' }, '收款 QR Code（可不放）'), preview,
        photoButton('qr', old?.qr ? '換一張 QR Code' : '上傳 QR Code', err, data => { qr = data; drawQr(); }, '')),
      err,
      h('button.main', { type: 'button', id: 'save-bank', onclick: () => {
        const clean = v => v.replace(/[\s-]/g, '');
        const data = { bank: clean(bank.value === 'other' ? other.value : bank.value), account: clean(account.value), qr };
        err.textContent = validateBank(data);
        if (!err.textContent) save(data, `${memberName(me)}的匯款資訊`, '已儲存匯款資訊');
      } }, '儲存'),
      old && h('button.danger', { type: 'button', id: 'clear-bank', onclick: () => save({ bank: '', account: '', qr: '' }, `清除${memberName(me)}的匯款資訊`, '已清除匯款資訊') }, '清除我的匯款資訊'));
  });
}

function settleText(moves) {
  const list = live(S.expenses);
  const total = list.reduce((s, e) => s + computeExpense(e).cents, 0);
  return [`【${S.ledger.name}】結算`, `共 ${list.length} 筆，總計 ${cash(total)}`, '',
    ...moves.map(m => `${memberName(m.from)} → ${memberName(m.to)}　${twd(m.amount)}`), '', '明細：', link()].join('\n');
}

function viewStats() {
  const who = S.ledger.members[S.statWho] ? S.statWho : '';
  const { total, rows } = categoryTotals(S.expenses, who);
  const max = Math.max(...rows.map(r => r.amount), 1);
  const pick = h('select', { id: 'stat-who', onchange: () => { S.statWho = pick.value; draw(); } },
    h('option', { value: '' }, '所有人'), memberIds(true).map(id => h('option', { value: id }, memberName(id))));
  pick.value = who;
  return h('div.stack', {},
    h('label', {}, '看誰的花費', pick),
    h('p', {}, who ? `${memberName(who)}分攤到 ` : '總花費 ', h('b.num.big', {}, cash(total))),
    rows.length ? h('ul.list', {}, rows.map(r => {
      const open = S.statOpen === r.key;
      const pct = r.amount / total * 100;
      return h('li', {},
        h('button.stat', { id: 'stat-' + (r.key || 'none'), 'aria-expanded': String(open), onclick: () => { S.statOpen = open ? null : r.key; draw(); } },
          h('b', {}, categoryName(r.key)), h('span.num', {}, h('b', {}, cash(r.amount)), h('span.soft', {}, `　${pct < 1 ? '不到 1' : Math.round(pct)}%`)),
          h('span.track', {}, h('span.fill', { style: `width:${r.amount / max * 100}%` }))),
        open && h('ul.list.sub', {}, r.items.map(({ expense: e, amount }) => h('li', {}, h('button.item', { onclick: () => editExpense(e) },
          h('span', {}, e.title), h('span.num', {}, cash(amount)))))));
    })) : h('p.soft', {}, '還沒有花費可以統計。'),
    rows.length > 0 && h('p.soft', {}, '點分類可以看明細，再點明細就能修改分類。'),
    h('button', { id: 'cats', onclick: manageCategories }, '管理分類'));
}

/* ---------- 分類 ---------- */
function checkCategory(name, self) {
  if (!name) return '請輸入分類名稱';
  if (categoryIds().some(id => id !== self && categoryName(id) === name)) return '已經有這個分類了';
  if (!self && customCats().length >= 30) return '最多新增 30 個分類';
  return '';
}
function addCategoryForm(done) {
  const input = h('input', { id: 'new-category', maxLength: 12, placeholder: '例如：伴手禮', autocomplete: 'off' });
  const err = h('p.err', { role: 'alert' });
  const add = () => {
    const name = input.value.trim();
    err.textContent = checkCategory(name);
    if (err.textContent) return;
    const id = 'c' + store.newId(8);
    const c = { name, order: Date.now(), removed: false };
    store.saveCategory(S.id, id, c, { by: S.me, action: 'category', title: `新增分類「${name}」` });
    S.ledger = { ...S.ledger, categories: { ...S.ledger.categories, [id]: c } };
    input.value = '';
    done(id);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } });
  return h('div', {}, h('label', {}, '新分類名稱', h('div.row', { style: 'flex-wrap:nowrap;margin-top:4px' }, input, h('button', { type: 'button', id: 'add-category', style: 'flex:none', onclick: add }, '新增'))), err);
}
function manageCategories() {
  openDialog('管理分類', () => {
    const list = h('div.stack');
    const show = () => list.replaceChildren(...customCats().filter(([, c]) => !c.removed).map(([id, c]) => {
      const input = h('input', { value: c.name, maxLength: 12, 'aria-label': c.name + '的名稱', onchange: () => {
        const name = input.value.trim(), problem = checkCategory(name, id);
        if (problem) { input.value = categoryName(id); return toast(problem); }
        store.saveCategory(S.id, id, { ...S.ledger.categories[id], name }, { by: S.me, action: 'category', title: `「${categoryName(id)}」改名為「${name}」` });
      } });
      const row = h('div.row', { style: 'flex-wrap:nowrap' }, input, h('button.danger', { type: 'button', style: 'flex:none', onclick: () => {
        store.saveCategory(S.id, id, { ...S.ledger.categories[id], removed: true }, { by: S.me, action: 'category', title: `移除分類「${categoryName(id)}」` });
        row.remove();
      } }, '移除'));
      return row;
    }));
    show();
    return h('div.stack', {},
      h('p.soft', {}, `內建分類：${Object.values(PRESET).join('、')}。自己新增的分類，這本帳的每個人都能用。移除後不能再選，但已經記的支出會保留原分類。`),
      list, addCategoryForm(show));
  });
}

const ACTIONS = { ledger: '建立帳本', add: '新增支出', edit: '修改支出', delete: '刪除支出', restore: '復原支出', paid: '標記已轉帳', unpaid: '取消已轉帳', member: '更新成員', category: '更新分類', cover: '更換封面', rename: '修改帳本名稱', bank: '更新匯款資訊' };
function viewLogs() {
  return [h('ul.list', {}, S.logs.map(l => {
    const cur = l.before && !l.before.deleted && S.expenses.find(e => e.id === l.eid);
    return h('li.pay', {},
      h('span', {}, h('b', {}, ACTIONS[l.action] || '更新'), `　${l.title}`, h('br'),
        h('span.soft', {}, `${l.by ? memberName(l.by) + '，' : ''}${l.at?.toDate().toLocaleString('zh-TW', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) ?? ''}`)),
      cur && h('button', { onclick: () => {
        store.saveExpense(S.id, l.eid, { ...l.before, deleted: false, rev: (cur.rev || 0) + 1 }, { by: S.me, action: 'restore', title: l.before.title, before: strip(cur) });
        toast('已復原到這次變更之前');
      } }, '復原'));
  })), h('p.soft', { style: 'margin-top:24px' }, h('a', { href: 'admin.html#' + S.id, style: 'color:inherit' }, '刪除這本帳'), '（需要管理者授權）')];
}
const strip = ({ id, ...e }) => e;

/* ---------- 成員 ---------- */
function pickMe() {
  openDialog('你是哪一位？', close => h('div.stack', {},
    h('div.row', {}, memberIds().map(id => h('button' + (id === S.me ? '.main' : ''), { type: 'button', onclick: () => { setMe(id); close(); } }, memberName(id)))),
    addMemberForm(id => { setMe(id); close(); }, '名單上沒有我'),
    S.me && h('div.stack', { style: 'border-top:1px solid var(--line);padding-top:16px' },
      h('p.soft', {}, `你現在是${memberName(S.me)}。填好匯款帳號，同伴就能在「結算」看到。`),
      h('button', { type: 'button', id: 'my-bank', onclick: () => { close(); openMyBank(); } }, '設定我的匯款帳號'))));
}
function setMe(id) { S.me = id; local.set('me.' + S.id, id); draw(); }
function addMemberForm(done, label) {
  const input = h('input', { id: 'new-member', maxLength: 20, autocomplete: 'off' });
  const err = h('p.err', { role: 'alert' });
  const add = () => {
    const name = input.value.trim();
    err.textContent = !name ? '請輸入名字' : memberIds().some(id => memberName(id) === name) ? '已經有人叫這個名字了' : Object.keys(S.ledger.members).length >= 50 ? '最多 50 個人' : '';
    if (err.textContent) return;
    const id = 'm' + store.newId(8);
    const m = { name, order: Date.now(), removed: false };
    store.saveMember(S.id, id, m, { by: S.me, action: 'member', title: `加入${name}` });
    S.ledger = { ...S.ledger, members: { ...S.ledger.members, [id]: m } };
    done(id);
  };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); add(); } });
  return h('div.stack', {}, h('label', {}, label, input), err, h('button', { type: 'button', onclick: add }, '加入'));
}
/** 先把名字排進清單，再一次送出。 */
function addMembersForm(close) {
  const pending = [];
  const input = h('input', { id: 'new-members', maxLength: 600, placeholder: '例如：小美 阿德', autocomplete: 'off', enterKeyHint: 'done' });
  const err = h('p.err', { role: 'alert' });
  const chips = h('div.chips');
  const send = h('button.main', { type: 'button', id: 'send-members', onclick: () => {
    if (!queue()) return;
    if (!pending.length) return void (err.textContent = '請先輸入名字');
    // 清單放著的時候，別人可能已經加了同名的人或把名額用完
    const taken = pending.filter(exists);
    if (taken.length) return void (err.textContent = `${taken.join('、')}已經在成員裡了，請先從清單移除`);
    if (room() < 0) return void (err.textContent = '最多 50 個人，請先從清單移除幾位');
    const now = Date.now();
    const added = Object.fromEntries(pending.map((name, i) => ['m' + store.newId(8), { name, order: now + i, removed: false }]));
    const names = pending.length > 5 ? `${pending.slice(0, 5).join('、')}等 ${pending.length} 人` : pending.join('、');
    store.addMembers(S.id, added, { by: S.me, action: 'member', title: `加入${names}` });
    close();
    toast(`已加入 ${pending.length} 位成員`);
  } });
  const exists = name => memberIds().some(id => memberName(id) === name);
  const room = () => 50 - Object.keys(S.ledger.members).length - pending.length;
  /** 把輸入框的名字移進清單；有問題時顯示原因並回傳 false。 */
  function queue() {
    err.textContent = '';
    const names = parseNames(input.value);
    const dup = names.filter(n => exists(n) || pending.includes(n));
    const fresh = names.filter(n => !dup.includes(n));
    if (fresh.length > room()) { err.textContent = '最多 50 個人'; return false; }
    pending.push(...fresh);
    input.value = dup.join(' ');
    if (dup.length) err.textContent = `${dup.join('、')}已經有了，不用重複加`;
    show();
    return !dup.length;
  }
  function show() {
    chips.replaceChildren(...pending.map(name => h('button', { type: 'button', 'aria-label': `從清單移除${name}`, onclick: () => { pending.splice(pending.indexOf(name), 1); err.textContent = ''; show(); } }, name + '　✕')));
    send.textContent = pending.length ? `送出 ${pending.length} 位` : '送出';
  }
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); queue(); } });
  show();
  return h('div.stack', {},
    h('label', {}, '加入新成員', h('div.row', { style: 'flex-wrap:nowrap;margin-top:4px' }, input,
      h('button', { type: 'button', id: 'queue-member', style: 'flex:none', onclick: () => { queue(); input.focus(); } }, '加到清單'))),
    h('p.soft', {}, '可以一次輸入好幾個名字，用空格隔開。點清單上的名字可以移除，全部加好後再送出。'),
    chips, err, send);
}
function manageMembers() {
  openDialog('成員', close => h('div.stack', {},
    h('p.soft', {}, '直接改名字就會儲存。移除後不會出現在新的支出，之前的帳會保留。'),
    h('div.stack', {}, memberIds().map(id => {
      const m = S.ledger.members[id];
      const input = h('input', { value: m.name, maxLength: 20, 'aria-label': m.name + '的名字', onchange: () => {
        const name = input.value.trim();
        if (!name || memberIds().some(x => x !== id && memberName(x) === name)) { input.value = memberName(id); return toast(name ? '已經有人叫這個名字了' : '名字不能空白'); }
        store.saveMember(S.id, id, { ...S.ledger.members[id], name }, { by: S.me, action: 'member', title: `${memberName(id)}改名為${name}` });
      } });
      const remove = h('button.danger', { type: 'button', onclick: () => {
        if (memberIds().length <= 1) return toast('至少要留一個人');
        store.saveMember(S.id, id, { ...S.ledger.members[id], removed: true }, { by: S.me, action: 'member', title: `移除${memberName(id)}` });
        row.remove();
      } }, '移除');
      const row = h('div.row', { style: 'flex-wrap:nowrap' }, input, remove);
      return row;
    })),
    addMembersForm(close)));
}

/* ---------- 新增／修改支出 ---------- */
function editExpense(old) {
  const id = old?.id ?? store.newId(12);
  const mode0 = old?.mode ?? 'equal';
  // 已移除的成員若在這筆帳裡，修改時仍要看得到
  const ids = memberIds(true).filter(m => !S.ledger.members[m].removed || old?.payer === m || old?.parts[m] > 0);
  const blank = { equal: () => 1, exact: () => '', shares: () => 1 };
  const parts = Object.fromEntries(Object.keys(blank).map(k => [k, Object.fromEntries(ids.map(m =>
    [m, k === mode0 && old ? old.parts[m] ?? (k === 'equal' ? 0 : '') : S.ledger.members[m].removed ? 0 : blank[k]()]))]));
  let mode = mode0, rateNote = old?.rateNote ?? '', overwrite = false, category = old?.category ?? '';

  const num = (props) => h('input', { inputMode: 'decimal', autocomplete: 'off', ...props });
  const val = el => el.value.trim() === '' ? 0 : Number(el.value.replace(/[,，\s]/g, ''));
  const title = h('input', { id: 'x-title', maxLength: 80, value: old?.title ?? '', placeholder: '例如：水、吐司', autocomplete: 'off' });
  const amount = num({ id: 'x-amount', value: old && mode0 !== 'exact' ? old.amount : '', placeholder: '0' });
  const lastCur = local.get('cur.' + S.id, 'TWD');
  const cur = h('select', { id: 'x-cur' }, Object.entries(CURRENCIES).map(([c, n]) => h('option', { value: c }, `${n} ${c}`)));
  cur.value = old?.currency ?? lastCur;
  const rate = num({ id: 'x-rate', value: old?.rate ?? '' });
  const rateInfo = h('p.soft');
  const rateBox = h('div', {}, h('label', {}, h('span'), rate), rateInfo);
  const payer = h('select', { id: 'x-payer' }, h('option', { value: '' }, '請選擇'), ids.map(m => h('option', { value: m }, memberName(m))));
  payer.value = old?.payer ?? (ids.includes(S.me) ? S.me : '');
  const date = h('input', { id: 'x-date', type: 'date', value: old?.date ?? today() });
  const service = num({ id: 'x-service', value: old?.service || '', placeholder: '0' });
  const discount = num({ id: 'x-discount', value: old?.discount || '', placeholder: '0' });
  const seg = h('div.seg', { role: 'group', 'aria-label': '分攤方式' }, [['equal', '平均分'], ['exact', '各付各的'], ['shares', '按份數']].map(([k, t]) =>
    h('button', { type: 'button', id: 'x-' + k, value: k, onclick: () => { mode = k; drawParts(); update(); } }, t)));
  const catBox = h('div.chips', { role: 'group', 'aria-label': '分類' }), catForm = h('div', { hidden: true });
  function drawCats() {
    const list = categoryIds();
    if (category && !list.includes(category)) list.push(category);
    catBox.replaceChildren(...list.map(c => h('button', { type: 'button', 'aria-pressed': String(c === category), onclick: () => { category = c === category ? '' : c; drawCats(); } }, categoryName(c))),
      h('button.text', { type: 'button', id: 'x-newcat', onclick: () => { catForm.hidden = !catForm.hidden; if (!catForm.hidden) catForm.querySelector('input').focus(); } }, '新增分類'));
  }
  catForm.append(addCategoryForm(c => { category = c; catForm.hidden = true; drawCats(); }));
  drawCats();
  const partBox = h('div'), sumLine = h('p.num', { 'aria-live': 'polite' }), err = h('p.err', { role: 'alert' });
  const shareCells = {};

  const read = () => ({
    title: title.value.trim(), date: date.value || today(), currency: cur.value,
    amount: mode === 'exact' ? 0 : val(amount), rate: cur.value === 'TWD' ? 1 : val(rate), rateNote: cur.value === 'TWD' ? '' : rateNote,
    payer: payer.value, mode, category, service: val(service), discount: val(discount), deleted: false,
    parts: Object.fromEntries(Object.entries(parts[mode]).map(([m, v]) => [m, v === '' ? 0 : Number(v)]).filter(([, v]) => v !== 0)),
  });
  function applyRate() {
    const r = S.rates?.rates[cur.value];
    rate.value = r ?? '';
    rateNote = r ? S.rates.date + ' 匯率' : '';
  }
  function update() {
    err.textContent = '';
    overwrite = false;
    const e = read(), foreign = e.currency !== 'TWD';
    rateBox.hidden = !foreign;
    rateBox.querySelector('span').textContent = `匯率（1 ${e.currency} 等於幾元新台幣）`;
    rateInfo.textContent = rateNote ? `${rateNote}，存檔後就固定不變；可改成刷卡或換匯的實際匯率。` : e.rate ? '手動輸入的匯率' : '目前抓不到匯率，請手動輸入。';
    amount.disabled = mode === 'exact';
    const c = computeExpense({ ...e, id });
    if (mode === 'exact') amount.value = c.subtotal ? +c.subtotal.toFixed(2) : '';
    const ok = Number.isFinite(c.cents) && c.cents > 0;
    for (const [m, cell] of Object.entries(shareCells)) cell.textContent = ok && c.shares[m] ? cash(c.shares[m]) : '';
    sumLine.textContent = !ok ? '' : (foreign || e.service || e.discount ? `合計 ${money(c.total, e.currency)}` : '') + (foreign ? `，約 ${cash(c.cents)}` : '');
  }
  function drawParts() {
    if (mode !== 'exact' && amount.disabled) amount.disabled = false;
    for (const b of seg.children) b.setAttribute('aria-pressed', String(b.value === mode));
    partBox.replaceChildren(...ids.map(m => {
      const cell = shareCells[m] = h('span.num.soft');
      if (mode === 'equal') {
        const box = h('input', { type: 'checkbox', checked: !!parts.equal[m], onchange: () => { parts.equal[m] = box.checked ? 1 : 0; update(); } });
        return h('label.part.eq', {}, box, h('span', {}, memberName(m)), cell);
      }
      const input = num({ value: parts[mode][m], placeholder: '0', oninput: () => { parts[mode][m] = input.value.trim() === '' ? '' : val(input); update(); } });
      return h('label.part', {}, h('span', {}, memberName(m)), input, cell);
    }));
  }
  cur.addEventListener('change', () => { applyRate(); update(); });
  rate.addEventListener('input', () => { rateNote = ''; update(); });
  for (const el of [amount, service, discount]) el.addEventListener('input', update);
  if (!old) applyRate();

  const save = close => {
    const e = { ...read(), id };
    err.textContent = validateExpense(e);
    if (err.textContent) return err.scrollIntoView({ block: 'nearest' });
    if (mode === 'exact') e.amount = +computeExpense(e).subtotal.toFixed(4);
    const now = S.expenses.find(x => x.id === id);
    if (old && (now?.rev || 0) !== (old.rev || 0) && !overwrite) {
      overwrite = true;
      err.textContent = '你編輯的時候，有人改過這筆。再按一次儲存會蓋掉對方的版本，或關閉後重新打開看最新內容。';
      return;
    }
    if (now?.createdAt) e.createdAt = now.createdAt;
    store.saveExpense(S.id, id, { ...e, rev: (now?.rev || 0) + 1 }, { by: S.me, action: old ? 'edit' : 'add', title: `${e.title} ${cash(computeExpense(e).cents)}`, before: now ? strip(now) : null });
    local.set('cur.' + S.id, e.currency);
    close();
    toast('已儲存');
  };
  const remove = close => {
    const now = S.expenses.find(x => x.id === id);
    store.saveExpense(S.id, id, { ...now, deleted: true, rev: (now.rev || 0) + 1 }, { by: S.me, action: 'delete', title: now.title, before: strip(now) });
    close();
    toast('已刪除，可以到「紀錄」復原');
  };
  const d = openDialog(old ? '修改支出' : '記一筆支出', close => h('div', {},
    h('div.stack', {},
      h('div.amount', {}, h('label', {}, '金額', amount), h('label', {}, '幣別', cur)),
      rateBox,
      h('label', {}, '品項', title),
      h('div', {}, h('p', { style: 'font-weight:600;font-size:15px;margin-bottom:6px' }, '分類（可不選）'), catBox, catForm),
      h('div.two', {}, h('label', {}, '誰先付的', payer), h('label', {}, '日期', date)),
      h('div', {}, h('p', { style: 'font-weight:600;font-size:15px;margin-bottom:6px' }, '怎麼分'), seg, partBox),
      h('div.two', {}, h('label', {}, '服務費（%）', service), h('label', {}, '折扣金額', discount))),
    h('div.foot', {}, sumLine, err, h('div.row', {},
      old && h('button.danger', { type: 'button', id: 'x-delete', onclick: () => remove(close) }, '刪除'),
      h('button.main', { type: 'button', id: 'x-save', onclick: () => save(close) }, '儲存')))));
  drawParts();
  update();
  if (!old) amount.focus();
  return d;
}

/* ---------- 啟動 ---------- */
let leave = null;
function route() {
  leave?.();
  leave = null;
  S = null;
  document.querySelectorAll('dialog').forEach(d => d.close());
  const id = location.hash.slice(1);
  if (/^[A-Za-z0-9]{22}$/.test(id)) leave = openLedger(id);
  else if (id) $app.replaceChildren(h('div.wait', {}, h('p', {}, '這個連結不完整，請重新複製一次。'), h('a', { href: '#' }, '回首頁')));
  else home();
}
if (!firebaseConfig.projectId) {
  $app.replaceChildren(h('div.wait', {}, h('h2', {}, '還差一步：設定 Firebase'), h('p', {}, '請依照 README 的步驟，把設定值貼進 firebase-config.js。')));
} else {
  try {
    store = await import('./store.js');
    store.setErrorHandler(e => {
      console.error(e);
      toast(e.code === 'permission-denied' ? '這次變更沒有存成功，請重新整理後再試' : '同步發生問題，請稍後再試');
    });
    addEventListener('hashchange', route);
    route();
  } catch (e) {
    console.error(e);
    $app.replaceChildren(h('div.wait', {}, h('p', {}, '載入失敗，請確認網路後重新整理。')));
  }
}
