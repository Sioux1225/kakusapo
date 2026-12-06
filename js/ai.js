// AIで領収書を読み取る（Claude API）。自分用：APIキーは利用者が設定画面で入力し、このスマホの中だけに保存する。
// 画像はAnthropic社のサーバーに送られる（設定でオンにしたときだけ）。
// 失敗したときは、呼び出し側でスマホの中の読み取り（Tesseract）に切り替える。

import { CATEGORIES } from './categories.js';

export const API_URL = 'https://api.anthropic.com/v1/messages';
export const API_VERSION = '2026-10-21';

export const AI_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Haiku 5.5（おすすめ・1枚 約0.1円）' },
  { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5（より正確・1枚 約1.5円）' },
  { id: 'claude-opus-5-5', label: 'Opus 5.5（最も正確・1枚 約3円）' }
];
export const DEFAULT_MODEL = AI_MODELS[0].id;

export const aiReady = (settings = {}) => Boolean(settings.ai && settings.ai.enabled && settings.ai.key);

const CATEGORY_IDS = CATEGORIES.map((c) => c.id);

export const RECEIPT_SCHEMA = {
  type: 'object',
  properties: {
    date: { type: 'string', description: '日付（YYYY-MM-DD）。読めなければ空文字' },
    vendor: { type: 'string', description: '店名・会社名（支店名があれば含める）' },
    total: { type: 'integer', description: '支払った合計金額（税込・円）' },
    taxRate: { type: 'string', enum: ['10', '8', 'mixed', 'unknown'] },
    taxAmount: { type: 'integer', description: '消費税額の合計（円）。書かれていなければ0' },
    invoiceNo: { type: 'string', description: 'インボイス登録番号（T＋13桁）。なければ空文字' },
    phone: { type: 'string', description: '店の電話番号。なければ空文字' },
    category: { type: 'string', enum: [...CATEGORY_IDS, ''] },
    items: {
      type: 'array',
      description: '品目。1行ずつ',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          amount: { type: 'integer', description: 'その品目の税込金額（値引きがあれば差し引いた後）' },
          taxRate: { type: 'string', enum: ['10', '8'] }
        },
        required: ['name', 'amount', 'taxRate'],
        additionalProperties: false
      }
    }
  },
  required: ['date', 'vendor', 'total', 'taxRate', 'taxAmount', 'invoiceNo', 'phone', 'category', 'items'],
  additionalProperties: false
};

const PROMPT = `この画像は日本の領収書またはレシートです。軽貨物ドライバー（個人事業主）の確定申告用に、内容を読み取ってください。
- date：発行日をYYYY-MM-DDで。和暦（令和）は西暦に直す。
- vendor：店名・会社名。ロゴの文字も読む。
- total：実際に支払った合計金額（税込）。お預かり・お釣りではない。
- taxRate：すべて10%なら"10"、すべて8%（軽減税率・食品）なら"8"、両方あれば"mixed"、わからなければ"unknown"。
- items：品目を1行ずつ。amountは税込の金額にする（外税のレシートは税額を足す）。値引きはその品目から差し引く。品目が読めないとき（ガソリンスタンドの1行だけの領収書など）は、内容がわかる1行にする。
- category：経費の科目を次から1つ。fuel=ガソリン・軽油などの燃料、travel=高速・ETC・駐車場・電車、repair=オイル交換・タイヤ・整備・車検、insurance=保険、taxes=税金・印紙、comm=携帯・通信、rent=月極駐車場・家賃、supplies=備品・日用品・文房具、lease=リース、packing=梱包資材・送料、utilities=電気ガス水道、entertainment=接待・贈答、ads=名刺・広告、outsourcing=外注、fees=手数料、training=講習・本、welfare=福利厚生、misc=その他。判断できなければ空文字。
読めない項目は、空文字または0にしてください。推測で埋めないでください。`;

// 送る内容（画像はbase64のJPEG）
export function buildRequest(base64Jpeg, model = DEFAULT_MODEL) {
  return {
    model,
    max_tokens: 4000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: RECEIPT_SCHEMA } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: base64Jpeg } },
        { type: 'text', text: PROMPT }
      ]
    }]
  };
}

const digits = (s) => String(s || '').normalize('NFKC').replace(/[^\d]/g, '');
const int = (v) => Math.max(0, Math.round(Number(v) || 0));

// 返ってきた内容を、アプリで使う形にそろえる
export function normalizeResult(raw = {}) {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(raw.date || '') ? raw.date : '';
  const inv = String(raw.invoiceNo || '').normalize('NFKC').toUpperCase().replace(/[^T\d]/g, '');
  const items = (Array.isArray(raw.items) ? raw.items : [])
    .map((it) => ({ name: String(it.name || '').trim(), amount: int(it.amount), taxRate: it.taxRate === '8' ? '8' : '10' }))
    .filter((it) => it.name && it.amount > 0);
  let total = int(raw.total);
  const itemSum = items.reduce((t, it) => t + it.amount, 0);
  if (!total && itemSum) total = itemSum;
  return {
    date,
    vendor: String(raw.vendor || '').trim(),
    amount: total,
    taxRate: ['10', '8', 'mixed', 'unknown'].includes(raw.taxRate) ? raw.taxRate : 'unknown',
    taxAmount: int(raw.taxAmount) || null,
    invoiceNo: /^T\d{13}$/.test(inv) ? inv : '',
    phone: digits(raw.phone),
    category: CATEGORY_IDS.includes(raw.category) ? raw.category : '',
    items
  };
}

// エラーの内容を、利用者にわかる言葉にする
export function errorMessage(status, body = {}) {
  const type = body && body.error && body.error.type;
  const msg = String((body && body.error && body.error.message) || '');
  if (status === 401 || type === 'authentication_error') return 'APIキーが正しくないか、期限が切れています。設定でAPIキーを入れ直してください';
  if (/credit balance|billing/i.test(msg)) return 'Claude APIのクレジット残高が足りません。Anthropic Consoleでクレジットを追加してください';
  if (status === 403 || type === 'permission_error') return 'このAPIキーでは使えません。Anthropic Consoleでキーの権限を確認してください';
  if (status === 404 || type === 'not_found_error') return '選んだAIのモデルが使えません。設定で別のモデルを選んでください';
  if (status === 429 || type === 'rate_limit_error') return 'AIの利用が集中しています。少し待ってからもう一度お試しください';
  if (status === 529 || type === 'overloaded_error' || status >= 500) return 'AIのサーバーが混み合っています。少し待ってからもう一度お試しください';
  if (status === 413) return '画像が大きすぎます';
  return `AIで読み取れませんでした（${status || '通信エラー'}）`;
}

export class AiError extends Error {
  constructor(message, { fatal = false } = {}) {
    super(message);
    this.fatal = fatal; // キーの間違い・残高不足など、次の領収書でも同じ失敗をするもの
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).replace(/^data:[^,]*,/, ''));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

// 画像（JPEGのBlob）を送って、読み取った内容を返す
export async function readReceiptWithAi(jpegBlob, { key, model } = {}) {
  if (!key) throw new AiError('APIキーが設定されていません', { fatal: true });
  if (typeof navigator !== 'undefined' && navigator.onLine === false) throw new AiError('インターネットにつながっていません');
  const body = buildRequest(await blobToBase64(jpegBlob), model || DEFAULT_MODEL);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 60000);
  let res;
  try {
    res = await fetch(API_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': key,
        'anthropic-version': API_VERSION,
        'anthropic-dangerous-direct-browser-access': 'true'
      },
      body: JSON.stringify(body),
      signal: ctrl.signal
    });
  } catch (e) {
    throw new AiError(e && e.name === 'AbortError' ? 'AIの応答に時間がかかりすぎました' : 'AIに接続できませんでした（通信エラー）');
  } finally {
    clearTimeout(timer);
  }
  let json = {};
  try { json = await res.json(); } catch { /* 本文なし */ }
  if (!res.ok) {
    const fatal = res.status === 401 || res.status === 403 || res.status === 404 || /credit balance|billing/i.test(String(json.error && json.error.message));
    throw new AiError(errorMessage(res.status, json), { fatal });
  }
  if (json.stop_reason === 'refusal') throw new AiError('AIがこの画像を読み取れませんでした');
  if (json.stop_reason === 'max_tokens') throw new AiError('品目が多すぎて読み切れませんでした');
  const text = (json.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  let raw;
  try { raw = JSON.parse(text); } catch { throw new AiError('AIの回答を読み取れませんでした'); }
  return { ...normalizeResult(raw), model: json.model || model, usage: json.usage || null };
}
