// 資料存取：Firestore。所有寫入都附帶一筆修改紀錄，兩者同時成功或同時失敗。
import { initializeApp } from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js';
import {
  initializeFirestore, persistentLocalCache, persistentMultipleTabManager, connectFirestoreEmulator,
  doc, collection, onSnapshot, query, orderBy, limit, getDoc, writeBatch, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore.js';
import { firebaseConfig } from './firebase-config.js';

const app = initializeApp(firebaseConfig);
const db = initializeFirestore(app, {
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
if (firebaseConfig.emulatorPort) connectFirestoreEmulator(db, '127.0.0.1', firebaseConfig.emulatorPort);

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
export function newId(length = 22) {
  let out = '';
  while (out.length < length) {
    for (const b of crypto.getRandomValues(new Uint8Array(length))) {
      if (b < CHARS.length * 4 && out.length < length) out += CHARS[b % CHARS.length];
    }
  }
  return out;
}

let onError = () => {};
export const setErrorHandler = f => { onError = f; };

const ledgerRef = id => doc(db, 'ledgers', id);
const sub = (id, name) => collection(db, 'ledgers', id, name);

// 不等伺服器回應：離線時先寫在本機，連上網後自動補送。
function commit(id, log, fill) {
  const batch = writeBatch(db);
  fill(batch);
  batch.set(doc(sub(id, 'logs')), { before: null, eid: null, ...log, at: serverTimestamp() });
  batch.commit().catch(onError);
}

export function createLedger(name, memberNames, cover = '', photo = null) {
  const id = newId();
  const members = Object.fromEntries(memberNames.map((n, i) => ['m' + newId(8), { name: n, order: i, removed: false }]));
  commit(id, { by: '', action: 'ledger', title: name }, b => {
    b.set(ledgerRef(id), { name, members, cover, createdAt: serverTimestamp() });
    if (photo) b.set(doc(sub(id, 'files'), 'cover'), { data: photo });
  });
  return id;
}

export function saveMember(id, mid, member, log) {
  commit(id, log, b => b.update(ledgerRef(id), { ['members.' + mid]: member }));
}

/** 一次加入多位成員：同時成功或同時失敗。members 是 { 成員 ID: 資料 }。 */
export function addMembers(id, members, log) {
  commit(id, log, b => b.update(ledgerRef(id), Object.fromEntries(Object.entries(members).map(([mid, m]) => ['members.' + mid, m]))));
}

export function saveCategory(id, cid, category, log) {
  commit(id, log, b => b.update(ledgerRef(id), { ['categories.' + cid]: category }));
}

/** cover：'' 為預設黃色、'p:名稱' 為內建照片、'u:版本' 為上傳的照片（內容放在 files/cover）。 */
export function renameLedger(id, name, log) {
  commit(id, log, b => b.update(ledgerRef(id), { name }));
}
export function saveCover(id, cover, data, log) {
  commit(id, log, b => {
    b.update(ledgerRef(id), { cover });
    if (data) b.set(doc(sub(id, 'files'), 'cover'), { data });
  });
}
export const loadCover = async id => (await getDoc(doc(sub(id, 'files'), 'cover'))).data()?.data;

// 匯款資訊一人一份，點開才讀取，不隨帳本同步。
export function saveBank(id, mid, data, log) {
  commit(id, log, b => b.set(doc(sub(id, 'banks'), mid), { ...data, updatedAt: serverTimestamp() }));
}
export const loadBank = async (id, mid) => (await getDoc(doc(sub(id, 'banks'), mid))).data({ serverTimestamps: 'estimate' });

export function saveExpense(id, eid, data, log) {
  const { id: _, ...fields } = data;
  commit(id, { ...log, eid }, b =>
    b.set(doc(sub(id, 'expenses'), eid), { ...fields, createdAt: fields.createdAt ?? serverTimestamp() }));
}

export function savePayment(id, pid, data, log) {
  const { id: _, ...fields } = data;
  commit(id, log, b =>
    b.set(doc(sub(id, 'payments'), pid), { ...fields, createdAt: fields.createdAt ?? serverTimestamp() }));
}

/** 監聽整本帳，任何人一改就呼叫 cb(局部狀態)。回傳停止監聽的函式。 */
export function watch(id, cb) {
  // 帳本進了垃圾桶後，規則會拒絕讀取，畫面上等同找不到。
  const failed = e => e.code === 'permission-denied' ? cb({ missing: true }) : onError(e);
  const rows = s => s.docs.map(d => ({ ...d.data({ serverTimestamps: 'estimate' }), id: d.id }));
  const stops = [
    onSnapshot(ledgerRef(id), { includeMetadataChanges: true }, s => {
      if (s.exists()) cb({ ledger: s.data({ serverTimestamps: 'estimate' }), offline: s.metadata.fromCache });
      else if (!s.metadata.fromCache) cb({ missing: true });
      else cb({ offline: true });
    }, failed),
    onSnapshot(sub(id, 'expenses'), s => cb({ expenses: rows(s) }), failed),
    onSnapshot(sub(id, 'payments'), s => cb({ payments: rows(s) }), failed),
    onSnapshot(query(sub(id, 'logs'), orderBy('at', 'desc'), limit(100)), s => cb({ logs: rows(s) }), failed),
  ];
  return () => stops.forEach(f => f());
}
