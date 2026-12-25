// 管理頁：權限由 firestore.rules 把關，這裡只決定要顯示什麼。
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  getAuth, connectAuthEmulator, GoogleAuthProvider, signInWithPopup, signOut, onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js';
import {
  getFirestore, connectFirestoreEmulator, doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc,
  writeBatch, query, orderBy, limit, startAfter, deleteField, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';
import { h, local, toast } from './ui.js';

const PAGE = 100;
const $app = document.getElementById('app');
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app); // 只用記憶體快取，不把所有帳本留在裝置上
if (firebaseConfig.emulatorPort) {
  connectAuthEmulator(auth, `http://127.0.0.1:${firebaseConfig.authEmulatorPort}`, { disableWarnings: true });
  connectFirestoreEmulator(db, '127.0.0.1', firebaseConfig.emulatorPort);
}

const ledgers = collection(db, 'ledgers');
const ledgerUrl = id => new URL('./#' + id, location.href).href;
const idFrom = text => text.trim().match(/(?:^|#)([A-Za-z0-9]{22})$/)?.[1] ?? '';
const when = t => t?.toDate().toLocaleDateString('zh-TW', { year: 'numeric', month: 'numeric', day: 'numeric' }) ?? '';
const rows = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));

/** 執行一個動作：期間鎖住按鈕，失敗時顯示原因。 */
async function run(button, work) {
  button.disabled = true;
  try { await work(); } catch (e) {
    console.error(e);
    toast(e.code === 'permission-denied' ? '沒有權限，或這本帳已經被刪除' : '沒有成功，請確認網路後再試一次');
  } finally { button.disabled = false; }
}

function page(user, ...body) {
  $app.replaceChildren(
    h('header.top', {}, h('div.wrap', { style: 'padding-bottom:20px' },
      h('div.row.bar', {}, h('a', { href: './' }, '分帳ㄛ'), user && h('button', { id: 'logout', onclick: () => signOut(auth) }, '登出')),
      h('h1', {}, '管理頁'),
      user && h('p.soft', { style: 'overflow-wrap:anywhere' }, user.email))),
    h('main.wrap.stack', { style: 'gap:36px' }, ...body));
}

function login() {
  const err = h('p.err', { role: 'alert' });
  const inApp = /\bLine\/|FBAN|FBAV|Instagram/i.test(navigator.userAgent);
  page(null, h('section.stack', {},
    h('p', {}, '記帳不用登入。只有管理帳本的人需要登入這一頁。'),
    inApp && h('p.box', {}, 'Google 不允許在 LINE 等 App 的內建瀏覽器登入，請改用 Safari 或 Chrome 開啟這一頁。'),
    h('button.main', { id: 'login', onclick: async e => {
      const button = e.currentTarget;
      err.textContent = '';
      button.disabled = true;
      try { await signInWithPopup(auth, new GoogleAuthProvider()); } catch (e2) {
        console.error(e2);
        err.textContent = {
          'auth/popup-closed-by-user': '', 'auth/cancelled-popup-request': '',
          'auth/popup-blocked': '瀏覽器擋住了登入視窗，請允許彈出視窗後再試一次。',
          'auth/unauthorized-domain': '還沒在 Firebase 的「已授權網域」加入這個網址。',
          'auth/operation-not-allowed': '還沒在 Firebase 開啟 Google 登入。',
          'auth/configuration-not-found': '還沒在 Firebase 開啟 Google 登入。',
        }[e2.code] ?? `登入沒有成功（${e2.code}），請再試一次。`;
      }
      button.disabled = false;
    } }, '使用 Google 帳號登入'), err));
}

async function toTrash(l, user) {
  await updateDoc(doc(ledgers, l.id), { deletedAt: serverTimestamp(), deletedBy: user.email.toLowerCase() });
  local.set('recent', local.get('recent', []).filter(r => r.id !== l.id));
}
async function trash(l, user) {
  if (!confirm(`要刪除「${l.name}」嗎？\n\n刪除後，所有人都打不開這本帳。管理者可以從垃圾桶復原。`)) return false;
  await toTrash(l, user);
  toast('已移到垃圾桶');
  return true;
}
/** 確認視窗用的名單，太長時只列前 10 本。 */
const nameList = items => items.slice(0, 10).map(l => `・${l.name}`).join('\n') + (items.length > 10 ? `\n…以及另外 ${items.length - 10} 本` : '');

/**
 * 可勾選的帳本清單。只有畫面上看得到的帳本會被選到；被搜尋濾掉的會自動取消勾選。
 * actions: [{ id, label, danger, ask(items), work(item), done(數量) }]，逐本處理，單一本失敗不影響其他本。
 */
function selectable(name, actions, reload) {
  const picked = new Set();
  let items = [];
  const list = h('ul.list');
  const all = h('input', { type: 'checkbox', id: name + '-all', onchange: () => {
    picked.clear();
    if (all.checked) items.forEach(l => picked.add(l.id));
    list.querySelectorAll('input[type=checkbox]').forEach(c => { c.checked = all.checked; });
    update();
  } });
  const text = h('span', { 'aria-live': 'polite' });
  const buttons = actions.map(a => {
    const b = h('button' + (a.danger ? '.danger' : ''), { id: `${name}-${a.id}`, onclick: () => act(a, b) }, a.label);
    return b;
  });
  const bar = h('div.pickbar', {}, h('label.row', {}, all, text), h('div.row', {}, buttons));
  let busy = false;
  function update() {
    all.checked = items.length > 0 && picked.size === items.length;
    all.indeterminate = picked.size > 0 && picked.size < items.length;
    all.disabled = busy;
    if (!busy) text.textContent = picked.size ? `已選 ${picked.size} 本` : '全選';
    buttons.forEach(b => { b.disabled = busy || !picked.size; });
    list.inert = busy;
    bar.hidden = !items.length;
  }
  async function act(a, button) {
    const chosen = items.filter(l => picked.has(l.id));
    if (!chosen.length || busy || !confirm(a.ask(chosen))) return;
    busy = true;
    update();
    let ok = 0;
    for (const [i, l] of chosen.entries()) {
      text.textContent = `處理中 ${i + 1}／${chosen.length}`;
      try { await a.work(l); ok++; } catch (e) { console.error(e); }
    }
    try { await reload(); } catch (e) { console.error(e); }
    busy = false;
    picked.clear();
    list.querySelectorAll('input[type=checkbox]').forEach(c => { c.checked = false; });
    update();
    const failed = chosen.length - ok;
    toast(failed ? `完成 ${ok} 本，${failed} 本沒有成功，請再試一次` : a.done(ok));
  }
  return {
    bar, list,
    /** row(帳本) 回傳一列 <li>，這裡在最前面加上勾選框。 */
    show(next, row, empty) {
      items = next;
      for (const id of picked) if (!items.some(l => l.id === id)) picked.delete(id);
      list.replaceChildren(...(items.length ? items.map(l => {
        const li = row(l);
        const box = h('input', { type: 'checkbox', checked: picked.has(l.id), 'aria-label': `選取「${l.name}」`, onchange: () => {
          box.checked ? picked.add(l.id) : picked.delete(l.id);
          update();
        } });
        li.classList.add('pick');
        li.replaceChildren(h('label.tick', {}, box), h('div', {}, ...li.childNodes));
        return li;
      }) : empty ? [h('li', { style: 'border:0' }, h('p.soft', {}, empty))] : []));
      update();
    },
  };
}
function ledgerRow(l, info, ...buttons) {
  const members = Object.values(l.members).filter(m => !m.removed).sort((a, b) => a.order - b.order).map(m => m.name);
  return h('li', { style: 'padding-block:14px' },
    h('b', { style: 'overflow-wrap:anywhere' }, l.name),
    h('p.soft', { style: 'overflow-wrap:anywhere' }, `${info}，${members.join('、')}`),
    h('div.row', { style: 'margin-top:8px' }, buttons));
}
const openLink = l => h('a.btn', { href: ledgerUrl(l.id), target: '_blank', rel: 'noopener' }, '打開');

/* ---------- 被授權的人：只能處理自己有連結的帳本 ---------- */
async function deleterPage(user) {
  const list = h('ul.list'), empty = h('p.soft');
  const shown = new Set();
  const add = async (id, first) => {
    if (!id || shown.has(id)) return !!id;
    let snap;
    try { snap = await getDoc(doc(ledgers, id)); } catch (e) { if (e.code === 'permission-denied') return false; throw e; }
    if (!snap.exists()) return false;
    shown.add(id);
    const l = { id, ...snap.data() };
    const row = ledgerRow(l, `${when(l.createdAt)} 建立`, openLink(l),
      h('button.danger', { onclick: e => run(e.currentTarget, async () => { if (await trash(l, user)) { row.remove(); shown.delete(id); note(); } }) }, '刪除'));
    first ? list.prepend(row) : list.append(row);
    note();
    return true;
  };
  const note = () => { empty.textContent = list.children.length ? '' : '目前沒有帳本。把帳本連結貼在上面就會出現。'; };
  const input = h('input', { id: 'paste', placeholder: '貼上帳本連結', autocomplete: 'off' });
  const find = h('button', { style: 'flex:none', onclick: () => run(find, async () => {
    if (await add(idFrom(input.value), true)) input.value = ''; else toast('找不到這本帳，請確認連結是否完整');
  }) }, '加入');
  page(user, h('section.stack', {},
    h('p', {}, '你可以刪除自己有連結的帳本。刪錯了，請管理者從垃圾桶復原。'),
    h('div.row', { style: 'flex-wrap:nowrap' }, input, find),
    h('div', {}, h('h2', {}, '你有連結的帳本'), list, empty)));
  const target = idFrom(location.hash);
  if (target && !await add(target)) toast('找不到這本帳，可能已經被刪除');
  for (const r of local.get('recent', [])) await add(r.id);
  note();
}

/* ---------- 擁有者 ---------- */
async function ownerPage(user) {
  const target = idFrom(location.hash);
  const all = new Map();
  let last = null, more = true;
  const adminList = h('ul.list');
  const purgeAsk = items => `要永久刪除這 ${items.length} 本帳嗎？\n\n${nameList(items)}\n\n所有支出和紀錄都會清掉，沒有任何方法可以救回。`;
  const active = selectable('all', [
    { id: 'trash', label: '移到垃圾桶',
      ask: items => `要把這 ${items.length} 本帳移到垃圾桶嗎？\n\n${nameList(items)}\n\n所有人都會打不開，但你可以從垃圾桶復原。`,
      work: async l => { await toTrash(l, user); all.delete(l.id); }, done: n => `已把 ${n} 本移到垃圾桶` },
    // 資料庫只允許永久刪除垃圾桶裡的帳本，所以先移進去再刪；中途失敗時帳本會留在垃圾桶。
    { id: 'purge', label: '永久刪除', danger: true, ask: purgeAsk,
      work: async l => { await toTrash(l, user); all.delete(l.id); await purge(l.id); }, done: n => `已永久刪除 ${n} 本` },
  ], reloadLists);
  const trashed = selectable('trash', [
    { id: 'restore', label: '復原', ask: items => `要復原這 ${items.length} 本帳嗎？\n\n${nameList(items)}`, work: restore, done: n => `已復原 ${n} 本` },
    { id: 'purge', label: '永久刪除', danger: true, ask: purgeAsk, work: l => purge(l.id), done: n => `已永久刪除 ${n} 本` },
  ], reloadLists);
  async function reloadLists() { drawList(); await loadTrash(); }
  const count = h('p.soft');
  const search = h('input', { id: 'search', placeholder: '用帳本或成員名稱找', autocomplete: 'off', oninput: () => drawList() });
  const moreBtn = h('button', { onclick: () => run(moreBtn, load) }, '載入更早的帳本');

  async function load() {
    const snap = await getDocs(query(ledgers, orderBy('createdAt', 'desc'), ...(last ? [startAfter(last)] : []), limit(PAGE)));
    for (const l of rows(snap)) if (!l.deletedAt) all.set(l.id, l);
    last = snap.docs.at(-1) ?? last;
    more = snap.size === PAGE;
    drawList();
  }
  function drawList() {
    const word = search.value.trim().toLowerCase();
    const hit = [...all.values()].filter(l => !word || [l.name, ...Object.values(l.members).map(m => m.name)].some(t => t.toLowerCase().includes(word)));
    hit.sort((a, b) => (b.id === target) - (a.id === target) || b.createdAt - a.createdAt);
    moreBtn.hidden = !more;
    count.textContent = !all.size ? '還沒有帳本。' : word ? `找到 ${hit.length} 本${more ? '（只搜尋已載入的帳本）' : ''}` : `${more ? '已載入' : '共'} ${all.size} 本`;
    active.show(hit, l => ledgerRow(l, `${when(l.createdAt)} 建立`, openLink(l),
      h('button.danger', { onclick: e => run(e.currentTarget, async () => { if (await trash(l, user)) { all.delete(l.id); drawList(); await loadTrash(); } }) }, '刪除')));
  }
  async function restore(l) {
    await updateDoc(doc(ledgers, l.id), { deletedAt: deleteField(), deletedBy: deleteField() });
    const { deletedAt, deletedBy, ...rest } = l;
    all.set(l.id, rest);
  }
  async function loadTrash() {
    const items = rows(await getDocs(query(ledgers, orderBy('deletedAt', 'desc'), limit(PAGE))));
    trashed.show(items, l => ledgerRow(l, `${when(l.deletedAt)} 由 ${l.deletedBy} 刪除`,
      h('button', { onclick: e => run(e.currentTarget, async () => {
        await restore(l);
        drawList();
        await loadTrash();
        toast('已復原，原本的連結可以繼續用');
      }) }, '復原'),
      h('button.danger', { onclick: e => run(e.currentTarget, async () => {
        if (!confirm(`要永久刪除「${l.name}」嗎？\n\n所有支出和紀錄都會清掉，沒有任何方法可以救回。`)) return;
        await purge(l.id);
        await loadTrash();
        toast('已永久刪除');
      }) }, '永久刪除')), '垃圾桶是空的。');
  }
  // 先清空底下的資料，最後才刪帳本本身；中途失敗的話帳本還在垃圾桶，可以再按一次。
  async function purge(id) {
    for (const name of ['expenses', 'payments', 'files', 'banks', 'logs']) {
      for (;;) {
        const snap = await getDocs(query(collection(ledgers, id, name), limit(200)));
        if (snap.empty) break;
        const batch = writeBatch(db);
        snap.docs.forEach(d => batch.delete(d.ref));
        await batch.commit();
      }
    }
    await deleteDoc(doc(ledgers, id));
  }
  async function loadAdmins() {
    const people = rows(await getDocs(collection(db, 'admins')));
    people.sort((a, b) => (b.role === 'owner') - (a.role === 'owner') || (a.id < b.id ? -1 : 1));
    adminList.replaceChildren(...people.map(p => h('li.pay', {},
      h('span', {}, p.id, h('br'), h('span.soft', {}, p.role === 'owner' ? '管理者，可以看到全部帳本' : '可以刪除自己有連結的帳本')),
      p.role !== 'owner' && h('button.danger', { onclick: e => run(e.currentTarget, async () => {
        if (!confirm(`要取消 ${p.id} 的刪除權限嗎？`)) return;
        await deleteDoc(doc(db, 'admins', p.id));
        await loadAdmins();
        toast('已取消權限');
      }) }, '取消權限'))));
    return people;
  }
  const email = h('input', { id: 'grant-email', type: 'email', placeholder: '對方的 Google 帳號信箱', autocomplete: 'off' });
  const grantErr = h('p.err', { role: 'alert' });
  const grant = h('button', { id: 'grant', style: 'flex:none', onclick: () => run(grant, async () => {
    const who = email.value.trim().toLowerCase();
    grantErr.textContent = /^[^@\s/]+@[^@\s/]+\.[^@\s/]+$/.test(who) ? '' : '請輸入完整的信箱';
    if (grantErr.textContent) return;
    if ((await getDoc(doc(db, 'admins', who))).exists()) { grantErr.textContent = '這個人已經有權限了'; return; }
    await setDoc(doc(db, 'admins', who), { role: 'deleter', addedAt: serverTimestamp() });
    email.value = '';
    await loadAdmins();
    toast('已授權，請對方用這個帳號登入管理頁');
  }) }, '授權');

  page(user,
    h('section.stack', { id: 'all' }, h('h2', {}, '所有帳本'), search, count, active.bar, active.list, moreBtn),
    h('section.stack', { id: 'trash' }, h('h2', {}, '垃圾桶'), trashed.bar, trashed.list),
    h('section.stack', { id: 'people' }, h('h2', {}, '誰可以刪除帳本'),
      h('p.soft', {}, '被授權的人只能刪除自己有連結的帳本，看不到其他帳本，也不能永久刪除。'),
      h('div.row', { style: 'flex-wrap:nowrap' }, email, grant), grantErr, adminList));
  await Promise.all([load(), loadTrash(), loadAdmins()]);
  if (target && !all.has(target)) {
    const snap = await getDoc(doc(ledgers, target));
    if (snap.exists() && !snap.data().deletedAt) { all.set(target, { id: target, ...snap.data() }); drawList(); }
  }
}

/* ---------- 啟動 ---------- */
onAuthStateChanged(auth, async user => {
  if (!user) return login();
  page(user, h('p', {}, '確認權限中…'));
  try {
    const me = await getDoc(doc(db, 'admins', user.email.toLowerCase()));
    if (auth.currentUser !== user) return;
    if (!me.exists()) return page(user, h('section.stack', {}, h('h2', {}, '這個帳號沒有管理權限'), h('p', {}, '請把上面的信箱傳給管理者，請對方授權給你，再重新整理這一頁。')));
    await (me.data().role === 'owner' ? ownerPage(user) : deleterPage(user));
  } catch (e) {
    console.error(e);
    page(user, h('p.err', {}, e.code === 'permission-denied' ? '讀不到管理資料，請確認 Firebase 已發布最新規則。' : '載入失敗，請確認網路後重新整理。'));
  }
});
