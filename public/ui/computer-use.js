export function missingComputerUseHost(item){
 if(item.type!=='mcpToolCall')return false;
 const error=item.error,failed=item.status==='failed'||item.result?.isError===true||Boolean(error);
 if(!failed)return false;
 if(item.server==='codecang_windows'){
  const message=error?.message??error;
  return typeof message==='string'&&/transport closed|connection closed|not connected|server unavailable/i.test(message);
 }
 // Old conversations may contain errors from the discontinued official host.
 if(!['node_repl','cua_repl'].includes(item.server)||item.tool!=='js')return false;
 const matches=value=>typeof value==='string'&&/Computer Use native pipe is unavailable/i.test(value)&&/os error 2\b/i.test(value);
 return matches(error?.message??error)||(Array.isArray(item.result?.content)&&item.result.content.some(part=>matches(part?.text)));
}

const messages={
 checking:'正在检查本机组件…',
 installing:'正在后台安装 Windows-MCP 和专用 Python 环境，可继续使用对话。',
 connecting:'组件已安装，正在连接引擎…',
 ready:'Windows-MCP 已连接。控制时屏幕边缘会亮起蓝光。大幅移动鼠标或按 Ctrl + Alt + Shift + Backspace 可接管。',
 engineOffline:'Windows-MCP 已安装，正在等待本机引擎连接。',
 connectionFailed:'引擎尚未连接 Windows-MCP，可重新连接。',
 disabled:'电脑控制已关闭。',
 settingsError:'无法读取上次保存的开关，电脑控制已停用。'
};

export function mountComputerUse(panel,{api,available}){
 const doc=panel.ownerDocument,card=doc.createElement('section'),title=doc.createElement('h2'),status=doc.createElement('p'),actions=doc.createElement('div');
 card.className='settings-card computer-use-settings';card.hidden=true;title.textContent='电脑控制';
 status.setAttribute('role','status');actions.className='plugins-action-buttons';
 const retry=doc.createElement('button'),toggle=doc.createElement('button');
 for(const button of [retry,toggle]){button.type='button';button.className='subtle';button.hidden=true;}
 actions.append(retry,toggle);card.append(title,status,actions);panel.firstElementChild.after(card);
 let generation=0,timer,busy=false,last=null;
 function render(result){
  last=result;
  status.textContent=result.state==='restart'?(result.enabled?'重开码舱后启用电脑控制。':'重开码舱后关闭电脑控制。')
   :result.state==='installFailed'?result.detail:messages[result.state]||'正在检查电脑控制…';
  retry.hidden=!['installFailed','connectionFailed','engineOffline'].includes(result.state);
  retry.textContent=result.state==='installFailed'?'重试安装':result.state==='engineOffline'?'检查连接':'重新连接';
  toggle.hidden=false;toggle.textContent=result.enabled?'关闭电脑控制':'启用电脑控制';
 }
 async function run(method='status',body={}){
  if(!available()||card.hidden||busy)return;
  clearTimeout(timer);
  const id=generation;busy=true;retry.disabled=toggle.disabled=true;
  try{
   const result=await api('/api/computer-use/'+method,body);
   if(id!==generation)return;
   render(result);
   if(['checking','installing','connecting'].includes(result.state))timer=setTimeout(()=>run(),1500);
  }catch(error){
   if(id!==generation)return;
   status.textContent=error.message||'无法读取电脑控制状态。';retry.textContent='检查连接';retry.hidden=false;toggle.hidden=true;last=null;
  }finally{if(id===generation){busy=false;retry.disabled=toggle.disabled=false;}}
 }
 retry.onclick=()=>run(['installFailed','connectionFailed'].includes(last?.state)?'retry':'status');
 toggle.onclick=()=>{if(last)void run('enable',{enabled:!last.enabled});};
 return {show(checkNow=false){
  const wasHidden=card.hidden;card.hidden=!available();
  if(!card.hidden&&(wasHidden||checkNow))void run();
 },hide(){
  card.hidden=true;generation++;clearTimeout(timer);busy=false;last=null;toggle.hidden=retry.hidden=true;status.textContent='';
 }};
}
