import { dshLifecycleEvent } from './dsh.js';

function receiptRun(item, event, runs, previousId) {
  let run = runs.find(r => r.id === previousId);
  if (event.generationId) run = runs.find(r => r.runId === event.generationId);
  else if (event.taskTurn) run = runs.find(r => r.taskTurn === event.taskTurn);
  else if (!run && item.tool === 'dsh_start') run = runs.find(r => r.taskTurn === 1);
  else if (!run && event.kind === 'started') {
    const task = item.arguments?.task || item.arguments?.message || item.arguments?.prompt;
    const matching = typeof task === 'string' ? runs.filter(r => r.task && task.startsWith(r.task)) : [];
    if (matching.length === 1) run = matching[0];
    if (!run && !matching.length && !event.generationId) {
      const active = runs.filter(r => r.kind === 'started' && r.runId?.startsWith('observed:'));
      if (active.length === 1) run = active[0];
    }
  } else if (!run) {
    const at = item._completedAtMs || item._startedAtMs;
    if (at) run = runs.find(r => r.kind === event.kind && Date.parse(r.endedAt) <= at &&
      !runs.some(next => next.taskTurn > r.taskTurn && Date.parse(next.startedAt) <= at));
  }
  if (!run && runs.length === 1 && runs[0].kind === event.kind && !event.generationId && !event.taskTurn) run = runs[0];
  return run;
}

function messageTime(item) {
  return item._startedAtMs ?? item.startedAtMs ?? item._completedAtMs ?? item.completedAtMs;
}

// The browser can observe a bridge launch before receiving a native dispatch receipt.
// Remember its parent message, so later polling or a close/reopen cannot move the button.
export function createAgentNoticePlacement(window) {
  const storageKey = 'codecang.dsh.notice-anchors.v1';
  let anchors;
  let receiptRuns = new Map();
  function loadAnchors() {
    if (anchors) return;
    anchors = new Map();
    try {
      const saved = JSON.parse(window?.sessionStorage?.getItem(storageKey) || '[]');
      if (Array.isArray(saved)) for (const entry of saved.slice(-512)) {
        if (Array.isArray(entry) && typeof entry[0] === 'string' && typeof entry[1]?.id === 'string' &&
            typeof entry[1].turnId === 'string') anchors.set(entry[0],entry[1]);
      }
    } catch { /* Some private browsing contexts disable session storage. */ }
  }
  function project(list, rows, threadId, echoes) {
    const after = new Map(), receipts = new Set(), turnKeys = new Map();
    if (!rows.length || !list.length) return { after, receipts, turnKeys };
    loadAnchors();
    const runsByAgent = new Map();
    for (const row of rows) {
      if (!runsByAgent.has(row.agentId)) runsByAgent.set(row.agentId, []);
      runsByAgent.get(row.agentId).push(row);
    }
    const messages = new Map(), dispatch = new Map(), terminal = new Map(), turnMessages = [];
    const matches = new Map(), signatures = new Map(), loadedTurns = new Set(list.map(turn => turn.id));
    function touch(turnId, parts) {
      if (!signatures.has(turnId)) signatures.set(turnId, []);
      signatures.get(turnId).push(parts);
    }
    for (const turn of list) {
      const group = { start:turn.meta?.startedAtMs ?? turn.meta?.observedStartMs ?? turn.timing?.startMs, messages:[] };
      turnMessages.push(group);
      let parent;
      for (const item of turn.items || []) {
        if ((item.type === 'userMessage' || item.type === 'agentMessage') && !echoes.has(item.id)) {
          parent = { id:item.id, turnId:turn.id, time:messageTime(item) };
          messages.set(item.id, parent);
          group.messages.push(parent);
          continue;
        }
        const event = dshLifecycleEvent(item);
        const runs = event && runsByAgent.get(event.id);
        if (!runs) continue;
        const run = receiptRun(item, event, runs, receiptRuns.get(item.id));
        if (!run) continue;
        matches.set(item.id,run.id);
        receipts.add(item.id);
        touch(turn.id,item.id);
        // A call can precede all visible text in a turn. In that case it is itself the anchor.
        const anchor = parent || { id:item.id, turnId:turn.id };
        if (!parent) messages.set(item.id,anchor);
        const positions = event.kind === 'started' ? dispatch : terminal;
        if (!positions.has(run.id)) positions.set(run.id,anchor);
      }
    }
    receiptRuns = matches;
    let dirty = false;
    for (const row of rows) {
      const key = JSON.stringify([threadId,row.id]);
      const saved = anchors.get(key);
      // A wait can finish long after the main agent has moved on. Use it only when
      // neither a start nor any parent message at launch can be recovered.
      let anchor = messages.get(saved?.id);
      if (!anchor && saved && !loadedTurns.has(saved.turnId) && !dispatch.has(row.id)) continue;
      anchor ??= dispatch.get(row.id) || anchorAtStart(turnMessages,row.startedAt) || terminal.get(row.id);
      if (!anchor) continue;
      if (anchor.id !== saved?.id || anchor.turnId !== saved?.turnId) {
        anchors.set(key,{ id:anchor.id, turnId:anchor.turnId }); dirty = true;
      }
      if (!after.has(anchor.id)) after.set(anchor.id,[]);
      after.get(anchor.id).push(row);
    }
    if (dirty) {
      while (anchors.size > 512) anchors.delete(anchors.keys().next().value);
      try { window?.sessionStorage?.setItem(storageKey,JSON.stringify([...anchors])); } catch { /* Keep the in-memory anchor. */ }
    }
    for (const [id,group] of after) {
      group.sort((a,b) => (Date.parse(a.startedAt) || 0) - (Date.parse(b.startedAt) || 0) ||
        (a.taskTurn || 0) - (b.taskTurn || 0) || a.id.localeCompare(b.id));
      touch(messages.get(id).turnId,[id,...group.map(row => [row.id,row.name,row.label,row.task])]);
    }
    for (const [id,entries] of signatures) turnKeys.set(id,JSON.stringify(entries));
    return { after, receipts, turnKeys };
  }
  return { project, clearReceipts() { receiptRuns.clear(); } };
}

function anchorAtStart(groups, startedAt) {
  const at = Date.parse(startedAt);
  // Skip turns newer than the launch, including a partial history page where all turns are newer.
  for (let i = groups.length - 1; i >= 0; i--) {
    const group = groups[i];
    if (!group.messages.length || Number.isFinite(at) && Number.isFinite(group.start) && group.start > at) continue;
    for (let j = group.messages.length - 1; j >= 0; j--) {
      const message = group.messages[j];
      if (!Number.isFinite(at) || !Number.isFinite(message.time) || message.time <= at) return message;
    }
  }
}
