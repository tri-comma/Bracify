import { test } from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';

// Issue #120: the texts of refused Data API writes (docs/ja/data-api.md 「入力エラーの表示」, both message tables).
// Unit tests of engine/server/messages.cjs (internal design: brief120.md):
//   lang(htmlLang)                      'ja' when the value starts with "ja" (case-insensitive), else 'en'
//   validation(lang, code, label, params)  the validation table; {label} / {項目名} and {n} (params.n) are substituted
//   refusal(lang, key)                  the table of refusals that are not validation errors
//   join(lang, messages)                the summary: '' for ja, ' ' for en
// The texts below are copied from the docs tables, character by character.

const require = createRequire(import.meta.url);
const messages = require('../../server/messages.cjs');

const L = '書名';
const E = 'Title';

// code, params, ja, en
const VALIDATION = [
    ['required', {}, '書名は必須です。', 'Title is required.'],
    ['maxlength', { n: 80 }, '書名は80文字以内で入力してください。', 'Title must be at most 80 characters.'],
    ['minlength', { n: 8 }, '書名は8文字以上で入力してください。', 'Title must be at least 8 characters.'],
    ['number', {}, '書名は数値で入力してください。', 'Title must be a number.'],
    ['min', { n: 1000 }, '書名は1000以上にしてください。', 'Title must be at least 1000.'],
    ['max', { n: 2100 }, '書名は2100以下にしてください。', 'Title must be at most 2100.'],
    ['email', {}, '書名の形式が正しくありません。', 'Title must be a valid email address.'],
    ['date', {}, '書名は日付（YYYY-MM-DD）で入力してください。', 'Title must be a date (YYYY-MM-DD).'],
    ['pattern', {}, '書名の形式が正しくありません。', 'Title is not in the expected format.'],
    ['choice', {}, '書名は選択肢から選んでください。', 'Title must be one of the choices.'],
    ['invalid', {}, '書名の値が正しくありません。', 'Title has an invalid value.']
];

// key, ja, en
const REFUSALS = [
    ['adminLogin', '保存するには管理者としてログインしてください。', 'Log in as the administrator to save this.'],
    ['adminNoPassword', '保存できるのは管理者だけですが、管理者パスワードが設定されていません。', 'Saving is limited to the administrator, and no admin password is set.'],
    ['duplicateId', '同じ ID のデータがすでにあります。', 'A record with this id already exists.'],
    ['badId', 'ID の値が正しくありません。', 'The id is not valid.'],
    ['putNoId', '更新するデータの ID がありません。', 'The id of the record to update is missing.'],
    ['deleteNoFilter', '削除するデータの条件がありません。', 'The record to delete is not specified.'],
    ['rate', '送信が多すぎます。しばらくしてから送ってください。', 'Too many submissions. Please wait a while and try again.'],
    ['tooFast', 'もう一度送ってください。', 'Please send the form again.'],
    ['token', 'ページを読み込み直してから送ってください。', 'Please reload the page and send the form again.'],
    ['cap', '受付を停止しています。', 'This form is not accepting submissions right now.'],
    ['size', '送信内容が大きすぎます。', 'The form is too large.'],
    ['numberTooLarge', '項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。', 'Nothing was saved, because a number in a field name is too large or a list is too long.'],
    ['tooDeep', '項目の入れ子が深すぎるため、保存しませんでした。', 'Nothing was saved, because the fields are nested too deeply.'],
    ['internal', '保存できませんでした。時間をおいてもう一度送ってください。', 'Could not save. Please try again later.']
];

test('lang(): "ja" for a value starting with ja (any case, with a region), otherwise "en"', () => {
    for (const v of ['ja', 'JA', 'Ja', 'ja-JP', 'ja-jp', 'JA-JP']) assert.strictEqual(messages.lang(v), 'ja', String(v));
    for (const v of ['en', 'en-US', 'EN', 'fr', 'de-DE', 'zh-CN', '', undefined, null, 'xja']) assert.strictEqual(messages.lang(v), 'en', String(v));
});

for (const [code, params, ja, en] of VALIDATION) {
    test(`validation "${code}": Japanese and English texts are exactly the docs table`, () => {
        assert.strictEqual(messages.validation('ja', code, L, params), ja);
        assert.strictEqual(messages.validation('en', code, E, params), en);
    });
}

test('validation: every code of the table is covered here (no code was forgotten)', () => {
    assert.deepStrictEqual(VALIDATION.map(v => v[0]),
        ['required', 'maxlength', 'minlength', 'number', 'min', 'max', 'email', 'date', 'pattern', 'choice', 'invalid']);
});

test('validation: the label is the field label (or name) and appears once; the number comes from params.n', () => {
    assert.strictEqual(messages.validation('en', 'maxlength', 'meta.isbn', { n: 5 }), 'meta.isbn must be at most 5 characters.');
    assert.strictEqual(messages.validation('ja', 'min', 'year', { n: 0 }), 'yearは0以上にしてください。', 'n = 0 is printed, not dropped');
    assert.strictEqual(messages.validation('en', 'max', 'x', { n: -3.5 }), 'x must be at most -3.5.');
});

test('validation: replacement patterns in a label are literal text ($&, $1, $$)', () => {
    assert.strictEqual(messages.validation('en', 'required', 'a$&b', {}), 'a$&b is required.');
    assert.strictEqual(messages.validation('ja', 'required', '$1$$', {}), '$1$$は必須です。');
});

test('validation: an unknown language falls back to English', () => {
    assert.strictEqual(messages.validation('fr', 'required', 'Title', {}), 'Title is required.');
});

for (const [key, ja, en] of REFUSALS) {
    test(`refusal "${key}": Japanese and English texts are exactly the docs table`, () => {
        assert.strictEqual(messages.refusal('ja', key), ja);
        assert.strictEqual(messages.refusal('en', key), en);
    });
}

test('refusal: every key of the table is covered here', () => {
    assert.deepStrictEqual(REFUSALS.map(r => r[0]),
        ['adminLogin', 'adminNoPassword', 'duplicateId', 'badId', 'putNoId', 'deleteNoFilter', 'rate', 'tooFast', 'token', 'cap', 'size', 'numberTooLarge', 'tooDeep', 'internal']);
});

test('join(): Japanese messages are joined as they are, English ones with a space', () => {
    assert.strictEqual(messages.join('ja', ['書名は必須です。', '著者は必須です。']), '書名は必須です。著者は必須です。');
    assert.strictEqual(messages.join('en', ['Title is required.', 'Author is required.']), 'Title is required. Author is required.');
    assert.strictEqual(messages.join('en', ['Only one.']), 'Only one.');
    assert.strictEqual(messages.join('ja', ['だけ。']), 'だけ。');
    assert.strictEqual(messages.join('ja', []), '');
    assert.strictEqual(messages.join('en', []), '');
});
