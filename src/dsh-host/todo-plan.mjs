// DSH todo_write replaces the calling agent's list. Project each call on its
// own so neither a different session nor a later write supplies its contents.
export function projectTodoPlan(rows,{maxSteps=6,maxChars=1100}={}){
  if(!Array.isArray(rows))return null;
  const steps=[];let completed=0,length=0;
  for(const row of rows){
    if(typeof row?.content!=='string'||!['pending','in_progress','completed'].includes(row.status))return null;
    if(row.status==='completed')completed++;
    if(steps.length>=maxSteps||length>=maxChars)continue;
    const step=row.content.slice(0,maxChars-length);
    length+=step.length;
    steps.push({step,status:row.status==='in_progress'?'inProgress':row.status});
  }
  return {total:rows.length,completed,steps,truncated:steps.length<rows.length||steps.some((s,i)=>s.step.length<rows[i].content.length)};
}
