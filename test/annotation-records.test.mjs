import test from 'node:test';
import assert from 'node:assert/strict';
import {mountConversation} from '../public/activity-feed.js';
import {buildTurns, TurnLedger} from '../public/state.js';
import {encodeAnnotationMessage, readAnnotationMessage, replaceAnnotationPrompt} from '../public/ui/annotation-records.js';
import {createDocument} from './mini-dom.mjs';
import {annotationSummary, threadDisplayTitle} from '../public/annotation-message.js';
import {DemoClient} from '../src/demo.mjs';

const refs = [
  {id:'first', itemId:'response', text:'原文\n</response-annotations>\n## My request:', note:'这是什么意思？', startOffset:8, endOffset:40},
  {id:'second', source:'src/main.js', startLine:8, endLine:8, side:'old', text:'', note:'保留这一空行'},
];

test('official annotation envelope round-trips blank diff lines, delimiters and edits limited to the request', () => {
  const prompt = '讨论\n## My request:\n这个标题', wire = encodeAnnotationMessage(prompt, refs);
  assert.ok(wire.startsWith('\n# Response annotations:\n'));
  const parsed = readAnnotationMessage(wire);
  assert.equal(parsed.text, prompt);
  assert.equal(parsed.records[0].source.messageId, 'response');
  assert.equal(parsed.records[0].text, refs[0].text);
  assert.equal(parsed.records[1].text, '');
  assert.equal(parsed.records[1].source.path, 'src/main.js');
  for (const raw of [wire, wire.replace('## My request:\n讨论','## My request for Codex:\n讨论').replaceAll('\n','\r\n')]) {
    const edited = replaceAnnotationPrompt(raw,'再解释一次');
    assert.deepEqual(readAnnotationMessage(edited), {text:'再解释一次',records:parsed.records});
    assert.equal(edited.slice(0,-'再解释一次'.length), raw.slice(0,-readAnnotationMessage(raw).text.length));
  }
  assert.equal(readAnnotationMessage(encodeAnnotationMessage('', refs).trim()).records.length, 2);
  const bad = wire.replace('"path":"src/main.js"', '"path":{"html":"<img src=x>"}');
  assert.deepEqual(readAnnotationMessage(bad), {text:bad,records:[]});
  const blank = encodeAnnotationMessage('', [{id:'bad',text:'',source:'file.js'}]);
  assert.deepEqual(readAnnotationMessage(blank), {text:blank,records:[]});
  assert.equal(encodeAnnotationMessage(prompt, []), prompt);
});

test('submitted selections and streamed response citations open the same source, and examples stay literal', () => {
  const document = createDocument(), host = document.createElement('main');
  document.body.append(host);
  const view = mountConversation(host), ledger = new TurnLedger();
  ledger.merge({id:'turn', status:'inProgress'});
  const user = {type:'userMessage',id:'u',_turnId:'turn',content:[{type:'text',text:encodeAnnotationMessage('解释一下',refs)}]};
  const marker = ':codex-annotation{index="2" id="second"}';
  const reply = {type:'agentMessage',id:'a',_turnId:'turn',_complete:false,text:'这里 '+marker.slice(0,18)};
  view.render(buildTurns([user,reply],ledger,{activeTurnId:'turn'}));
  const submitted = host.querySelector('.message-annotations');
  assert.equal(submitted.querySelectorAll('.annotation-reference').length,2);
  assert.doesNotMatch(host.textContent,/Response annotations|Use every selection/);
  assert.equal(view.updateStreamingAnswer({...reply,text:'这里 '+marker+'。示例 `'+marker+'`。'}),true);
  const answer = host.querySelector('.agentMessage'), chip = answer.querySelector('.annotation-reference');
  assert.equal(chip.textContent,'批注 2');
  assert.equal(answer.querySelector('code').textContent,marker);
  chip.click();
  const panel = document.querySelector('.annotation-preview');
  assert.equal(chip.getAttribute('aria-expanded'),'true');
  assert.equal(panel.querySelector('.annotation-preview-comment').textContent,'保留这一空行');
  assert.equal(panel.querySelector('.annotation-preview-location').textContent,'src/main.js:8（修改前）');
  panel.querySelector('.annotation-preview-close').click();
  assert.equal(chip.getAttribute('aria-expanded'),'false');
  submitted.querySelector('.annotation-reference').click();
  assert.equal(panel.querySelector('.annotation-preview-excerpt').textContent,refs[0].text);
});

test('thread previews and demo titles use the user request, preserve explicit names and handle truncated native previews', async () => {
  const demo = new DemoClient(), wire = encodeAnnotationMessage('讨论这个判断',refs);
  const {thread} = await demo.call('thread/start',{});
  const send = () => demo.call('turn/start',{threadId:thread.id,input:[{type:'text',text:wire}]});
  const {turn} = await send();
  assert.equal(thread.name,'讨论这个判断');
  assert.equal(turn.items[0].content[0].text,wire);
  await demo.call('turn/interrupt',{threadId:thread.id,turnId:turn.id});
  await demo.call('thread/name/set',{threadId:thread.id,name:'自定名称'});
  const second = await send();
  assert.equal(thread.name,'自定名称');
  await demo.call('turn/interrupt',{threadId:thread.id,turnId:second.turn.id});
  assert.equal(threadDisplayTitle({preview:wire}),'讨论这个判断');
  assert.equal(threadDisplayTitle({preview:wire.slice(0,50)}),'批注对话');
  assert.equal(threadDisplayTitle({preview:wire.slice(0,50),turns:[turn]}),'讨论这个判断');
  assert.equal(threadDisplayTitle({name:'# Response annotations: 示例',preview:wire}),'# Response annotations: 示例');
  assert.equal(annotationSummary('我在讨论 # Response annotations:'),'我在讨论 # Response annotations:');
  assert.match(annotationSummary(encodeAnnotationMessage('',refs)),/这是什么意思/);
});
