/* Tests of lib/windowBounds.js: the window opens where it was, unless that place is no longer on a screen. */
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULT_SIZE, MINIMUM_SIZE, initialBounds } = require('../lib/windowBounds.js');

const MAIN = { x: 0, y: 0, width: 1920, height: 1080 };
const RIGHT = { x: 1920, y: 0, width: 1280, height: 1024 };

test('nothing saved: the default size, centred (no position given)', () => {
  assert.deepEqual(initialBounds(null, [MAIN]), { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height, maximised: false });
});

test('a small screen makes the window smaller, never below the minimum', () => {
  assert.deepEqual(initialBounds(null, [{ x: 0, y: 0, width: 1024, height: 700 }]), { width: 1024, height: 700, maximised: false });
  assert.deepEqual(initialBounds(null, [{ x: 0, y: 0, width: 300, height: 300 }]), { width: MINIMUM_SIZE.width, height: MINIMUM_SIZE.height, maximised: false });
});

test('a saved place on a screen is used as it is', () => {
  assert.deepEqual(initialBounds({ x: 60, y: 40, width: 1111, height: 777, maximised: false }, [MAIN]), { x: 60, y: 40, width: 1111, height: 777, maximised: false });
  assert.deepEqual(initialBounds({ x: 2000, y: 100, width: 900, height: 700, maximised: true }, [MAIN, RIGHT]), { x: 2000, y: 100, width: 900, height: 700, maximised: true });
});

test('a saved place on a screen that has gone: same size, centred on the main screen', () => {
  assert.deepEqual(initialBounds({ x: 2000, y: 100, width: 900, height: 700, maximised: false }, [MAIN]), { width: 900, height: 700, maximised: false });
  // only a sliver on a screen (100 px across) is not enough to grab the window
  assert.deepEqual(initialBounds({ x: 1820, y: 100, width: 900, height: 700, maximised: false }, [MAIN]), { width: 900, height: 700, maximised: false });
  assert.deepEqual(initialBounds({ x: -880, y: 100, width: 900, height: 700, maximised: false }, [MAIN]), { width: 900, height: 700, maximised: false });
});

test('a saved size below the minimum is raised to it', () => {
  assert.deepEqual(initialBounds({ x: 10, y: 10, width: 200, height: 200, maximised: false }, [MAIN]), { x: 10, y: 10, width: MINIMUM_SIZE.width, height: MINIMUM_SIZE.height, maximised: false });
});

test('no screen known: the default size', () => {
  assert.deepEqual(initialBounds(null, []), { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height, maximised: false });
  assert.deepEqual(initialBounds(null, undefined), { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height, maximised: false });
});
