// Only the trusted local desktop can return observations from its preview.
export const browserTool={
  type:'function',name:'codecang_browser',
  description:'Inspect the CodeCang in-app browser for UI work. Open a project localhost URL, or inspect the current preview. Returns a screenshot, viewport, active animations and optionally the layout and computed styles of a CSS selector. Repeated captures can check motion. The user controls sharing.',
  inputSchema:{type:'object',properties:{
    url:{type:'string',description:'Optional local HTTP(S) development URL to open. Omit for current page.'},
    selector:{type:'string',description:'Optional CSS selector to inspect'},
    delayMs:{type:'integer',minimum:0,maximum:3000,description:'Wait after page load before capturing'}
  },additionalProperties:false}
};
export const isBrowserRequest=request=>request?.method==='item/tool/call'&&request.params?.tool===browserTool.name&&!request.params.namespace;

export function browserResult(result){
  if(typeof result?.success!=='boolean'||!Array.isArray(result.contentItems)||result.contentItems.length!==(result.success?2:1))
    throw new Error('网页预览结果格式无效');
  const [info,image]=result.contentItems;
  if(info?.type!=='inputText'||typeof info.text!=='string'||info.text.length>12000)throw new Error('网页预览信息无效');
  const contentItems=[{type:'inputText',text:info.text}];
  if(image){
    if(image.type!=='inputImage'||typeof image.imageUrl!=='string'||image.imageUrl.length>3*1024*1024||
      !/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(image.imageUrl))throw new Error('网页截图无效');
    contentItems.push({type:'inputImage',imageUrl:image.imageUrl});
  }
  return {success:result.success,contentItems};
}
