import SwiftUI
import AppKit

func emit(_ event:[String:Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject:event,options:.withoutEscapingSlashes) else { return }
    data.append(10)
    FileHandle.standardOutput.write(data)
}

final class PointApp: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private let motion = PanelMotion()
    private var anchor: PanelAnchor?
    private weak var host: NSHostingView<Chat>?
    private var dragged = false
    private var closing = false
    private let model = Conversation()
    private var panel: KeyPanel?
    private var overlays: [KeyPanel] = []
    private let order = PointPickOrder()
    private var monitor: Any?
    private var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    private func stopPicking() {
        order.cancel()
        for overlay in overlays {
            (overlay.contentView as? Picker)?.stop()
            overlay.delegate = nil
            overlay.orderOut(nil)
        }
        overlays.removeAll()
        panel?.level = .floating
        NSCursor.arrow.set()
    }

    private func dismiss() {
        guard !closing else { return }
        closing = true
        motion.stop()
        stopPicking()
        guard !reduceMotion, let panel, panel.isVisible else {
            NSApp.terminate(nil); return
        }
        panel.ignoresMouseEvents = true
        NSAnimationContext.runAnimationGroup { context in
            context.duration = 0.13
            panel.animator().alphaValue = 0
        } completionHandler: { NSApp.terminate(nil) }
    }

    func applicationDidFinishLaunching(_ notification:Notification) {
        monitor = NSEvent.addLocalMonitorForEvents(matching:.keyDown) { [weak self] event in
            if self?.closing == true { return nil }
            if event.keyCode == 53 && (event.window?.firstResponder as? NSTextView)?.hasMarkedText() != true {
                self?.cancelSelection(); return nil
            }
            return event
        }
        order.pendingChanged = { [weak self] in self?.model.pickingPending = $0 }
        model.didSubmit = { [weak self] in self?.stopPicking() }
        model.referencesChanged = { [weak self] in self?.refreshMarks() }
        model.dismiss = { [weak self] in self?.dismiss() }
        model.reselect = { [weak self] in self?.select() }
        select()
        emit(["type":"list"])
        DispatchQueue.global().async { [weak self] in
            while let line = readLine() {
                guard let event = try? JSONSerialization.jsonObject(with:Data(line.utf8)) as? [String:Any] else { continue }
                DispatchQueue.main.async { [weak self] in self?.model.receive(event) }
            }
            DispatchQueue.main.async { NSApp.terminate(nil) }
        }
    }

    private func focus(_ card:KeyPanel) {
        if !card.isKeyWindow { card.makeKeyAndOrderFront(nil) }
        if let editor = model.editor, editor.window === card, card.firstResponder !== editor {
            card.makeFirstResponder(editor)
        }
    }

    private func cancelSelection() {
        // Esc from an explicit reselect restores the draft and the old references.
        guard let panel, !panel.isVisible, !overlays.isEmpty else { dismiss(); return }
        stopPicking()
        model.sourceDetached = !model.references.isEmpty
        focus(panel)
    }

    func windowDidResignKey(_ notification:Notification) {
        guard let window = notification.object as? KeyPanel else { return }
        DispatchQueue.main.async { [weak self,weak window] in
            guard let self, !self.closing, !self.overlays.isEmpty, let window, window.isVisible,
                  !window.isKeyWindow, self.panel?.isKeyWindow != true, NSApp.keyWindow == nil else { return }
            if window === self.panel {
                self.stopPicking()
                self.model.sourceDetached = !self.model.references.isEmpty
            } else if self.overlays.contains(window) { self.cancelSelection() }
        }
    }

    private func refreshMarks(avoiding frame:CGRect? = nil) {
        guard !overlays.isEmpty else { return }
        let marks = model.references.map { ($0.id,$0.area,$0.selection) }
        let avoid = frame ?? (panel?.isVisible == true ? panel?.frame : nil)
        for overlay in overlays {
            (overlay.contentView as? Picker)?.pin(marks,below:anchor?.above == true,avoiding:avoid)
        }
    }

    private func select() {
        guard model.canReselect, !closing, !order.pending else { return }
        if let panel {
            motion.finish(panel)
            panel.orderOut(nil)
        }
        stopPicking()
        let screens = NSScreen.screens
        guard let first = screens.first(where:{$0.frame.contains(NSEvent.mouseLocation)}) ?? NSScreen.main else {
            dismiss(); return
        }
        for screen in screens {
            let picker = Picker(frame:CGRect(origin:.zero,size:screen.frame.size))
            picker.order = order
            picker.cancel = { [weak self] in self?.cancelSelection() }
            picker.allowsPick = { [weak self] in self?.model.canReselect == true && self?.closing == false }
            picker.composer = { [weak self] in
                guard let panel = self?.panel, panel.isVisible else { return nil }
                return panel.frame
            }
            picker.unpick = { [weak self] point in
                guard let self, let hit = self.model.references.last(where:{ $0.area.contains(point) }) else { return false }
                self.model.removeReference(hit.id)
                if let panel = self.panel { self.showComposer(panel) }
                return true
            }
            picker.choose = { [weak self] value,area,adding in
                self?.chat(value,area,screen,adding:adding)
            }
            let overlay = KeyPanel(screen.frame,overlay:true)
            overlays.append(overlay)
            overlay.takesFocus = screen === first
            overlay.delegate = self
            overlay.contentView = picker
            overlay.setFrame(screen.frame,display:true)
            if overlay.takesFocus {
                overlay.makeKeyAndOrderFront(nil)
                overlay.makeFirstResponder(picker)
            } else { overlay.orderFrontRegardless() }
            picker.start()
        }
        refreshMarks()
    }

    private func showComposer(_ card:KeyPanel) {
        // Keep all pointer surfaces behind the input panel. A click outside it
        // should never steal its text selection or interrupt an input method.
        for overlay in overlays { overlay.takesFocus = false }
        card.level = overlays.isEmpty ? .floating : NSWindow.Level(rawValue:NSWindow.Level.floating.rawValue+1)
        focus(card)
    }

    private func chat(_ selection:Selection,_ area:CGRect,_ screen:NSScreen,adding:Bool) {
        guard !closing, model.canReselect else { return }
        let accepted = model.pick(selection,area:area,adding:adding)
        let visible = screen.visibleFrame.insetBy(dx:10,dy:10)
        if !selection.hasContent && !selection.needsAccessibility && selection.warning.isEmpty {
            stopPicking()
            model.sourceDetached = !model.references.isEmpty
        }
        if let panel, let host {
            showComposer(panel)
            guard accepted else { return }
            dragged = false
            let size = host.fittingSize
            anchor = PanelAnchor(area:area,in:visible,size:size)
            fit(size,on:screen)
            return
        }
        let card = KeyPanel(.zero,overlay:false)
        card.title = "KTeam 随处问"
        card.animationBehavior = .none
        let view = NSHostingView(rootView: Chat(model:model, available:visible.size) { [weak self, weak card] size in
            guard let self, let card, self.panel === card else { return }
            self.fit(size)
        })
        let size = view.fittingSize
        let placement = PanelAnchor(area:area, in:visible, size:size)
        dragged = false
        anchor = placement
        let frame = placement.frame(for:size, in:visible)
        let surface = NSView(frame:CGRect(origin:.zero, size:frame.size))
        surface.wantsLayer = true
        surface.layer?.cornerRadius = 21
        surface.layer?.cornerCurve = .continuous
        surface.layer?.masksToBounds = true
        surface.layer?.backgroundColor = NSColor.windowBackgroundColor.cgColor
        surface.layer?.borderWidth = 0.75
        surface.layer?.borderColor = NSColor.labelColor.withAlphaComponent(0.09).cgColor
        view.frame = surface.bounds
        view.autoresizingMask = [.minYMargin, .maxXMargin]
        surface.addSubview(view)
        host = view
        panel = card
        card.setFrame(frame, display:false)
        card.contentView = surface
        card.delegate = self
        refreshMarks(avoiding:frame)
        if !reduceMotion {
            card.alphaValue = 0
            card.setFrameOrigin(CGPoint(x:frame.minX, y:frame.minY + (placement.above ? -6 : 6)))
        }
        showComposer(card)
        NSAnimationContext.runAnimationGroup { context in
            context.duration = reduceMotion ? 0 : 0.12
            card.animator().alphaValue = 1
        }
        motion.move(card, to:frame, duration:0.16)
    }

    func windowWillMove(_ notification: Notification) {
        guard let panel, notification.object as? KeyPanel === panel else { return }
        motion.finish(panel)
        dragged = true
    }

    private func fit(_ size: CGSize,on destination:NSScreen? = nil) {
        guard let panel, let host, let screen = destination ?? panel.screen, !closing,
              size.width > 0, size.height > 0 else { return }
        if dragged {
            anchor = PanelAnchor(moved:panel.frame)
            dragged = false
        }
        let bounds = screen.visibleFrame.insetBy(dx:10,dy:10)
        guard let anchor = anchor?.adjusted(for:size,in:bounds) else { return }
        let flip = self.anchor?.above != anchor.above
        self.anchor = anchor
        let frame = anchor.frame(for:size, in:bounds)
        refreshMarks(avoiding:frame)
        host.frame = CGRect(x:0, y:panel.frame.height-frame.height, width:frame.width, height:frame.height)
        let expanding = frame.height - panel.frame.height > 96
        let jump = destination != nil && (panel.screen !== screen || abs(frame.midX-panel.frame.midX) > 520 ||
                                         abs(frame.midY-panel.frame.midY) > 360)
        motion.move(panel, to:frame, duration:flip || jump ? 0 : expanding ? 0.23 : 0.14)
    }
}

let application = NSApplication.shared
let delegate = PointApp()
application.setActivationPolicy(.accessory)
application.delegate = delegate
application.run()
