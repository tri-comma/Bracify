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
        invalid: (l) => `${l}の値が正しくありません。`,
        fileRequired: (l) => `${l}を選んでください。`,
        fileType: (l) => `${l}の種類が正しくありません。`,
        fileSize: (l, n, p) => `${l}は${p.max} MB 以下にしてください。`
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
        invalid: (l) => `${l} has an invalid value.`,
        fileRequired: (l) => `Please choose ${l}.`,
        fileType: (l) => `${l} is not an allowed file type.`,
        fileSize: (l, n, p) => `${l} must be ${p.max} MB or smaller.`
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
        deleteSearch: '検索の条件（_q）では削除できません。',
        notOwn: '対象が見つからないか、自分が登録したものではありません。', // #113
        ownerDelete: '削除するデータの ID だけを指定してください。',
        rate: '送信が多すぎます。しばらくしてから送ってください。',
        tooFast: 'もう一度送ってください。',
        token: 'ページを読み込み直してから送ってください。',
        cap: '受付を停止しています。',
        size: '送信内容が大きすぎます。',
        multipartRequired: 'ファイルを送るフォームには enctype="multipart/form-data" が必要です。',
        tooManyFiles: '1 回の送信で送れるファイルは 5 つまでです。',
        numberTooLarge: '項目名の番号が大きすぎるか、一覧が長すぎるため、保存しませんでした。',
        tooDeep: '項目の入れ子が深すぎるため、保存しませんでした。',
        confirmExpired: '入力内容の有効期限が切れました。もう一度入力してください。',
        passwordList: 'どの行のパスワードを残すか分からないため、保存しませんでした。並べ替え・追加・削除と、内容の変更は、1 つずつ分けて保存してください。変更した行と足した行のパスワードを入れて保存することもできます。',
        internal: '保存できませんでした。時間をおいてもう一度送ってください。',
        // Members (#112, docs/ja/members.md)
        memberWrong: 'メールアドレスかパスワードが違います。',
        memberTooMany: '失敗が続いたため、しばらく受け付けません。15 分ほど待ってください。',
        registerClosed: '会員登録は受け付けていません。',
        memberEmail: 'メールアドレスの形式が正しくありません。',
        memberDuplicate: 'このメールアドレスは登録済みです。',
        memberNameLength: '名前は 1〜50 文字で入力してください。',
        memberNameChars: '名前に使えない文字が入っています。',
        memberPassword: 'パスワードは 8〜1024 文字で入力してください。',
        memberConfirm: '確認用のパスワードが一致しません。',
        memberCurrent: '今のパスワードが違います。',
        memberNeeded: '会員としてログインしてください。',
        memberLogin: '送るには、会員としてログインしてください。',
        memberUnavailable: '今は会員の機能を使えません。サイトの管理者に連絡してください。',
        memberBusy: '混み合っています。少し待ってから、もう一度送ってください。'
    },
    en: {
        adminLogin: 'Log in as the administrator to save this.',
        adminNoPassword: 'Saving is limited to the administrator, and no admin password is set.',
        duplicateId: 'A record with this id already exists.',
        badId: 'The id is not valid.',
        putNoId: 'The id of the record to update is missing.',
        deleteNoFilter: 'The record to delete is not specified.',
        deleteSearch: 'Records cannot be deleted by a search (_q).',
        notOwn: 'It was not found, or you did not create it.',
        ownerDelete: 'Specify only the id of the record to delete.',
        rate: 'Too many submissions. Please wait a while and try again.',
        tooFast: 'Please send the form again.',
        token: 'Please reload the page and send the form again.',
        cap: 'This form is not accepting submissions right now.',
        size: 'The form is too large.',
        multipartRequired: 'A form that sends files needs enctype="multipart/form-data".',
        tooManyFiles: 'A send can include at most 5 files.',
        numberTooLarge: 'Nothing was saved, because a number in a field name is too large or a list is too long.',
        tooDeep: 'Nothing was saved, because the fields are nested too deeply.',
        confirmExpired: 'Your input has expired. Please fill in the form again.',
        passwordList: 'Nothing was saved, because it is not clear which row each password belongs to. Reorder, add, remove and edit rows in separate saves, or enter the passwords of the changed and added rows.',
        internal: 'Could not save. Please try again later.',
        memberWrong: 'The email address or the password is wrong.',
        memberTooMany: 'Too many failed attempts. Please wait about 15 minutes.',
        registerClosed: 'Registration is closed.',
        memberEmail: 'The email address is not valid.',
        memberDuplicate: 'This email address is already registered.',
        memberNameLength: 'The name must be 1 to 50 characters.',
        memberNameChars: 'The name has characters that cannot be used.',
        memberPassword: 'The password must be 8 to 1024 characters.',
        memberConfirm: 'The two passwords do not match.',
        memberCurrent: 'The current password is wrong.',
        memberNeeded: 'Please log in as a member.',
        memberLogin: 'Please log in as a member to send this.',
        memberUnavailable: 'Members are not available right now. Please contact the administrator of this site.',
        memberBusy: 'The site is busy. Please wait a moment and try again.'
    }
};

const pick = (table, l) => table[l === 'ja' ? 'ja' : 'en'];

// validation(lang, code, label, params): the label is inserted literally
const validation = (l, code, label, params) => {
    const t = pick(VALIDATION, l);
    const fn = Object.prototype.hasOwnProperty.call(t, code) ? t[code] : t.invalid;
    return fn(String(label), params && params.n !== undefined ? params.n : '', params || {});
};

const refusal = (l, key) => {
    const t = pick(REFUSALS, l);
    return Object.prototype.hasOwnProperty.call(t, key) ? t[key] : t.internal;
};

// The summary: Japanese as it is, English with spaces
const join = (l, list) => list.join(l === 'ja' ? '' : ' ');

module.exports = { lang, validation, refusal, join };
