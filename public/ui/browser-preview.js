// The preview is a separate native WebView. No page receives the app's bridge.
export function mountBrowserPreview({button,host,state,api,confirm,notice,prompt}){
  const pending=new Map();
  let sharedThread=null,sharedOrigin=null;
  button.addEventListener('click',()=>host?.postMessage({type:'browserPreview',action:'open'}));
  function revoke(){
    sharedThread=null;sharedOrigin=null;
    for(const id of pending.keys())void finish(id,null,'已关闭网页预览或切换对话。');
  }
  async function finish(id,data,reason){
    const entry=pending.get(id);
    if(!entry)return;
    pending.delete(id);clearTimeout(entry.timer);
    const {request}=entry;
    const ok=!!data&&request.params.threadId===state.thread?.id&&state.desktop&&!state.lan;
    const contentItems=[{type:'inputText',text:ok?data.info:reason||'网页预览未授权。'}];
    if(ok)contentItems.push({type:'inputImage',imageUrl:data.image});
    try{
      await api('/api/respond',{id:request.id,bridgeRequestToken:request.bridgeRequestToken,result:{success:ok,contentItems}});
    }catch(error){if(error.code!=='STALE_APPROVAL')notice('返回网页预览失败。'+error.message,true);}
  }
  async function inspect(request,id){
    const {threadId,arguments:args}=request.params;
    if(!host||!threadId||threadId!==state.thread?.id||!state.desktop||state.lan)return finish(id,null,'请在电脑上打开该对话。');
    const {url='',selector='',delayMs=0}=args||{};
    if(typeof url!=='string'||url.length>2048||typeof selector!=='string'||selector.length>512||!Number.isInteger(delayMs)||delayMs<0||delayMs>3000)
      return finish(id,null,'预览参数无效。');
    let origin='';
    if(url){
      let target;
      try{target=new URL(url);}catch{return finish(id,null,'预览地址无效。');}
      if(!['http:','https:'].includes(target.protocol)||!['127.0.0.1','localhost','[::1]'].includes(target.hostname)||target.username||target.password||target.port===location.port)
        return finish(id,null,'仅可打开本机开发网址。外部网页请用户手动打开。');
      origin=target.origin;
    }
    if(!sharedThread||threadId!==sharedThread||origin&&origin!==sharedOrigin){
      const accepted=await confirm('允许当前对话查看'+(origin||'当前预览页')+'的网页截图、布局和动效信息？关闭预览或切换对话后停止共享。',{titleText:'共享网页预览',acceptText:'允许查看'});
      if(!accepted||!pending.has(id)||threadId!==state.thread?.id)return finish(id,null,'用户未共享网页预览。');
      sharedThread=threadId;sharedOrigin=origin;
    }
    host.postMessage({type:'browserPreview',action:'inspect',id,url,selector,delayMs,origin:sharedOrigin});
  }
  function handle(request){
    if(request.method!=='item/tool/call'||request.params?.tool!=='codecang_browser'||request.params.namespace)return false;
    const id=request.bridgeRequestToken;
    if(!pending.has(id)){
      const timer=setTimeout(()=>finish(id,null,'预览请求超时。'),60000);
      pending.set(id,{request,timer});
      void inspect(request,id).catch(()=>finish(id,null,'无法开启网页预览。'));
    }
    return true;
  }
  host?.addEventListener('message',({data})=>{
    if(!state.desktop||state.lan)return;
    if(data?.type==='previewClosed'){button.setAttribute('aria-pressed','false');revoke();}
    if(data?.type==='previewOpened')button.setAttribute('aria-pressed','true');
    if(data?.type==='previewResult'&&pending.has(data.id)){
      if(data.error){sharedThread=null;sharedOrigin=null;void finish(data.id,null,data.error);return;}
      if(!sharedOrigin)sharedOrigin=data.origin;
      void finish(data.id,data);
    }
    if(data?.type==='previewSelection'&&typeof data.info==='string'){
      const text='【网页元素】'+data.info+'\n';
      if(prompt.disabled||prompt.value.length+text.length+1>prompt.maxLength){notice('请先处理输入框中的内容，再选择元素。',true);return;}
      prompt.value+=(prompt.value?'\n':'')+text;
      prompt.dispatchEvent(new Event('input',{bubbles:true}));prompt.focus();
    }
  });
  return {handle,revoke};
}
