// Same-origin, key-only provider protocols. See yetone/magpie internal/provider/balance.go.
const amount=value=>typeof value==='number'&&Number.isFinite(value)?value:
  typeof value==='string'&&/^-?\d+(?:\.\d+)?$/.test(value.trim())&&Number.isFinite(Number(value))?Number(value):null;
function money(value,currency='USD'){
  const balance=amount(value);
  return balance!==null&&/^[A-Z]{3}$/.test(currency)?[{balance,currency}]:[];
}
function newApi({data,success}){
  if(!data||success===false)return [];
  const quota=data.user_quota;
  if(data.unlimited_quota===true||data.unlimited===true){
    const wallet=amount(quota?.total_available),plan=amount(quota?.subscription_available);
    if(wallet===null&&plan===null)return [];
    return money(((wallet??0)+(plan??0))/500000);
  }
  const available=amount(data.total_available);
  return available===null?[]:money(available/500000);
}
function protocols(baseUrl){
  const host=new URL(baseUrl).hostname;
  if(host==='api.deepseek.com')return [['/user/balance',body=>Array.isArray(body.balance_infos)?
    body.balance_infos.slice(0,8).flatMap(row=>money(row?.total_balance,row?.currency)):[]]];
  if(['api.moonshot.cn','api.moonshot.ai'].includes(host))return [['/v1/users/me/balance',b=>money(b.data?.available_balance,host.endsWith('.cn')?'CNY':'USD')]];
  if(host==='openrouter.ai')return [['/api/v1/credits',b=>{
    const total=amount(b.data?.total_credits),used=amount(b.data?.total_usage);
    return total===null||used===null?[]:money(total-used);
  }]];
  if(['api.siliconflow.cn','api.siliconflow.com'].includes(host))return [['/v1/user/info',b=>money(b.data?.totalBalance,host.endsWith('.cn')?'CNY':'USD')]];
  if(host==='api.openai.com')return [];
  const prefix=new URL(baseUrl).pathname.replace(/\/v1$/,'').replace(/\/$/,'');
  return [[prefix+'/v1/usage',b=>money(b.remaining)], [prefix+'/api/usage/token',newApi],
    [prefix+'/dashboard/billing/credit_grants',b=>money(b.total_available)]];
}
export async function providerBalance(store,id,fetcher=fetch){
  const profile=await store.resolve(id);
  if(profile?.kind!=='api'||!profile.apiKey)throw new Error('请选择已配置密钥的自定义API。');
  const {baseUrl,apiKey}=profile;
  const signal=AbortSignal.timeout(12000);
  for(const [path,parse] of protocols(baseUrl)){
    const url=new URL(baseUrl);
    url.pathname=path;
    let response,body;
    try{
      response=await fetcher(url.href,{redirect:'error',signal,headers:{Accept:'application/json',Authorization:'Bearer '+apiKey}});
      if(!response.ok){await response.body?.cancel();}
      else{
        const chunks=[];let length=0;
        for await(const chunk of response.body){
          length+=chunk.length;
          if(length>256*1024)throw Error();
          chunks.push(chunk);
        }
        try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{continue;}
      }
    }catch{throw new Error(signal.aborted?'余额查询超时。':'余额查询失败，请检查供应商地址和网络。');}
    if([404,405,501].includes(response.status))continue;
    if(!response.ok)throw new Error('余额查询失败（HTTP '+response.status+'）。');
    if(!body||typeof body!=='object'||body.success===false)continue;
    const balances=parse(body);
    if(balances.length)return {balances,checkedAt:Date.now()};
  }
  return {balances:[],reason:'此供应商未提供可识别的余额，或密钥没有独立额度。'};
}
