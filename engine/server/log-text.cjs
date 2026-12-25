// A value from outside (a visitor, a file name) as part of one line of the log: control characters, which could start a line of
// their own, are written as an escape.
const logText = (text) => String(text).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

module.exports = { logText };
