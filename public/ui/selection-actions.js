import {icon} from '../icons.js';
import {encodeAnnotationMessage,readAnnotationMessage} from './annotation-records.js';
import {copyMessageSelection,enableLinkSelection,messageRanges,readMessageSelection} from './message-selection.js';

const fileOwner='[data-selection-source]';
const excluded='button, textarea, input, [contenteditable="true"], [aria-hidden="true"]';
const element=node=>node?.nodeType===1?node:node?.parentElement;

function readSelection(document, threadId) {
  const selection=document.getSelection();
  if(!threadId||!selection?.rangeCount||selection.isCollapsed)return null;
  const range=selection.getRangeAt(0);
  const start=element(range.startContainer),end=element(range.endContainer);
  const owner=start?.closest(fileOwner),endOwner=end?.closest(fileOwner);
  if(!owner && !endOwner){
    const ref=readMessageSelection(range);
    return ref && {...ref,threadId};
  }
  if(!owner||endOwner!==owner||start.closest(excluded)||end.closest(excluded))return null;
  const itemId=owner.closest('[data-item-id]')?.dataset.itemId;
  const turnId=owner.closest('[data-turn-id]')?.dataset.turnId;
  const source=owner.dataset.selectionSource;
  let text=selection.toString(),startLine,endLine,side,startOffset,endOffset;
  if(source){
    const lines=[];
    for(const content of owner.querySelectorAll('[data-selection-content]')){
      if(!range.intersectsNode(content))continue;
      const slice=document.createRange();slice.selectNodeContents(content);
      if(range.compareBoundaryPoints(Range.START_TO_START,slice)>0)slice.setStart(range.startContainer,range.startOffset);
      if(range.compareBoundaryPoints(Range.END_TO_END,slice)<0)slice.setEnd(range.endContainer,range.endOffset);
      if(slice.collapsed && (content.textContent || content.contains(range.startContainer) || content.contains(range.endContainer)))continue;
      const line=content.closest('[data-selection-line]');
      if(line){
        const before=slice.cloneRange();before.selectNodeContents(content);before.setEnd(slice.startContainer,slice.startOffset);
        lines.push({text:slice.toString(),offset:before.toString().length,line:Number(line.dataset.selectionLine),side:line.dataset.selectionSide});
      }
    }
    if(!lines.length)return null;
    text=lines.map(row=>row.text).join('\n');
    const first=lines[0],last=lines.at(-1);
    if(lines.every((line,i)=>line.side===first.side&&line.line===first.line+i)){
      startLine=first.line;endLine=last.line;side=first.side;
      // File offsets are columns in the boundary lines, independent of preview paging or hunk layout.
      startOffset=first.offset;endOffset=last.offset+last.text.length;
    }
  }
  if(!text.trim())return null;
  return {threadId,turnId,itemId,source,startLine,endLine,side,text,startOffset,endOffset,anchor:owner,range:range.cloneRange()};
}

function location(ref){
  if(!ref.source)return '对话选文';
  const lines=ref.startLine?`:${ref.startLine}${ref.endLine&&ref.endLine!==ref.startLine?'-'+ref.endLine:''}`:'';
  return ref.source+lines+(ref.side==='old'?'（修改前）':'');
}

export function createSelectionActions({document,input,tray,getThread,onChange,onSideChat,leavePreview,notice}){
  const win=document.defaultView;
  const drafts=new Map(),annotatedParts=new WeakMap(),coarse=win.matchMedia('(pointer:coarse)');
  const marks=new Map();
  let sent=new Map();
  let activeThread=null,current=null,editing=null,frame=0,dragging=false,hoveredMark=null;
  const el=(tag,cls,text)=>{const node=document.createElement(tag);node.className=cls;if(text!=null)node.textContent=text;return node;};
  const button=(label,name,handler,compact=false)=>{
    const b=el('button','selection-button');b.type='button';b.title=label;b.setAttribute('aria-label',label);
    if(name)b.append(icon(document,name,{size:15}));if(!compact)b.append(document.createTextNode(label));b.addEventListener('click',handler);return b;
  };
  const menu=el('div','selection-menu');menu.setAttribute('role','group');menu.setAttribute('aria-label','选中文字操作');
  const editor=el('form','selection-editor');
  const excerpt=el('blockquote','selection-excerpt'),note=el('textarea','selection-note');
  note.placeholder='写下批注…';note.setAttribute('aria-label','批注内容');note.rows=2;note.maxLength=input.maxLength;
  const actions=el('div','selection-editor-actions'),detail=el('p','selection-detail');
  const save=el('button','btn primary small','保存');save.type='submit';
  const cancel=button('取消',null,()=>closeEditor(true));
  const edit=button('编辑','edit',()=>{if(editing)showEditor(editing);});
  const remove=button('删除注释','trash',()=>{if(editing?.id){const id=editing.id;closeEditor();storeRefs(refs().filter(r=>r.id!==id));}},true);
  actions.append(remove,edit,cancel,save);
  editor.append(excerpt,detail,note,actions);
  const manager=el('section','selection-manager');manager.id='selection-annotation-list';manager.setAttribute('aria-label','待发送注释');
  let managerAnchor=null;
  function closeManager(){
    manager.remove();managerAnchor?.setAttribute('aria-expanded','false');managerAnchor=null;
  }
  function place(node,rect){
    const box=node.getBoundingClientRect(),v=win.visualViewport;
    const left=v?.offsetLeft||0,top=v?.offsetTop||0,width=v?.width||win.innerWidth,height=v?.height||win.innerHeight;
    node.style.left=Math.max(left+8,Math.min(rect.left+(rect.width-box.width)/2,left+width-box.width-8))+'px';
    const above=rect.top-box.height-7;
    node.style.top=Math.max(top+8,Math.min(above>=top+8?above:rect.bottom+7,top+height-box.height-8))+'px';
  }
  function bounds(ref){
    if(ref.parts?.length>1){
      for(const part of ref.parts)for(const rect of part.range.getClientRects()){
        if(rect.bottom>=0&&rect.top<=win.innerHeight)return rect;
      }
    }
    if(ref.range && ref.range.startContainer.isConnected){
      const rects=ref.range.getClientRects();
      if(rects.length)return rects[0];
    }
    return ref.anchor?.getBoundingClientRect();
  }
  function placeEditor(){
    if(editing)place(editor,bounds(editing)||input.getBoundingClientRect());
  }
  const editorResize = new win.ResizeObserver(placeEditor);
  function hideMenu(){menu.remove();current=null;}
  function closeEditor(restore=false){
    const focus=editing?.anchor,hadMark=!!editing?.id;editing=null;editorResize.disconnect();editor.remove();note.value='';
    if(restore&&focus?.isConnected)focus.focus?.({preventScroll:true});
    if(hadMark)schedule();
  }
  function hide(){hideMenu();closeEditor();closeManager();}
  function dismiss(){
    if(editing){closeEditor(true);return true;}
    if(manager.isConnected){closeManager();tray.firstElementChild?.focus({preventScroll:true});return true;}
    if(current){hideMenu();document.getSelection()?.removeAllRanges();return true;}
    return false;
  }
  function showEditor(ref,view=false){
    hide();editing=ref;excerpt.textContent=ref.text;excerpt.title=location(ref);
    const readOnly=view||ref.sent;
    excerpt.hidden=!readOnly;detail.textContent=ref.note||'';detail.hidden=!readOnly||!ref.note;
    note.hidden=!!readOnly;save.hidden=!!readOnly;edit.hidden=!readOnly||!!ref.sent;remove.hidden=!ref.id||!!ref.sent;
    cancel.textContent=readOnly?'关闭':'取消';cancel.setAttribute('aria-label',cancel.textContent);
    note.value=ref.note||'';save.disabled=!ref.text.trim()&&!note.value.trim();
    (ref.anchor?.closest('dialog[open]')||document.body).append(editor);
    placeEditor();editorResize.observe(editor);
    (readOnly?cancel:note).focus({preventScroll:true});
    if(ref.id)schedule();
  }
  function refs(){return drafts.get(activeThread)||[];}
  function storeRefs(list){
    if(list.length)drafts.set(activeThread,list);else drafts.delete(activeThread);
    render();onChange();
  }
  function put(ref,comment,focus){
    const currentThread=getThread()||null;
    if(!ref||(ref.threadId||null)!==currentThread||(ref.threadId||null)!==(activeThread||null))return;
    const {text,source,startLine,endLine,side,turnId,itemId,endTurnId,endItemId,threadId,startOffset,endOffset,kind,label,styleCount}=ref;
    const entry={id:ref.id||win.crypto.randomUUID(),...(kind?{kind,label,styleCount}:{}),text,source,startLine,endLine,side,turnId,itemId,endTurnId,endItemId,threadId:threadId||null,startOffset,endOffset,note:comment};
    const list=refs().slice(),i=list.findIndex(r=>r.id===entry.id);
    if(i<0)list.push(entry);else list[i]=entry;
    if(encodeAnnotationMessage(input.value,list).length>input.maxLength){notice('选文和草稿超过消息长度限制，请缩短后重试。',true);return;}
    storeRefs(list);hide();document.getSelection()?.removeAllRanges();
    if(focus){leavePreview();input.focus();}
  }
  menu.append(button('添加到对话',null,()=>{if(current)showEditor(current);}),button('在侧边聊天中提问',null,()=>{
    const ref=current;if(!ref||ref.threadId!==getThread())return;
    leavePreview();
    try{
      onSideChat({text:ref.text,threadId:ref.threadId,turnId:ref.turnId,itemId:ref.itemId,source:ref.source,startLine:ref.startLine,endLine:ref.endLine});
      hide();document.getSelection()?.removeAllRanges();
    }catch(error){notice(error.message,true);}
  }));
  menu.addEventListener('pointerdown',e=>{if(e.pointerType==='mouse')e.preventDefault();});
  note.addEventListener('input',()=>{save.disabled=!editing?.text.trim()&&!note.value.trim();});
  note.addEventListener('keydown',e=>{if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing){e.preventDefault();editor.requestSubmit();}});
  editor.addEventListener('submit',e=>{e.preventDefault();if(editing&&!save.hidden&&!save.disabled)put(editing,note.value.trim(),false);});
  function update(){
    if(editing||dragging||menu.contains(document.activeElement))return;
    const ref=readSelection(document,getThread());if(!ref){hideMenu();return;}
    const rect=bounds(ref);
    if(!rect||rect.bottom<0||rect.top>win.innerHeight){hideMenu();return;}
    current=ref;const dialog=ref.anchor.closest('dialog[open]');
    const docked=coarse.matches;
    const host=docked?(dialog?.querySelector('.file-preview-footer')||dialog||input.parentElement):(dialog||document.body);
    menu.classList.toggle('is-docked',docked);
    if(menu.parentNode!==host){if(docked)host.prepend(menu);else host.append(menu);}
    if(docked&&!dialog){
      menu.classList.remove('over-selection');
      const box=menu.getBoundingClientRect(),selected=document.getSelection().getRangeAt(0).getBoundingClientRect();
      const overlaps=selected.bottom>box.top&&selected.top<box.bottom&&selected.right>box.left&&selected.left<box.right;
      menu.classList.toggle('over-selection',overlaps);
    }
    if(!docked)place(menu,rect);
  }
  function schedule(){win.cancelAnimationFrame(frame);frame=win.requestAnimationFrame(()=>{update();paintMarks();});}
  document.addEventListener('selectionchange',schedule);
  document.addEventListener('copy',copyMessageSelection);
  enableLinkSelection(document);
  document.addEventListener('pointerdown',e=>{
    if(menu.contains(e.target)||editor.contains(e.target)||manager.contains(e.target))return;
    if(!tray.contains(e.target))closeManager();
    if(!e.target.closest('#selection-tray'))closeEditor();
    dragging=e.pointerType==='mouse';if(dragging)hideMenu();
  },true);
  document.addEventListener('pointerup',()=>{dragging=false;schedule();});
  document.addEventListener('pointercancel',()=>{dragging=false;schedule();});
  document.addEventListener('scroll',e=>{if(!editor.contains(e.target)&&!menu.contains(e.target))schedule();},true);
  win.addEventListener('resize',schedule);
  win.visualViewport?.addEventListener('resize',()=>{if(editing)placeEditor();else schedule();});
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&(editing||current)){
      e.preventDefault();e.stopPropagation();
      if(editing)closeEditor(true);else {hideMenu();document.getSelection()?.removeAllRanges();}
    }else if(manager.isConnected&&e.key==='Escape'){
      e.preventDefault();e.stopPropagation();closeManager();tray.firstElementChild?.focus();
    }else if(e.key==='Tab'&&!e.shiftKey&&current&&!menu.contains(document.activeElement)&&!coarse.matches){
      e.preventDefault();menu.firstElementChild.focus();
    }
  },true);
  document.addEventListener('cancel',e=>{
    if(e.target.contains(editor)||e.target.contains(menu)){
      e.preventDefault();e.stopPropagation();dismiss();
    }
  },true);
  document.addEventListener('codecang-annotate',e=>{
    const ref=e.detail,threadId=getThread();if(!threadId||typeof ref?.text!=='string')return;
    const anchor=ref.anchor||e.target;
    showEditor({...ref,anchor,threadId,itemId:anchor.closest('[data-item-id]')?.dataset.itemId,turnId:anchor.closest('[data-turn-id]')?.dataset.turnId});
  });
  function filePoint(content,column){
    const walker=document.createTreeWalker(content,win.NodeFilter.SHOW_TEXT);
    for(let node=walker.nextNode();node;node=walker.nextNode()){
      if(column<=node.length)return [node,column];
      column-=node.length;
    }
    return [content,0]; // Empty lines have no text node.
  }
  function fileRange(ref){
    if(!Number.isSafeInteger(ref.startLine)||ref.startLine<1)return;
    const excerpt=ref.text.split('\n'),endLine=ref.endLine??ref.startLine;
    if(endLine-ref.startLine+1!==excerpt.length)return;
    for(const owner of document.querySelectorAll('[data-selection-source="'+win.CSS.escape(ref.source)+'"]')){
      if(ref.itemId&&owner.closest('[data-item-id]')?.dataset.itemId!==ref.itemId)continue;
      if(ref.turnId&&owner.closest('[data-turn-id]')?.dataset.turnId!==ref.turnId)continue;
      if(!owner.getClientRects().length||owner.closest('details:not([open])'))continue;
      for(const start of owner.querySelectorAll('[data-selection-line="'+ref.startLine+'"]')){
        let row=start,from;
        for(let i=0;i<excerpt.length;i++,row=row.nextElementSibling){
          if(!row||Number(row.dataset.selectionLine)!==ref.startLine+i||row.dataset.selectionSide!==ref.side)break;
          const content=row.querySelector('[data-selection-content]'),value=content.textContent;
          const last=i===excerpt.length-1,begin=i===0?(ref.startOffset??0):0,end=last?(ref.endOffset??value.length):value.length;
          if(begin>end||end>value.length||value.slice(begin,end)!==excerpt[i])break;
          if(i===0)from=filePoint(content,begin);
          if(last){
            const range=document.createRange();range.setStart(...from);range.setEnd(...filePoint(content,end));
            return range;
          }
        }
      }
    }
  }
  function paintMarks(){
    // Changing the DOM under a live selection can dismiss Android's native
    // ActionMode or move a drag handle. Wait until the selection is released.
    if(dragging||!document.getSelection()?.isCollapsed){
      win.CSS?.highlights?.delete('codecang-annotation');return;
    }
    const highlights=[],retained=new Set();
    const addMark=(ref,index)=>{
      if(retained.has(ref.id))return;
      const ranges=ref.source?[fileRange(ref)]:messageRanges(document,ref);
      const range=ranges.at(-1);if(!range)return;
      let mark=marks.get(ref.id);
      if(!mark){
        mark=button('查看注释 '+index,null,()=>{
          const currentRef=sent.get(ref.id)||refs().find(r=>r.id===ref.id);
          if(currentRef)showEditor({...currentRef,threadId:activeThread,anchor:mark},true);
        },true);
        mark.classList.add('selection-mark');marks.set(ref.id,mark);
        mark.addEventListener('pointerenter',event=>{if(event.pointerType!=='touch'){hoveredMark=mark;schedule();}});
        mark.addEventListener('pointerleave',()=>{if(hoveredMark===mark){hoveredMark=null;schedule();}});
        mark.addEventListener('focus',schedule);mark.addEventListener('blur',schedule);
      }
      retained.add(ref.id);
      if(mark.dataset.index!==String(index)){
        mark.dataset.index=String(index);mark.setAttribute('aria-label','查看注释 '+index);
      }
      mark.title=ref.note||ref.text||location(ref);
      if((editing?.id&&editing.id===ref.id)||document.activeElement===mark||hoveredMark===mark)highlights.push(...ranges);
      const end=range.endContainer,offset=range.endOffset;
      const content=ref.source&&element(end).closest('[data-selection-content]');
      if(!mark.isConnected||content&&!content.contains(mark)){
        // Numerals come from CSS. Even on an empty line a button contributes
        // zero characters to native selections and subsequent column offsets.
        const control=element(end).closest('a,button');
        if(end.nodeType===1)end.append(mark);
        else if(control)control.after(mark);
        else if(offset===end.length)end.after(mark);
        else if(offset===0)end.before(mark);
        else end.splitText(offset).before(mark);
      }
    };
    for(const ref of sent.values())addMark(ref,ref.index);
    for(const [index,ref] of refs().entries())addMark(ref,index+1);
    for(const [id,mark] of marks)if(!retained.has(id)){mark.remove();marks.delete(id);}
    if(!hoveredMark?.isConnected)hoveredMark=null;
    if(win.CSS?.highlights&&win.Highlight){
      if(highlights.length)win.CSS.highlights.set('codecang-annotation',new win.Highlight(...highlights));
      else win.CSS.highlights.delete('codecang-annotation');
    }
  }
  const scheduleMarks=()=>{if(marks.size||sent.size||refs().length)schedule();};
  document.addEventListener('codecang-review-render',scheduleMarks);
  document.addEventListener('toggle',scheduleMarks,true);
  document.addEventListener('click',e=>{if(e.target.closest?.('.file-row-head,.changes-file,.changes-pill'))scheduleMarks();});
  function showManager(trigger){
    if(manager.isConnected){closeManager();return;}
    hide();manager.replaceChildren();
    for(const [index,ref] of refs().entries()){
      const row=el('div','selection-manager-row');
      const body=el('div','selection-manager-body');
      if(ref.source)body.append(el('div','selection-caption selection-location',location(ref)));
      body.append(el('span','selection-caption','所选文本'),el('p','selection-full-text',ref.text||location(ref)));
      if(ref.note)body.append(el('span','selection-caption','用户评论'),el('p','selection-full-text',ref.note));
      const controls=el('div','selection-manager-controls');
      controls.append(button('编辑注释 '+(index+1),'edit',()=>showEditor({...ref,threadId:activeThread,anchor:trigger}),true),
        button('删除注释 '+(index+1),'trash',()=>{
          closeManager();storeRefs(refs().filter(r=>r.id!==ref.id));
          if(tray.firstElementChild)showManager(tray.firstElementChild);else input.focus({preventScroll:true});
        },true));
      row.append(el('span','selection-index',String(index+1)),body,controls);
      manager.append(row);
    }
    managerAnchor=trigger;trigger.setAttribute('aria-expanded','true');
    document.body.append(manager);positionManager();manager.focus({preventScroll:true});
  }
  manager.tabIndex=-1;
  function positionManager(){
    if(!managerAnchor?.isConnected){closeManager();return;}
    const rect=managerAnchor.getBoundingClientRect(),v=win.visualViewport,top=v?.offsetTop||0,left=v?.offsetLeft||0;
    const width=v?.width||win.innerWidth;
    manager.style.left=Math.max(left+6,Math.min(rect.left,left+width-manager.offsetWidth-6))+'px';
    manager.style.maxHeight=Math.max(64,Math.min(320,rect.top-top-12))+'px';
    manager.style.top=Math.max(top+6,rect.top-manager.offsetHeight-6)+'px';
  }
  win.addEventListener('resize',()=>{if(manager.isConnected)positionManager();});
  function addBrowserAnnotation({ id, label, styleCount = 0, source, text, note }) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const entry = {
      id: id || win.crypto.randomUUID(),
      kind: 'browser-annotation',
      label: label || '网页批注',
      styleCount,
      source: source || '网页预览',
      text,
      note: typeof note === 'string' ? note.trim() : '',
      threadId: activeThread,
    };
    const list = refs().slice();
    const existing = list.findIndex(r => r.id === entry.id);
    if (existing < 0) list.push(entry); else list[existing] = entry;
    if (encodeAnnotationMessage(input.value, list).length > input.maxLength) {
      notice('网页批注与草稿合计超过消息长度限制，请先发送或移除旧批注。', true);
      return false;
    }
    storeRefs(list);
    return true;
  }
  function render(){
    tray.replaceChildren();
    const list=refs();
    tray.hidden=!list.length;
    const browserItems=list.filter(r=>r.kind==='browser-annotation');
    const textItems=list.filter(r=>r.kind!=='browser-annotation');
    for(const item of browserItems){
      const chip=el('span','browser-annotation-chip');
      const inspect=el('button','browser-annotation-open');
      inspect.type='button';
      inspect.title=(item.source?item.source+'\n':'')+(item.note||'点击查看或编辑网页批注');
      inspect.append(icon(document,'globe',{size:13}),el('span','browser-annotation-label',item.label||'网页批注'));
      if(item.styleCount>0)inspect.append(el('span','browser-annotation-meta',item.styleCount+'项样式'));
      if(item.note)inspect.append(el('span','browser-annotation-note',item.note));
      inspect.addEventListener('click',()=>showEditor({...item,anchor:inspect},false));
      const removeBtn=el('button','browser-annotation-remove');
      removeBtn.type='button';
      removeBtn.setAttribute('aria-label','移除网页批注 '+(item.label||''));
      removeBtn.title='移除网页批注';
      removeBtn.append(icon(document,'close',{size:12}));
      removeBtn.addEventListener('click',()=>{storeRefs(refs().filter(r=>r.id!==item.id));});
      chip.append(inspect,removeBtn);
      tray.append(chip);
    }
    if(textItems.length){
      const trigger=button(textItems.length+' 条注释','home',()=>showManager(trigger));
      trigger.setAttribute('aria-controls',manager.id);trigger.setAttribute('aria-expanded','false');
      trigger.classList.add('selection-count');tray.append(trigger);
    }
    paintMarks();
  }
  return {
    setThread(id){if(id!==activeThread){
      const selection=document.getSelection();
      if(activeThread && element(selection?.anchorNode)?.closest('#messages'))selection.removeAllRanges();
      hide();activeThread=id;sent.clear();render();
    }},
    addBrowserAnnotation,
    reset(){drafts.clear();sent.clear();hide();render();},
    entries:refs,dismiss,get isOpen(){return !!editing||!!current||manager.isConnected;},
    consume(rows){const ids=new Set(rows.map(r=>r.id));storeRefs(refs().filter(r=>!ids.has(r.id)));},
    restore(rows){const ids=new Set(refs().map(r=>r.id));storeRefs([...rows.filter(r=>!ids.has(r.id)),...refs()]);},
    hide,refreshHistory(items){
      const history=new Map();
      for(const item of items){
        if(item.type!=='userMessage')continue;
        for(const part of item.content||[]){
          if(part.type!=='text'||!part.text?.trimStart().startsWith('# Response annotations:'))continue;
          let parsed=annotatedParts.get(part);
          if(!parsed||parsed.raw!==part.text){
            parsed={raw:part.text,records:readAnnotationMessage(part.text).records};annotatedParts.set(part,parsed);
          }
          const {records}=parsed;
          for(const [i,row] of records.entries()){
            const src=row.source;
            if(!src||(!src.messageId&&!src.path)||src.threadId&&src.threadId!==activeThread)continue;
            history.set(row.id,{id:row.id,itemId:src.messageId,turnId:src.turnId,endItemId:src.endMessageId,endTurnId:src.endTurnId,source:src.path,startLine:src.startLine,endLine:src.endLine,side:src.side,
              text:row.text,note:row.annotation,threadId:activeThread,startOffset:src.startOffset,endOffset:src.endOffset,index:i+1,sent:true});
          }
        }
      }
      const changed=history.size!==sent.size||[...history.keys()].some(id=>!sent.has(id));
      sent=history;if(changed)render();else scheduleMarks();
    },
  };
}
