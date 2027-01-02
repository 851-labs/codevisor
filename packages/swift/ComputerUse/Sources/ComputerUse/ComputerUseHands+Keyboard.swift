import AppKit
import ApplicationServices
import Foundation

func computerUseModifierFlag(named name: String) -> CGEventFlags? {
  switch name.lowercased() {
  case "cmd", "command", "meta", "super": .maskCommand
  case "ctrl", "control": .maskControl
  case "option", "alt": .maskAlternate
  case "shift": .maskShift
  default: nil
  }
}

func computerUseModifierFlags(_ chord: String) throws -> CGEventFlags {
  var flags: CGEventFlags = []
  for part in chord.lowercased().split(separator: "+").map({ $0.trimmingCharacters(in: .whitespaces) }) {
    switch part {
    case "shift", "shift_l", "shift_r": flags.insert(.maskShift)
    case "ctrl", "control", "control_l", "control_r": flags.insert(.maskControl)
    case "alt", "option", "opt", "alt_l", "alt_r": flags.insert(.maskAlternate)
    case "super", "cmd", "command", "meta", "super_l", "super_r": flags.insert(.maskCommand)
    default: throw BridgeError("key must be modifier keys such as shift, ctrl, alt or cmd, joined with +")
    }
  }
  return flags
}

extension ComputerUseHands {
  func validateKey(_ value: String) throws {
    _ = try keyStroke(value)
  }

  func keyStroke(_ value: String) throws -> (code: CGKeyCode?, flags: CGEventFlags, text: String) {
    let names: [String: CGKeyCode] = [
      "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7,
      "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15,
      "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22,
      "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29,
      "]": 30, "o": 31, "u": 32, "[": 33, "i": 34, "p": 35, "l": 37,
      "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42, ",": 43, "/": 44,
      "n": 45, "m": 46, ".": 47,
      "return": 36, "enter": 36, "tab": 48, "space": 49, "delete": 51,
      "backspace": 51, "forwarddelete": 117, "home": 115, "end": 119,
      "escape": 53, "left": 123, "right": 124, "down": 125, "up": 126,
      "pageup": 116, "pagedown": 121, "esc": 53,
      "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97,
      "f7": 98, "f8": 100, "f9": 101, "f10": 109, "f11": 103, "f12": 111,
      "kp0": 82, "kp1": 83, "kp2": 84, "kp3": 85, "kp4": 86,
      "kp5": 87, "kp6": 88, "kp7": 89, "kp8": 91, "kp9": 92,
      "kpenter": 76, "kpadd": 69, "kpsubtract": 78, "kpmultiply": 67,
      "kpdivide": 75, "kpdecimal": 65, "kpequal": 81,
    ]
    let parts = value.split(separator: "+").map {
      String($0).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    guard let rawKey = parts.last, !rawKey.isEmpty else {
      throw BridgeError("Unsupported key: \(value)")
    }
    var flags: CGEventFlags = []
    for modifier in parts.dropLast() {
      guard let flag = computerUseModifierFlag(named: modifier) else {
        throw BridgeError("Unsupported key modifier: \(modifier)")
      }
      flags.insert(flag)
    }
    if rawKey.count == 1, rawKey.uppercased() == rawKey, rawKey.lowercased() != rawKey {
      flags.insert(.maskShift)
    }
    let normalized = rawKey.lowercased()
      .replacingOccurrences(of: "_", with: "")
      .replacingOccurrences(of: "-", with: "")
    guard let code = names[normalized] ?? names[rawKey.lowercased()] else {
      if flags.isEmpty, rawKey.count == 1 {
        return (nil, [], rawKey)
      }
      throw BridgeError("Unsupported key: \(value)")
    }
    return (code, flags, rawKey)
  }

  func keyPress(_ value: String, pid: pid_t, global: Bool = false) throws {
    let stroke = try keyStroke(value)
    guard let code = stroke.code else { return try typeText(stroke.text, pid: pid, global: global) }
    let source = try computerUseEventSource()
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
    else { throw BridgeError("Unable to create keyboard event") }
    down.flags = stroke.flags
    up.flags = stroke.flags
    try postKeyboardEvent(down, pid: pid, global: global)
    try postKeyboardEvent(up, pid: pid, global: global)
  }

  func typeText(_ text: String, pid: pid_t, global: Bool = false) throws {
    let source = try computerUseEventSource()
    for character in text {
      if character == "\n" || character == "\r" {
        try postKeyCode(36, pid: pid, global: global)
        continue
      }
      if character == "\t" {
        try postKeyCode(48, pid: pid, global: global)
        continue
      }
      if character == "\u{8}" || character == "\u{7f}" {
        try postKeyCode(51, pid: pid, global: global)
        continue
      }
      guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
        let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false)
      else { throw BridgeError("Unable to create keyboard event") }
      down.flags = []
      up.flags = []
      let units = Array(String(character).utf16)
      units.withUnsafeBufferPointer { buffer in
        guard let base = buffer.baseAddress else { return }
        down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: base)
        up.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: base)
      }
      try postKeyboardEvent(down, pid: pid, global: global)
      try postKeyboardEvent(up, pid: pid, global: global)
    }
  }

  private func postKeyCode(_ code: CGKeyCode, pid: pid_t, global: Bool) throws {
    let source = try computerUseEventSource()
    guard let down = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: false)
    else { throw BridgeError("Unable to create keyboard event") }
    try postKeyboardEvent(down, pid: pid, global: global)
    try postKeyboardEvent(up, pid: pid, global: global)
  }

  private func postKeyboardEvent(_ event: CGEvent, pid: pid_t, global: Bool) throws {
    if event.type == .keyDown { try ComputerUseConsent.current?.renew() }
    event.setIntegerValueField(.eventSourceUserData, value: ComputerUseForeground.eventTag)
    if global {
      try ComputerUseForeground.shared.post(event, pid: pid, releasingInput: event.type == .keyUp)
    } else {
      event.postToPid(pid)
    }
    Thread.sleep(forTimeInterval: 0.01)
  }

  func announceTextEdit(_ element: AXUIElement, text: String, pid: pid_t) throws -> Bool {
    guard let last = text.last else { return true }
    let application = AXUIElementCreateApplication(pid)
    guard (try? focus(element: element, application: application, pid: pid)) != nil else { return true }
    var end = CFRange(location: (text as NSString).length, length: 0)
    guard let range = AXValueCreate(.cfRange, &end) else { return true }
    _ = axSetAttribute(element, kAXSelectedTextRangeAttribute as CFString, range, pid: pid)
    try keyPress("BackSpace", pid: pid)
    try typeText(String(last), pid: pid)
    if computerUseAccessibilityValuesMatch(copyAttribute(element, kAXValueAttribute), text as CFString) {
      return true
    }
    _ = axSetAttribute(element, kAXValueAttribute as CFString, text as CFString, pid: pid)
    return computerUseAccessibilityValuesMatch(copyAttribute(element, kAXValueAttribute), text as CFString)
  }
}
