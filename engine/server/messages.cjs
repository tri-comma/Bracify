// Texts of refused Data API writes (#120, docs/ja/data-api.md 「入力エラーの表示」)

// 'ja' when the <html lang> starts with "ja" (any case), else 'en'
const lang = (htmlLang) => (typeof htmlLang === 'string' && /^ja/i.test(htmlLang.trim())) ? 'ja' : 'en';

const VALIDATION = {
    ja: {
        required: (l) => `${l}は必須です。`,
        maxlength: (l, n) => `${l}は${n}文字以内で入力してください。`,
        minlength: (l, n) => `${l}は${n}文字以上で入力してください。`,
        number: (l) => `${l}は数値で入力してください。`,
        min: (l, n) => `${l}は${n}以上にしてください。`,
        max: (l, n) => `${l}は${n}以下にしてください。`,
        email: (l) => `${l}の形式が正しくありません。`,
        date: (l) => `${l}は日付（YYYY-MM-DD）で入力してください。`,
        pattern: (l) => `${l}の形式が正しくありません。`,
        choice: (l) => `${l}は選択肢から選んでください。`,
        invalid: (l) => `${l}の値が正しくありません。`
    },
    en: {
        required: (l) => `${l} is required.`,
        maxlength: (l, n) => `${l} must be at most ${n} characters.`,
        minlength: (l, n) => `${l} must be at least ${n} characters.`,
        number: (l) => `${l} must be a number.`,
        min: (l, n) => `${l} must be at least ${n}.`,
        max: (l, n) => `${l} must be at most ${n}.`,
        email: (l) => `${l} must be a valid email address.`,
        date: (l) => `${l} must be a date (YYYY-MM-DD).`,
        pattern: (l) => `${l} is not in the expected format.`,
        choice: (l) => `${l} must be one of the choices.`,
        invalid: (l) => `${l} has an invalid value.`
    }
};

const REFUSALS = {
    ja: {
        adminLogin: '保存するには管理者としてログインしてください。',
        adminNoPassword: '保存できるのは管理者だけですが、管理者パスワードが設定されていません。',
        duplicateId: '同じ ID のデータがすでにあります。',
        badId: 'ID の値が正しくありません。',
        putNoId: '更新するデータの ID がありません。',
        deleteNoFilter: '削除するデータの条件がありません。',
        rate: '送信が多すぎます。しばらくしてから送ってください。',
        tooFast: 'もう一度送ってください。',
        token: 'ページを読み込み直してから送ってください。',
        cap: '受付を停止しています。',
        size: '送信内容が大きすぎます。',
        internal: '保存できませんでした。時間をおいてもう一度送ってください。'
    },
    en: {
        adminLogin: 'Log in as the administrator to save this.',
        adminNoPassword: 'Saving is limited to the administrator, and no admin password is set.',
        duplicateId: 'A record with this id already exists.',
        badId: 'The id is not valid.',
        putNoId: 'The id of the record to update is missing.',
        deleteNoFilter: 'The record to delete is not specified.',
        rate: 'Too many submissions. Please wait a while and try again.',
        tooFast: 'Please send the form again.',
        token: 'Please reload the page and send the form again.',
        cap: 'This form is not accepting submissions right now.',
        size: 'The form is too large.',
        internal: 'Could not save. Please try again later.'
    }
};

const pick = (table, l) => table[l === 'ja' ? 'ja' : 'en'];

// validation(lang, code, label, params): the label is inserted literally
const validation = (l, code, label, params) => {
    const t = pick(VALIDATION, l);
    const fn = Object.prototype.hasOwnProperty.call(t, code) ? t[code] : t.invalid;
    return fn(String(label), params && params.n !== undefined ? params.n : '');
};

const refusal = (l, key) => {
    const t = pick(REFUSALS, l);
    return Object.prototype.hasOwnProperty.call(t, key) ? t[key] : t.internal;
};

// The summary: Japanese as it is, English with spaces
const join = (l, list) => list.join(l === 'ja' ? '' : ' ');

module.exports = { lang, validation, refusal, join };
