/* What the local server printed, made readable for the error dialog.

   The log file keeps everything, but most of it is one JSON line per request, which tells a person nothing. The
   dialog shows the lines that can: the server's own start-up lines ([bioptime-start], [bioptime-api]), the first
   line of an error, warnings and errors of the request log, and the app's own lines. Stack frames and the property
   lists Node prints under an error are left out.

   explainEnd() turns the few endings a person can do something about into a plain sentence. A port that another
   program took is the main one: today the server reports it as Node's raw error (EADDRINUSE, after it has prepared
   its data); a later server says it in one line ("... port 3817 on 127.0.0.1 is already in use"). Both are read.
   No Electron here. */
'use strict';

const LONGEST = 300;
const OWN_LINE = /^\d{4}-\d\d-\d\dT[\d:.]+Z (\[desktop\] .*)$/;

function shorten(text) {
  return text.length > LONGEST ? `${text.slice(0, LONGEST)} ...` : text;
}

/** One line of the log as the dialog shows it, or null when it is left out. */
function readableLine(line) {
  const text = String(line).replace(/\s+$/, '');
  if (!text.trim()) return null;
  if (/^\s/.test(text)) return null; // a stack frame ("    at ...") or a property of an error object
  if (text === '{' || text === '}') return null;
  if (text.startsWith('{"level":')) {
    let entry = null;
    try { entry = JSON.parse(text); } catch { return shorten(text); }
    // the request log: 30 is an ordinary request, 40 a warning, 50 and more an error
    if (!entry || typeof entry.level !== 'number' || entry.level < 40) return null;
    const error = entry.err && typeof entry.err.message === 'string' ? `: ${entry.err.message}` : '';
    return shorten(`server ${entry.level >= 50 ? 'error' : 'warning'}: ${entry.msg || ''}${error}`);
  }
  const own = OWN_LINE.exec(text);
  return shorten(own ? own[1] : text);
}

/** The last `count` readable lines, oldest first. */
function readableLines(lines, count = 10) {
  return lines.map(readableLine).filter((line) => line !== null).slice(-count);
}

/** A sentence for an ending the person can act on, or null. port: the port the server was given. */
function explainEnd(lines, { port, dataDir }) {
  const text = lines.join('\n');
  if (/EADDRINUSE|already in use/i.test(text)) {
    return `Another program took port ${port} on this computer just as the demo was starting. Try again picks a free port.`;
  }
  if (/ENOSPC|no space left on device/i.test(text)) {
    return 'The disk is full, so the demo cannot write its data. Make some room, then try again.';
  }
  if (/EACCES|EPERM|EROFS|read-only file system|permission denied/i.test(text)) {
    return `The demo may not write to its data folder (${dataDir}). Check that this folder can be written to, or use Reset demo data.`;
  }
  return null;
}

module.exports = { readableLine, readableLines, explainEnd };
