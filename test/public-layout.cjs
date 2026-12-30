// Targeted rerun for public navigation on account, guide and marketing pages, both schemes.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROME_PATH,args:['--no-sandbox','--disable-gpu']});
 try{
 const p=await browser.newPage({serviceWorkers:'block'}),errors=[];let checks=0;
 p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(8000);
 await p.route('**/*',r=>{const u=new URL(r.request().url()),path=u.pathname;if(u.origin!=='https://local.test')return r.abort();const f=(path.startsWith('/admin/')?path.slice(1):'public'+path)+(r.request().isNavigationRequest()?'.html':'');return fs.existsSync(f)&&fs.statSync(f).isFile()?r.fulfill({path:f}):r.fulfill({json:require('./fixtures.cjs')[path]||{data:[]}})});
 for(const page of ['about','landing','login','register','forgot','resettoken','pricing','admin/login','docs/wallet','docs/webhooks','docs/automation']){
 await p.goto('https://local.test/'+page);await p.evaluate(()=>document.fonts.ready);await p.waitForTimeout(160);
 for(const colorScheme of ['light','dark']){await p.emulateMedia({colorScheme});for(const width of [320,375,390,430,768,1366]){
 await p.setViewportSize({width,height:850});await p.evaluate(()=>new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok))));const diff=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);if(diff>0)errors.push(`${page} ${colorScheme} ${width} overflow ${diff}`);checks++;
 if(page==='login'&&width===320&&colorScheme==='light'){await p.click('.frontbar .ia-open');await p.waitForSelector('.ia-sheet .ia-theme');await p.keyboard.press('Escape');}
 }}
 }
 console.log(checks,'public layout checks',errors);assert.deepEqual(errors,[]);
 }finally{await browser.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
