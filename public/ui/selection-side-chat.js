import {icon} from '../icons.js';
import {renderMarkdown} from '../markdown.js';
import {makeMutation} from '../submissions.js';

export function createSelectionSideChat({document,api,getSettings=()=>({}),getServerInstance=()=>null}) {
 const win=document.defaultView, page=document.getElementById('chat-page');
 const make=(tag,cls,label)=>{const node=document.createElement(tag);if(cls)node.className=cls;if(label)node.textContent=label;return node;};
 function button(id,label,glyph) {
  const b=make('button','btn ghost icon-only');b.type='button';b.id=id;b.title=label;b.setAttribute('aria-label',label);b.append(icon(document,glyph));return b;
 }
 const chats=new Map(),media=win.matchMedia('(max-width: 820px)');
 let parent=null,shown=false,refreshTimer=null,returnFocus=null;
 const current=()=>chats.get(parent);
 const opener=button('side-chat-reopen','打开辅助对话','home');opener.hidden=true;opener.setAttribute('aria-controls','selection-side-panel');
 page.querySelector('.stage-actions').prepend(opener);
 const panel=make('aside','selection-side-panel');panel.id='selection-side-panel';panel.hidden=true;panel.setAttribute('aria-labelledby','side-chat-title');
 const head=make('header','side-chat-head'),title=make('h2','','辅助对话');title.id='side-chat-title';
 const dismiss=button('side-chat-dismiss','收起辅助对话','close');head.append(icon(document,'home'),title,dismiss);
 const transcript=make('div','side-chat-transcript');transcript.setAttribute('aria-label','辅助对话记录');transcript.tabIndex=0;
 const footer=make('div','side-chat-footer'),status=make('p','side-chat-status');status.setAttribute('role','status');
 const form=make('form','side-chat-form'),quotes=make('div','side-chat-quotes'),field=make('textarea');field.id='side-chat-question';field.rows=2;field.maxLength=100000;
 field.placeholder='针对选中文字提问…';field.setAttribute('aria-label','辅助对话问题');
 const send=button('side-chat-send','发送辅助对话问题','up');send.type='submit';send.className='side-chat-send';
 form.append(quotes,field,send);footer.append(status,form);panel.append(head,transcript,footer);page.after(panel);
 const sheet=make('dialog','side-chat-sheet');sheet.setAttribute('aria-labelledby',title.id);document.body.append(sheet);
 function position() {
  if(!shown){if(sheet.open)sheet.close();panel.hidden=true;return;}
  panel.hidden=false;
  if(media.matches){sheet.append(panel);if(!sheet.open)sheet.showModal();}
  else{if(sheet.open)sheet.close();if(panel.parentNode!==page.parentNode)page.after(panel);}
 }
 function renderQuotes(chat){
  const fragment=document.createDocumentFragment();
  for(const passage of chat.quotes){
   const row=make('div','side-chat-quote'),body=make('div','',passage);body.title=passage;
   const remove=button('','移除这段引用','close');remove.disabled=Boolean(chat.pending||chat.sending);
   remove.addEventListener('click',()=>{chat.quotes=chat.quotes.filter(q=>q!==passage);renderQuotes(chat);field.focus();});
   row.append(body,remove);fragment.append(row);
  }
  quotes.replaceChildren(fragment);
 }
 function renderMessages(chat){
  const atEnd=transcript.scrollHeight-transcript.scrollTop-transcript.clientHeight<64;
  const fragment=document.createDocumentFragment();
  if(chat.snapshot?.trimmed)fragment.append(make('p','muted','仅显示最近的辅助对话消息。'));
  for(const row of chat.snapshot?.messages||[]){
   if(!row.text)continue;
   if(row.type==='userMessage'){
    const bubble=make('div','side-chat-question');
    for(const passage of row.quotes||[])bubble.append(make('blockquote','side-chat-citation',passage));
    bubble.append(make('p','side-chat-question-text',row.text));fragment.append(bubble);
   }
   else {const reply=make('div','side-chat-answer markdown');reply.append(renderMarkdown(document,row.text,{complete:true}));fragment.append(reply);}
  }
  transcript.replaceChildren(fragment);if(atEnd)transcript.scrollTop=transcript.scrollHeight;
 }
 function controls(chat){
  if(!shown||chat!==current())return;
  const running=chat.snapshot?.status==='running';
  const note=chat.error||chat.snapshot?.error||(chat.sending?'正在发送…':running?'正在回复…':chat.snapshot?.status==='interrupted'?'回复已停止。':'');
  status.textContent=note;status.hidden=!note;
  const retry=Boolean(chat.pending&&!chat.sending);
  field.readOnly=Boolean(chat.pending||chat.sending);
  send.disabled=chat.sending||(!retry&&(running||!field.value.trim()));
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
  shown=true;opener.hidden=false;opener.setAttribute('aria-expanded','true');position();
  field.value=chat.draft;renderQuotes(chat);renderMessages(chat);controls(chat);
  field.focus({preventScroll:true});void refresh(chat);
 }
 function hide(focus=true){
  shown=false;position();opener.setAttribute('aria-expanded','false');
  win.clearTimeout(refreshTimer);refreshTimer=null;
  if(focus)(returnFocus?.isConnected&&returnFocus.getClientRects().length?returnFocus:opener).focus({preventScroll:true});
 }
 function open({threadId,text}){
  if(!threadId||typeof text!=='string'||!text.trim())return;
  if(parent!==threadId)setThread(threadId);
  let chat=current();
  if(!chat){chat={threadId,quotes:[],draft:'',revision:0};chats.set(threadId,chat);}
  if(!chat.quotes.includes(text))chat.quotes.push(text);
  returnFocus=document.activeElement;show(chat);
 }
 function setThread(id){
  if(parent===id)return;
  hide(false);parent=id;opener.hidden=!current();
 }
 function mutation(action,params){
  const {envelope}=makeMutation(getServerInstance(),'sideChat/'+action,params);
  return {requestId:envelope.requestId,...params};
 }
 async function submit(){
  const chat=current();if(!chat||chat.sending)return;
  if(chat.expired){
   chat.child=null;chat.pending=null;chat.expired=false;chat.snapshot=null;chat.revision=0;
  }
  if(!chat.pending){
   const question=chat.draft.trim();if(!question||chat.snapshot?.status==='running')return;
   const submittedQuotes=[...chat.quotes];
   if(submittedQuotes.reduce((length,s)=>length+s.length,question.length)>100000){chat.error='问题和引用合计超过 100000 字符，请缩短后发送。';controls(chat);return;}
   chat.pending={question,submittedQuotes};
  }
  const pending=chat.pending;
  chat.sending=true;chat.error='';renderQuotes(chat);controls(chat);
  try{
   if(!chat.child){
    pending.start??=mutation('start',{threadId:chat.threadId,...getSettings()});
    const {child}=await api('/api/side-chat/start',pending.start);
    if(chats.get(chat.threadId)!==chat){void api('/api/side-chat/close',{child}).catch(()=>{});return;}
    chat.child=child;
   }
   pending.send??=mutation('send',{child:chat.child,question:pending.question,quotes:pending.submittedQuotes});
   await api('/api/side-chat/send',pending.send);
   if(chats.get(chat.threadId)!==chat)return;
   chat.draft='';chat.quotes=chat.quotes.filter(q=>!pending.submittedQuotes.includes(q));chat.pending=null;
   if(chat===current()&&shown)field.value='';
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
 dismiss.addEventListener('click',()=>hide());opener.addEventListener('click',()=>show(current()));
 form.addEventListener('submit',event=>{event.preventDefault();if(!send.disabled)void submit();});
 media.addEventListener('change',position);
 function reset(release=true){
  hide(false);
  if(release)for(const chat of chats.values())if(chat.child)void api('/api/side-chat/close',{child:chat.child}).catch(()=>{});
  chats.clear();opener.hidden=true;parent=null;
 }
 win.addEventListener('pagehide',event=>{if(!event.persisted)reset();});
 function observe(message){
  if(message.method!=='bridge/selectionSideChat')return false;
  const chat=current(),p=message.params;
  if(chat?.child===p.child){chat.revision=Math.max(chat.revision,p.revision);scheduleRefresh();}
  return true;
 }
 return {open,setThread,reset,observe,close:hide};
}
