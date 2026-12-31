'use strict';
// Optional local smoke test. Run in a fresh Node process. All HTTP is intercepted.
const assert=require('node:assert/strict'),path=require('node:path');
const root=path.resolve(__dirname,'..');
for(const k of ['AMAKSUB_BASE','AMAKSUB_CONTRACT_ID','AMAKSUB_API_KEY','API_247_API_KEY','API247_KEY','API_247_KEY','API247_TOKEN','DEVAPI_DEBUG'])delete process.env[k];
Object.assign(process.env,{TWOFAST_BASE:'https://2fast.com.ng/api',TWOFAST_API_KEY:'fixture-fast',A247_API_KEY:'fixture-247'});
const events=[];
const stub=async(url,o)=>{events.push({url,...o});return {ok:true,status:200,json:async()=>({status:'success',Status:'successful','request-id':'ref_247'}),text:async()=>JSON.stringify({status:'success',data:{reference:'req_demo',status:'success'}})}};
globalThis.fetch=stub;
const nodeFetch=require.resolve('node-fetch',{paths:[root]});require.cache[nodeFetch]={exports:stub};
const provider=require(path.join(root,'server/dispatch/provider'));
(async()=>{
 const a=await provider.call('VTU 3','req_demo'),b=await provider.call('VTU 2','ref_247');
 assert.equal(a.b.data.reference,'req_demo');assert.equal(b.b['request-id'],'ref_247');
 assert.equal(events.length,2);const [f,v]=events;
 assert.equal(f.url,'https://2fast.com.ng/api/transaction-history');assert.equal(f.method,'POST');assert.deepEqual(JSON.parse(f.body),{reference:'req_demo'});assert.equal(f.headers.Authorization,'Bearer fixture-fast');assert.equal(f.redirect,'error');
 assert.equal(v.url,'https://247api.com.ng/api/transaction/ref_247');assert.equal(v.method,'GET');assert.equal(v.body,undefined);assert.equal(v.headers.Authorization,'Token fixture-247');assert.equal(v.redirect,'error');
 console.log('PASS offline history HTTP contract: auth, URL, method, request ID and response parsing for both providers; no real API calls.');
})().catch(e=>{console.error(e.message);process.exitCode=1});
