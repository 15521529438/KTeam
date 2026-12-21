import Foundation

typealias Action = AssistApplication
typealias Status = Action.Status

// Exercise the shipped resolver on this Mac, but never authorize a launch
// from the fixture process.
if CommandLine.arguments.count > 1 {
    let inspect = CommandLine.arguments[1] == "--assist-application-check"
    let result = Action.run(Array(CommandLine.arguments.dropFirst(2)),inspect:inspect,trustedParent:inspect)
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

let first = Action.App(url:URL(fileURLWithPath:"/Applications/Example.app"),bundle:"org.example.app",signer:"A",hashes:["one"])
let other = Action.App(url:URL(fileURLWithPath:"/Users/demo/Applications/Example.app"),bundle:first.bundle,signer:"A",hashes:["native","two"])
let conflict = Action.App(url:other.url,bundle:first.bundle,signer:"B",hashes:["three"])
let instances = [first,other]
let current = Action.Instance(pid:42,url:other.url,stamp:"1.2-two",visible:true)
let hidden = Action.Instance(pid:42,url:other.url,stamp:"1.2-two",visible:false)
let restarted = Action.Instance(pid:42,url:other.url,stamp:"2.2-two",visible:true)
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
rejection(instances,[.init(pid:42,url:other.url,stamp:"1.2-different",visible:true)],.changed)

let cold = try Action.choose("example",instances,[],front:8)
let running = try Action.choose("example",instances,[current],front:8)
let already = try Action.choose("example",instances,[current],front:42)
let restore = try Action.choose("example",instances,[hidden],front:42)
let replaced = try Action.choose("example",instances,[restarted],front:8)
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
