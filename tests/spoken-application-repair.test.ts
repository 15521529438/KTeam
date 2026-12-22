import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isApplicationSpelling,repairApplication} from '../src/service/spoken-application-repair.js';

const corrected=(name:string)=>({name,explicit:true,corrected:true});

test('解释用字只能接续待纠正的应用名，也可以跟在同一句打开指令后',()=>{
 const previous='青期';
 for(const speech of ['亲区是棋盘的棋。','其实棋盘的棋。','棋是棋盘的棋','不是奇，是棋盘的棋','棋盘的棋','期是棋盘的期','我指的是棋盘的棋']){
  assert.equal(isApplicationSpelling(speech),true,speech);
  assert.equal(repairApplication(speech),undefined,speech);
  assert.deepEqual(repairApplication(speech,previous),corrected('青棋'),speech);
  assert.deepEqual(repairApplication('请打开'+previous+'，'+speech),corrected('青棋'),speech);
 }
 assert.deepEqual(repairApplication('打开青期。亲区是棋盘的棋。其实棋盘的棋。'),corrected('青棋'));
 for(const speech of ['打开青期。\n亲区是棋盘的棋。\r\n其实棋盘的棋。','打开青期\n棋盘的棋','打开青期棋是棋盘的棋','打开青期其实棋盘的棋']){
  assert.equal(isApplicationSpelling(speech),true,speech);
  assert.deepEqual(repairApplication(speech),corrected('青棋'),speech);
 }
 for(const speech of ['打开青期棋盘的棋','打开青棋，棋是棋盘的棋','打开青棋棋盘的棋']){
  assert.equal(isApplicationSpelling(speech),true,speech);
  assert.deepEqual(repairApplication(speech),corrected('青棋'),speech);
 }
 assert.equal(isApplicationSpelling('打开青期新棋盘的棋'),true);
 assert.equal(repairApplication('打开青期新棋盘的棋'),undefined);
 assert.equal(repairApplication('其实棋盘的棋。','青棋'),undefined);
});

test('首字、序号或末字只能修改同音的一处，不按位置猜别的音',()=>{
 for(const [name,hint,expected] of [
  ['心海','首字是新年的新','新海'],['心海','第一个字是新年的新','新海'],
  ['心心','第二个字是心情的心','心心'],['心心','第二个字是新年的新','心新'],
  ['心心','第2字是新年的新','心新'],['心心','最后一个字是新年的新','心新'],
  ['青木','木是目录的目','青目'],['晴空','晴是青色的青','青空']
 ] as const){
  const result=repairApplication(hint,name);
  assert.deepEqual(result,expected===name?undefined:corrected(expected),hint);
 }
});

test('拒绝否定、提问、敏感动作、异音、歧义和互相冲突的解释',()=>{
 for(const speech of ['不要打开','不是奇','不对，棋盘的棋','别打开青期，棋盘的棋','取消，棋盘的棋','解释棋盘的棋',
  '这句话是棋盘的棋','棋盘的棋吗','棋盘的棋？','其实棋盘的棋，打开别的','不是奇，换成星空',
  '先打开青期再点击，棋盘的棋','打开青期，棋盘的棋，然后复制','棋盘的棋，期限的期','棋盘的棋，旗子的旗',
  '第一字是棋盘的棋','第3个字是棋盘的棋','不是青，是棋盘的棋','木是棋盘的棋','天气是棋盘的棋','棋盘的月',
  '打开青期，棋盘的棋。取消','打开青期取消，棋盘的棋','打开青期\n打开天空','打开青期\t棋盘的棋','打开青期\r棋盘的棋','棋盘的棋\u0000','棋盘的棋，','棋盘的棋，停止',
  '密码的密','终端的端','打开青期','青期','天空的空','棋的棋','奇奇的奇','「棋盘的棋」']){
  assert.equal(repairApplication(speech,'青期'),undefined,speech);
 }
 for(const name of ['打开青期','青期/','青期\n','期期','终端','云朵','青期，然后点击','甲'.repeat(100)]){
  assert.equal(repairApplication('棋盘的棋',name),undefined,name);
 }
 assert.equal(isApplicationSpelling('棋盘的棋是什么？'),false);
 assert.equal(isApplicationSpelling('棋盘的棋，然后点击'),false);
 assert.equal(isApplicationSpelling('打开项目里的群'),false);
});
