/** Touche physique → scancode PC. Le serveur en déduit la lettre selon la disposition annoncée. */
const row = (first: number, codes: string) =>
  codes.split(" ").map((code, i) => [code, first + i] as const)

export const SCANCODES: Record<string, number> = Object.fromEntries([
  ...row(
    0x01,
    "Escape Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0 Minus Equal Backspace Tab",
  ),
  ...row(
    0x10,
    "KeyQ KeyW KeyE KeyR KeyT KeyY KeyU KeyI KeyO KeyP BracketLeft BracketRight Enter ControlLeft",
  ),
  ...row(
    0x1e,
    "KeyA KeyS KeyD KeyF KeyG KeyH KeyJ KeyK KeyL Semicolon Quote Backquote ShiftLeft Backslash",
  ),
  ...row(
    0x2c,
    "KeyZ KeyX KeyC KeyV KeyB KeyN KeyM Comma Period Slash ShiftRight NumpadMultiply AltLeft Space CapsLock",
  ),
  ...row(0x3b, "F1 F2 F3 F4 F5 F6 F7 F8 F9 F10"),
  ...row(
    0x46,
    "ScrollLock Numpad7 Numpad8 Numpad9 NumpadSubtract Numpad4 Numpad5 Numpad6 NumpadAdd Numpad1 Numpad2 Numpad3 Numpad0 NumpadDecimal",
  ),
  ["IntlBackslash", 0x56],
  ["F11", 0x57],
  ["F12", 0x58],
  ["NumpadEnter", 0xe01c],
  ["ControlRight", 0xe01d],
  ["NumpadDivide", 0xe035],
  ["PrintScreen", 0xe037],
  ["AltRight", 0xe038],
  ["NumLock", 0x45],
  ["Home", 0xe047],
  ["ArrowUp", 0xe048],
  ["PageUp", 0xe049],
  ["ArrowLeft", 0xe04b],
  ["ArrowRight", 0xe04d],
  ["End", 0xe04f],
  ["ArrowDown", 0xe050],
  ["PageDown", 0xe051],
  ["Insert", 0xe052],
  ["Delete", 0xe053],
  ["MetaLeft", 0xe05b],
  ["MetaRight", 0xe05c],
  ["ContextMenu", 0xe05d],
])
