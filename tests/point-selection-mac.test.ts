import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

function probe(fixture:string,extra:string[]=[]){
  const root=fileURLToPath(new URL('../..',import.meta.url));
  const dir=mkdtempSync(join(tmpdir(),'kteam-'+fixture+'-'));
  try{
    const sources=['Selection','MessageSelection','CanvasSelection','LocalRecognition','PermissionCard','PermissionGuide',...extra]
      .map(name=>join(root,'desktop','point-ask',name+'.swift'));
    const executable=join(dir,'probe');
    const arch=process.arch==='arm64'?'arm64':'x86_64';
    execFileSync('xcrun',['--sdk','macosx','swiftc','-swift-version','5','-target',arch+'-apple-macos12.0',...sources,
      join(root,'tests','fixtures',fixture,'main.swift'),'-o',executable],{timeout:120000});
    assert.equal(execFileSync(executable,[],{timeout:60000,encoding:'utf8'}).trim(),'passed');
    if(fixture==='voice-option'){
      const reply=execFileSync(executable,['--voice-option'],{input:'open\n',timeout:5000,encoding:'utf8'});
      assert.equal(reply,'ready\n');
    }
  }finally{rmSync(dir,{recursive:true,force:true});}
}

test('macOS point selection isolates chat bubbles and spreadsheet cells and recognizes text locally',
  {skip:process.platform!=='darwin'},()=>probe('point-selection'));

test('随处问原生输入栏贴边展开，提交失败保留草稿，回执和追问不重复',
  {skip:process.platform!=='darwin'},()=>probe('point-chat',['PanelLayout','Chat']));

test('随处问权限卡片仅拖动所属应用，权限确认、失败与取消不取决于拖放结果',
  {skip:process.platform!=='darwin'},()=>probe('point-permission'));

test('单独轻按 Option 才触发，组合输入、拖动、超时和安全输入均可取消并恢复',
  {skip:process.platform!=='darwin'},()=>probe('voice-option',['VoiceOption']));
