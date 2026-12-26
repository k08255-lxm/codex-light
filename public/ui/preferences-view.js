// Appearance and notification preferences.
// Desktop host: preferences are read/written through the local desktop API; the browser build
// uses its own local storage.
import { readPreferences, savePreferences, effectiveAppearance, validatePreferences, DEFAULT_PREFERENCES, PREFERENCE_KEY, normalizeCompanionSize } from '../preferences.js';

export function createPreferences({ document, window, state, $, el, api, notice, confirm, onChange=()=>{} }) {
  let preferenceStorage;try{preferenceStorage=window.localStorage;}catch{preferenceStorage={getItem(){throw new Error('unavailable');},setItem(){throw new Error('unavailable');}};}
  const loadedPreferences=readPreferences(preferenceStorage);let preferences=loadedPreferences.preferences;
  const colorMedia=window.matchMedia('(prefers-color-scheme: dark)'),motionMedia=window.matchMedia('(prefers-reduced-motion: reduce)');
  let nativeThemePending=null,nativeThemeBusy=false,nativeThemeApplied=null;
  const reloadButton=$('preference-native-reload');
  const powerControls=[
    [$('preference-awake-task'),'keepAwakeDuringTask'],
    [$('preference-awake-remote'),'keepAwakeDuringRemote'],
  ];
  function applyPowerPreferences(){
    $('desktop-power-preferences').hidden=!state.desktop;
    for(const [control,key] of powerControls)control.checked=preferences[key];
  }
  const companionChoices=$('preference-companion').querySelectorAll('input');
  const companionSize=$('preference-companion-size');
  const companionTopmost=$('preference-companion-topmost');
  const sizeValue=$('companion-size-value');
  let sizeDraft=null,sizeCommit=0;
  function displaySize(size){
    companionSize.value=String(size);
    const label=size+'%';
    sizeValue.textContent=label;companionSize.setAttribute('aria-valuetext',label);
  }
  function applyCompanionPreference(){
    const supported=state.desktop&&typeof window.chrome?.webview?.postMessage==='function';
    $('desktop-companion-preference').hidden=!supported;
    for(const choice of companionChoices)choice.checked=choice.value===preferences.desktopCompanion;
    companionTopmost.checked=preferences.desktopCompanionAlwaysOnTop;
    displaySize(sizeDraft??preferences.desktopCompanionSize);
  }
  async function syncNativeTheme(theme,visualStyle,force=false){
   if(!state.desktop || state.canSyncNativeTheme===false)return;
   const signature=theme+':'+visualStyle;
   if(!force&&nativeThemeApplied===signature&&!nativeThemeBusy)return;
   nativeThemePending={theme,visualStyle};if(nativeThemeBusy)return;nativeThemeBusy=true;
   try {
     while(nativeThemePending){
       const desired=nativeThemePending;nativeThemePending=null;
       try{await api('/api/desktop/theme',desired);nativeThemeApplied=desired.theme+':'+desired.visualStyle;}
       catch{nativeThemeApplied=null;}
       reloadButton.dataset.syncFailed=String(nativeThemeApplied===null);
       reloadButton.title=nativeThemeApplied===null?'标题栏未同步，点击重试':'刷新外观设置';
       reloadButton.setAttribute('aria-label',reloadButton.title);
     }
   } finally { nativeThemeBusy=false; }
  }
  function applyPreferences(){const effective=effectiveAppearance(preferences,{dark:colorMedia.matches,reduced:motionMedia.matches});const root=document.documentElement;root.dataset.theme=effective.theme;root.dataset.visualStyle=effective.visualStyle;root.dataset.fontScale=effective.fontScale;root.dataset.reducedMotion=String(effective.reducedMotion);for(const button of document.querySelectorAll('[data-theme-choice]'))button.setAttribute('aria-pressed',String(button.dataset.themeChoice===preferences.theme));for(const button of document.querySelectorAll('[data-style-choice]'))button.setAttribute('aria-pressed',String(button.dataset.styleChoice===effective.visualStyle));$('preference-font').value=String(preferences.fontScale);$('preference-motion').value=preferences.motion;$('preference-completion').checked=preferences.completionNotice;$('preference-approval').checked=preferences.approvalNotice;applyPowerPreferences();applyCompanionPreference();onChange(preferences,effective);if(state.desktop)syncNativeTheme(effective.theme,effective.visualStyle);}
  let desktopStateInstance=null,preferenceSaving=0,desktopPreferencesLoading=false;
  let writes=Promise.resolve();
  let firstRun=loadedPreferences.firstRun===true,firstThemeOffered=false;
  const dialog=$('first-theme'),form=$('first-theme-form');
  function previewFirstTheme(){
    const draft={...preferences,theme:form.elements.scheme.value,visualStyle:form.elements.skin.value};
    const look=effectiveAppearance(draft,{dark:colorMedia.matches});
    document.documentElement.dataset.theme=look.theme;
    document.documentElement.dataset.visualStyle=look.visualStyle;
  }
  function offerFirstTheme(){
    if(firstThemeOffered||desktopPreferencesLoading)return;
    const androidTheme=window.CodexLightNative?.getPreferredTheme?.();
    if(['system','light','dark'].includes(androidTheme)){
      firstThemeOffered=true;firstRun=false;preferences={...preferences,theme:androidTheme};applyPreferences();return;
    }
    if(!firstRun||typeof dialog.showModal!=='function')return;
    firstThemeOffered=true;
    dialog.showModal();
    previewFirstTheme();
  }
  form.addEventListener('change',previewFirstTheme);
  dialog.addEventListener('cancel',event=>event.preventDefault());
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(preferenceSaving)return;
    const ok=await changePreferences({theme:form.elements.scheme.value,visualStyle:form.elements.skin.value});
    if(ok){firstRun=false;dialog.close();}
    else $('first-theme-status').textContent='无法保存主题，请重试。';
  });
  async function loadDesktopState(){if(!state.desktop||desktopStateInstance===state.serverInstance)return false;$('preference-native-reload').classList.remove('hidden');desktopStateInstance=state.serverInstance;desktopPreferencesLoading=true;firstRun=false;try{const result=await api('/api/desktop/preferences');preferences=validatePreferences(result.preferences);firstRun=result.firstRun===true;applyPreferences();$('preference-status').textContent='';}catch{preferences={...DEFAULT_PREFERENCES};applyPreferences();$('preference-status').textContent='无法读取本机偏好，暂用默认外观。';notice('无法读取本机偏好，请重新加载。',true);}finally{desktopPreferencesLoading=false;}return true;}
  reloadButton.addEventListener('click',async()=>{
    if(preferenceSaving||desktopPreferencesLoading)return;
    desktopStateInstance=null;reloadButton.disabled=true;
    try{await loadDesktopState();}finally{reloadButton.disabled=false;}
  });
  function changePreferences(change,canSave=()=>true){
    if(desktopPreferencesLoading){applyPreferences();notice('本机偏好正在读取，请完成后再修改。');return Promise.resolve(false);}
    preferenceSaving++;
    const result=writes.then(async()=>{
      if(!canSave())return false;
      const next=validatePreferences({...preferences,...change});
      if(state.desktop){
        const result=await api('/api/desktop/preferences',{preferences:next});
        preferences=validatePreferences(result.preferences);
      }else{
        preferences=savePreferences(preferenceStorage,next);
        if(change.theme)window.CodexLightNative?.setPreferredTheme?.(next.theme);
      }
      $('preference-status').textContent='';firstRun=false;applyPreferences();return true;
    }).catch(()=>{
      applyPreferences();notice(state.desktop?'未能确认设置已保存，请刷新查看。':'浏览器设置保存失败。',true);
      return false;
    }).finally(()=>{preferenceSaving--;});
    writes=result;
    return result;
  }
  for(const button of document.querySelectorAll('[data-theme-choice]'))button.addEventListener('click',()=>changePreferences({theme:button.dataset.themeChoice}));for(const button of document.querySelectorAll('[data-style-choice]'))button.addEventListener('click',()=>changePreferences({visualStyle:button.dataset.styleChoice}));
  $('preference-font').addEventListener('change',()=>changePreferences({fontScale:Number($('preference-font').value)}));$('preference-motion').addEventListener('change',()=>changePreferences({motion:$('preference-motion').value}));$('preference-completion').addEventListener('change',()=>changePreferences({completionNotice:$('preference-completion').checked}));$('preference-approval').addEventListener('change',()=>changePreferences({approvalNotice:$('preference-approval').checked}));
  for(const [control,key] of powerControls)control.addEventListener('change',()=>{if(state.desktop)void changePreferences({[key]:control.checked});});
  for(const choice of companionChoices)choice.addEventListener('change',()=>{
    if(state.desktop&&choice.checked)void changePreferences({desktopCompanion:choice.value});
  });
  companionTopmost.addEventListener('change',()=>{if(state.desktop)void changePreferences({desktopCompanionAlwaysOnTop:companionTopmost.checked});});
  function previewSize(size){
    sizeDraft=size;displaySize(size??preferences.desktopCompanionSize);
    window.chrome?.webview?.postMessage({type:'companionSizePreview',size});
  }
  async function setCompanionSize(size){
    size=normalizeCompanionSize(size);
    if(!state.desktop||size===null)return false;
    const revision=++sizeCommit;
    sizeDraft=size;displaySize(size);
    const saved=await changePreferences({desktopCompanionSize:size},()=>revision===sizeCommit);
    if(revision===sizeCommit && sizeDraft===size)previewSize(null);
    return saved;
  }
  companionSize.addEventListener('input',()=>{
    const size=normalizeCompanionSize(Number(companionSize.value));
    if(state.desktop&&size!==null)previewSize(!preferenceSaving&&size===preferences.desktopCompanionSize?null:size);
  });
  companionSize.addEventListener('change',()=>setCompanionSize(Number(companionSize.value)));
  companionSize.addEventListener('pointercancel',()=>{if(state.desktop)previewSize(null);});
  colorMedia.addEventListener('change',applyPreferences);motionMedia.addEventListener('change',applyPreferences);applyPreferences();if(loadedPreferences.error)$('preference-status').textContent=loadedPreferences.error;

  /** Current preferences (read-only snapshot for other controllers). */
  function current() { return { ...preferences }; }
  window.addEventListener?.('storage',event=>{
    if(state.desktop||event.key!==PREFERENCE_KEY||event.storageArea!==preferenceStorage)return;
    const next=readPreferences(preferenceStorage);
    if(!next.error&&preferences.costCurrency!==next.preferences.costCurrency){
      preferences={...preferences,costCurrency:next.preferences.costCurrency};applyPreferences();
    }
  });
  /** Pushes the effective theme to the native caption after a (re)connection. */
  function syncHostTheme() { const appearance = effectiveAppearance(preferences, { dark: colorMedia.matches, reduced: motionMedia.matches }); syncNativeTheme(appearance.theme, appearance.visualStyle, true); }
  return { loadDesktopState, applyPreferences, syncHostTheme, offerFirstTheme, current, setCompanionSize, setCostCurrency:costCurrency=>changePreferences({costCurrency}) };
}
