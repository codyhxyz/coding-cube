// What a plain shell has printed, kept so a second device can be shown it. Text collects
// in blocks and leaves a whole block at a time, so a chunk costs its own length rather
// than a copy of everything before it.

export const HISTORY_LIMIT = 1_000_000;
const BLOCK_SIZE = 64 * 1024;
const LONGEST_CARRY = 4096;

// An escape sequence that has reached its end: CSI, then the string kinds (OSC, DCS, PM,
// APC, SOS), then the short ones. An ESC inside any of them starts a new sequence, so only
// the last ESC in a text can still be open.
const FINISHED = /^\x1b(?:\[[^@-~]*[@-~]|[\]PX^_][^\x07\x18\x1a\x9c]*[\x07\x18\x1a\x9c]|[ -/]+[0-~]|[0-OQ-WYZ\\`-~])/;

export class TerminalHistory {
  #blocks = [];
  // The newest chunks, joined into a block once there is a block's worth. Appending to a
  // string instead leaves V8 a tree of every chunk: 190 MB for six histories typed out a
  // character at a time, against 13.
  #recent = [];
  #recentLength = 0;
  #length = 0;

  push(chunk) {
    this.#recent.push(chunk);
    this.#recentLength += chunk.length;
    this.#length += chunk.length;
    if (this.#recentLength < BLOCK_SIZE) return;
    this.#blocks.push(this.#recent.join(''));
    this.#recent = [];
    this.#recentLength = 0;
    while (this.#length > HISTORY_LIMIT && this.#blocks.length > 1) this.#dropOldest();
  }

  toString() {
    return this.#blocks.join('') + this.#recent.join('');
  }

  // A replay has to begin between sequences, or the rest of one is printed as text. A
  // sequence the cut lands in moves to the next block whole. One too long to be anything
  // but a string's payload keeps only its opening, so an unterminated string cannot grow.
  // Characters need no such care: node-pty decodes before it emits, so none is ever split.
  #dropOldest() {
    const dropped = this.#blocks.shift();
    this.#length -= dropped.length;
    const start = dropped.lastIndexOf('\x1b');
    if (start < 0) return;
    const open = dropped.slice(start);
    if (FINISHED.test(open)) return;
    const carried = open.length > LONGEST_CARRY ? open.slice(0, 2) : open;
    this.#blocks[0] = carried + this.#blocks[0];
    this.#length += carried.length;
  }
}
