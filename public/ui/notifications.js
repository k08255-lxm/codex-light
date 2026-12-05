// One transient message at a time; dialogs requiring a decision use their own lifecycle.
export function createNotifications({targets, activeTarget, setTimer = setTimeout, clearTimer = clearTimeout}) {
  let timer = null;
  let revision = 0;
  let actionButton=null;
  function dismiss() {
    actionButton?.remove();actionButton=null;
    revision++;
    if (timer !== null) clearTimer(timer);
    timer = null;
    for (const target of targets) target.classList.add('hidden');
  }
  function show(text, error = false, action) {
    dismiss();
    const target = activeTarget();
    target.querySelector('span').textContent = String(text);
    if(action){
      actionButton=target.ownerDocument.createElement('button');actionButton.type='button';
      actionButton.className='notice-action';actionButton.textContent=action.label;
      actionButton.addEventListener('click',()=>{dismiss();action.open();});
      target.querySelector('span').after(actionButton);
    }
    target.classList.toggle('error', error);
    target.classList.remove('hidden');
    const current = revision;
    timer = setTimer(() => { if (current === revision) dismiss(); }, 5000);
  }
  return {show, dismiss};
}
