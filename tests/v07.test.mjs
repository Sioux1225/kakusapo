import test from 'node:test';
import assert from 'node:assert/strict';
import { expandReceipt, splitsValid, splitsFromItems, privateAmount, PRIVATE } from '../js/expenses.js';
import { buildJournal } from '../js/journal.js';
import { compareMethods, receiptInputTax } from '../js/ctax.js';
import { buildRequest, normalizeResult, errorMessage, aiReady, RECEIPT_SCHEMA } from '../js/ai.js';

test('私用の行は経費・帳簿・消費税に入らない（案A）', () => {
  const r = { id: 'p', date: '2026-06-01', vendor: 'ホームセンター', amount: 5000, businessRatio: 100, category: 'supplies',
    taxRate: '10', invoiceNo: 'T1234567890123',
    splits: [{ category: 'supplies', amount: 3000 }, { category: PRIVATE, amount: 2000 }] };
  assert.ok(splitsValid(r));
  const items = expandReceipt(r);
  assert.deepEqual(items.map((x) => [x.category, x.amount]), [['supplies', 3000]]);
  assert.equal(privateAmount(r), 2000);
  const j = buildJournal({ year: 2026, receipts: [r], settings: {} });
  assert.deepEqual(j.map((e) => [e.dr, e.amount]), [['消耗品費', 3000]]);
  const c = compareMethods({ year: 2026, receipts: [r], sales: [], settings: {} });
  assert.ok(c);
  // 全部を私用にはできない
  assert.ok(!splitsValid({ amount: 5000, splits: [{ category: PRIVATE, amount: 3000 }, { category: PRIVATE, amount: 2000 }] }));
});

test('品目のチェックから分ける行を作る（案B）', () => {
  const items = [
    { name: 'エンジンオイル', amount: 3300, taxRate: '10' },
    { name: 'お茶', amount: 162, taxRate: '8' },
    { name: '軍手', amount: 550, taxRate: '10' },
    { name: 'おにぎり', amount: 216, taxRate: '8' }
  ];
  const total = 4228;
  // 全部経費なら分けない
  assert.deepEqual(splitsFromItems(items, [true, true, true, true], total, 'repair'), []);
  // 食品だけ私用
  const s = splitsFromItems(items, [true, false, true, false], total, 'repair');
  assert.deepEqual(s, [{ category: 'repair', amount: 3850, taxRate: '10' }, { category: PRIVATE, amount: 378 }]);
  assert.ok(splitsValid({ amount: total, splits: s }));
  // 8%の品目を経費にしたときは、税率ごとに行を分ける
  const s2 = splitsFromItems(items, [true, true, false, false], total, 'supplies');
  assert.deepEqual(s2, [
    { category: 'supplies', amount: 3300, taxRate: '10' },
    { category: 'supplies', amount: 162, taxRate: '8' },
    { category: PRIVATE, amount: 766 }
  ]);
  const ex = expandReceipt({ id: 'x', amount: total, taxRate: 'mixed', splits: s2 });
  assert.deepEqual(ex.map((x) => x.taxRate), ['10', '8']);
  assert.equal(receiptInputTax({ ...ex[1], date: '2026-06-01', invoiceNo: 'T1234567890123' }), 12); // 162×8/108
  // 品目の合計が金額を超えるときは金額に合わせる
  const s3 = splitsFromItems([{ name: 'a', amount: 1200, taxRate: '10' }, { name: 'b', amount: 100, taxRate: '10' }], [true, false], 1000, 'misc');
  assert.deepEqual(s3, [{ category: 'misc', amount: 1000, taxRate: '10' }]);
});

test('AIへの依頼の形', () => {
  const req = buildRequest('QUJD', 'claude-haiku-5-5');
  assert.equal(req.model, 'claude-haiku-5-5');
  assert.equal(req.output_config.format.type, 'json_schema');
  assert.equal(req.output_config.effort, 'low');
  assert.equal(req.messages[0].content[0].source.media_type, 'image/jpeg');
  assert.ok(!('temperature' in req) && !('thinking' in req));
  // スキーマのすべての項目が required になっている
  assert.deepEqual([...RECEIPT_SCHEMA.required].sort(), Object.keys(RECEIPT_SCHEMA.properties).sort());
  assert.ok(RECEIPT_SCHEMA.properties.category.enum.includes('fuel'));
  assert.ok(!aiReady({}));
  assert.ok(!aiReady({ ai: { enabled: true, key: '' } }));
  assert.ok(aiReady({ ai: { enabled: true, key: 'k' } }));
});

test('AIの回答をそろえる', () => {
  const r = normalizeResult({
    date: '2026-07-03', vendor: ' ENEOS 港北SS ', total: 0, taxRate: '10', taxAmount: 0,
    invoiceNo: 'Ｔ１２３４５６７８９０１２３', phone: '045-123-4567', category: 'fuel',
    items: [{ name: 'レギュラー', amount: 5500, taxRate: '10' }, { name: '', amount: 10, taxRate: '10' }]
  });
  assert.equal(r.vendor, 'ENEOS 港北SS');
  assert.equal(r.amount, 5500); // 合計が読めないときは品目の合計
  assert.equal(r.taxAmount, null);
  assert.equal(r.invoiceNo, 'T1234567890123');
  assert.equal(r.phone, '0451234567');
  assert.equal(r.items.length, 1);
  const bad = normalizeResult({ date: '令和8年', category: 'food', taxRate: 'x', items: null });
  assert.equal(bad.date, '');
  assert.equal(bad.category, '');
  assert.equal(bad.taxRate, 'unknown');
});

test('AIのエラーを日本語にする', () => {
  assert.match(errorMessage(401, { error: { type: 'authentication_error' } }), /APIキー/);
  assert.match(errorMessage(400, { error: { type: 'invalid_request_error', message: 'Your credit balance is too low' } }), /クレジット/);
  assert.match(errorMessage(429, {}), /集中/);
  assert.match(errorMessage(529, {}), /混み合/);
});
