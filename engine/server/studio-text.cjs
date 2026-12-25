// The messages of the project list and the page of a new project (Issue #129), in one place so that they can be translated.

const quoted = (name) => `"${name}"`;

module.exports = {
    UNEXPECTED: 'Something went wrong. See the log (Help > Show log).',
    PREVIEW_FAILED: 'The preview could not start. See the log (Help > Show log).',
    DESKTOP_ONLY: 'This works only in the Studio desktop app.',
    DIALOG_OPEN: 'A window for choosing a folder is already open.',

    CHOOSE_SITE: { title: 'Choose the folder of your site', buttonLabel: 'Open' },
    CHOOSE_PLACE: (name) => ({ title: `Choose where to create ${quoted(name)}`, buttonLabel: 'Create here' }),
    CHOOSE_FOLDER: (name) => ({ title: `Choose the folder of ${quoted(name)}`, buttonLabel: 'Use this folder' }),
    CHOOSE_EXPORT: { title: 'Choose the folder to export to', buttonLabel: 'Choose' },

    FULL_PATH: 'Enter the full path of the folder.',
    NOT_FOUND: 'That folder was not found.',
    STUDIO_FOLDER: 'That folder belongs to Studio. Choose another folder.',
    TOO_WIDE: 'Choose the folder of one site, not your home folder or a whole disk.',
    USED_BY: (name) => `That folder is used by ${quoted(name)}. Remove ${quoted(name)} from the list, then choose the folder again.`,
    INSIDE: (name) => `That place is inside the project ${quoted(name)}. Choose a place outside it.`,
    NOT_ALLOWED: 'Studio is not allowed to write there. Choose another place.',
    DISK_FULL: 'The disk is full. Make some free space, then try again.',

    NAME_EMPTY: 'Enter a name.',
    NAME_CHARACTERS: 'A name cannot contain \\ / : * ? " < > |, or start or end with a dot.',
    NAME_WINDOWS: 'That name cannot be used on Windows. Choose another name.',
    NAME_LONG: 'That name is too long.',
    EXISTS: (name) => `There is already a file or folder named ${quoted(name)} there. Choose another name or place. To use that folder, press "Open project".`,
    POINTS_THERE: (name) => `${quoted(name)} in your list points to that place. Remove it from the list, or choose another name.`,
    PORT: 'Enter a port from 1 to 65535, or leave it empty.',

    STOP_FIRST: 'Stop the preview first, then change the folder.',
    PUBLISHING: (then) => `Publishing is in progress. Wait until it ends, then ${then}.`,
    EXPORTING: (then) => `An export is in progress. Wait until it ends, then ${then}.`,
    THEN_FOLDER: 'change the folder',
    THEN_REMOVE: 'remove the project',

    STARTER_PAGE: `<!DOCTYPE html>
<html lang="en">

<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>My site</title>
    <script src="bracify.js"></script>
</head>

<body>
    <h1>Hello!</h1>
    <p>This is the first page of your site. Open index.html with your editor, change this text, and save it.</p>
</body>

</html>
`
};
