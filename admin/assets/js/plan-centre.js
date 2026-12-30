(() => {
const $=id=>document.getElementById(id),{make}=Atlas;
function button(label,path,cls=''){const b=make('button',cls,label);b.type='button';b.onclick=()=>location.assign('/admin/'+path);return b;}
const current=make('button','','Overview');current.setAttribute('aria-current','page');current.onclick=load;$('planTabs').append(current);
for(const [label,path] of [['247API plans','247api-plans'],['Provider sync','provider-sync'],['Pricing rules','pricing'],['Data plans','data-plans'],['ClubKonnect','ck-plans'],['Josseyfey','josseyfey-data']])$('planTabs').append(button(label,path));
$('reloadPlans').onclick=load;
async function load(){ const hub=$('fetchHub'),page=$('planPage'),message=$('planMessage');message.textContent='Loading catalogue…';current.disabled=$('reloadPlans').disabled=true;
try{const res=await fetch('/api/admin/247api-plans/meta/distincts',{cache:'no-store'}),d=await res.json();
if(!res.ok||d.success===false||!Array.isArray(d.providers))throw Error();
const providers=d.providers;hub.replaceChildren();page.replaceChildren();message.textContent='';
const intro=make('div','line'),title=make('div'),pair=make('div','pair');title.append(make('small','','BUDGET DATA'),make('h2','','Fetch provider plans'));intro.append(title,button('View plans','247api-plans'));hub.append(intro,pair);
let total=0,active=0;
for(const p of providers){const card=make('article'),line=make('div','line'),actions=make('div','tools');total+=Number(p.total_plans);active+=Number(p.active_plans);line.append(make('h3','',p.provider||'Unassigned'));actions.append(button('Fetch plans','provider-sync','go'),button('View plans','247api-plans'),button('Pricing','pricing'));card.append(line,make('p','',`${p.total_plans} saved · ${p.active_plans} enabled`),actions);pair.append(card);}
if(!providers.length)pair.append(make('p','','No providers listed. Open Provider sync to review available plans.'));
const tiles=make('div','tiles');page.append(make('h2','','Catalogue health'),tiles);
for(const [name,n] of [['Total plans',total],['Enabled',active],['Disabled',total-active],['Providers',providers.length]]){const m=make('div',name==='Total plans'?'stat lead':'stat');m.append(make('small','',name),make('b','',n));tiles.append(m);}
}catch{page.textContent='';message.textContent='Unable to load the catalogue. Check your admin session and reload.'}finally{current.disabled=$('reloadPlans').disabled=false;}}
load();})();
