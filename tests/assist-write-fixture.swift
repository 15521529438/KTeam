// A private, unsaved test document in this process. No other application is touched.
import AppKit

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let marker = CommandLine.arguments[1]
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)

func signal(_ name: String, _ value: String) {
    try! Data(value.utf8).write(to: root.appendingPathComponent(name), options: .atomic)
}
func window(_ title: String, _ value: String) -> (NSWindow, NSTextView) {
    let panel = NSWindow(contentRect: NSRect(x: 40, y: 40, width: 310, height: 115),
                         styleMask: [.titled], backing: .buffered, defer: false)
    panel.title = title
    let editor = NSTextView(frame: NSRect(x: 10, y: 10, width: 290, height: 95))
    editor.string = value
    editor.isRichText = false
    editor.isEditable = true
    editor.setAccessibilityLabel(title)
    panel.contentView!.addSubview(editor)
    return (panel, editor)
}

let (first, draft) = window(marker, "")
let (second, other) = window(marker + "-other", "Other")
first.orderFrontRegardless()
let started = Date()
var changed = false
Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { _ in
    if Date().timeIntervalSince(started) > 30 { app.terminate(nil) }
    if !changed && FileManager.default.fileExists(atPath: "change") {
        draft.string = "Concurrent update"
        second.orderFrontRegardless()
        changed = true
        signal("changed", "\(second.windowNumber)")
    }
    if changed && FileManager.default.fileExists(atPath: "inspect") {
        signal("readback", draft.string + "|" + other.string)
        app.terminate(nil)
    }
}
signal("ready", "\(first.windowNumber)")
app.run()
