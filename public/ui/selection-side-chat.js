import {icon} from '../icons.js';
import {mountConversation} from '../activity-feed.js';
import {TurnLedger,buildTurns} from '../state.js';
import {makeMutation} from '../submissions.js';
import {createSideChatDraft,clearSideChatAttachments,mountSideChatComposer} from './side-chat-composer.js';
import {discardImageUploads} from '../attachments.js';

export function createSelectionSideChat({document,api,getSettings=()=>({}),getServerInstance=()=>null,
 getModels=()=>[],getDefaults=()=>null,getCwd=()=>'',getEngine=()=>'codex',onLocalLink,prepareAttachment,confirmFiles}) {
 const win=document.defaultView, page=document.getElementById('chat-page');
 const make=(tag,cls,label)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(label)node.textContent=label;return node;};
 function button(id,label,glyph) {
  const b=make('button','btn ghost icon-only');b.type='button';b.id=id;b.title=label;b.setAttribute('aria-label',label);b.append(icon(document,glyph));return b;
 }
 const chats=new Map(),media=win.matchMedia('(max-width: 820px)');
 let parent=null,shown=false,refreshTimer=null;
 const scope=id=>id??JSON.stringify([getEngine(),getCwd()]);
 let chatKey=scope(parent);
 const current=()=>chats.get(chatKey);
 const opener=button('side-chat-reopen','打开侧边聊天','panel');opener.setAttribute('aria-expanded','false');opener.setAttribute('aria-controls','selection-side-panel');
 opener.className='btn ghost small';opener.append(make('span','label','侧边聊天'));
 page.querySelector('.stage-actions').prepend(opener);
 const panel=make('aside','selection-side-panel');panel.id='selection-side-panel';panel.hidden=true;panel.setAttribute('aria-labelledby','side-chat-title');
 const head=make('header','side-chat-head'),title=make('h2','','侧边聊天');title.id='side-chat-title';
 const dismiss=button('side-chat-dismiss','收起侧边聊天','close');head.append(icon(document,'panel'),title,dismiss);
 const transcript=make('div','side-chat-transcript');transcript.setAttribute('aria-label','辅助对话记录');transcript.tabIndex=0;
 const footer=make('div','side-chat-footer'),status=make('p','side-chat-status');status.setAttribute('role','status');
 const form=make('form','composer side-chat-form'),quotes=make('div','side-chat-quotes'),field=make('textarea');field.id='side-chat-question';field.rows=2;field.maxLength=100000;
 field.placeholder='在侧边聊天中提问…';field.setAttribute('aria-label','辅助对话问题');
 const send=button('side-chat-send','发送辅助对话问题','up');send.type='submit';send.className='btn send side-chat-send';
 form.append(quotes,field,send);footer.append(status,form);panel.append(head,transcript,footer);page.append(panel);
 const sheet=make('dialog','side-chat-sheet');sheet.setAttribute('aria-labelledby',title.id);document.body.append(sheet);
 const composer=mountSideChatComposer({document,form,field,send,current,getModels,getDefaults,prepareAttachment,discardImages:ids=>discardImageUploads(api,ids),onChange:controls,
  isRetained:chat=>chats.get(chat.key)===chat});
 function position() {
  if(!shown)return;
  panel.inert=false;panel.hidden=false;
  if(media.matches){
   if(panel.parentNode!==sheet)sheet.append(panel);
   if(!sheet.open){opener.focus({preventScroll:true});sheet.showModal();}
  }else{
   if(sheet.open)sheet.close();
   if(panel.parentNode!==page)page.append(panel);
  }
 }
 function renderQuotes(chat){
  const fragment=document.createDocumentFragment();
  for(const passage of chat.quotes){
   const row=make('div','side-chat-quote'),body=make('div','',passage);body.title=passage;
   const remove=button('','移除这段引用','close');remove.disabled=Boolean(chat.pending||chat.sending);
   remove.addEventListener('click',()=>{chat.quotes=chat.quotes.filter(q=>q!==passage);renderQuotes(chat);(media.matches?dismiss:field).focus({preventScroll:true});});
   row.append(body);
   if(passage.length>90||passage.includes('\n')){
    const toggle=button('','展开引用','down');toggle.setAttribute('aria-expanded','false');
    toggle.addEventListener('click',()=>{
     const expanded=row.classList.toggle('expanded'),label=expanded?'收起引用':'展开引用';
     toggle.title=label;toggle.setAttribute('aria-label',label);toggle.setAttribute('aria-expanded',String(expanded));
    });row.append(toggle);
   }
   row.append(remove);fragment.append(row);
  }
  quotes.replaceChildren(fragment);
 }
 const feedHost=make('div','side-chat-feed'),empty=make('p','side-chat-empty');
 transcript.append(empty,feedHost);
 const feed=mountConversation(feedHost,{getCwd,onLocalLink,getThreadId:()=>current()?.child});
 let displayed=null,clock=null;
 function renderMessages(chat){
  const atEnd=chat!==displayed||transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<64;
  if(displayed!==chat){feed.clear();displayed=chat;}
  const ledger=new TurnLedger(),snapshot=chat.snapshot;
  for(const turn of snapshot?.turns||[])ledger.merge(turn);
  const activeTurnId=snapshot?.status==='running'?snapshot.turnId:null;
  const turns=buildTurns(snapshot?.items||[],ledger,{activeTurnId,cwd:getCwd()});
  empty.hidden=!!turns.length&&!snapshot?.trimmed;
  empty.textContent=snapshot?.trimmed?'仅显示最近的侧边聊天消息。':chat.fork?'沿用主对话上下文，回复仅在这里显示。':'独立的临时 Codex 对话';
  feed.render(turns,{follow:false});
  if(atEnd)transcript.scrollTop=transcript.scrollHeight;
 }
 const stop=button('side-chat-stop','停止侧边聊天','stop');
 stop.className='btn stop';stop.hidden=true;send.after(stop);
 stop.addEventListener('click',async()=>{
  const chat=current();if(!chat?.child||chat.stopping)return;
  chat.stopping=true;controls(chat);
  try{await api('/api/side-chat/interrupt',{child:chat.child,turnId:chat.snapshot.turnId});await refresh(chat);}
  catch(error){chat.error=error.message;}
  finally{chat.stopping=false;controls(chat);}
 });
 function controls(chat){
  if(!shown||chat!==current())return;
  const running=chat.snapshot?.status==='running';
  const note=chat.error||chat.snapshot?.error||(chat.uploading?'正在处理附件…':chat.sending?'正在发送…':running?'正在回复…':chat.snapshot?.status==='interrupted'?'回复已停止。':'');
  status.textContent=note;status.hidden=!note;
  stop.hidden=!running;stop.disabled=!!chat.stopping;send.hidden=running;
  const retry=Boolean(chat.pending&&!chat.sending);
  field.readOnly=Boolean(chat.pending||chat.sending);
  composer.lock(chat,field.readOnly||chat.uploading);
  send.disabled=chat.sending||chat.uploading||(!retry&&(running||!field.value.trim()&&!chat.images.ids().length&&!chat.files.ids().length));
  const label=retry?'核对发送结果':'发送辅助对话问题';
  if(send.title!==label){send.title=label;send.setAttribute('aria-label',label);send.replaceChildren(icon(document,retry?'refresh':'up'));}
 }
 function scheduleRefresh(delay=120){
  if(!shown||refreshTimer!==null)return;
  refreshTimer=win.setTimeout(()=>{refreshTimer=null;void refresh(current());},delay);
 }
 async function refresh(chat){
  if(!chat?.child||chat.reading)return;
  chat.reading=true;
  try{
   const snapshot=await api('/api/side-chat/read',{child:chat.child});
   if(!chat.snapshot||snapshot.revision>=chat.snapshot.revision){
    chat.snapshot=snapshot;chat.readError='';if(chat===current()&&shown)renderMessages(chat);
   }
  }catch(error){chat.readError=error.message;if(error.code==='SIDE_CHAT_EXPIRED')chat.expired=true;}
  finally{
   chat.reading=false;controls(chat);
   if(chat===current()&&shown){
    if(chat.readError){status.hidden=false;status.textContent=chat.readError;}
    if(!chat.expired&&(chat.revision>(chat.snapshot?.revision??-1)||chat.snapshot?.status==='running'))scheduleRefresh(chat.readError?3000:1000);
   }
  }
 }
 function show(chat){
  if(!chat)return;
  if(!clock)clock=win.setInterval(()=>{if(feed.hasRunningClock())feed.tick();},1000);
  shown=true;opener.setAttribute('aria-pressed','true');opener.setAttribute('aria-expanded','true');position();
  opener.title='收起侧边聊天';opener.setAttribute('aria-label',opener.title);
  field.value=chat.draft;composer.renderSettings(chat);composer.renderAttachments(chat);renderQuotes(chat);renderMessages(chat);controls(chat);
  (media.matches?dismiss:field).focus({preventScroll:true});void refresh(chat);
 }
 function hide(focus=true){
  composer.closePicker();shown=false;panel.inert=true;opener.setAttribute('aria-pressed','false');win.clearInterval(clock);clock=null;
  if(sheet.open)sheet.close();else panel.hidden=true;
  opener.setAttribute('aria-expanded','false');
  opener.title='打开侧边聊天';opener.setAttribute('aria-label',opener.title);
  win.clearTimeout(refreshTimer);refreshTimer=null;
  if(focus&&!opener.hidden)opener.focus({preventScroll:true});
 }
 function open({threadId=parent,text=''}={}){
  if(typeof text!=='string')return;
  setThread(threadId);
  let chat=current();
  if(!chat){chat={threadId,key:chatKey,fork:!!threadId&&getEngine()==='codex',cwd:getCwd(),quotes:[],draft:'',revision:0,...createSideChatDraft(getSettings())};chats.set(chatKey,chat);}
  if(text.trim()&&!chat.quotes.includes(text))chat.quotes.push(text);
  show(chat);
 }
 function setThread(id){
  const key=scope(id);
  if(parent===id&&chatKey===key)return;
  hide(false);parent=id;chatKey=key;
 }
 function mutation(action,params){
  const {envelope}=makeMutation(getServerInstance(),'sideChat/'+action,params);
  return {requestId:envelope.requestId,...params};
 }
 async function submit(){
  const chat=current();if(!chat||chat.sending||chat.uploading)return;
  if(chat.expired){
   chat.child=null;chat.pending=null;chat.expired=false;chat.snapshot=null;chat.revision=0;
  }
  if(!chat.pending){
   const question=chat.draft.trim(),attachmentIds=chat.images.ids(),fileAttachmentIds=chat.files.ids();
   if((!question&&!attachmentIds.length&&!fileAttachmentIds.length)||chat.snapshot?.status==='running')return;
   const modalities=composer.modelEntry(chat)?.inputModalities;
   if(attachmentIds.length&&Array.isArray(modalities)&&!modalities.includes('image')){chat.error='所选模型不支持图片输入。请选择支持图片的模型或移除图片。';controls(chat);return;}
   const submittedQuotes=[...chat.quotes];
   if(submittedQuotes.reduce((length,s)=>length+s.length,question.length)>100000){chat.error='问题和引用合计超过 100000 字符，请缩短后发送。';controls(chat);return;}
   const {model,effort,permission,serviceTier}=chat.settings;
   const settings={model,effort,permission,serviceTier};
   let confirmedFileAttachmentIds=[];
   if(chat.files.values().some(file=>file.riskWarning)){
    chat.sending=true;renderQuotes(chat);controls(chat);
    try{confirmedFileAttachmentIds=await confirmFiles(chat.files.values());}
    finally{chat.sending=false;if(current()===chat&&shown){renderQuotes(chat);controls(chat);}}
    if(!confirmedFileAttachmentIds||!shown||current()!==chat)return;
   }
   chat.pending={question,submittedQuotes,settings,attachmentIds,fileAttachmentIds,confirmedFileAttachmentIds};
  }
  const pending=chat.pending;
  chat.sending=true;chat.error='';renderQuotes(chat);controls(chat);
  try{
   if(!chat.child){
    pending.start??=mutation('start',{...(chat.fork?{threadId:chat.threadId}:{threadId:null,cwd:chat.cwd}),...pending.settings});
    const {child}=await api('/api/side-chat/start',pending.start);
    if(chats.get(chat.key)!==chat){void api('/api/side-chat/close',{child}).catch(()=>{});return;}
    chat.child=child;
   }
   pending.send??=mutation('send',{child:chat.child,question:pending.question,quotes:pending.submittedQuotes,...pending.settings,
    attachmentIds:pending.attachmentIds,fileAttachmentIds:pending.fileAttachmentIds,confirmedFileAttachmentIds:pending.confirmedFileAttachmentIds});
   await api('/api/side-chat/send',pending.send);
   if(chats.get(chat.key)!==chat)return;
   chat.draft='';chat.quotes=chat.quotes.filter(q=>!pending.submittedQuotes.includes(q));chat.pending=null;
   clearSideChatAttachments(chat);if(chat===current()&&shown){field.value='';composer.renderAttachments(chat);}
   await refresh(chat);
  }catch(error){
   chat.error=error.message||String(error);
   if(error.code==='SIDE_CHAT_EXPIRED')chat.expired=true;
   if(error.outcome==='notExecuted'||error.outcome==='failed'||(!pending.start&&!pending.send))chat.pending=null;
   else chat.error+=' 可点击核对发送结果。';
  }finally{
   chat.sending=false;if(chat===current()&&shown){renderQuotes(chat);controls(chat);}
  }
 }
 field.addEventListener('input',()=>{const chat=current();if(chat){chat.draft=field.value;controls(chat);}});
 field.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing&&event.keyCode!==229){event.preventDefault();if(!send.disabled)void submit();}
 });
 panel.addEventListener('keydown',event=>{if(event.key==='Escape'&&!event.isComposing){event.preventDefault();event.stopPropagation();hide();}});
 sheet.addEventListener('cancel',event=>{event.preventDefault();hide();});
 dismiss.addEventListener('click',()=>hide());opener.addEventListener('click',()=>shown?hide():open());
 form.addEventListener('submit',event=>{event.preventDefault();if(!send.disabled)void submit();});
 media.addEventListener('change',()=>{if(shown){position();(media.matches?dismiss:field).focus({preventScroll:true});}});
 function reset(release=true){
  hide(false);
  for(const chat of chats.values())clearSideChatAttachments(chat);
  if(release)for(const chat of chats.values())if(chat.child)void api('/api/side-chat/close',{child:chat.child}).catch(()=>{});
  chats.clear();feed.clear();displayed=null;
 }
 win.addEventListener('pagehide',event=>{if(!event.persisted)reset();});
 function observe(message){
  if(message.method!=='bridge/selectionSideChat')return false;
  const chat=current(),p=message.params;
  if(chat?.child===p.child){chat.revision=Math.max(chat.revision,p.revision);scheduleRefresh();}
  return true;
 }
 return {open,setThread,reset,observe,close:hide,get shown(){return shown;},refreshModels(){if(shown){composer.renderSettings(current());controls(current());}}};
}
