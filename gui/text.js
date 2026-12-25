// The texts of the desktop app's dialogs and menu, in one place so that they can be translated
module.exports = {
    APP: 'Bracify Studio',
    DOCUMENTATION_URL: 'https://github.com/tri-comma/Bracify/blob/main/docs/en/README.md',

    TRY_AGAIN: 'Try again',
    SHOW_LOG: 'Show log',
    QUIT: 'Quit',
    NEW_LIST: 'Start with a new list',
    SKIP: 'Start without it',
    KEEP_RUNNING: 'Keep running',

    START_FAILED: 'Bracify Studio could not start.',
    START_REASONS: {
        write: (p) => `Studio is not allowed to write to its folder: ${p.dataDir}`,
        disk: () => 'The disk is full. Make some free space, then try again.',
        list: (p) => `The project list could not be opened: ${p.list}`,
        screen: () => 'Studio could not open its screen. Restart the computer if this happens again.',
        other: () => 'Something went wrong. See the log for details.'
    },
    LIST_HELP: 'Your project folders are not affected.',
    NEW_LIST_HELP: '"Start with a new list" keeps the damaged file under another name. Your project folders and published sites are not affected. Projects added since the update must be opened again.',

    // problem: { reason, newList } of startProblem()
    startDetail({ reason, newList }, paths) {
        const help = newList ? this.NEW_LIST_HELP : reason === 'list' ? this.LIST_HELP : '';
        return this.START_REASONS[reason](paths) + (help ? `\n\n${help}` : '');
    },

    EARLIER_LIST: 'Studio could not bring over your earlier project list.',
    EARLIER_LIST_DETAIL: (files) => `${files.join('\n')}\n\nThe earlier list has not been changed. If you start without it, Studio tries again next time.`,

    QUIT_PUBLISHING: 'Publishing is still in progress. Quit anyway?',
    QUIT_EXPORTING: 'An export is still in progress. Quit anyway?',

    MENU: { VIEW: 'View', BACK: 'Back', HELP: 'Help', DOCUMENTATION: 'Documentation', SHOW_LOG: 'Show log' }
};
