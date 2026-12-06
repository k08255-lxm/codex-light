import path from 'node:path';

const permissions=new Set(['read-only','workspace-write','danger-full-access']);
const childIdPattern=/^[\w-]{1,128}$/;
const stopped=()=>new Error('DSH 主任务已中断');
const visibleAnswer=item=>item?.type==='agentMessage'&&typeof item.text==='string'?item.text:null;

/** A Codex worker is created under the DSH root's actual workspace and permission.
 * The model supplies its assignment. It cannot select a sandbox or another parent.
 */
export class DshCodexDelegation {
  constructor({rpc,sessions}){this.rpc=rpc;this.sessions=sessions;this.owners=new Map();}

  async run(parent,params,signal,context){
    if(!parent||params?.sessionId!==parent||!permissions.has(context?.permission)||!path.isAbsolute(context.cwd))throw Error('不能确认 DSH 主任务的工作目录和权限');
    if(typeof params.task!=='string'||!params.task.trim()||params.task.length>65536)throw Error('Codex 子任务的说明应为 1 到 65536 个字符');
    if(!this.rpc.connected)throw Error('Codex 引擎未连接，无法委派子任务');
    signal?.throwIfAborted();
    let child=params.childId;
    if(child!==undefined){
      if(typeof child!=='string'||!childIdPattern.test(child)||this.owners.get(child)!==parent&&!(await context.ownsChild?.(child)))throw Error('该 Codex 子线程不属于当前 DSH 对话');
    }else{
      const opened=await this.sessions.call('thread/start',{cwd:context.cwd,sandbox:context.permission,threadSource:'subagent',approvalPolicy:'on-request'});
      child=opened?.thread?.id;
      if(!childIdPattern.test(child??'')||child===parent)throw Error('Codex 未确认已创建独立子线程');
      this.owners.set(child,parent);
    }
    const notify=(status,turnId,message)=>context.onChild?.({childId:child,task:params.task,status,turnId,message});
    await notify('running');
    // A short task can emit both its text and terminal notification before the
    // turn/start response. Match buffered events to the acknowledged turn ID.
    let expected=null,disconnected=false,cancelled=false,settle;
    const completion=new Promise(resolve=>{settle=resolve;});
    const records=new Map();
    const observe=({method,params:p={}})=>{
      if(method==='bridge/status'&&p.connected===false){disconnected=true;settle();return;}
      const turn=p.turn?.id??p.turnId;
      if(p.threadId!==child||!turn||expected&&turn!==expected)return;
      let row=records.get(turn);
      if(!row){row={answer:'',final:''};records.set(turn,row);}
      if(method==='item/completed'){
        const answer=visibleAnswer(p.item);
        if(answer!==null){row.answer=answer.slice(-65536);if(p.item.phase==='final_answer')row.final=row.answer;}
      }
      if(method==='turn/completed'||method==='turn/interrupted'){
        const answers=(p.turn?.items??[]).filter(item=>visibleAnswer(item)!==null);
        row.final=(answers.findLast(item=>item.phase==='final_answer')?.text??(row.final||answers.at(-1)?.text||row.answer)).slice(-65536);
        row.status=method==='turn/interrupted'?'interrupted':p.turn?.status;
        row.error=p.turn?.error?.message;
        if(expected===turn)settle();
      }
    };
    const abort=()=>{cancelled=true;settle();};
    this.rpc.on('event',observe);
    signal?.addEventListener('abort',abort,{once:true});
    try{
      signal?.throwIfAborted();
      const sandboxPolicy=context.permission==='read-only'?{type:'readOnly'}:context.permission==='workspace-write'?{type:'workspaceWrite',writableRoots:[context.cwd]}:{type:'dangerFullAccess'};
      const reply=await this.sessions.call('turn/start',{threadId:child,cwd:context.cwd,sandboxPolicy,approvalPolicy:'on-request',input:[{type:'text',text:params.task}]});
      expected=reply?.turn?.id;
      if(!expected)throw Error('Codex 未确认子任务的回合');
      if(!records.get(expected)?.status&&!disconnected&&!cancelled)await completion;
      const row=records.get(expected);
      if(!row?.status){
        if(cancelled){
          await this.sessions.call('turn/interrupt',{threadId:child,turnId:expected});
          throw stopped();
        }
        throw Error('Codex 连接中断，子任务结果尚未确认');
      }
      const answer=row.final||row.error||'';
      const status=['completed','interrupted','failed'].includes(row.status)?row.status:'unknown';
      await notify(status,expected,answer);
      return {child_id:child,status,answer};
    }catch(error){
      await notify(cancelled?'interrupted':'errored',expected,error.message);
      throw error;
    }finally{
      this.rpc.off('event',observe);
      signal?.removeEventListener('abort',abort);
    }
  }
}
