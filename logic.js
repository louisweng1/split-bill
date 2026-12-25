// 分帳計算核心：純函式，不碰畫面與資料庫。

export const round = Math.round;

/** 依權重把整數 total 分完，總和一定等於 total；餘數從 seed 決定的位置開始分，避免每次都同一個人多付。 */
export function allocate(total, weights, seed = '') {
  const ids = Object.keys(weights).filter(k => weights[k] > 0).sort();
  const sum = ids.reduce((s, k) => s + weights[k], 0);
  if (!ids.length || !(sum > 0)) return {};
  const offset = [...seed].reduce((s, c) => s + c.charCodeAt(0), 0) % ids.length;
  const rows = ids.map((id, i) => {
    const exact = total * weights[id] / sum;
    const base = Math.floor(exact + 1e-9);
    return { id, base, frac: exact - base, turn: (i - offset + ids.length) % ids.length };
  });
  let left = total - rows.reduce((s, r) => s + r.base, 0);
  rows.sort((a, b) => Math.abs(b.frac - a.frac) > 1e-9 ? b.frac - a.frac : a.turn - b.turn);
  for (const r of rows) if (left-- > 0) r.base++;
  return Object.fromEntries(rows.map(r => [r.id, r.base]));
}

/**
 * 算出一筆支出的原幣總額、台幣總額（cents）與每人分攤（shares）。
 * 台幣一律以「分」為單位的整數計算，也就是精確到小數點後兩位，避免浮點誤差。
 * e: { id, amount, rate, payer, mode: 'equal'|'exact'|'shares', parts: {成員: 數值}, service, discount }
 * exact 模式的小計由每人金額加總，不看 amount。
 */
export function computeExpense(e) {
  const parts = Object.fromEntries(Object.entries(e.parts || {}).filter(([, v]) => v > 0));
  const subtotal = e.mode === 'exact'
    ? Object.values(parts).reduce((s, v) => s + v, 0)
    : Number(e.amount) || 0;
  const total = subtotal * (1 + (e.service || 0) / 100) - (e.discount || 0);
  const cents = round(+(total * e.rate * 100).toFixed(4));
  const weights = e.mode === 'equal' ? Object.fromEntries(Object.keys(parts).map(k => [k, 1])) : parts;
  return { subtotal, total, cents, shares: cents > 0 ? allocate(cents, weights, e.id) : {} };
}

/**
 * 把以分為單位的淨額變成整數元，總和仍為零。
 * 要付錢的人無條件進位；多出來的零頭分給收款人，小數較大的人先得。
 */
export function roundNet(exact) {
  const out = {}, creditors = [];
  let extra = 0;
  for (const [id, c] of Object.entries(exact)) {
    if (c < 0) { out[id] = -Math.ceil(-c / 100); extra -= out[id]; }
    else { out[id] = Math.floor(c / 100); extra -= out[id]; if (c > 0) creditors.push(id); }
  }
  creditors.sort((a, b) => exact[b] % 100 - exact[a] % 100 || (a < b ? -1 : 1));
  for (let i = 0; extra > 0; i++, extra--) out[creditors[i % creditors.length]]++;
  return out;
}

/** 每人淨額（整數元）：正數代表別人該還他，負數代表他該付。先把支出進位，再扣掉已轉帳，付清後才不會剩下零頭。 */
export function balances(memberIds, expenses, payments) {
  let net = Object.fromEntries(memberIds.map(id => [id, 0]));
  const add = (id, v) => { net[id] = (net[id] || 0) + v; };
  for (const e of expenses) {
    if (e.deleted) continue;
    const { cents, shares } = computeExpense(e);
    if (!Object.keys(shares).length) continue;
    add(e.payer, cents);
    for (const [id, v] of Object.entries(shares)) add(id, -v);
  }
  net = roundNet(net);
  for (const p of payments) {
    if (p.deleted) continue;
    add(p.from, p.amount);
    add(p.to, -p.amount);
  }
  return net;
}

/** 各分類的花費（單位：分），由多到少，未分類（key 為空字串）排最後。person 有值時只算那個人分攤的部分。 */
export function categoryTotals(expenses, person = '') {
  const map = new Map();
  for (const e of expenses) {
    if (e.deleted) continue;
    const { cents, shares } = computeExpense(e);
    const amount = person ? shares[person] || 0 : cents;
    if (!(amount > 0)) continue;
    const key = e.category || '';
    const row = map.get(key) || { key, amount: 0, items: [] };
    row.amount += amount;
    row.items.push({ expense: e, amount });
    map.set(key, row);
  }
  const rows = [...map.values()].sort((a, b) => !a.key - !b.key || b.amount - a.amount);
  for (const r of rows) r.items.sort((a, b) => b.amount - a.amount);
  return { total: rows.reduce((s, r) => s + r.amount, 0), rows };
}

const EXACT_LIMIT = 14;

/** 結清所需的轉帳。14 人以內保證次數最少，更多人則用「最大欠款配最大應收」的近似法。 */
export function settle(net) {
  const people = Object.entries(net).filter(([, v]) => v !== 0).sort(([a], [b]) => a < b ? -1 : 1);
  if (people.length > EXACT_LIMIT) return greedy(people);
  // 把人切成最多組「組內總和為零」的小組；每組 k 人只需 k-1 次轉帳。
  const n = people.length, size = 1 << n;
  const sum = new Array(size).fill(0), best = new Int8Array(size), from = new Int8Array(size);
  for (let m = 1; m < size; m++) {
    const low = 31 - Math.clz32(m & -m);
    sum[m] = sum[m & (m - 1)] + people[low][1];
    best[m] = -1;
    for (let i = 0; i < n; i++) {
      if (!(m >> i & 1)) continue;
      const v = best[m ^ (1 << i)];
      if (v > best[m]) { best[m] = v; from[m] = i; }
    }
    if (sum[m] === 0) best[m]++;
  }
  const out = [];
  let m = size - 1, group = [];
  while (m) {
    group.push(people[from[m]]);
    m ^= 1 << from[m];
    if (sum[m] === 0) { out.push(...greedy(group)); group = []; }
  }
  return out.sort((a, b) => b.amount - a.amount);
}

function greedy(people) {
  const debt = people.filter(([, v]) => v < 0).map(([id, v]) => ({ id, v: -v }));
  const cred = people.filter(([, v]) => v > 0).map(([id, v]) => ({ id, v }));
  const out = [];
  while (debt.length && cred.length) {
    debt.sort((a, b) => b.v - a.v);
    cred.sort((a, b) => b.v - a.v);
    const amount = Math.min(debt[0].v, cred[0].v);
    out.push({ from: debt[0].id, to: cred[0].id, amount });
    debt[0].v -= amount;
    cred[0].v -= amount;
    if (!debt[0].v) debt.shift();
    if (!cred[0].v) cred.shift();
  }
  return out;
}

/** 檢查支出能不能存，回傳錯誤文字；沒問題回傳空字串。 */
export function validateExpense(e) {
  const nums = [e.rate, e.service, e.discount, e.mode === 'exact' ? 0 : e.amount, ...Object.values(e.parts || {})];
  if (nums.some(v => !Number.isFinite(v) || v < 0)) return '金額、匯率與份數都要是 0 以上的數字';
  if (!e.title) return '請填寫品項';
  if (!e.payer) return '請選擇誰先付的';
  if (!(e.rate > 0)) return '請填寫匯率';
  const c = computeExpense(e);
  if (!Object.values(e.parts).some(v => v > 0)) {
    return { equal: '至少要勾選一個人', exact: '請填寫至少一個人的金額', shares: '至少一個人的份數要大於 0' }[e.mode];
  }
  if (!(c.subtotal > 0)) return '請填寫金額';
  if (!(c.cents > 0)) return '扣掉折扣後，金額要大於 0';
  if (c.cents > 1e11) return '金額太大了，請再確認一次';
  return '';
}
