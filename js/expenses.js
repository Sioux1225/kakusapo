// 経費の明細をまとめる（DOMに依存しない純粋な関数）
// - 1枚の領収書を科目ごとに分けた場合（車検など）は、科目ごとの明細に展開する
// - 委託料から差し引かれた費用（天引き）は、売上の記録から経費の明細を作る
// 集計・帳簿・消費税の計算は、すべてこの明細を使う。

import { businessAmount } from './format.js';

export const monthEnd = (ym) => {
  const [y, m] = String(ym).split('-').map(Number);
  return `${ym}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`;
};

// 1枚の領収書のうち、経費にしない（私用の）分。集計・帳簿・消費税には含めない
export const PRIVATE = 'private';

// 分けた領収書を科目ごとに展開する（分けていなければそのまま）
// 「経費にしない（私用）」の行は除く。行ごとに税率があれば、その税率を使う（8%と10%が混ざったレシート）
export function expandReceipt(r) {
  if (!Array.isArray(r.splits) || r.splits.length < 2) return [r];
  return r.splits.map((s, i) => ({
    ...r,
    id: `${r.id}#${i}`,
    parentId: r.id,
    category: s.category,
    amount: Number(s.amount) || 0,
    taxRate: s.taxRate || r.taxRate,
    taxAmount: null,
    splits: undefined // 展開した明細をもう一度展開しない
  })).filter((x) => x.category !== PRIVATE);
}

// 経費にしない（私用の）金額
export const privateAmount = (r) => (Array.isArray(r.splits) && r.splits.length >= 2
  ? r.splits.filter((s) => s.category === PRIVATE).reduce((t, s) => t + (Number(s.amount) || 0), 0)
  : 0);

// AIが読んだ品目のうち、経費にするもの（checked）から、分ける行を作る
// - 経費にする品目は税率ごとにまとめる（科目は category）
// - 残り（経費にしない品目・値引きなどの差額）は「経費にしない（私用）」の行にする
// - 全部を経費にするときは分けない（空の配列）
export function splitsFromItems(items = [], checked = [], total = 0, category = '') {
  const byRate = new Map();
  let biz = 0;
  items.forEach((it, i) => {
    if (!checked[i]) return;
    const amount = Math.max(0, Math.round(Number(it.amount) || 0));
    if (!amount) return;
    const rate = it.taxRate === '8' ? '8' : '10';
    byRate.set(rate, (byRate.get(rate) || 0) + amount);
    biz += amount;
  });
  const allChecked = items.length > 0 && items.every((_, i) => checked[i]);
  if (allChecked) return [];
  total = Number(total) || 0;
  if (biz > total) {
    // 品目の合計が領収書の金額を超えるとき（読み違いなど）は、超えた分を最後の行から引く
    let over = biz - total;
    for (const rate of [...byRate.keys()].reverse()) {
      const cut = Math.min(over, byRate.get(rate));
      byRate.set(rate, byRate.get(rate) - cut);
      over -= cut;
    }
    biz = total;
  }
  const out = [...byRate].filter(([, a]) => a > 0).map(([rate, amount]) => ({ category, amount, taxRate: rate }));
  if (total - biz > 0) out.push({ category: PRIVATE, amount: total - biz });
  return out;
}

// 売上から差し引かれた金額の合計
export const deductionTotal = (sale) => (sale.deductions || []).reduce((t, d) => t + (Number(d.amount) || 0), 0);

// 委託元が差し引いた消費税（インボイス未登録のため）は、経費ではなく売上の値引きとして扱う
export const DISCOUNT = 'discount';
export const salesDiscount = (sale) => (sale.deductions || []).filter((d) => d.category === DISCOUNT).reduce((t, d) => t + (Number(d.amount) || 0), 0);
// 決算書・消費税の計算に使う売上（値引きを差し引いた金額）
export const netSales = (sale) => (Number(sale.amount) || 0) - salesDiscount(sale);

// 天引きの経費の明細（対象月の末日の経費として扱う）
export function deductionItems(sales = [], ratios = {}) {
  const out = [];
  for (const s of sales) {
    (s.deductions || []).forEach((d, i) => {
      const amount = Number(d.amount) || 0;
      if (!amount || !d.category || d.category === DISCOUNT) return;
      out.push({
        id: `ded-${s.id}-${i}`,
        source: 'deduction',
        saleId: s.id,
        date: monthEnd(s.month),
        vendor: `${s.client || '取引先'}（委託料から天引き）`,
        amount,
        category: d.category,
        businessRatio: d.businessRatio ?? ratios[d.category] ?? 100,
        taxRate: '10',
        taxAmount: null,
        invoiceOk: true, // 委託元の支払通知書をインボイスとして扱う
        paymentMethod: 'deduct',
        status: 'confirmed',
        memo: d.memo || ''
      });
    });
  }
  return out;
}

// 集計に使う経費の明細すべて
export function expenseItems({ receipts = [], sales = [], settings = {} }) {
  return [...receipts.flatMap(expandReceipt), ...deductionItems(sales, settings.ratios || {})];
}

// 分けた金額が合っているか
export function splitsValid(r) {
  if (!Array.isArray(r.splits) || r.splits.length < 2) return true;
  const sum = r.splits.reduce((t, s) => t + (Number(s.amount) || 0), 0);
  return sum === (Number(r.amount) || 0)
    && r.splits.every((s) => s.category && Number(s.amount) > 0)
    && r.splits.some((s) => s.category !== PRIVATE); // 全部を私用にはできない
}

export { businessAmount };
