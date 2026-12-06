export function createNavigationHistory(initial, limit = 64) {
  let entries = [initial], index = 0;
  const same = (a, b) => a.name === b.name && a.section === b.section && a.threadId === b.threadId && (a.threadId || (a.cwd || '') === (b.cwd || ''));
  return {
    push(entry) { if (same(entries[index], entry)) return; entries = entries.slice(0, index + 1); entries.push(entry); if (entries.length > limit) entries.shift(); index = entries.length - 1; },
    replace(entry) { entries[index] = entry; },
    get current() { return entries[index]; },
    move(delta) { const next = index + delta; if (next < 0 || next >= entries.length) return null; index = next; return entries[index]; },
    get canBack() { return index > 0; }, get canForward() { return index < entries.length - 1; },
  };
}

// Remember only navigation targets. A different backend/runtime must never receive
// a thread ID remembered for an earlier connection.
export function createEngineHistory(storage, getScope) {
  const key='codecang.engine-history';
  let scope, ids={};
  function sync(){
    const next=getScope();
    if(scope===next)return;
    scope=next;ids={};
    try{
      const saved=JSON.parse(storage.getItem(key));
      if(scope&&saved?.scope===scope)for(const engine of ['codex','dsh']){
        const id=saved.ids?.[engine];
        if(typeof id==='string'&&id.length>0&&id.length<=256)ids[engine]=id;
      }
    }catch{}
  }
  function save(){try{if(scope)storage.setItem(key,JSON.stringify({scope,ids}));}catch{}}
  return {
    get(engine){sync();return ids[engine];},
    remember(engine,id){sync();if(scope&&id&&ids[engine]!==id){ids[engine]=id;save();}},
    forget(id){sync();for(const engine of ['codex','dsh'])if(ids[engine]===id){delete ids[engine];save();}},
    clear(){ids={};try{storage.removeItem(key);}catch{}},
  };
}
