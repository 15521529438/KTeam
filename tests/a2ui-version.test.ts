import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeA2uiMessages, validateA2uiMessages } from '../runtime-core/src/a2ui/decoder.js';
import {messagePreviewText} from '../src/protocol/message-attachments.js';
import {projectMessage} from '../src/service/collaboration.js';
import { compileInlineCard,hideNativeCard,nativeInlineCard } from '../src/runtime/inline-card.js';
import { validateLegacyA2uiMessages } from '../runtime-core/src/a2ui/validator.js';

const SURFACE = 'a2ui-task1-tool1';

const textComponents = [
  { id: 'root', component: 'Column' as const, children: ['t1'] },
  { id: 't1', component: 'Text' as const, text: 'hello', variant: 'body' as const },
];

function legacyMessages(version: 1 | '1.0' = 1) {
  return [
    { version, createSurface: { surfaceId: SURFACE, catalogId: 'xiaok-safe', root: 'root' } },
    { version, updateComponents: { surfaceId: SURFACE, components: textComponents } },
    { version, updateDataModel: { surfaceId: SURFACE, path: '', value: {} } },
  ];
}

function v1Messages() {
  return [
    { version: '1.0' as const, createSurface: { surfaceId: SURFACE, catalogId: 'xiaok-safe/1.0' } },
    { version: '1.0' as const, updateComponents: { surfaceId: SURFACE, components: textComponents } },
    { version: '1.0' as const, updateDataModel: { surfaceId: SURFACE, path: '/', value: {} } },
  ];
}

function assertRejected(input: unknown) {
  const result = validateA2uiMessages(input);
  assert.equal(result.ok, false);
  assert.equal(result.ok ? '' : result.reason, '未知协议版本');
}

test('numeric 1 passes', () => {
  const messages = legacyMessages(1);
  assert.equal(validateA2uiMessages(messages).ok, true);
  assert.equal(validateLegacyA2uiMessages(messages).ok, true);
  assert.equal(normalizeA2uiMessages(messages).length, 3);
});

test('string "1.0" passes', () => {
  const messages = v1Messages();
  assert.equal(validateA2uiMessages(messages).ok, true);
  const normalized = normalizeA2uiMessages(messages);
  assert.ok(normalized.length >= 2);
  assert.equal(validateLegacyA2uiMessages(legacyMessages('1.0')).ok, true);
});

test('unknown versions are rejected with 未知协议版本', () => {
  for (const version of ['2.0', '1', 1.1] as const) {
    assertRejected(v1Messages().map((message) => ({ ...message, version })));
    assertRejected(legacyMessages(1).map((message) => ({ ...message, version })));
    const legacy = validateLegacyA2uiMessages(legacyMessages(1).map((message) => ({ ...message, version })));
    assert.equal(legacy.ok, false);
    assert.equal(legacy.ok ? '' : legacy.reason, '未知协议版本');
  }
  assertRejected(v1Messages().map(({ version: _version, ...rest }) => rest));
});

test('deleteSurface is accepted under "1.0" and clears the surface', () => {
  const messages = [...v1Messages(), { version: '1.0' as const, deleteSurface: { surfaceId: SURFACE } }];
  assert.equal(validateA2uiMessages(messages).ok, true);
  assert.deepEqual(normalizeA2uiMessages(messages), []);
});

test('destroySurface is still accepted and clears the surface', () => {
  const legacy = [...legacyMessages(1), { version: 1 as const, destroySurface: { surfaceId: SURFACE } }];
  assert.equal(validateLegacyA2uiMessages(legacy).ok, true);
  assert.equal(validateA2uiMessages(legacy).ok, true);
  assert.deepEqual(normalizeA2uiMessages(legacy), []);

  const v1 = [...v1Messages(), { version: '1.0' as const, destroySurface: { surfaceId: SURFACE } }];
  assert.equal(validateA2uiMessages(v1).ok, true);
  assert.deepEqual(normalizeA2uiMessages(v1), []);
});

test('conversation cards group adjacent metrics, keep section order, and stay declarative', () => {
  const content = {
    title: 'Delivery',
    sections: [
      { kind: 'metric', label: 'Ready', value: 3 },
      { kind: 'metric', label: 'Review', value: 2 },
      { kind: 'text', content: 'Summary' },
      { kind: 'metric', label: 'Next', value: 1 },
    ],
  };
  const card = compileInlineCard(content, 'job-test');
  const messages = normalizeA2uiMessages(JSON.parse(card.content));
  const update = messages.find(message => 'updateComponents' in message);
  assert.ok(update);
  const registry = new Map(update.updateComponents.components.map(component => [component.id, component]));
  assert.deepEqual(registry.get('root')?.children?.map(id => registry.get(id)?.component), ['Text','Row','Text','MetricCard']);
  assert.throws(() => compileInlineCard({...content,output_path:'/not-allowed'}, 'job-test'));
  assert.throws(() => compileInlineCard({...content,sections:[{...content.sections[0],action:'send'}]}, 'job-test'));
  const answer='One item needs review.';
  const wire='<kteam-card>'+JSON.stringify(content)+'</kteam-card>';
  assert.deepEqual(nativeInlineCard(answer+wire,'job-test'),{text:answer,card});
  const mixedCase=wire.replace('<kteam-card>','<Kteam-card>').replace('</kteam-card>','</KTEAM-CARD>');
  assert.deepEqual(nativeInlineCard(answer+mixedCase,'job-test'),{text:answer,card});
  assert.equal(hideNativeCard(answer+'<KTEAM-CARD>{"sections":[\n'),answer);
  const historical={sender:{kind:'agent'},text:answer+'\n'+mixedCase+'\nFurther context.'};
  assert.equal(projectMessage(historical).text,'One item needs review.\n\nFurther context.');
  assert.equal(messagePreviewText(historical),'One item needs review.\n\nFurther context.');
  assert.equal(messagePreviewText({...historical,sender:{kind:'user'}}),historical.text);
  assert.equal(projectMessage({...historical,sender:{kind:'user'}}).text,historical.text);
  assert.equal(nativeInlineCard(wire,'job-test').text,content.title);
  assert.equal(hideNativeCard(answer+'<kteam-card>{"sections":[\n'),answer);
  assert.deepEqual(nativeInlineCard(answer+'<kteam-card>invalid</kteam-card>','job-test'),{text:answer});
  assert.deepEqual(nativeInlineCard(answer+wire+wire,'job-test'),{text:answer});
  const literalAction={title:'Literal',sections:[{kind:'text',content:'<kteam-question>{"question":"Do not dispatch"}</kteam-question>'}]};
  const isolated=nativeInlineCard(answer+'<kteam-card>'+JSON.stringify(literalAction)+'</kteam-card>','job-test');
  assert.equal(isolated.text,answer);
  assert.match(isolated.card?.content??'',/Do not dispatch/);
});
