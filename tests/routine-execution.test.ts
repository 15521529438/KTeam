import {test} from 'node:test';
import assert from 'node:assert/strict';
import {routineTrialAction,routineTaskKind,routineContinuation,routineSessionScope,routineThreadId,routineExecutionMode} from '../src/protocol/routine-execution.js';

test('routine task kind is fixed by the model binding, not by the schedule or prompt text',()=>{
 assert.equal(routineExecutionMode({kind:'xiaok-hosted',modelId:'any'}),'hosted');
 assert.equal(routineTaskKind({kind:'xiaok-hosted',modelId:'any'}),'ai');
 assert.equal(routineTaskKind({kind:'local-native',modelId:'local-agent:grok'}),'public-search');
 assert.equal(routineTaskKind({kind:'local-native',modelId:'local-agent:codex'}),undefined);
 assert.equal(routineTaskKind(null),undefined);
});

test('only a repeated AI routine continues one thread',()=>{
 assert.equal(routineContinuation('ai',{kind:'interval'}),'thread');
 assert.equal(routineContinuation('ai',{kind:'daily'}),'thread');
 assert.equal(routineContinuation('ai',{kind:'once'}),'fresh');
 assert.equal(routineContinuation('public-search',{kind:'interval'}),'fresh');
 assert.equal(routineContinuation(undefined,{kind:'interval'}),'fresh');
});

test('fresh occurrences have separate thread IDs even at the same time and retain them on recovery',()=>{
 assert.equal(routineThreadId('routine:a','thread'),'routine-routine:a');
 assert.equal(routineThreadId('routine:a','fresh'),null);
 const first=routineThreadId('routine:a','fresh','job-first')!;
 assert.notEqual(first,routineThreadId('routine:a','fresh','job-second'));
 const job={trigger:'routine',originId:'run-first',routine:{threadId:first}};
 assert.deepEqual(routineSessionScope(job),{threadId:first,originId:'run-first'});
 assert.deepEqual(routineSessionScope({...job,trigger:'recovery'}),routineSessionScope(job));
 assert.equal(routineSessionScope({...job,trigger:'peer'}),undefined);
 assert.equal(routineSessionScope({...job,routine:{}}),undefined);
});

test('run now defaults to waiting, binds the visible job, and requires a target for cancellation',()=>{
 assert.deepEqual(routineTrialAction(),{onActive:'wait'});
 assert.deepEqual(routineTrialAction('old'),{onActive:'wait',waitJobId:'old'});
 assert.deepEqual(routineTrialAction(null,'read-only'),{onActive:'wait',mode:'read-only'});
 assert.deepEqual(routineTrialAction('old','cancel'),{onActive:'cancel',cancelJobId:'old'});
 assert.throws(()=>routineTrialAction(null,'cancel'),/routine_run_not_active/);
});
