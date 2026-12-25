import test from 'node:test';
import assert from 'node:assert/strict';
import { allocate, computeExpense, balances, roundNet, settle, categoryTotals, validateExpense } from '../logic.js';
import { validateBank } from '../banks.js';

const sum = o => Object.values(o).reduce((a, b) => a + b, 0);
const exp = o => ({ id: 'x', title: 't', amount: 0, rate: 1, payer: 'a', mode: 'equal', parts: { a: 1, b: 1, c: 1 }, service: 0, discount: 0, ...o });

test('平均分攤除不盡時，總和仍等於總額', () => {
  const s = computeExpense(exp({ amount: 100 })).shares;
  assert.deepEqual(Object.values(s).sort(), [3333, 3333, 3334]);
});

test('餘數不會永遠由同一人負擔', () => {
  const who = new Set(['a', 'b', 'c'].map(seed => Object.entries(allocate(100, { a: 1, b: 1, c: 1 }, seed)).find(([, v]) => v === 34)[0]));
  assert.equal(who.size, 3);
});

test('各付各的加一成服務費再扣折扣，依比例分攤', () => {
  const c = computeExpense(exp({ mode: 'exact', parts: { a: 300, b: 700 }, service: 10, discount: 100 }));
  assert.equal(c.cents, 100000);
  assert.deepEqual(c.shares, { a: 30000, b: 70000 });
});

test('按份數：情侶兩份、小孩半份', () => {
  assert.deepEqual(computeExpense(exp({ amount: 700, mode: 'shares', parts: { a: 2, b: 1, c: 0.5 } })).shares, { a: 40000, b: 20000, c: 10000 });
});

test('外幣用鎖定匯率換算，保留到小數點後兩位', () => {
  const c = computeExpense(exp({ amount: 1234, rate: 0.2043 }));
  assert.equal(c.cents, 25211);
  assert.equal(sum(c.shares), 25211);
});

test('只分給部分人，付款人可以不參與', () => {
  assert.deepEqual(balances(['a', 'b', 'c'], [exp({ amount: 100, parts: { b: 1, c: 1 } })], []), { a: 100, b: -50, c: -50 });
});

test('刪除的支出不計；已轉帳會抵銷欠款', () => {
  const es = [exp({ amount: 90 }), exp({ amount: 999, deleted: true })];
  assert.deepEqual(balances(['a', 'b', 'c'], es, [{ from: 'b', to: 'a', amount: 30 }]), { a: 30, b: 0, c: -30 });
});

test('轉帳次數最少：兩組各自抵銷只要 3 次，一般貪婪法會多轉', () => {
  // {a,b} 與 {c,d,e} 各自歸零
  const net = { a: -6, b: 6, c: -5, d: -4, e: 9 };
  const t = settle(net);
  assert.equal(t.length, 3);
});

test('隨機帳目：結清後全部歸零，次數不超過人數減一', () => {
  let r = 7; const rnd = n => (r = r * 16807 % 2147483647) % n;
  for (let k = 0; k < 300; k++) {
    const n = 2 + rnd(k % 30 === 0 ? 18 : 8), ids = Array.from({ length: n }, (_, i) => 'm' + i);
    const es = Array.from({ length: 1 + rnd(10) }, (_, i) => exp({
      id: 'e' + i, amount: 1 + rnd(5000), rate: [1, 0.2043, 33.07][rnd(3)], payer: ids[rnd(n)],
      mode: ['equal', 'exact', 'shares'][rnd(3)], parts: Object.fromEntries(ids.map(id => [id, rnd(4)])), service: rnd(2) * 10,
    }));
    const net = balances(ids, es, []);
    assert.equal(sum(net), 0);
    const t = settle(net);
    assert.ok(t.length <= Math.max(0, n - 1));
    assert.ok(t.every(x => x.amount > 0 && Number.isInteger(x.amount)));
    assert.ok(Object.values(balances(ids, es, t)).every(v => v === 0));
  }
});

test('輸入檢查', () => {
  assert.equal(validateExpense(exp({ amount: 100 })), '');
  assert.match(validateExpense(exp({ amount: 100, discount: 200 })), /折扣/);
  assert.match(validateExpense(exp({ amount: 100, parts: {} })), /勾選/);
  assert.match(validateExpense(exp({ amount: NaN })), /數字/);
});

test('分類統計：由多到少、未分類殿後、可只看一個人的份', () => {
  const es = [
    exp({ amount: 300, category: 'food' }), exp({ amount: 900, category: 'stay' }), exp({ amount: 5000 }),
    exp({ amount: 100, category: 'food', parts: { b: 1 } }), exp({ amount: 999, category: 'food', deleted: true }),
  ];
  const all = categoryTotals(es);
  assert.deepEqual(all.rows.map(r => [r.key, r.amount]), [['stay', 90000], ['food', 40000], ['', 500000]]);
  assert.equal(all.total, 630000);
  const b = categoryTotals(es.slice(0, 2).concat(es[3]), 'b');
  assert.deepEqual(b.rows.map(r => [r.key, r.amount]), [['stay', 30000], ['food', 20000]]);
});

test('要付的人無條件進位，零頭歸收款人，總和仍為零', () => {
  assert.deepEqual(balances(['a', 'b', 'c'], [exp({ amount: 100 })], []), { a: 68, b: -34, c: -34 });
  assert.deepEqual(roundNet({ a: 5050, b: 4950, c: -10000 }), { a: 51, b: 49, c: -100 });
  assert.deepEqual(roundNet({ a: 1, b: -1 }), { a: 1, b: -1 });
  assert.deepEqual(roundNet({ a: 0, b: 0 }), { a: 0, b: 0 });
});

test('多筆小數先累加再進位，不會每筆都進位', () => {
  // 每筆每人 33.33 或 33.34，三筆合計 100 左右；逐筆進位會變成 102
  const es = ['e1', 'e2', 'e3'].map(id => exp({ id, amount: 100 }));
  assert.deepEqual(balances(['a', 'b', 'c'], es, []), { a: 200, b: -100, c: -100 });
});

test('付清進位後的金額，不會剩下零頭要退', () => {
  const es = [exp({ amount: 100 })];
  assert.deepEqual(balances(['a', 'b', 'c'], es, [{ from: 'b', to: 'a', amount: 34 }, { from: 'c', to: 'a', amount: 34 }]), { a: 0, b: 0, c: 0 });
});

test('匯款資訊檢查', () => {
  assert.equal(validateBank({ bank: '822', account: '123456789012', qr: '' }), '');
  assert.equal(validateBank({ bank: '', account: '', qr: 'data' }), '');
  assert.match(validateBank({ bank: '', account: '', qr: '' }), /請填寫/);
  assert.match(validateBank({ bank: '82', account: '123456789012', qr: '' }), /3 個數字/);
  assert.match(validateBank({ bank: '822', account: '12ab', qr: '' }), /8 到 16/);
  assert.match(validateBank({ bank: '822', account: '', qr: 'data' }), /還沒填銀行帳號/);
});
