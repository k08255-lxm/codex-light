import test from 'node:test';
import assert from 'node:assert/strict';
import { AttachmentDraft, IMAGE_LIMITS, validateImageSelection, discardImageUploads } from '../public/attachments.js';
import { createDocument } from './mini-dom.mjs';
import { createSideChatDraft, mountSideChatComposer, clearSideChatAttachments } from '../public/ui/side-chat-composer.js';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const record=n=>({id:id(n),name:`image-${n}.png`,size:1024,mime:'image/png'});
test('discard requires a positive server acknowledgment and sends only image IDs',async()=>{
  const requests=[],api=async(...args)=>{requests.push(args);return {ok:requests.length===2};};
  await discardImageUploads(api,[]);
  await assert.rejects(discardImageUploads(api,[id(1)]),/未确认/);
  await discardImageUploads(api,[id(1)]);
  assert.deepEqual(requests,Array(2).fill(['/api/uploads/discard',{ids:[id(1)]}]));
});
test('side chat retains an unconfirmed image, retries its ID and never discards a different or submitted draft',async()=>{
  const document=createDocument(),panel=document.createElement('aside'),form=document.createElement('form'),field=document.createElement('textarea'),send=document.createElement('button');
  document.body.append(panel);panel.append(form);form.append(field,send);
  document.defaultView.Option=class {constructor(label,value){const el=document.createElement('option');el.textContent=label;el.value=value;return el;}};
  const chat=createSideChatDraft({}),other=createSideChatDraft({}),requests=[],ack=Promise.withResolvers();
  chat.images.add(record(1));other.images.add(record(2));let active=chat;
  const composer=mountSideChatComposer({document,form,field,send,current:()=>active,getModels:()=>[],getDefaults:()=>({}),onChange(){},
    discardImages:async ids=>{requests.push(ids);if(requests.length===1)throw new Error('断开连接');await ack.promise;}});
  composer.renderAttachments(chat);
  const remove=()=>form.querySelectorAll('button').find(button=>button.title==='取消附带 image-1.png');
  chat.pending={};remove().click();assert.equal(requests.length,0);chat.pending=null;
  remove().click();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(chat.images.ids(),[id(1)]);assert.match(chat.error,/可再次点击/);
  remove().click();remove().click();assert.equal(chat.uploading,true);
  active=other;composer.renderAttachments(other);ack.resolve();await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(chat.images.ids(),[]);assert.deepEqual(other.images.ids(),[id(2)]);
  clearSideChatAttachments(other);assert.deepEqual(requests,[[id(1)],[id(1)]]);
});
test('client permits only bounded supported image selections',()=>{validateImageSelection([{name:'a.png',type:'image/png',size:10}]);assert.throws(()=>validateImageSelection([{name:'a.svg',type:'image/svg+xml',size:10}]));assert.throws(()=>validateImageSelection([{name:'a.png',type:'image/png',size:IMAGE_LIMITS.bytes+1}]));assert.throws(()=>validateImageSelection([{name:'a.png',type:'image/png',size:10}],5));assert.throws(()=>validateImageSelection([{name:'a.png',type:'image/png',size:0}]));});
test('attachment chips carry IDs and display metadata, never local paths',()=>{const draft=new AttachmentDraft();draft.add({...record(1),path:'/private/temp',token:'SECRET'});assert.deepEqual(Object.keys(draft.values()[0]).sort(),['id','mime','name','size']);assert.ok(!JSON.stringify(draft.values()).includes('/private/temp'));});
test('attachment snapshot remains fixed when draft is edited',()=>{const draft=new AttachmentDraft();draft.add(record(1));const ids=draft.ids();draft.remove(id(1));draft.add(record(2));assert.deepEqual(ids,[id(1)]);assert.deepEqual(draft.ids(),[id(2)]);});
test('at most five valid records, remove does not imply deleting source file',()=>{const draft=new AttachmentDraft();for(let n=1;n<=5;n++)draft.add(record(n));assert.throws(()=>draft.add(record(6)));draft.remove(id(1));assert.equal(draft.values().length,4);assert.throws(()=>draft.add({...record(7),mime:'image/svg+xml'}));});
