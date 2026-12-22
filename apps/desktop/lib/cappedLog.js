/* The app's log file: what the local server printed and what the app itself did, kept small.

   The server logs one line or two per request, for as long as the app is open, so the file is capped: when it
   passes its limit it is renamed to <name>.1 (replacing the one before) and a new file starts. At most twice the
   limit is ever on disk. The last lines are also kept in memory, for the error dialog that shows them.
   Writing never throws: a log that cannot be written must not stop the app. No Electron here. */
'use strict';
const fs = require('node:fs');
const path = require('node:path');

class CappedLog {
  /** file: where to write. maxBytes: the size at which the file is put aside. tailLines: how many lines to remember. */
  constructor(file, { maxBytes = 1_000_000, tailLines = 40 } = {}) {
    this.file = file;
    this.maxBytes = maxBytes;
    this.tailLines = tailLines;
    this.lines = [];
    this.count = 0; // complete lines written since the app started
    this.partial = '';
    this.fd = null;
    this.size = 0;
    this.open();
  }

  open() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      this.fd = fs.openSync(this.file, 'a');
      this.size = fs.fstatSync(this.fd).size;
    } catch { this.fd = null; this.size = 0; }
  }

  /** Puts the full file aside as <name>.1 and starts an empty one. */
  rotate() {
    try { if (this.fd !== null) fs.closeSync(this.fd); } catch { /* already closed */ }
    this.fd = null;
    try { fs.rmSync(`${this.file}.1`, { force: true }); fs.renameSync(this.file, `${this.file}.1`); } catch { /* keep writing to the same file */ }
    this.open();
    if (this.size >= this.maxBytes) { try { fs.ftruncateSync(this.fd, 0); this.size = 0; } catch { /* nothing more to try */ } }
  }

  /** Appends text exactly as it came (the server's own output). */
  write(chunk) {
    const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
    if (!text) return;
    const parts = (this.partial + text).split('\n');
    this.partial = parts.pop();
    if (this.partial.length > 4000) this.partial = this.partial.slice(-4000);
    for (const line of parts) {
      if (!line.trim()) continue;
      this.lines.push(line.length > 2000 ? `${line.slice(0, 2000)} ...` : line);
      this.count++;
    }
    if (this.lines.length > this.tailLines) this.lines = this.lines.slice(-this.tailLines);
    if (this.fd === null) return;
    try {
      let bytes = Buffer.from(text, 'utf8');
      if (bytes.length > this.maxBytes) bytes = bytes.subarray(bytes.length - this.maxBytes); // one piece larger than the whole limit: keep its end
      if (this.size > 0 && this.size + bytes.length > this.maxBytes) this.rotate();
      if (this.fd === null) return;
      fs.writeSync(this.fd, bytes);
      this.size += bytes.length;
    } catch { /* a full disk or a vanished folder: the app goes on without a log */ }
  }

  /** Appends one line of the app's own, with the time and a mark that tells it from the server's lines. */
  line(text) {
    this.write(`${new Date().toISOString()} [desktop] ${String(text).replace(/\s*\n\s*/g, ' ')}\n`);
  }

  /** The last lines written, oldest first. */
  tail(count = this.tailLines) {
    const all = this.partial.trim() ? [...this.lines, this.partial] : this.lines;
    return all.slice(-count);
  }

  /** A place in the log, for since(). */
  mark() {
    return this.count;
  }

  /** The lines written after a mark, oldest first, as far as they are still remembered (tailLines at most). */
  since(mark) {
    const newer = Math.max(0, Math.min(this.count - mark, this.lines.length));
    const lines = newer ? this.lines.slice(-newer) : [];
    return this.partial.trim() ? [...lines, this.partial] : lines;
  }

  close() {
    try { if (this.fd !== null) fs.closeSync(this.fd); } catch { /* already closed */ }
    this.fd = null;
  }
}

module.exports = { CappedLog };
