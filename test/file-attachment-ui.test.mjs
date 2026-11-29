import test from 'node:test';
import assert from 'node:assert/strict';
import {FileAttachmentDraft,validateFileSelection} from '../public/attachments.js';
import {FILE_ATTACHMENT_REFERENCE_PREFIX as prefix,userMessageAttachments} from '../public/file-reference.js';
import {classifyPaste} from '../public/ui/paste.js';
test('file draft strips cache paths and retains explicit risk metadata',()=>{const draft=new FileAttachmentDraft();draft.add({id:'11111111-1111-4111-8111-111111111111',name:'bundle.zip',size:100,mime:'application/zip',category:'archive',riskWarning:true,warning:'Do not unpack',path:'/private/cache'});assert.equal(draft.values()[0].riskWarning,true);assert.equal(draft.values()[0].path,undefined);draft.remove(draft.ids()[0]);assert.equal(draft.ids().length,0);});
test('mixed selection cap and file size are enforced before uploads',()=>{assert.throws(()=>validateFileSelection([{size:1}],5));assert.doesNotThrow(()=>validateFileSelection([{size:21*1024*1024}],0));assert.throws(()=>validateFileSelection([{size:0}],0));assert.doesNotThrow(()=>validateFileSelection([{size:1}],4));});
test('pasted large files and old adjacent attachment records preserve handwritten paths',()=>{
 const size=24*1024*1024,name='archive.zip',path='C:\\work\\archive.zip',file={name,size},wire=prefix+JSON.stringify({...file,path,category:'archive'});
 const batch=classifyPaste([{...file,type:'application/zip'}],0);
 assert.equal(batch.files.length,1);assert.deepEqual(batch.errors,[]);
 const read=(...texts)=>userMessageAttachments(texts.map(text=>({type:'text',text})));
 for(const parts of [[path,wire,wire],[path+'\n\n'+wire+'\n'+wire],[path+wire+wire]])assert.deepEqual(read(...parts),{text:path,files:[file,file]});
 for(const text of [path,JSON.stringify({...file,path}),prefix+path,wire+'\n这里是我自己的说明'])assert.deepEqual(read(text),{text,files:[]});
});
