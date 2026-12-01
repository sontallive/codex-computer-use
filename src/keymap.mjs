const MODIFIER_ALIASES = new Map([
  ["cmd", "super"],
  ["command", "super"],
  ["meta", "super"],
  ["win", "super"],
  ["super", "super"],
  ["ctrl", "ctrl"],
  ["control", "ctrl"],
  ["alt", "alt"],
  ["opt", "alt"],
  ["option", "alt"],
  ["shift", "Shift"],
]);

const KEY_ALIASES = new Map([
  ["enter", "Return"],
  ["return", "Return"],
  ["esc", "Escape"],
  ["escape", "Escape"],
  ["tab", "Tab"],
  ["space", "space"],
  ["spacebar", "space"],
  ["backspace", "BackSpace"],
  ["bksp", "BackSpace"],
  ["delete", "Delete"],
  ["del", "Delete"],
  ["up", "Up"],
  ["arrowup", "Up"],
  ["down", "Down"],
  ["arrowdown", "Down"],
  ["left", "Left"],
  ["arrowleft", "Left"],
  ["right", "Right"],
  ["arrowright", "Right"],
  ["home", "Home"],
  ["end", "End"],
  ["pageup", "Page_Up"],
  ["pgup", "Page_Up"],
  ["pagedown", "Page_Down"],
  ["pgdn", "Page_Down"],
  ["plus", "plus"],
  ["minus", "minus"],
  ["equal", "equal"],
  ["equals", "equal"],
  ["comma", "comma"],
  ["period", "period"],
  ["dot", "period"],
  ["slash", "slash"],
  ["backslash", "backslash"],
]);

const PUNCTUATION_MAP = new Map([
  [" ", "space"],
  [".", "period"],
  [",", "comma"],
  ["/", "slash"],
  ["\\", "backslash"],
  ["-", "minus"],
  ["=", "equal"],
  [";", "semicolon"],
  ["'", "apostrophe"],
  ["`", "grave"],
  ["[", "bracketleft"],
  ["]", "bracketright"],
]);

/**
 * Normalizes human/agent key chords (e.g. "cmd+shift+p", "opt+left", "enter")
 * into the X11/xdotool keysym chord syntax expected by `@oai/sky`.
 */
export function normalizeKeyChord(rawKey) {
  if (typeof rawKey !== "string" || !rawKey.trim()) {
    throw new Error("Key chord must be a non-empty string (e.g. 'Return', 'cmd+c', 'shift+Tab').");
  }

  const trimmed = rawKey.trim();
  if (trimmed === "+") return "plus";

  const parts = trimmed
    .split("+")
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) {
    throw new Error(`Invalid key chord: "${rawKey}"`);
  }

  return parts
    .map((part, idx) => {
      const lower = part.toLowerCase();
      const isLast = idx === parts.length - 1;

      if (!isLast && MODIFIER_ALIASES.has(lower)) {
        return MODIFIER_ALIASES.get(lower);
      }
      if (KEY_ALIASES.has(lower)) {
        return KEY_ALIASES.get(lower);
      }
      if (MODIFIER_ALIASES.has(lower)) {
        // Standalone modifier press like "Shift" or "super"
        const mod = MODIFIER_ALIASES.get(lower);
        if (mod === "super") return "Super_L";
        if (mod === "ctrl") return "Control_L";
        if (mod === "alt") return "Alt_L";
        if (mod === "Shift") return "Shift_L";
      }
      if (/^f([1-9]|1[0-9]|2[0-4])$/i.test(part)) {
        return part.toUpperCase();
      }
      if (part.length === 1 && PUNCTUATION_MAP.has(part)) {
        return PUNCTUATION_MAP.get(part);
      }
      if (part.length === 1 && /[A-Za-z0-9]/.test(part)) {
        // When paired with modifiers (e.g. "cmd+C"), lowercase single letters unless Shift is absent and caller explicitly passed uppercase
        return parts.length > 1 ? part.toLowerCase() : part;
      }
      return part;
    })
    .join("+");
}
