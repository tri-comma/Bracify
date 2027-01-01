// Texts of refused Data API writes (#120, docs/ja/data-api.md 「入力エラーの表示」)

// (those that local mode shows too are in engine.cjs)
const { forms } = require('../lib/engine.cjs');
const { lang, validation, join } = forms;

const REFUSALS = {
    ja: {
        ...forms.REFUSALS.ja,
        adminLogin: '保存するには管理者としてログインしてください。',
        adminNoPassword: '保存できるのは管理者だけですが、管理者パスワードが設定されていません。',
        notOwn: '対象が見つからないか、自分が登録したものではありません。', // #113
        ownerDelete: '削除するデータの ID だけを指定してください。',
        notFound: '対象が見つかりません。', // #109
        changed: 'ほかの人が先に変更しました。ページを開き直してから、もう一度送ってください。',
        rate: '送信が多すぎます。しばらくしてから送ってください。',
        tooFast: 'もう一度送ってください。',
        token: 'ページを読み込み直してから送ってください。',
        cap: '受付を停止しています。',
        tooManyFiles: '1 回の送信で送れるファイルは 5 つまでです。',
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
        ...forms.REFUSALS.en,
        adminLogin: 'Log in as the administrator to save this.',
        adminNoPassword: 'Saving is limited to the administrator, and no admin password is set.',
        notOwn: 'It was not found, or you did not create it.',
        ownerDelete: 'Specify only the id of the record to delete.',
        notFound: 'It was not found.',
        changed: 'Somebody else changed this first. Reopen the page and send it again.',
        rate: 'Too many submissions. Please wait a while and try again.',
        tooFast: 'Please send the form again.',
        token: 'Please reload the page and send the form again.',
        cap: 'This form is not accepting submissions right now.',
        tooManyFiles: 'A send can include at most 5 files.',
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

const refusal = (l, key) => {
    const t = REFUSALS[l === 'ja' ? 'ja' : 'en'];
    return Object.prototype.hasOwnProperty.call(t, key) ? t[key] : t.internal;
};

module.exports = { lang, validation, refusal, join };
