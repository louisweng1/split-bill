// 每日匯率。以「1 單位外幣 = 幾元新台幣」表示，每台裝置一天抓一次。

export const CURRENCIES = {
  TWD: '新台幣', JPY: '日圓', KRW: '韓元', USD: '美元', EUR: '歐元', HKD: '港幣', CNY: '人民幣',
  THB: '泰銖', VND: '越南盾', SGD: '新加坡幣', MYR: '馬來西亞令吉', PHP: '菲律賓披索', IDR: '印尼盾',
  GBP: '英鎊', AUD: '澳幣', NZD: '紐西蘭幣', CAD: '加拿大幣', CHF: '瑞士法郎', MOP: '澳門幣',
};

const KEY = 'splitbill.rates';
const localDay = (d = new Date()) => d.toLocaleDateString('sv-SE');

const SOURCES = [
  {
    url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/twd.json',
    read: j => ({ date: j.date, perTwd: code => j.twd[code.toLowerCase()] }),
  },
  {
    url: 'https://open.er-api.com/v6/latest/TWD',
    read: j => ({ date: localDay(new Date(j.time_last_update_unix * 1000)), perTwd: code => j.rates[code] }),
  },
];

export function toTwdRates(perTwd) {
  const out = { TWD: 1 };
  for (const code of Object.keys(CURRENCIES)) {
    const v = perTwd(code);
    if (code !== 'TWD' && v > 0) out[code] = +(1 / v).toPrecision(5);
  }
  if (!out.USD) throw new Error('匯率資料不完整');
  return out;
}

function cached() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}

/** 回傳 { date, rates, fetchedOn }；全部來源都失敗時用上次存的，再沒有就回傳 null。 */
export async function loadRates() {
  const old = cached();
  if (old?.fetchedOn === localDay()) return old;
  for (const s of SOURCES) {
    try {
      const res = await fetch(s.url, { cache: 'no-cache', signal: AbortSignal.timeout(8000) });
      if (!res.ok) continue;
      const { date, perTwd } = s.read(await res.json());
      const fresh = { date, rates: toTwdRates(perTwd), fetchedOn: localDay() };
      try { localStorage.setItem(KEY, JSON.stringify(fresh)); } catch { /* 無法儲存就下次再抓 */ }
      return fresh;
    } catch { /* 換下一個來源 */ }
  }
  return old;
}
