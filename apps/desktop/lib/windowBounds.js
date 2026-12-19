/* Where the window opens: where it was last time, when that place is still on a screen.

   A saved position can point at a monitor that is no longer connected; the window would then open where nobody can
   see it. So the saved position is used only when a fair piece of the window lies on one of today's screens;
   otherwise the window keeps its size and opens in the middle of the main screen. No Electron here: the screens
   are passed in. */
'use strict';

const DEFAULT_SIZE = Object.freeze({ width: 1280, height: 820 });
const MINIMUM_SIZE = Object.freeze({ width: 360, height: 480 });

const between = (value, low, high) => Math.max(low, Math.min(value, Math.max(low, high)));

function overlap(a, b) {
  return {
    width: Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x),
    height: Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y),
  };
}

/** The options for the new window: { width, height, x?, y?, maximised }; without x and y the window is centred.
 *  `saved` comes from settings.json (or is null); `workAreas` are the usable rectangles of the screens, the main
 *  screen first. */
function initialBounds(saved, workAreas) {
  const areas = Array.isArray(workAreas) ? workAreas.filter((a) => a && a.width > 0 && a.height > 0) : [];
  const main = areas[0] || { width: DEFAULT_SIZE.width, height: DEFAULT_SIZE.height };
  const wanted = saved && Number.isInteger(saved.width) && Number.isInteger(saved.height) ? saved : DEFAULT_SIZE;
  const maximised = Boolean(saved && saved.maximised === true);
  const placed = saved && wanted === saved && Number.isInteger(saved.x) && Number.isInteger(saved.y);
  if (placed) {
    const rect = { x: saved.x, y: saved.y, width: Math.max(MINIMUM_SIZE.width, saved.width), height: Math.max(MINIMUM_SIZE.height, saved.height) };
    // enough of the window to grab its title bar: 120 px across and 60 px down on one screen
    if (areas.some((area) => { const o = overlap(rect, area); return o.width >= 120 && o.height >= 60; })) return { ...rect, maximised };
  }
  return { width: between(wanted.width, MINIMUM_SIZE.width, main.width), height: between(wanted.height, MINIMUM_SIZE.height, main.height), maximised };
}

module.exports = { DEFAULT_SIZE, MINIMUM_SIZE, initialBounds };
