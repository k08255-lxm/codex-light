import {randomUUID} from 'node:crypto';

// The model provides only the body. The parent, task and generation are bound
// by the host that launched this DSH session.
export const validParentText=value=>typeof value==='string'&&value.trim().length>0&&value.length<=8000;
export function createParentMailbox(notify){
  const pending=new Map(),delivered=new Map();
  function send(sessionId,text,signal){
    if(!validParentText(text))throw Error('消息应为 1 到 8000 个字符');
    if(pending.size)throw Error('上一条主代理消息仍在等待回复');
    signal?.throwIfAborted();
    const messageId=randomUUID();
    return new Promise((resolve,reject)=>{
      const finish=(error,value)=>{
        pending.delete(messageId);signal?.removeEventListener('abort',abort);
        if(error)reject(error);else resolve(value);
      };
      const abort=()=>{finish(Error('子代理已取消等待'));notify('session.parent-cancel',{sessionId,messageId});};
      pending.set(messageId,{sessionId,finish});
      signal?.addEventListener('abort',abort,{once:true});
      try{Promise.resolve(notify('session.parent-message',{sessionId,messageId,text})).catch(error=>finish(error));}catch(error){finish(error);}
    });
  }
  function reply({sessionId,messageId,text,error}){
    const prior=delivered.get(messageId);
    if(prior&&prior.sessionId===sessionId&&prior.text===text&&!error)return {message_id:messageId,status:'delivered'};
    const waiting=pending.get(messageId);
    if(!waiting||waiting.sessionId!==sessionId)throw Error('子代理当前没有等待这条回复');
    if(!error&&!validParentText(text))throw Error('无效的主代理回复');
    waiting.finish(error?Error(error):null,{message_id:messageId,reply:text});
    if(!error){
      delivered.set(messageId,{sessionId,text});
      if(delivered.size>16)delivered.delete(delivered.keys().next().value);
    }
    return {message_id:messageId,status:'delivered'};
  }
  return {send,reply};
}
