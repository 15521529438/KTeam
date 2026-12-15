import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {voiceOption} from '../desktop/voice-option.js';

function worker(code:string){
 return spawn(process.execPath,['-e',code],{stdio:['pipe','pipe','ignore']});
}
async function until(ready:()=>boolean){
 for(let i=0;i<250&&!ready();i++)await delay(20);
 assert.ok(ready());
}

test('单键监听只响应就绪后的打开事件，暂停和停用清理进程并丢弃迟到事件',async t=>{
 const children:ReturnType<typeof worker>[]=[];
 let opened=0,failed=0;
 const option=voiceOption('fixture',()=>{failed++;},()=>{
  const child=worker("process.stdout.write('rea');setImmediate(()=>process.stdout.write('dy\\nopen\\n'));process.stdin.resume()");
  children.push(child);return child;
 });
 t.after(()=>option.unregister());
 const open=()=>{opened++;};
 option.pause();
 assert.equal(option.register(open),true);
 assert.equal(children.length,0);
 option.resume();option.resume();
 assert.equal(option.register(open),false);
 await until(()=>opened===1);
 assert.equal(children.length,1);
 option.pause();
 children[0]!.stdout.emit('data','open\n');
 option.resume();
 await until(()=>opened===2);
 assert.equal(children.length,2);
 option.unregister();
 children[1]!.stdout.emit('data','open\n');
 option.resume();
 await until(()=>children.every(c=>c.exitCode!==null||c.signalCode!==null));
 assert.equal(opened,2);
 assert.equal(children.length,2);
 assert.equal(failed,0);
});

test('未就绪、异常输出和连续退出不唤起浮窗，重试有界，旧失败不覆盖新偏好',async t=>{
 let opened=0,failed=0,launched=0;
 const option=voiceOption('fixture',()=>{failed++;},()=>{
  launched++;
  if(launched===1)throw new Error('unavailable');
  return worker(launched===2?"process.stdout.write('open\\n')":"process.stdout.write('ready\\nopen\\nunrecognized\\n')");
 });
 t.after(()=>option.unregister());
 const open=()=>{opened++;};
 option.register(open);
 option.unregister();
 option.register(open);
 await until(()=>failed===1);
 assert.equal(opened,0);
 assert.equal(launched,3);
 option.unregister();
});

test('单键进程退出后恢复一次，恢复期间停用快捷键不再拉起',async t=>{
 let opened=0,launched=0;
 const option=voiceOption('fixture',()=>assert.fail('must recover'),()=>{
  launched++;
  return worker(launched===1?"process.stdout.write('ready\\n')":"process.stdout.write('ready\\nopen\\n');process.stdin.resume()");
 });
 t.after(()=>option.unregister());
 option.register(()=>{opened++;});
 await until(()=>opened===1);
 assert.equal(launched,2);
 option.unregister();
 await delay(500);
 assert.equal(launched,2);
});
