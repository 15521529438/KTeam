import SwiftUI
import AppKit

struct Member: Identifiable, Decodable {
    let id: String
    let name: String
}
struct Bubble: Identifiable {
    let id = UUID()
    let mine: Bool
    let text: String
    var thumbnails = [NSImage]()
    var referenceCount = 0
    var source = ""
}

private enum StackLayout {
    static let diameter: CGFloat = 24
    static let stride: CGFloat = 16
    static let limit = 3
    static func width(_ count:Int) -> CGFloat {
        count == 0 ? 0 : diameter + stride * CGFloat(min(count-1,limit))
    }
}

struct PointReference: Identifiable {
    let id = UUID()
    var selection: Selection
    let area: CGRect
    let image: NSImage?

    init(selection:Selection, area:CGRect) {
        self.selection = selection
        self.area = area
        self.image = selection.png.flatMap { NSImage(data:$0) }
    }

    var payload: [String:String] {
        var value: [String:String] = [:]
        if !selection.app.isEmpty { value["app"] = selection.app }
        if let png = selection.png {
            value["capture"] = "region"
            value["image"] = png.base64EncodedString()
        } else {
            value["quote"] = selection.quote
        }
        return value
    }
}

final class Conversation: ObservableObject {
    @Published var members = [Member]()
    private(set) var defaultBot = ""
    @Published private(set) var bot = ""
    func chooseMember(_ id:String) {
        guard !bound, !busy, !uncertain, members.contains(where:{ $0.id == id }) else { return }
        if bot.isEmpty { status = "" }
        bot = id
    }
    @Published private(set) var references: [PointReference] = []
    @Published private(set) var previewID: UUID?
    @Published var landingID: UUID?
    private(set) var thumbnails = [NSImage]()
    var stackWidth: CGFloat { pending == nil ? StackLayout.width(references.count) : 0 }

    // Keep the flight target in the bottom row even when the editor wraps.
    var landingCenter: CGPoint {
        let leading: CGFloat = expanded ? 8 + 6 + 26 + 5 : 8 + 1 + 28 + 5
        return CGPoint(x:leading + stackWidth - StackLayout.diameter/2,y:expanded ? 27 : 22)
    }

    private func updateThumbnails(keeping prefix:Int = 0) {
        landingID = nil
        thumbnails = Array(thumbnails.prefix(prefix))
        for index in thumbnails.count..<min(references.count,StackLayout.limit) {
            thumbnails.append(pointThumbnail(references[index].selection,index:index+1))
        }
    }
    @Published private(set) var selectionNotice = Selection()
    @Published private(set) var selectionError = ""
    @Published var pickingPending = false
    var referencesChanged: (() -> Void)?
    var didSubmit: (() -> Void)?
    var preview: PointReference? { references.first(where: { $0.id == previewID }) }
    var context: Selection { preview?.selection ?? Selection() }
    @Published var draft = ""
    @Published var messages = [Bubble]()
    @Published var busy = false
    @Published var bound = false
    @Published var uncertain = false
    @Published var status = ""
    @Published var loading = true
    @Published var inspecting = false
    @Published var correcting = false
    var reselect: (() -> Void)?
    var dismiss: (() -> Void)?
    @Published var sourceDetached = false
    @Published private(set) var pending: Bubble?
    var bottomAligned = false
    @Published var flight: (id:UUID,origin:CGPoint,height:CGFloat)?
    var memberName: String { members.first(where: { $0.id == bot })?.name ?? "KTeam" }
    var expanded: Bool { !messages.isEmpty }
    var canReselect: Bool { !busy && !uncertain && !correcting }
    var correctionLimit: Int {
        12000 - references.filter { $0.id != previewID }.reduce(0) { $0 + $1.selection.quote.utf16.count }
    }

    @discardableResult
    func pick(_ value: Selection, area: CGRect, adding: Bool) -> Bool {
        guard canReselect else { return false }
        selectionError = ""
        selectionNotice = Selection()
        if !value.hasContent {
            selectionNotice = value
            return references.isEmpty
        }
        let previous = adding ? references : []
        func refuse(_ reason:String) -> Bool {
            selectionError = reason
            return false
        }
        guard previous.count < 6 else { return refuse("最多选取 6 处，请先移除一处。") }
        if let png = value.png {
            let images = previous.compactMap { $0.selection.png }
            guard images.count < 4 else { return refuse("最多选取 4 张截图，请先移除一张。") }
            let encodedSize = (images + [png]).reduce(0) { $0 + (($1.count + 2) / 3) * 4 }
            guard value.quote.isEmpty, !png.isEmpty, png.count <= 4*1024*1024, encodedSize <= 8*1024*1024 else {
                return refuse("截图过大，请缩小范围或移除其他截图。")
            }
        } else {
            guard !value.quote.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else { return false }
            let length = previous.reduce(value.quote.utf16.count) { $0 + $1.selection.quote.utf16.count }
            guard length <= 12000 else { return refuse("引用文字合计不能超过 12000 字，请缩小选取范围。") }
        }
        let item = PointReference(selection:value,area:area)
        references = previous + [item]
        updateThumbnails(keeping:previous.count)
        previewID = item.id
        inspecting = false
        sourceDetached = false
        referencesChanged?()
        return true
    }
    func inspect(_ id:UUID) {
        guard !correcting, pending == nil, references.contains(where: { $0.id == id }) else { return }
        landingID = nil
        inspecting = previewID != id || !inspecting
        previewID = id
    }
    func correct(_ text:String) {
        guard correcting, !busy, !uncertain, let index = references.firstIndex(where: { $0.id == previewID }),
              references[index].selection.source == .recognized, !text.isEmpty, text.utf16.count <= correctionLimit else { return }
        references[index].selection.quote = text
        updateThumbnails(keeping:index)
        referencesChanged?()
    }
    func removeReference(_ id:UUID? = nil) {
        guard canReselect else { return }
        if let id {
            guard let index = references.firstIndex(where: { $0.id == id }) else { return }
            references.remove(at:index)
            updateThumbnails(keeping:index)
        } else {
            references.removeAll()
            updateThumbnails()
        }
        if id == nil || id == previewID { previewID = references.last?.id }
        selectionNotice = Selection()
        selectionError = ""
        if references.isEmpty { inspecting = false; sourceDetached = false }
        referencesChanged?()
    }
    weak var editor: Editor?
    var ready: Bool {
        canReselect && !pickingPending && !bot.isEmpty && !draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty && draft.utf16.count <= 8192
    }
    func send() {
        guard ready else { return }
        let text = draft.trimmingCharacters(in:.whitespacesAndNewlines)
        var event: [String:Any] = ["type":"ask","bot":bot,"id":UUID().uuidString,"question":text]
        if references.count > 1 {
            event["references"] = references.map(\.payload)
        } else if let first = references.first {
            for (key,value) in first.payload { event[key] = value }
        }
        // Show the outgoing bubble immediately, but retain the draft and
        // selection until the host confirms delivery of this exact turn.
        let multiple = references.count > 1
        let source = multiple ? "\(references.count) 处引用" : (context.png != nil ? "区域截图" : context.app)
        let turn = Bubble(mine:true, text:text, thumbnails:thumbnails, referenceCount:references.count, source:source)
        landingID = nil
        if let size = editor?.window?.frame.size, !NSWorkspace.shared.accessibilityDisplayShouldReduceMotion {
            let point = landingCenter
            flight = (turn.id,CGPoint(x:point.x - stackWidth + StackLayout.diameter/2,y:point.y),size.height)
            // Restore the bubble if the panel disappeared before SwiftUI
            // laid out the target or the system disabled animations mid-send.
            let id = turn.id
            DispatchQueue.main.asyncAfter(deadline:.now()+0.5) { [weak self] in
                if self?.flight?.id == id { self?.flight = nil }
            }
        }
        pending = turn
        messages.append(turn)
        busy = true
        inspecting = false
        status = "正在发送…"
        didSubmit?()
        emit(event)
    }
    func receive(_ event:[String:Any]) {
        let text = event["text"] as? String ?? ""
        switch event["type"] as? String {
        case "dismiss": dismiss?()
        case "offline": loading = false; status = "暂时无法连接团队服务"
        case "choices":
            guard !bound, !busy, !uncertain else { return }
            loading = false
            members = []
            if let rows = event["members"], let data = try? JSONSerialization.data(withJSONObject:rows),
               let choices = try? JSONDecoder().decode([Member].self, from:data) {
                members = choices
            }
            let preferred = event["defaultBot"] as? String ?? ""
            defaultBot = members.contains(where:{ $0.id == preferred }) ? preferred : ""
            bot = defaultBot
            status = members.isEmpty ? "请先在 KTeam 配置可用成员" :
                (bot.isEmpty ? "点 K 选择成员，或先在 KTeam 配置小K助理" : "")
        case "bound": bound = true
        case "accepted":
            guard pending != nil else { return }
            pending = nil
            draft = ""
            references.removeAll()
            updateThumbnails()
            previewID = nil
            selectionNotice = Selection()
            selectionError = ""
            sourceDetached = false
            referencesChanged?()
            editor?.undoManager?.removeAllActions()
            status = "正在处理…"
        case "answer","paused":
            guard busy, pending == nil else { return }
            busy = false; status = ""
            messages.append(Bubble(mine:false,text:text))
        case "progress": if busy { status = text }
        case "error","uncertain":
            if let pending, messages.last?.id == pending.id {
                flight = nil
                messages.removeLast()
                self.pending = nil
                sourceDetached = context.hasContent
            }
            busy = false; status = text; uncertain = event["type"] as? String == "uncertain"
        default: break
        }
    }
}

final class Editor: NSTextView {
    var submit: (() -> Void)?
    // SwiftUI may attach the editor after the panel first becomes key.
    // Never take focus away from another field, such as the OCR editor.
    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        guard let window else { return }
        DispatchQueue.main.async { [weak self, weak window] in
            guard let self, let window, self.window === window, window.isKeyWindow,
                  window.firstResponder === window else { return }
            window.makeFirstResponder(self)
        }
    }
    override func keyDown(with event:NSEvent) {
        if (event.keyCode == 36 || event.keyCode == 76) && !hasMarkedText() && !event.modifierFlags.contains(.shift) {
            submit?();return
        }
        if event.keyCode == 53 && !hasMarkedText() { NSApp.terminate(nil);return }
        super.keyDown(with:event)
    }
    override func performKeyEquivalent(with event:NSEvent) -> Bool {
        if event.modifierFlags.intersection(.deviceIndependentFlagsMask) == .command {
            switch event.charactersIgnoringModifiers {
            case "a": selectAll(nil)
            case "x": cut(nil)
            case "c": copy(nil)
            case "v": pasteAsPlainText(nil)
            case "z": undoManager?.undo()
            default: return super.performKeyEquivalent(with:event)
            }
            return true
        }
        return super.performKeyEquivalent(with:event)
    }
}

private struct Composer: NSViewRepresentable {
    @ObservedObject var model: Conversation
    final class Coordinator: NSObject, NSTextViewDelegate {
        let model: Conversation
        init(_ model:Conversation) { self.model = model }
        func textDidChange(_ notification:Notification) {
            if let editor = notification.object as? Editor { model.draft = editor.string }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator(model) }
    func makeNSView(context:Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        let editor = Editor(frame:NSRect(x:0,y:0,width:320,height:32))
        editor.font = InputLayout.font
        editor.insertionPointColor = NSColor(name:nil) { appearance in
            appearance.bestMatch(from:[.darkAqua,.aqua]) == .darkAqua ? .systemMint : jade
        }
        editor.isRichText = false
        editor.drawsBackground = false
        editor.isVerticallyResizable = true
        editor.autoresizingMask = [.width]
        editor.textContainer?.widthTracksTextView = true
        editor.textContainerInset = NSSize(width:0,height:4)
        editor.isAutomaticQuoteSubstitutionEnabled = false
        editor.isAutomaticDashSubstitutionEnabled = false
        editor.allowsUndo = true
        editor.delegate = context.coordinator
        editor.submit = { [weak model] in model?.send() }
        editor.setAccessibilityLabel("向 KTeam 提问")
        scroll.documentView = editor
        model.editor = editor
        return scroll
    }
    func updateNSView(_ scroll:NSScrollView,context:Context) {
        guard let editor = scroll.documentView as? Editor, !editor.hasMarkedText() else { return }
        let contents = model.pending == nil ? model.draft : ""
        editor.isEditable = model.pending == nil && !model.uncertain
        guard editor.string != contents else { return }
        editor.string = contents
        editor.setSelectedRange(NSRange(location:editor.string.utf16.count,length:0))
    }
}

// SwiftUI hosts the entire borderless panel in one view. Only the passive
// parts of its title bar should start a native window drag.
private struct PanelDragArea: NSViewRepresentable {
    final class Surface: NSView {
        override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
        override func resetCursorRects() { addCursorRect(bounds, cursor: .openHand) }
        override func mouseDown(with event: NSEvent) {
            window?.performDrag(with: event)
        }
    }
    func makeNSView(context: Context) -> Surface {
        let view = Surface()
        view.toolTip = "拖动以移动浮窗"
        return view
    }
    func updateNSView(_ view: Surface, context: Context) {}
}

private struct ThumbnailStack: View {
    let images: [NSImage]
    let count: Int
    var landing: Int?

    var body: some View {
        let size = StackLayout.diameter
        HStack(spacing:StackLayout.stride-size) {
            ForEach(images.indices,id:\.self) { index in
                Image(nsImage:images[index]).resizable().scaledToFill()
                    .frame(width:size,height:size).background(Color.white)
                    .clipShape(Circle()).overlay(Circle().strokeBorder(Color.white,lineWidth:1.5))
                    .shadow(color:.black.opacity(0.23),radius:1.5,y:1)
                    .opacity(landing == index ? 0 : 1)
            }
            if count > images.count {
                Text("+\(count-images.count)").font(.system(size:11,weight:.bold,design:.rounded))
                    .foregroundColor(.white).frame(width:size,height:size)
                    .background(Color(nsColor:jade),in:Circle()).overlay(Circle().strokeBorder(Color.white,lineWidth:1.5))
                    .shadow(color:.black.opacity(0.23),radius:1.5,y:1)
                    .opacity((landing ?? -1) >= images.count ? 0 : 1)
            }
        }.frame(width:StackLayout.width(count),height:size)
    }
}

private struct Question: View {
    let entry: Bubble
    var body: some View {
        HStack(spacing:7) {
            if entry.referenceCount > 0 {
                ThumbnailStack(images:entry.thumbnails,count:entry.referenceCount)
                    .help(entry.source).accessibilityLabel(entry.source)
            }
            Text(entry.text).textSelection(.enabled).foregroundColor(.white)
                .padding(.horizontal,11).padding(.vertical,7)
                .background(Color(nsColor:jade),in:RoundedRectangle(cornerRadius:16,style:.continuous))
        }.font(.system(size:14))
    }
}

private struct QuestionBounds: PreferenceKey {
    static var defaultValue: Anchor<CGRect>?
    static func reduce(value:inout Anchor<CGRect>?, nextValue:() -> Anchor<CGRect>?) {
        value = nextValue() ?? value
    }
}

// Travel above the scroll view so the question isn't clipped at its edge.
private struct SendingQuestion: View {
    let entry: Bubble
    let origin: CGPoint
    let target: CGRect
    let finish: () -> Void
    @State private var arrived = false

    var body: some View {
        Question(entry:entry)
            .frame(width:target.width,height:target.height)
            .position(x:arrived ? target.midX : origin.x + target.width/2,
                      y:arrived ? target.midY : origin.y)
            .onAppear {
                withAnimation(.easeOut(duration:0.23)) { arrived = true }
                DispatchQueue.main.asyncAfter(deadline:.now()+0.23, execute:finish)
            }
            .allowsHitTesting(false).accessibilityHidden(true)
    }
}

struct Chat: View {
    @ObservedObject var model: Conversation
    let available: CGSize
    let resize: (CGSize) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var historyHeight: CGFloat = 0
    @State private var correction = ""
    @FocusState private var correctingText: Bool
    @Environment(\.colorScheme) private var scheme
    private var accent: Color { scheme == .dark ? Color(red:0.49,green:0.83,blue:0.69) : Color(nsColor:jade) }
    private func icon(_ image:String,_ label:String,_ action:@escaping ()->Void) -> some View {
        Button(action:action) { Image(systemName:image).font(.system(size:13,weight:.medium)).frame(width:26,height:26).contentShape(Rectangle()) }
            .buttonStyle(.plain).foregroundColor(.secondary).help(label).accessibilityLabel(label)
    }
    private var showsReference: Bool {
        model.pending == nil && (model.inspecting || model.correcting ||
            model.selectionNotice.needsAccessibility || !model.selectionNotice.warning.isEmpty || !model.selectionError.isEmpty)
    }
    private var recognition: PointReference? {
        guard model.pending == nil, !model.inspecting else { return nil }
        return model.references.first { $0.selection.source == .recognized }
    }
    private var stackSpace: CGFloat {
        model.stackWidth > 0 ? model.stackWidth + 5 + (recognition == nil ? 0 : 37) : 0
    }
    private var recipientWidth: CGFloat {
        guard !model.expanded, !model.bot.isEmpty, model.bot != model.defaultBot else { return 0 }
        let name = model.memberName as NSString
        return min(98,ceil(name.size(withAttributes:[.font:NSFont.systemFont(ofSize:12,weight:.medium)]).width) + 8)
    }
    private var layout: InputLayout {
        InputLayout(draft:model.pending == nil ? model.draft : "", expanded:model.expanded,
                    direct:!model.context.hasContent || model.references.count > 1 || model.references.first?.selection.isCard == true,
                    details:showsReference || (!model.busy && !model.status.isEmpty),
                    available:available.width, recipient:recipientWidth + max(0,stackSpace - 31))
    }

    private var badge: some View {
        Text("K").font(.system(size:13,weight:.heavy,design:.rounded))
            .foregroundColor(.white).frame(width:22,height:22).background(Color(nsColor:jade),in:Circle())
    }

    private var actions: some View {
        Menu {
            if !model.bound && !model.members.isEmpty {
                Section("发送给") {
                    ForEach(model.members) { member in
                        Button { model.chooseMember(member.id) } label: {
                            if member.id == model.bot { Label(member.name,systemImage:"checkmark") }
                            else { Text(member.name) }
                        }.disabled(model.busy || model.uncertain)
                    }
                }
                Divider()
            }
            Button("重新选取，保留问题") { model.reselect?() }.disabled(!model.canReselect)
            if model.context.hasContent {
                Button(model.references.count > 1 ? "移除全部引用" : "移除引用") { model.removeReference() }
                    .disabled(!model.canReselect)
            }
            Button("在 KTeam 中打开") { emit(["type":"open"]) }
            Button("关闭随处问") { model.dismiss?() }
        } label: {
            Image(systemName:"ellipsis")
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).frame(width:28,height:28)
            .overlay {
                if !model.expanded { badge.allowsHitTesting(false) }
            }
            .help(model.expanded ? "更多操作" : "发给" + model.memberName + " · 切换成员或重新选取")
            .accessibilityLabel("发送给" + model.memberName + "，成员与更多操作")
    }

    private var header: some View {
        ZStack {
            PanelDragArea()
            HStack(spacing:7) {
                badge
                Text(model.memberName).font(.system(size:13,weight:.medium)).lineLimit(1)
            }.padding(.leading,5).padding(.trailing,12).frame(height:31)
                .background(.regularMaterial,in:Capsule()).shadow(color:.black.opacity(0.08),radius:2,y:1)
                .frame(maxWidth:240).overlay(PanelDragArea())
            HStack {
                icon("xmark","关闭浮窗 (Esc)，已发任务继续执行") { model.dismiss?() }
                    .background(.thinMaterial,in:Circle())
                Spacer()
                actions.background(.thinMaterial,in:Circle())
            }
        }.frame(height:34).padding(.horizontal,6)
    }

    private func finishCorrection() {
        model.correcting = false
        correction = ""
        DispatchQueue.main.async { model.editor?.window?.makeFirstResponder(model.editor) }
    }

    private func referenceChip(_ item:PointReference) -> some View {
        let ref = item.selection
        let title = ref.png != nil ? "截图" : ref.quote
        let selected = item.id == model.previewID && model.inspecting
        return HStack(spacing:0) {
            Button { model.inspect(item.id) } label: {
                HStack(spacing:5) {
                    if let image = item.image {
                        Image(nsImage:image).resizable().scaledToFill().frame(width:34,height:22)
                            .clipShape(RoundedRectangle(cornerRadius:4))
                    } else if ref.source == .recognized {
                        Image(systemName:"text.viewfinder")
                    } else if let icon = ref.appIcon {
                        Image(nsImage:icon).resizable().frame(width:16,height:16)
                    } else { Image(systemName:"text.quote") }
                    Text(title).lineLimit(1).frame(maxWidth:.infinity,alignment:.leading)
                }.padding(.leading,8).frame(height:30).contentShape(Rectangle())
            }.buttonStyle(.plain).help("查看引用" + (ref.app.isEmpty ? "" : " · " + ref.app))
            icon("xmark.circle.fill","移除引用 " + String(title.prefix(18))) { model.removeReference(item.id) }
        }.font(.system(size:12)).foregroundColor(accent)
            .background(accent.opacity(selected ? 0.16 : 0.07),in:RoundedRectangle(cornerRadius:9))
            .overlay(RoundedRectangle(cornerRadius:9).strokeBorder(accent.opacity(selected ? 0.55 : 0)))
            .disabled(!model.canReselect)
    }

    private var referenceStrip: some View {
        let count = model.references.count
        let columns = count == 2 || count == 4 || available.width < 336 ? 2 : 3
        return LazyVGrid(columns:Array(repeating:GridItem(.flexible(),spacing:6),count:columns),spacing:6) {
            ForEach(model.references) { item in referenceChip(item) }
        }
    }

    @ViewBuilder private var reference: some View {
        let context = model.context
        if !context.quote.isEmpty {
            if context.source == .recognized {
                HStack {
                    Label("本机识别 · 仅发送文字",systemImage:"text.viewfinder").foregroundColor(.secondary)
                    Spacer()
                    if model.correcting {
                        let value = correction.trimmingCharacters(in:.whitespacesAndNewlines)
                        if value.utf16.count > model.correctionLimit { Text("文字过长").foregroundColor(.secondary) }
                        Button("取消") { finishCorrection() }.foregroundColor(.secondary)
                        Button("完成") { model.correct(value); finishCorrection() }
                            .disabled(value.isEmpty || value.utf16.count > model.correctionLimit)
                    } else {
                        Button {
                            correction = context.quote
                            model.correcting = true
                            DispatchQueue.main.async { correctingText = true }
                        } label: { Label("校对",systemImage:"pencil") }
                    }
                }.buttonStyle(.plain).font(.system(size:12,weight:.medium)).foregroundColor(accent)
                    .disabled(model.busy || model.uncertain)
            }
            if model.correcting {
                TextEditor(text:$correction).font(.system(size:13)).focused($correctingText)
                    .accessibilityLabel("校对识别文字").frame(height:86)
                    .clipShape(RoundedRectangle(cornerRadius:7))
            } else {
                HStack(spacing:8) {
                    RoundedRectangle(cornerRadius:1).fill(accent).frame(width:2)
                    ScrollView {
                        Text(context.quote).textSelection(.enabled).fixedSize(horizontal:false,vertical:true)
                            .frame(maxWidth:.infinity,alignment:.leading)
                    }.id(model.previewID)
                    icon("chevron.up","收起引用") { model.inspecting = false }
                    if model.references.count == 1 {
                        icon("xmark.circle.fill","移除引用") { model.removeReference() }
                            .disabled(!model.canReselect)
                    }
                }.font(.system(size:12)).foregroundColor(accent).frame(height:115)
            }
        } else if let image = model.preview?.image {
            HStack(spacing:8) {
                Button { model.inspecting = false } label: {
                    Image(nsImage:image).resizable().scaledToFit().frame(maxWidth:310,maxHeight:182)
                }.buttonStyle(.plain).help("收起截图")
                Spacer(minLength:0)
                icon("chevron.up","收起引用") { model.inspecting = false }
                if model.references.count == 1 {
                    icon("xmark.circle.fill","移除引用") { model.removeReference() }.disabled(!model.canReselect)
                }
            }.font(.system(size:12)).padding(9).background(accent.opacity(0.08),in:RoundedRectangle(cornerRadius:10))
        }
    }

    @ViewBuilder private var noticeForSelection: some View {
        let context = model.selectionNotice
        if !model.selectionError.isEmpty {
            Text(model.selectionError).font(.system(size:12)).foregroundColor(.secondary)
        } else if context.needsAccessibility {
            VStack(alignment:.leading,spacing:7) {
                Text("开启辅助功能后，就能点击引用文字、按钮和单元格。")
                Button("开启辅助功能",action:requestTextSelection).buttonStyle(.borderedProminent).tint(accent)
            }.font(.system(size:12))
        } else if !context.warning.isEmpty {
            VStack(alignment:.leading,spacing:7) {
                Text(context.warning).fixedSize(horizontal:false,vertical:true)
                if !CGPreflightScreenCaptureAccess() {
                    HStack(spacing:8) {
                        Button("开启屏幕录制") {
                            CGRequestScreenCaptureAccess()
                            NSWorkspace.shared.open(URL(string:"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")!)
                            NSApp.terminate(nil)
                        }.buttonStyle(.borderedProminent).tint(accent)
                    }
                }
            }.font(.system(size:12)).foregroundColor(.secondary)
        }
    }
    private func answer(_ text: String) -> AttributedString {
        var formatted = (try? AttributedString(markdown:text,options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace))) ?? AttributedString(text)
        formatted.link = nil
        return formatted
    }
    @State private var landed = false

    private func bubble(_ entry: Bubble) -> some View {
        HStack(spacing:7) {
            if entry.mine {
                Spacer(minLength:20)
                let moving = !reduceMotion && model.flight?.id == entry.id
                Question(entry:entry)
                    .opacity(moving ? 0 : 1)
                    .anchorPreference(key:QuestionBounds.self,value:.bounds) { moving ? $0 : nil }
            } else {
                Text(answer(entry.text)).textSelection(.enabled).lineSpacing(4)
                    .padding(.horizontal,12).padding(.vertical,9)
                    .background(Color.primary.opacity(0.06),in:RoundedRectangle(cornerRadius:16,style:.continuous))
                Spacer(minLength:20)
            }
        }.frame(maxWidth:.infinity).fixedSize(horizontal:false,vertical:true)
    }

    private var transcript: some View {
        let ceiling = max(90, min(292, available.height - (showsReference ? 396 : 250)))
        let height = min(ceiling, max(model.busy ? 94 : 119,historyHeight))
        return ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing:11) {
                    ForEach(model.messages) { entry in
                        bubble(entry)
                            .transition(reduceMotion || entry.mine ? .identity : .opacity.combined(with:.offset(y:8)))
                    }
                }
                .padding(.vertical,2)
                .background(GeometryReader { geo in
                    Color.clear
                        .onAppear { historyHeight = ceil(geo.size.height) }
                        .onChange(of:geo.size.height) { historyHeight = ceil($0) }
                })
                .frame(minHeight:height,alignment:.bottom)
                .animation(reduceMotion ? nil : .easeOut(duration:0.19),value:model.messages.count)
            }
            .onAppear { proxy.scrollTo(model.messages.last?.id,anchor:.bottom) }
            .onChange(of:model.messages.count) { _ in
                if let id = model.messages.last?.id {
                    DispatchQueue.main.async { proxy.scrollTo(id,anchor:.bottom) }
                }
            }
        }
        .frame(height:height).font(.system(size:14)).padding(.horizontal,6)
        .onAppear { landed = true }
        .onDisappear { landed = false }
    }

    private var notice: some View {
        HStack(spacing:8) {
            if model.busy { WorkingDots(accent:accent) }
            Text(answer(model.status)).lineLimit(model.busy ? 1 : 4).fixedSize(horizontal:false,vertical:true)
                .help(model.status)
            Spacer(minLength:0)
            if model.members.isEmpty && !model.loading {
                Button("重试") { model.loading = true; model.status = ""; emit(["type":"list"]) }
            } else if model.uncertain || model.status == "等待你在 KTeam 确认" {
                Button("打开会话") { emit(["type":"open"]) }
            }
        }.font(.system(size:12)).foregroundColor(.secondary).padding(.horizontal,9)
            .frame(height:model.busy ? 15 : nil)
    }

    private var inputControls: some View {
        HStack(spacing:5) {
            if model.expanded {
                icon("plus","重新选取，保留问题") { model.reselect?() }
                    .disabled(!model.canReselect).background(Color.primary.opacity(0.06),in:Circle())
            } else {
                actions
            }
            if model.stackWidth > 0, let current = model.previewID {
                let label = model.inspecting ? "收起引用" : "查看 \(model.references.count) 处引用，校对或移除"
                Button { model.inspect(current) } label: {
                    ThumbnailStack(images:model.thumbnails,count:model.references.count,
                                   landing:model.references.firstIndex { $0.id == model.landingID })
                        .frame(height:28).contentShape(Rectangle())
                }.buttonStyle(.plain).accessibilityLabel(label).help(label).disabled(model.correcting)
                if let recognition {
                    Button { model.inspect(recognition.id) } label: {
                        Text("校对").font(.system(size:11,weight:.medium)).frame(width:32,height:21)
                            .foregroundColor(accent).background(accent.opacity(0.09),in:Capsule())
                    }.buttonStyle(.plain).help("查看和校对本机识别的文字").accessibilityLabel("校对本机识别的文字")
                }
            }
            if recipientWidth > 0 {
                Text(model.memberName).font(.system(size:12,weight:.medium)).lineLimit(1)
                    .frame(width:recipientWidth-5,alignment:.leading).help(model.memberName)
            }
            Spacer(minLength:0)
            if !model.expanded && !model.context.hasContent {
                icon("cursorarrow.click","选取内容") { model.reselect?() }
                    .background(Color.primary.opacity(0.06),in:Circle())
            }
            if !model.expanded && model.draft.isEmpty {
                icon("xmark","关闭随处问 (Esc)") { model.dismiss?() }
                    .background(Color.primary.opacity(0.06),in:Circle())
            } else {
                Button { model.send(); model.editor?.window?.makeFirstResponder(model.editor) } label: {
                    Image(systemName:"arrow.up").font(.system(size:14,weight:.bold)).foregroundColor(.white)
                        .frame(width:27,height:27).background(Color(nsColor:jade).opacity(model.ready ? 1:0.36),in:Circle())
                }.buttonStyle(.plain).disabled(!model.ready).accessibilityLabel("发送给" + model.memberName).help("回车发送，Shift + 回车换行")
            }
        }.frame(height:28)
    }

    private func composer(_ layout: InputLayout) -> some View {
        let stacked = layout.stacked
        let empty = model.draft.isEmpty || model.pending != nil
        return ZStack(alignment:.bottom) {
            inputControls
            ZStack(alignment:.topLeading) {
                if empty && (model.flight == nil || reduceMotion) {
                    Text(placeholder)
                        .font(.system(size:15)).lineLimit(1).truncationMode(.tail)
                        .foregroundColor(.secondary).padding(.leading,5).padding(.top,4).allowsHitTesting(false)
                }
                Composer(model:model).frame(height:layout.editorHeight)
            }
            .padding(.leading,stacked ? 0 : 32 + recipientWidth + stackSpace)
            .padding(.trailing,stacked ? 0 : model.expanded || model.context.hasContent ? 32 : 64)
            .padding(.bottom,stacked ? 33 : 1)
        }
        .padding(.horizontal,model.expanded ? 6 : 1).padding(.vertical,model.expanded ? 5 : 0)
        .background(Color.primary.opacity(model.expanded ? 0.025 : 0),in:RoundedRectangle(cornerRadius:19))
        .overlay(RoundedRectangle(cornerRadius:19).strokeBorder(Color.secondary.opacity(model.expanded ? 0.23 : 0)))
        .animation(reduceMotion || model.pending != nil ? nil : .easeOut(duration:0.13),value:stacked)
    }

    private var placeholder: String {
        if model.loading { return "连接中…" }
        if model.pickingPending { return "正在选取…" }
        if model.references.count > 1 { return "询问这 \(model.references.count) 处内容…" }
        if model.expanded { return "继续追问…" }
        if model.references.count == 1 && !model.sourceDetached { return "提问或 ⌘ 点击多选" }
        if model.references.isEmpty { return "点击选取，或直接提问…" }
        return recipientWidth > 0 ? "输入问题…" : "问问" + model.memberName + "…"
    }

    var body: some View {
        let metrics = layout
        let visible = !model.expanded || landed || reduceMotion
        let reveal: Animation? = reduceMotion || !visible ? nil : .easeOut(duration:0.12).delay(0.09)
        VStack(alignment:.leading,spacing:10) {
            if model.expanded {
                header.opacity(visible ? 1 : 0).animation(reveal,value:visible)
                transcript
            }
            if showsReference {
                VStack(alignment:.leading,spacing:7) {
                    if model.inspecting {
                        if model.references.count > 1 { referenceStrip }
                        reference
                    }
                    noticeForSelection
                }.padding(.horizontal,6).padding(.top,4)
            }
            if model.busy || !model.status.isEmpty {
                let progressVisible = visible && (model.flight == nil || reduceMotion)
                notice.opacity(progressVisible ? 1 : 0)
                    .animation(reduceMotion || !progressVisible ? nil : .easeOut(duration:0.12),value:progressVisible)
            }
            if model.draft.utf16.count > 8192 {
                Text("问题过长，请缩短至 8192 字以内。").font(.caption).foregroundColor(.secondary)
            }
            composer(metrics).opacity(visible ? 1 : 0).animation(reveal,value:visible)
        }
        .padding(.horizontal,8).padding(.vertical,8)
        .frame(width:metrics.width).fixedSize(horizontal:true,vertical:true)
        .background(scheme == .dark ? Color(white:model.expanded ? 0.14 : 0.18) :
                    model.expanded ? Color(white:0.985) : Color(red:0.937,green:0.969,blue:0.957))
        .overlayPreferenceValue(QuestionBounds.self) { bounds in
            if let bounds, let flight = model.flight,
               let entry = model.messages.last(where:{ $0.id == flight.id }) {
                GeometryReader { geo in
                    let height = model.bottomAligned ? geo.size.height : flight.height
                    let origin = CGPoint(x:flight.origin.x,y:height-flight.origin.y)
                    SendingQuestion(entry:entry,origin:origin,target:geo[bounds]) {
                        if model.flight?.id == entry.id { model.flight = nil }
                    }.id(entry.id)
                }.allowsHitTesting(false)
            }
        }
        .overlay(alignment:.top) {
            PanelDragArea().frame(height:8).padding(.horizontal,16)
        }
        .background(GeometryReader { geo in
            Color.clear
                .onAppear { DispatchQueue.main.async { resize(geo.size) } }
                .onChange(of:geo.size) { size in DispatchQueue.main.async { resize(size) } }
        })
    }
}

private struct WorkingDots: View {
    let accent: Color
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var body: some View {
        TimelineView(.animation(minimumInterval:1/30,paused:reduceMotion)) { clock in
            HStack(spacing:3) {
                ForEach(0..<3) { index in
                    let phase = clock.date.timeIntervalSinceReferenceDate * 7.5 - Double(index) * 1.25
                    let lift = reduceMotion ? 0 : (sin(phase) + 1) / 2
                    Circle().fill(accent).frame(width:5,height:5)
                        .opacity(0.55 + 0.45 * lift).offset(y:1 - 3 * lift)
                }
            }
        }.accessibilityHidden(true)
    }
}
