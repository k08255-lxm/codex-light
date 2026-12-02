/** Only confirmed root thread IDs, short titles and aggregate activity reach the desktop. */
export function createDesktopCompanion(post) {
  const state = { character: 'off', size: 100, alwaysOnTop:true, dark: false, reducedMotion: false, connected: false,
    running: 0, agents: 0, tasks: [], phase: 'work', activityStatus: 'checking', questions: 0, approvals: 0, quota: [], stale: false };
  let names = new Map(), activities = [], backgroundAgents = 0;
  let queued = false, previous = '';
  function resetActivity() {
    activities=[]; backgroundAgents=0; state.activityStatus='checking';
  }
  function update(change) {
    Object.assign(state, change);
    if (!post || queued || (state.character === 'off' && !previous)) return;
    queued = true;
    // Reconnection, account resets and turn events can update several sources in one tick.
    queueMicrotask(() => {
      queued = false;
      const live = state.connected ? state : { ...state, running: 0, agents: 0, tasks: [], phase: 'work', questions: 0, approvals: 0, quota: [], stale: false };
      const message = state.character === 'off' ? { type: 'desktopCompanion', character: 'off' } : { type: 'desktopCompanion', ...live };
      const signature = JSON.stringify(message);
      if (signature === previous) return;
      if (state.character !== 'off' || previous) post(message);
      previous = state.character === 'off' ? '' : signature;
    });
  }
  function syncTasks(connected) {
    const live = new Map();
    // The companion stream confirms running root turns against the engine.
    // A history read or a different open chat has its own, possibly older snapshot.
    for (const row of connected ? activities : []) live.set(row.threadId,row);
    let phase = 'work', agents = connected ? backgroundAgents : 0;
    const tasks = [];
    for (const row of live.values()) {
      if (row.phase==='command' || (phase==='work' && row.phase==='thinking')) phase=row.phase;
      if (Number.isSafeInteger(row.agents) && row.agents>0) agents+=row.agents;
      const title = names.get(row.threadId) || row.name || '';
      const label = title.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,' ').trim().slice(0,64).replace(/[\ud800-\udbff]$/,'');
      if(tasks.length<32)tasks.push({threadId:row.threadId,title:label || ('对话 '+row.threadId.slice(-8))});
    }
    update({connected,running:live.size,agents,tasks,phase:agents?'team':phase});
  }
  return {
    appearance(character, {theme, reducedMotion}, size, alwaysOnTop=true) {
      if (character==='off' && state.character!=='off') {
        resetActivity();
        syncTasks(state.connected);
      }
      update({character, size, alwaysOnTop, dark: theme === 'dark', reducedMotion});
    },
    tasks(connected, titles) {
      if (!post) return;
      names = titles;
      if (!connected && state.connected) resetActivity();
      syncTasks(connected);
    },
    activity(snapshot) {
      // SSE can deliver its initial snapshot before the main UI marks the engine connected.
      activities = snapshot?.connected && Array.isArray(snapshot.running) ? snapshot.running : [];
      backgroundAgents = snapshot?.connected && Number.isSafeInteger(snapshot.backgroundAgents) && snapshot.backgroundAgents>0 ? snapshot.backgroundAgents : 0;
      state.activityStatus = !snapshot?.connected ? 'checking' : snapshot.diagnostic ? 'unavailable' : snapshot.syncing ? 'checking' : 'ready';
      syncTasks(state.connected);
    },
    pending(questions, approvals) {
      if (questions !== state.questions || approvals !== state.approvals) update({questions, approvals});
    },
    quota: (windows, stale) => update({quota: windows.map(({minutes, remaining}) => ({minutes, remaining})), stale}),
  };
}
