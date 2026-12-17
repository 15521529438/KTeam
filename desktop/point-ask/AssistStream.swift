import AppKit
import ApplicationServices
import Carbon.HIToolbox
import CoreMedia
import CryptoKit
import ImageIO
import ScreenCaptureKit
import VideoToolbox

// One helper per authorized window. It has no window-switch command and
// starts streaming only when the first frame is requested.
enum AssistStream {
    enum Failure:Error { case invalid, changed }
    static let cadence = CMTime(value:1,timescale:20)
    // A read can start just after a callback. Permit a full interval and
    // one delayed update before switching to a different rasterizer.
    static var freshFrameBudget:TimeInterval { 2 * cadence.seconds + 0.010 }
    static func run(_ arguments:[String]) -> Never {
        guard #available(macOS 14.2,*), arguments.count == 2,
              let pid = pid_t(arguments[0]), pid > 0,
              let id = CGWindowID(arguments[1]), id > 0 else { fail() }
        Task.detached {
            do {
                try await serve(pid:pid,id:id)
                exit(0)
            } catch Failure.changed { fail(changed:true) }
            catch { fail() }
        }
        dispatchMain()
    }

    private static func fail(changed:Bool = false) -> Never {
        let reply = changed ? "{\"failed\":true,\"changed\":true}\n" : "{\"failed\":true}\n"
        try? FileHandle.standardOutput.write(contentsOf:Data(reply.utf8))
        exit(1)
    }

    @available(macOS 14.2,*)
    private static func serve(pid:pid_t,id:CGWindowID) async throws {
        var owner:NSDictionary?
        var source:WindowFeed?
        while let command = readLine(strippingNewline:false) {
            let requested = mach_absolute_time()
            let wait = waitRevision(command)
            let video = command == "video\n", prewarm = command == "prewarm\n"
            guard command == "check\n" || command == "frame\n" || ((video || prewarm) && owner != nil) ||
                  (wait != nil && source != nil) else { throw Failure.invalid }
            // Missing permission before binding means this transport is
            // unavailable. Losing it after binding invalidates the session.
            if owner == nil && !CGPreflightScreenCaptureAccess() { throw Failure.invalid }
            guard source?.active != false,
                  var row = AssistCapture.streamTarget(pid:pid,id:id) else { throw Failure.changed }
            if owner == nil { owner = row as NSDictionary }
            guard let original = owner, original.isEqual(to:row) else { throw Failure.changed }
            var bytes = Data(), videoBytes = Data()
            defer {
                bytes.resetBytes(in:bytes.indices)
                videoBytes.resetBytes(in:videoBytes.indices)
            }
            if command == "frame\n" || video || prewarm {
                do {
                    if source == nil { source = try await WindowFeed.open(pid:pid,id:id,row:row) }
                    guard let feed = source else { throw Failure.invalid }
                    if prewarm {
                        row["videoHardware"] = feed.prepareVideo()
                    } else {
                        let capture = try await feed.read(since:requested)
                        bytes = capture.bytes
                        if let revision = capture.revision { row["revision"] = String(revision) }
                        row["pixelWidth"] = feed.config.width
                        row["pixelHeight"] = feed.config.height
                        row["bytes"] = bytes.count
                        if video {
                            if let reason = feed.encode(bytes,into:&videoBytes) {
                                row["videoUnavailable"] = reason
                            } else {
                                row["videoBytes"] = videoBytes.count
                                row["videoHardware"] = true
                            }
                        }
                    }
                } catch {
                    guard source?.active != false, let after = AssistCapture.streamTarget(pid:pid,id:id),
                          original.isEqual(to:after) else { throw Failure.changed }
                    throw error
                }
            } else if let wait, let feed = source {
                try feed.frames.waitForChange(since:wait)
            }
            if let feed = source {
                // A notification is just a wakeup. Check the original
                // target again after a blocking read or wait.
                if command != "check\n" {
                    guard let after = AssistCapture.streamTarget(pid:pid,id:id),
                          original.isEqual(to:after) else { throw Failure.changed }
                }
                guard feed.active else { throw Failure.changed }
                if command != "frame\n" && !video { row["revision"] = String(feed.frames.revision) }
            }
            // A display hint only. Keep foreground outside the immutable
            // binding so background control remains scoped to the same window.
            if command == "check\n" {
                row["frontmost"] = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
            }
            var header = try JSONSerialization.data(withJSONObject:row,options:.withoutEscapingSlashes)
            guard header.count < 16384 else { throw Failure.invalid }
            header.append(10)
            try FileHandle.standardOutput.write(contentsOf:header)
            if !bytes.isEmpty { try FileHandle.standardOutput.write(contentsOf:bytes) }
            if !videoBytes.isEmpty { try FileHandle.standardOutput.write(contentsOf:videoBytes) }
        }
        if let feed = source { await feed.stop() }
    }

    static func waitRevision(_ command:String) -> UInt64? {
        guard command.hasPrefix("wait "), command.hasSuffix("\n"),
              let value = UInt64(command.dropFirst(5).dropLast()),
              command == "wait \(value)\n" else { return nil }
        return value
    }
}

// Keep the last complete surface, never an accumulated queue. An idle
// notification can attest that the prior surface is still current, but
// receiving an old, delayed callback cannot satisfy a newer request.
// SCStream, the AX observer and the pipe share this one condition.
@available(macOS 14.2,*)
final class WindowFrames:NSObject,SCStreamOutput,SCStreamDelegate,@unchecked Sendable {
    private let lock = NSCondition()
    private var image:CVPixelBuffer?
    private var observed:UInt64 = 0
    private var closed = false
    private var generation = UInt64.random(in:0...UInt64.max)
    private var dirty = false
    private var digest:SHA256.Digest?

    // Compare only on demand. Idle callbacks, row padding and duplicate
    // complete frames must not keep a static window busy.
    private func compare(_ buffer:CVPixelBuffer?) {
        let current = buffer.flatMap(WindowPixels.digest)
        if current == nil || digest != current { generation &+= 1 }
        digest = current
        dirty = false
    }

    var revision:UInt64 {
        lock.lock()
        defer { lock.unlock() }
        if dirty { compare(image) }
        return generation
    }

    func sampled(_ buffer:CVPixelBuffer,since requested:UInt64) throws -> UInt64? {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { throw AssistStream.Failure.changed }
        if buffer !== image {
            // A fresh stream frame may have raced a still capture. Don't
            // stamp the older image with a newer event's generation.
            guard image == nil || observed < requested else { return nil }
            image = nil
            compare(buffer)
        } else if dirty { compare(image) }
        return generation
    }

    func notifyChange() {
        lock.lock()
        defer { lock.unlock() }
        guard !closed else { return }
        generation &+= 1
        lock.broadcast()
    }

    func waitForChange(since revision:UInt64) throws {
        let deadline = Date(timeIntervalSinceNow:0.060)
        lock.lock()
        defer { lock.unlock() }
        while !closed {
            if dirty { compare(image) }
            if generation != revision || !lock.wait(until:deadline) { break }
        }
        guard !closed else { throw AssistStream.Failure.changed }
    }

    var active:Bool {
        lock.lock()
        defer { lock.unlock() }
        return !closed
    }

    func offer(_ status:SCFrameStatus, at time:UInt64, image buffer:CVPixelBuffer?) {
        lock.lock()
        defer { lock.broadcast(); lock.unlock() }
        guard !closed else { return }
        switch status {
        case .complete,.started:
            dirty = true
            guard time >= observed, time != 0 else { image = nil; return }
            image = buffer
            observed = time
        case .idle:
            if time > observed { observed = time }
        default:
            image = nil
            dirty = false
            digest = nil
            closed = true
        }
    }

    func next(since time:UInt64,until deadline:Date) throws -> CVPixelBuffer? {
        lock.lock()
        defer { lock.unlock() }
        while !closed && (image == nil || observed < time) {
            if !lock.wait(until:deadline) { break }
        }
        guard !closed else { throw AssistStream.Failure.changed }
        return observed >= time ? image : nil
    }

    func stream(_ stream:SCStream,didStopWithError error:Error) {
        offer(.stopped,at:0,image:nil)
    }
    func stream(_ stream:SCStream,didOutputSampleBuffer sample:CMSampleBuffer,of type:SCStreamOutputType) {
        guard type == .screen, !IsSecureEventInputEnabled(), sample.isValid,
              let entries = CMSampleBufferGetSampleAttachmentsArray(sample,createIfNecessary:false) as? [[SCStreamFrameInfo:Any]],
              let info = entries.first, let raw = info[.status] as? Int, let status = SCFrameStatus(rawValue:raw) else {
            offer(.stopped,at:0,image:nil)
            return
        }
        let timestamp = (info[.displayTime] as? NSNumber)?.uint64Value ?? 0
        offer(status,at:timestamp,image:sample.imageBuffer)
    }
}

@available(macOS 14.2,*)
private final class WindowFeed {
    let frames = WindowFrames()
    private let hadAccessibility = AXIsProcessTrusted()
    var active:Bool { frames.active && (!hadAccessibility || AXIsProcessTrusted()) }
    let config = SCStreamConfiguration()
    private let filter:SCContentFilter
    private let stream:SCStream
    private var watch:DispatchSourceTimer?
    private var encoder:WindowH264?
    private var videoFailure:String?

    func prepareVideo() -> Bool {
        if encoder == nil && videoFailure == nil {
            encoder = WindowH264(width:config.width,height:config.height)
            if encoder == nil { videoFailure = "hardware" }
        }
        return encoder != nil
    }

    func encode(_ pixels:Data,into packet:inout Data) -> String? {
        guard prepareVideo(), let encoder else { return videoFailure ?? "hardware" }
        do {
            packet = try encoder.encode(pixels)
            return nil
        } catch {
            self.encoder = nil
            videoFailure = "encoding"
            return videoFailure
        }
    }

    static func open(pid:pid_t,id:CGWindowID,row:[String:Any]) async throws -> WindowFeed {
        let content = try await SCShareableContent.excludingDesktopWindows(true,onScreenWindowsOnly:true)
        guard let window = content.windows.first(where: { $0.windowID == id }),
              window.isOnScreen,window.windowLayer == 0,window.owningApplication?.processID == pid,
              let bundle = row["bundle"] as? String, window.owningApplication?.bundleIdentifier == bundle,
              let x = row["x"] as? CGFloat, let y = row["y"] as? CGFloat,
              let width = row["width"] as? CGFloat, let height = row["height"] as? CGFloat,
              window.frame == CGRect(x:x,y:y,width:width,height:height) else { throw AssistStream.Failure.changed }
        let feed = try WindowFeed(window)
        try await feed.stream.startCapture()
        feed.monitor(pid:pid,id:id,original:row as NSDictionary)
        if feed.hadAccessibility {
            let bounds = window.frame
            let title = row["title"] as? String
            Thread.detachNewThread { [frames = feed.frames] in
                observeWindow(pid:pid,bounds:bounds,title:title,frames:frames)
            }
        }
        return feed
    }

    private init(_ window:SCWindow) throws {
        filter = SCContentFilter(desktopIndependentWindow:window)
        let scale = min(CGFloat(filter.pointPixelScale),1152 / max(window.frame.width,window.frame.height))
        guard scale > 0, scale.isFinite else { throw AssistStream.Failure.invalid }
        config.width = max(1,Int((window.frame.width * scale).rounded()))
        config.height = max(1,Int((window.frame.height * scale).rounded()))
        config.scalesToFit = true
        config.ignoreShadowsSingleWindow = true
        config.includeChildWindows = false
        config.showsCursor = false
        config.capturesAudio = false
        config.colorSpaceName = CGColorSpace.sRGB
        config.pixelFormat = kCVPixelFormatType_32BGRA
        config.minimumFrameInterval = AssistStream.cadence
        config.queueDepth = 3
        stream = SCStream(filter:filter,configuration:config,delegate:frames)
        try stream.addStreamOutput(frames,type:.screen,sampleHandlerQueue:DispatchQueue(label:"com.kteam.screen"))
    }

    // Some controls publish a selection change before the next video frame.
    // Subscribe only when the single AX window matches the bound capture.
    // No child attributes, input text or app-wide subscriptions are needed.
    private static func observeWindow(pid:pid_t,bounds:CGRect,title:String?,frames:WindowFrames) {
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app,0.15)
        func attribute(_ element:AXUIElement,_ key:String) -> CFTypeRef? {
            var value:CFTypeRef?
            guard AXUIElementCopyAttributeValue(element,key as CFString,&value) == .success else { return nil }
            return value
        }
        var point = CGPoint.zero, size = CGSize.zero
        guard let windows = attribute(app,kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
              let window = windows.first, let title, attribute(window,kAXTitleAttribute) as? String == title,
              let position = attribute(window,kAXPositionAttribute), CFGetTypeID(position) == AXValueGetTypeID(),
              let extent = attribute(window,kAXSizeAttribute), CFGetTypeID(extent) == AXValueGetTypeID(),
              AXValueGetValue(position as! AXValue,.cgPoint,&point), AXValueGetValue(extent as! AXValue,.cgSize,&size),
              CGRect(origin:point,size:size) == bounds else { return }
        var observer:AXObserver?
        guard AXObserverCreate(pid,{ _,_,event,context in
            guard let context else { return }
            let frames = Unmanaged<WindowFrames>.fromOpaque(context).takeUnretainedValue()
            if event as String == kAXUIElementDestroyedNotification {
                frames.offer(.stopped,at:0,image:nil)
            } else { frames.notifyChange() }
        },&observer) == .success, let observer else { return }
        let context = Unmanaged.passUnretained(frames).toOpaque()
        let events = [kAXValueChangedNotification,kAXSelectedChildrenChangedNotification,
                      kAXSelectedRowsChangedNotification,kAXLayoutChangedNotification,
                      kAXUIElementDestroyedNotification,kAXTitleChangedNotification]
        var registered = false
        for name in events {
            guard frames.active else { return }
            if AXObserverAddNotification(observer,window,name as CFString,context) == .success { registered = true }
        }
        guard registered else { return }
        let source = AXObserverGetRunLoopSource(observer)
        CFRunLoopAddSource(CFRunLoopGetCurrent(),source,.defaultMode)
        defer { CFRunLoopRemoveSource(CFRunLoopGetCurrent(),source,.defaultMode) }
        withExtendedLifetime(observer) {
            while frames.active {
                if CFRunLoopRunInMode(.defaultMode,0.5,false) == .finished { break }
            }
        }
    }

    // During an idle voice turn no check may arrive from the desktop.
    // Discard the retained surface and stop at the source on invalidation.
    // The next request will report a change, never rebind to a new target.
    private func monitor(pid:pid_t,id:CGWindowID,original:NSDictionary) {
        let timer = DispatchSource.makeTimerSource(queue:DispatchQueue(label:"com.kteam.screen-check"))
        watch = timer
        timer.schedule(deadline:.now() + .milliseconds(500),repeating:.milliseconds(500),leeway:.milliseconds(40))
        timer.setEventHandler { [weak self] in
            guard let self else { return }
            guard self.active, let row = AssistCapture.streamTarget(pid:pid,id:id),
                  original.isEqual(to:row) else {
                self.frames.offer(.stopped,at:0,image:nil)
                self.watch?.cancel()
                self.stream.stopCapture(completionHandler:nil)
                return
            }
        }
        timer.resume()
    }

    func stop() async {
        watch?.cancel()
        frames.offer(.stopped,at:0,image:nil)
        try? await stream.stopCapture()
    }

    func read(since requested:UInt64) async throws -> (bytes:Data,revision:UInt64?) {
        let buffer:CVPixelBuffer
        if let updated = try frames.next(since:requested,until:Date(timeIntervalSinceNow:AssistStream.freshFrameBudget)) {
            buffer = updated
        } else {
            // A static window need not send callbacks. Take a fresh sample
            // of this exact filter instead of returning an unverified old image.
            let still = try await SCScreenshotManager.captureSampleBuffer(contentFilter:filter,configuration:config)
            guard still.isValid, let image = still.imageBuffer else { throw AssistStream.Failure.invalid }
            // A stream frame may arrive during a still capture. Prefer that
            // fresh native sample: the two pipelines can rasterize identical
            // content differently, changing every pixel hash on a static view.
            buffer = try frames.next(since:requested,until:Date()) ?? image
        }
        let revision = try frames.sampled(buffer,since:requested)
        return (try WindowPixels.copy(buffer,width:config.width,height:config.height),revision)
    }
}

enum WindowPixels {
    static func digest(_ buffer:CVPixelBuffer) -> SHA256.Digest? {
        let width = CVPixelBufferGetWidth(buffer), height = CVPixelBufferGetHeight(buffer)
        guard (1...1152).contains(width), (1...1152).contains(height),
              CVPixelBufferGetPixelFormatType(buffer) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(buffer,.readOnly) == kCVReturnSuccess else { return nil }
        defer { CVPixelBufferUnlockBaseAddress(buffer,.readOnly) }
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        guard let base = CVPixelBufferGetBaseAddress(buffer), stride >= width*4 else { return nil }
        var hash = SHA256()
        for y in 0..<height {
            hash.update(bufferPointer:UnsafeRawBufferPointer(start:base.advanced(by:y*stride),count:width*4))
        }
        return hash.finalize()
    }

    static func copy(_ image:CVPixelBuffer,width:Int,height:Int) throws -> Data {
        guard (1...1152).contains(width), (1...1152).contains(height),
              CVPixelBufferGetWidth(image) == width, CVPixelBufferGetHeight(image) == height,
              CVPixelBufferGetPixelFormatType(image) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(image,.readOnly) == kCVReturnSuccess else { throw AssistStream.Failure.invalid }
        defer { CVPixelBufferUnlockBaseAddress(image,.readOnly) }
        let stride = CVPixelBufferGetBytesPerRow(image)
        guard let base = CVPixelBufferGetBaseAddress(image), stride >= width*4 else { throw AssistStream.Failure.invalid }
        var packed = Data(count:width*height*4)
        // Ignore IOSurface stride padding. Flatten premultiplied BGRA on
        // white so invisible pixels can never reach OCR or the encoder.
        packed.withUnsafeMutableBytes { (dst:UnsafeMutableRawBufferPointer) in
            for y in 0..<height {
                let row = base.advanced(by:y*stride).assumingMemoryBound(to:UInt8.self)
                for x in 0..<width {
                    let i = x*4, j = (y*width+x)*4
                    let white = 255-Int(row[i+3])
                    dst[j] = UInt8(clamping:Int(row[i])+white)
                    dst[j+1] = UInt8(clamping:Int(row[i+1])+white)
                    dst[j+2] = UInt8(clamping:Int(row[i+2])+white)
                    dst[j+3] = 255
                }
            }
        }
        return packed
    }
}

// The wire format is exactly one Annex B access unit with standalone
// parameter sets and IDR slices. A discarded view can never be referenced
// by a later approved view, even across pauses or changes of model.
private let videoLimit = 4 * 1024 * 1024
private let startCode = Data([0,0,0,1])

private func hardware(_ session:VTSession, _ key:CFString) -> Bool {
    var property:Unmanaged<CFTypeRef>?
    guard VTSessionCopyProperty(session,key:key,allocator:nil,valueOut:&property) == noErr else { return false }
    return (property?.takeRetainedValue() as? Bool) == true
}

private final class VideoResult<T>:@unchecked Sendable {
    var value:T?
}

final class WindowH264 {
    private let session:VTCompressionSession
    private let sourceWidth:Int, sourceHeight:Int
    let width:Int, height:Int

    init?(width:Int,height:Int) {
        guard (1...1152).contains(width),(1...1152).contains(height) else { return nil }
        sourceWidth = width
        sourceHeight = height
        self.width = width + width%2
        self.height = height + height%2
        let spec = [kVTVideoEncoderSpecification_RequireHardwareAcceleratedVideoEncoder:true] as CFDictionary
        let attributes = [kCVPixelBufferPixelFormatTypeKey:kCVPixelFormatType_32BGRA,
                          kCVPixelBufferIOSurfacePropertiesKey:[:] as [String:Any]] as CFDictionary
        var created:VTCompressionSession?
        guard VTCompressionSessionCreate(allocator:nil,width:Int32(self.width),height:Int32(self.height),
            codecType:kCMVideoCodecType_H264,encoderSpecification:spec,imageBufferAttributes:attributes,
            compressedDataAllocator:nil,outputCallback:nil,refcon:nil,compressionSessionOut:&created) == noErr,
            let created else { return nil }
        self.session = created
        let properties = [kVTCompressionPropertyKey_RealTime:true,
                          kVTCompressionPropertyKey_AllowFrameReordering:false,
                          kVTCompressionPropertyKey_MaxKeyFrameInterval:1,
                          kVTCompressionPropertyKey_ProfileLevel:kVTProfileLevel_H264_Baseline_AutoLevel] as CFDictionary
        guard VTSessionSetProperties(created,propertyDictionary:properties) == noErr,
              VTCompressionSessionPrepareToEncodeFrames(created) == noErr,
              hardware(created,kVTCompressionPropertyKey_UsingHardwareAcceleratedVideoEncoder) else { return nil }
    }

    deinit { VTCompressionSessionInvalidate(session) }

    func encode(_ pixels:Data) throws -> Data {
        // Use only the packed opaque bytes already delivered to local OCR.
        // Pad an odd right or bottom edge in the video copy, never the PNG.
        var input:CVPixelBuffer?
        guard pixels.count == sourceWidth*sourceHeight*4,
              let pool = VTCompressionSessionGetPixelBufferPool(session),
              CVPixelBufferPoolCreatePixelBuffer(nil,pool,&input) == kCVReturnSuccess,
              let input, CVPixelBufferGetWidth(input) == width, CVPixelBufferGetHeight(input) == height,
              CVPixelBufferGetPixelFormatType(input) == kCVPixelFormatType_32BGRA,
              CVPixelBufferLockBaseAddress(input,[]) == kCVReturnSuccess else { throw AssistStream.Failure.invalid }
        let stride = CVPixelBufferGetBytesPerRow(input)
        guard let base = CVPixelBufferGetBaseAddress(input), stride >= width*4 else {
            CVPixelBufferUnlockBaseAddress(input,[])
            throw AssistStream.Failure.invalid
        }
        pixels.withUnsafeBytes { source in
            for y in 0..<sourceHeight {
                let row = base.advanced(by:y*stride)
                memcpy(row,source.baseAddress!.advanced(by:y*sourceWidth*4),sourceWidth*4)
                memset(row.advanced(by:sourceWidth*4),255,stride-sourceWidth*4)
            }
            if height > sourceHeight { memset(base.advanced(by:sourceHeight*stride),255,stride) }
        }
        CVPixelBufferUnlockBaseAddress(input,[])
        defer {
            if CVPixelBufferLockBaseAddress(input,[]) == kCVReturnSuccess {
                if let bytes = CVPixelBufferGetBaseAddress(input) { memset(bytes,0,height*stride) }
                CVPixelBufferUnlockBaseAddress(input,[])
            }
        }
        let output = VideoResult<CMSampleBuffer>()
        let stamp = CMClockGetTime(CMClockGetHostTimeClock())
        let status = VTCompressionSessionEncodeFrame(session,imageBuffer:input,presentationTimeStamp:stamp,
            duration:.invalid,frameProperties:[kVTEncodeFrameOptionKey_ForceKeyFrame:true] as CFDictionary,
            infoFlagsOut:nil) { code,flags,sample in
                if code == noErr && !flags.contains(.frameDropped) { output.value = sample }
            }
        guard status == noErr,VTCompressionSessionCompleteFrames(session,untilPresentationTimeStamp:.invalid) == noErr,
              let sample = output.value,sample.isValid,sample.numSamples == 1,
              let description = sample.formatDescription,let block = sample.dataBuffer else {
            VTCompressionSessionInvalidate(session)
            throw AssistStream.Failure.invalid
        }
        var packet = Data()
        for index in 0..<2 {
            var pointer:UnsafePointer<UInt8>?
            var size = 0, count = 0, header:Int32 = 0
            guard CMVideoFormatDescriptionGetH264ParameterSetAtIndex(description,parameterSetIndex:index,
              parameterSetPointerOut:&pointer,parameterSetSizeOut:&size,parameterSetCountOut:&count,
              nalUnitHeaderLengthOut:&header) == noErr, let pointer,count == 2,header == 4,
              (2...4096).contains(size),pointer[0]&31 == (index == 0 ? 7 : 8) else { throw AssistStream.Failure.invalid }
            packet.append(startCode)
            packet.append(pointer,count:size)
        }
        let length = CMBlockBufferGetDataLength(block)
        guard length > 4,length <= videoLimit-packet.count else { throw AssistStream.Failure.invalid }
        var avcc = Data(count:length)
        defer { avcc.resetBytes(in:avcc.indices) }
        guard avcc.withUnsafeMutableBytes({ bytes in
            CMBlockBufferCopyDataBytes(block,atOffset:0,dataLength:length,destination:bytes.baseAddress!)
        }) == noErr else { throw AssistStream.Failure.invalid }
        var offset = 0, slices = 0
        while offset < length {
            guard length-offset >= 5 else { throw AssistStream.Failure.invalid }
            let size = avcc[offset..<offset+4].reduce(0) { $0*256 + Int($1) }
            offset += 4
            guard size >= 1,size <= length-offset else { throw AssistStream.Failure.invalid }
            switch avcc[offset]&31 {
            case 5:
                slices += 1
                guard slices <= 62 else { throw AssistStream.Failure.invalid }
                packet.append(startCode)
                packet.append(avcc[offset..<offset+size])
            case 6,9: break // Exclude SEI and access unit delimiters.
            default: throw AssistStream.Failure.invalid
            }
            offset += size
        }
        guard slices > 0 else { throw AssistStream.Failure.invalid }
        return packet
    }
}

final class WindowVideoDecoder {
    private var session:VTDecompressionSession?
    private var format:CMVideoFormatDescription?

    deinit { if let session { VTDecompressionSessionInvalidate(session) } }

    // Reuse a hardware session only with the exact same parameter sets.
    private func decoder(_ description:CMVideoFormatDescription) throws -> VTDecompressionSession {
        if let session,let format,CMFormatDescriptionEqual(format,otherFormatDescription:description) { return session }
        if let session { VTDecompressionSessionInvalidate(session) }
        session = nil
        let spec = [kVTVideoDecoderSpecification_RequireHardwareAcceleratedVideoDecoder:true] as CFDictionary
        let output = [kCVPixelBufferPixelFormatTypeKey:kCVPixelFormatType_32BGRA] as CFDictionary
        var created:VTDecompressionSession?
        guard VTDecompressionSessionCreate(allocator:nil,formatDescription:description,decoderSpecification:spec,
            imageBufferAttributes:output,outputCallback:nil,decompressionSessionOut:&created) == noErr,let created,
            hardware(created,kVTDecompressionPropertyKey_UsingHardwareAcceleratedVideoDecoder) else {
            throw AssistStream.Failure.invalid
        }
        format = description
        session = created
        return created
    }

    func decode(_ packet:Data) throws -> Data {
        guard (18...videoLimit).contains(packet.count),packet.starts(with:startCode) else { throw AssistStream.Failure.invalid }
        var ranges:[Range<Int>] = [], offset = 0
        while offset < packet.count {
            guard ranges.count < 64 else { throw AssistStream.Failure.invalid }
            let start = offset+4
            guard start+2 <= packet.count else { throw AssistStream.Failure.invalid }
            let end = packet.range(of:startCode,in:start..<packet.count)?.lowerBound ?? packet.count
            let type:UInt8 = ranges.isEmpty ? 7 : ranges.count == 1 ? 8 : 5
            guard packet[start]&0x80 == 0,packet[start]&0x60 != 0,packet[start]&31 == type,end-start >= 2,
                  (type == 5 || end-start <= 4096) else { throw AssistStream.Failure.invalid }
            ranges.append(start..<end)
            offset = end
        }
        guard ranges.count >= 3 else { throw AssistStream.Failure.invalid }
        var description:CMVideoFormatDescription?
        let status = packet.withUnsafeBytes { raw -> OSStatus in
            let first = raw.bindMemory(to:UInt8.self).baseAddress!
            let sets = ranges.prefix(2).map{ first.advanced(by:$0.lowerBound) }
            return CMVideoFormatDescriptionCreateFromH264ParameterSets(allocator:nil,parameterSetCount:2,
                parameterSetPointers:sets,parameterSetSizes:ranges.prefix(2).map(\.count),nalUnitHeaderLength:4,
                formatDescriptionOut:&description)
        }
        guard status == noErr,let description else { throw AssistStream.Failure.invalid }
        let size = CMVideoFormatDescriptionGetDimensions(description)
        guard (2...1152).contains(size.width),(2...1152).contains(size.height),
              size.width%2 == 0,size.height%2 == 0 else { throw AssistStream.Failure.invalid }
        var coded = Data()
        defer { coded.resetBytes(in:coded.indices) }
        for range in ranges.dropFirst(2) {
            var n = UInt32(range.count).bigEndian
            withUnsafeBytes(of:&n) { coded.append(contentsOf:$0) }
            coded.append(packet[range])
        }
        var memory:CMBlockBuffer?
        guard CMBlockBufferCreateWithMemoryBlock(allocator:nil,memoryBlock:nil,blockLength:coded.count,
            blockAllocator:nil,customBlockSource:nil,offsetToData:0,dataLength:coded.count,flags:0,
            blockBufferOut:&memory) == noErr,let memory,
            coded.withUnsafeBytes({ raw in CMBlockBufferReplaceDataBytes(with:raw.baseAddress!,
             blockBuffer:memory,offsetIntoDestination:0,dataLength:raw.count) }) == noErr else { throw AssistStream.Failure.invalid }
        var sample:CMSampleBuffer?
        let timing = CMSampleTimingInfo(duration:.invalid,presentationTimeStamp:CMClockGetTime(CMClockGetHostTimeClock()),
                                        decodeTimeStamp:.invalid)
        guard CMSampleBufferCreateReady(allocator:nil,dataBuffer:memory,formatDescription:description,sampleCount:1,
            sampleTimingEntryCount:1,sampleTimingArray:[timing],sampleSizeEntryCount:1,sampleSizeArray:[coded.count],
            sampleBufferOut:&sample) == noErr,let sample else { throw AssistStream.Failure.invalid }
        let active = try decoder(description)
        let output = VideoResult<CVPixelBuffer>()
        let decoded = VTDecompressionSessionDecodeFrame(active,sampleBuffer:sample,flags:[],infoFlagsOut:nil) {
            code,flags,buffer,_,_ in
            if code == noErr && !flags.contains(.frameDropped) { output.value = buffer }
        }
        guard decoded == noErr,let buffer = output.value,
              CVPixelBufferGetWidth(buffer) == Int(size.width),CVPixelBufferGetHeight(buffer) == Int(size.height) else {
            throw AssistStream.Failure.invalid
        }
        var image:CGImage?
        guard VTCreateCGImageFromCVPixelBuffer(buffer,options:nil,imageOut:&image) == noErr,let image,
              let jpeg = CFDataCreateMutable(nil,0),
              let dest = CGImageDestinationCreateWithData(jpeg,"public.jpeg" as CFString,1,nil) else {
            throw AssistStream.Failure.invalid
        }
        CGImageDestinationAddImage(dest,image,[kCGImageDestinationLossyCompressionQuality:0.84] as CFDictionary)
        guard CGImageDestinationFinalize(dest),CFDataGetLength(jpeg) <= videoLimit else { throw AssistStream.Failure.invalid }
        return jpeg as Data
    }

    static func run() -> Never {
        let decoder = WindowVideoDecoder()
        do {
            while true {
                let header = FileHandle.standardInput.readData(ofLength:4)
                if header.isEmpty { exit(0) }
                guard header.count == 4 else { exit(1) }
                let n = header.reduce(0) { $0*256 + Int($1) }
                guard (18...videoLimit).contains(n) else { exit(1) }
                try autoreleasepool {
                    var packet = FileHandle.standardInput.readData(ofLength:n)
                    defer { packet.resetBytes(in:packet.indices) }
                    guard packet.count == n else { throw AssistStream.Failure.invalid }
                    var jpeg = try decoder.decode(packet)
                    defer { jpeg.resetBytes(in:jpeg.indices) }
                    var length = UInt32(jpeg.count).bigEndian
                    try withUnsafeBytes(of:&length) { try FileHandle.standardOutput.write(contentsOf:Data($0)) }
                    try FileHandle.standardOutput.write(contentsOf:jpeg)
                }
            }
        } catch { exit(1) }
    }
}
