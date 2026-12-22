import CoreGraphics
import Foundation

typealias Action = AssistApplication
typealias Status = Action.Status

// Exercise the shipped resolver on this Mac, but never authorize a launch
// from the fixture process.
if CommandLine.arguments.dropFirst() == ["--assist-application-index"] {
    Action.serveIndex()
    exit(0)
}
if CommandLine.arguments.count > 1 {
    let inspect = CommandLine.arguments[1] == "--assist-application-check"
    let args = Array(CommandLine.arguments.dropFirst(2))
    let result = CommandLine.arguments[1] == "--assist-application-source" ?
        Action.sourceCredential(args,trustedParent:false) : Action.run(args,inspect:inspect,trustedParent:inspect)
    print(String(decoding:try JSONSerialization.data(withJSONObject:result),as:UTF8.self))
    exit(0)
}

precondition(Action.key("  Ｅxample   助手  ") == "example 助手")
for unsafe in [""," --help","tool\n","/tmp/Example","file:///foo","com.example.app","https://example.org",
               "app;cmd","$(cmd)","foo|bar","foo\u{202e}app",String(repeating:"a",count:65)] {
    precondition(Action.key(unsafe) == nil)
}
for blocked in ["com.apple.Terminal","org.example.Passwords","com.apple.systempreferences","com.kteam.private"] {
    precondition(!Action.allowed(blocked,["Example"]))
}
precondition(!Action.allowed("org.example.safe",["Example","脚本编辑器"]))
precondition(Action.allowed("org.example.safe",["Example"]))

let aliases = ["Example Studio","Studio"]
precondition(Action.named("example studio",aliases:aliases))
precondition(Action.named("studio",aliases:aliases))
precondition(!Action.named("example",aliases:aliases))
precondition(!Action.named("studio",aliases:["Example Studio"]))
precondition(!Action.named("studio",aliases:["Studio Beta"]))
precondition(!Action.named("studio",aliases:["Studios"]))

func match(_ name:String,in entries:[Action.Names],inspect:Bool) throws -> Action.NameMatch {
    try Action.NameIndex(entries).match(name,inspect:inspect)
}
func appName(_ label:String) -> Action.Names { .init(file:label,declared:[label,label]) }
func nameFailure(_ name:String,_ entries:[Action.Names],_ status:Status = .notFound,inspect:Bool = true) {
    do {
        _ = try match(name,in:entries,inspect:inspect)
        fatalError("unexpected short application name match")
    } catch { precondition(error as? Status == status) }
}
let full = appName("星河青禾")
let pair = [full,Action.Names(file:"Example",declared:["Example","星河青禾"])]
let exact = try match("青禾",in:pair + [appName("青禾")],inspect:true)
precondition(exact.indices == [2] && !exact.suggestion && exact.fullName == nil)
let short = try match("青禾",in:pair + [appName("清河")],inspect:false)
precondition(short.indices == [0,1] && !short.suggestion && short.fullName == "星河青禾")
let heard = try match("清河",in:pair,inspect:true)
precondition(heard.indices == [0,1] && heard.suggestion && heard.fullName == "星河青禾")
let differentTone = try match("晴河",in:pair,inspect:true)
precondition(differentTone.suggestion && differentTone.fullName == "星河青禾")
for name in ["青河","星河青河"] {
    for inspect in [true,false] {
        for only:String? in [nil,name] {
            let resolved = try Action.NameIndex(pair,only:only).match(name,inspect:inspect)
            precondition(!resolved.suggestion && resolved.indices == [0,1] && resolved.fullName == "星河青禾")
        }
        let literal = try match(name,in:pair + [appName(name)],inspect:inspect)
        precondition(literal.indices == [2] && literal.fullName == nil && !literal.suggestion)
        nameFailure(name,pair + [appName("星河清禾")],.ambiguous,inspect:inspect)
        nameFailure(name,pair + [.init(file:"星河青禾",declared:["Other"])],.ambiguous,inspect:inspect)
        nameFailure(name,[.init(file:"星河青禾",declared:["Other"])],inspect:inspect)
    }
}
let toneMismatch = try match("晴禾",in:pair,inspect:true)
precondition(toneMismatch.suggestion)
nameFailure("晴禾",pair,inspect:false)
nameFailure("设置",[appName("星河设至")],inspect:false)
nameFailure("青期",pair,inspect:false)
nameFailure("清河",pair,inspect:false)
nameFailure("青禾",pair + [appName("山间青禾")],.ambiguous)
nameFailure("清河",pair + [appName("山间青禾")],.ambiguous)
nameFailure("禾",pair)
nameFailure("河青",pair)
nameFailure("星河",pair)
nameFailure("青禾",[appName("星河青禾专业版")])
nameFailure("青禾",[.init(file:"星河青禾",declared:["Other"])])
nameFailure("青禾",pair + [.init(file:"星河青禾",declared:["Other"])],.ambiguous)
nameFailure("青禾",[.init(file:"Other",declared:["bad://青禾"])])
nameFailure("studio",[appName("Example Studio")])
for word in ["侧边栏","联系人","信息","面板","输入框","消息","设置","文档","助手"] {
    nameFailure(word,[appName("示例" + word)])
    let explicit = try match(word,in:[appName(word)],inspect:true)
    precondition(explicit.fullName == nil && !explicit.suggestion)
}

// A switch binding exposes no application, process start, window title,
// document or capture stamp. It cannot survive input or a window change.
func proof(_ parent:pid_t=11,_ pid:pid_t=42,_ window:CGWindowID=37,
           _ identity:String="1.2-actual",_ input:[UInt32]=[10,20]) -> Action.SwitchSource {
    Action.SwitchSource(parent:parent,pid:pid,window:window,identity:identity,input:input)
}
let original = proof()
precondition(original == proof())
precondition(original.matches(42,37,original.stamp))
precondition(!original.matches(42,37,"1.2-actual"))
precondition(!original.matches(42,38,original.stamp))
precondition(!original.matches(43,37,original.stamp))
precondition(Set(original.payload.keys) == Set(["pid","window","stamp"]))
precondition(original.stamp.hasPrefix("switch1-") && original.stamp.count == 72)
precondition(original != proof(12))
precondition(original != proof(11,43))
precondition(original != proof(11,42,38))
precondition(original != proof(11,42,37,"2.3-restarted"))
precondition(original != proof(11,42,37,"1.2-actual",[10,21]))
precondition(Action.sourceCredential([],trustedParent:false)["status"] as? String == "blocked")
precondition(Action.sourceCredential(["other"],trustedParent:true)["status"] as? String == "blocked")

let desktop = proof(11,42,0)
precondition(!original.matches(42,0,desktop.stamp))
precondition(!desktop.matches(42,0,original.stamp))
func row(_ pid:pid_t,_ id:CGWindowID,_ layer:Int=0,_ name:String="") -> [String:Any] {
    [kCGWindowOwnerPID as String:pid,kCGWindowNumber as String:id,
     kCGWindowLayer as String:layer,kCGWindowOwnerName as String:name]
}
let menu = row(9,101,25), background = row(5,109), document = row(42,37)
let visible = [menu,background]
func window(_ front:[[String:Any]],_ all:[[String:Any]]?,_ owners:Set<pid_t>=[]) -> CGWindowID? {
    Action.switchWindow(front,pid:42,permissionOwners:owners,all:{all})
}
precondition(window(visible,visible) == 0)
precondition(window([menu,document,background],nil) == 37)
precondition(window(visible + [document],visible + [document]) == nil)
precondition(window(visible,visible + [document]) == 0)
var otherSpace = document
otherSpace[kCGWindowIsOnscreen as String] = false
precondition(window(visible,visible + [otherSpace]) == 0)
otherSpace[kCGWindowIsOnscreen as String] = true
precondition(window(visible,visible + [otherSpace]) == nil)
otherSpace[kCGWindowIsOnscreen as String] = "unknown"
precondition(window(visible,visible + [otherSpace]) == nil)
precondition(window(visible,nil) == nil && window(visible,[]) == nil)
precondition(window(visible,[background]) == nil)
precondition(window(visible,visible + [[:]]) == nil)
precondition(window(visible + [[:]],visible) == nil)
precondition(window(visible,visible,[9]) == nil)
precondition(window([row(7,100,8,"SecurityAgent"),document],nil) == nil)
precondition(Action.permissionAgent("com.apple.coreauthui"))
precondition(Action.permissionAgent("com.apple.security.agent"))
precondition(!Action.permissionAgent("org.example.app"))

let first = Action.App(url:URL(fileURLWithPath:"/Applications/Example.app"),bundle:"org.example.app",signer:"A",hashes:["one"])
let other = Action.App(url:URL(fileURLWithPath:"/Users/demo/Applications/Example.app"),bundle:first.bundle,signer:"A",hashes:["native","two"])
let conflict = Action.App(url:other.url,bundle:first.bundle,signer:"B",hashes:["three"])
let instances = [first,other]
let current = Action.Instance(pid:42,app:other,stamp:"1.2-two",visible:true)
let hidden = Action.Instance(pid:42,app:other,stamp:"1.2-two",visible:false)
let restarted = Action.Instance(pid:42,app:other,stamp:"2.2-two",visible:true)
func rejection(_ matches:[Action.App],_ processes:[Action.Instance],_ status:Status) {
    do {
        _ = try Action.choose("example",matches,processes,front:8)
        fatalError("unexpectedly found a unique application")
    } catch { precondition(error as? Status == status) }
}
rejection([],[],.notFound)
rejection([first,conflict],[],.ambiguous)
rejection(instances,[current,current],.ambiguous)
rejection([first],[current],.changed)
rejection(instances,[.init(pid:42,app:other,stamp:"1.2-different",visible:true)],.changed)

// An independently verified older image may only be activated in place.
// It cannot cause a new application launch, even when all windows are hidden.
let installed = Action.App(url:other.url,bundle:first.bundle,signer:first.signer,hashes:["new-version"])
let updated = try Action.choose("example",[first,installed],[hidden],front:8)
precondition(updated.activateOnly && updated.status == .running)
precondition(updated.verifies(42,hidden.stamp))
precondition(!updated.verifies(42,"1.2-new-version"))
precondition(!updated.verifies(43,hidden.stamp))
rejection([installed],[.init(pid:42,app:conflict,stamp:"1.2-three",visible:true)],.changed)
let otherProduct = Action.App(url:other.url,bundle:"org.example.different",signer:first.signer,hashes:["two"])
rejection([installed],[.init(pid:42,app:otherProduct,stamp:hidden.stamp,visible:true)],.changed)
rejection([first,otherProduct],[],.ambiguous)

let cold = try Action.choose("example",instances,[],front:8)
let running = try Action.choose("example",instances,[current],front:8)
let already = try Action.choose("example",instances,[current],front:42)
let restore = try Action.choose("example",instances,[hidden],front:42)
let replaced = try Action.choose("example",instances,[restarted],front:8)
precondition(Set(exact.preview(cold).keys) == Set(["status","binding"]))
precondition(Set(short.preview(running).keys) == Set(["status","binding","fullName"]))
precondition(short.preview(running)["status"] as? String == "running")
precondition(short.preview(running)["binding"] as? String == running.binding)
precondition(Set(heard.preview(running).keys) == Set(["status","fullName"]))
precondition(heard.preview(running)["status"] as? String == "suggestion")
precondition(heard.preview(running)["fullName"] as? String == "星河青禾")
precondition(!cold.activateOnly && !restore.activateOnly && running.activateOnly)
precondition(cold.verifies(8,"1.2-one") && !cold.verifies(8,"1.2-changed"))
precondition(cold.app == first && cold.status == .installed)
precondition(running.app == other && running.status == .running)
precondition(restore.app == other && restore.status == .running)
precondition(already.app == other && already.status == .already)
precondition(Set([cold.binding,running.binding,already.binding,replaced.binding]).count == 4)

func exercise(_ plan:Action.Plan,_ expected:Status,count:Int=0,binding:String?=nil,
              source:Bool=true,interrupted:Status?=nil,accepted:Bool=true,seen:Bool=true,after:Status?=nil) {
    var countIssued = 0
    let status = Action.dispatch(plan,binding:binding ?? plan.binding,sourceCurrent:{source},
        interruption:{countIssued == 0 ? interrupted : after},issue:{countIssued += 1; return accepted},verified:{seen})
    precondition(status == expected && countIssued == count)
}
exercise(already,.already)
exercise(already,.changed,seen:false)
exercise(cold,.launched,count:1)
exercise(running,.activated,count:1)
exercise(updated,.activated,count:1)
exercise(updated,.changed,binding:restore.binding)
exercise(restore,.activated,count:1)
exercise(running,.changed,binding:replaced.binding)
exercise(cold,.changed,source:false)
exercise(running,.blocked,interrupted:.blocked)
exercise(running,.takenOver,interrupted:.takenOver)
exercise(cold,.unknown,count:1,accepted:false)
exercise(restore,.unknown,count:1,seen:false)
exercise(running,.unknown,count:1,after:.takenOver)
exercise(replaced,.activated,count:1)
precondition(Action.run(["Example"],inspect:false,trustedParent:true)["status"] as? String == "blocked")
precondition(Action.run(["Example","1","2","stamp",cold.binding],inspect:false,trustedParent:false)["status"] as? String == "blocked")
print("passed")
