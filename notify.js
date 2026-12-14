'use strict';
/* Chore alerts: reads the board from Firebase and sends each boy his own push via ntfy.
   Runs on a schedule from GitHub Actions. No dependencies; needs Node 18 or newer. */
const DB=(process.env.DB_URL||'').replace(/\/$/,'');
const PREFIX=process.env.NTFY_PREFIX||'';
const SERVER=(process.env.NTFY_SERVER||'https://ntfy.sh').replace(/\/$/,'');
const TZ=process.env.TZ_NAME||'America/New_York';
const DRY=!!process.env.DRY_RUN;
if(!DB||!PREFIX){console.error('Set DB_URL and NTFY_PREFIX.');process.exit(1)}

const DAYS=['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const NAMES={dishes:'Do the dishes',trashOut:'Take the trash out',cansIn:'Bring the trash cans in',laundry:'Do your laundry',room:'Clean your room'};
function dayNum(s){const a=s.split('-').map(Number);return Math.round(Date.UTC(a[0],a[1]-1,a[2])/864e5)}
function addDays(s,n){return new Date((dayNum(s)+n)*864e5).toISOString().slice(0,10)}
const dow=s=>new Date(dayNum(s)*864e5).getUTCDay();
const weekIdx=s=>Math.floor((dayNum(s)+3)/7);

/* same schedule rules as the board page */
function due(c,date){
  const n=c.boys.length,out=[],dn=dayNum(date),d=dow(date),tm=addDays(date,1);
  const chores=c.chores||{};const on=k=>chores[k]&&chores[k].on;
  if(on('dishes'))out.push({k:'dishes',b:dn%n});
  if(on('trashOut')&&dow(tm)===c.pickupDay)out.push({k:'trashOut',b:weekIdx(tm)%n});
  if(on('cansIn')&&d===c.pickupDay)out.push({k:'cansIn',b:(weekIdx(date)+1)%n});
  c.boys.forEach((_,i)=>{
    if(on('laundry')&&(c.laundryDay+i)%7===d)out.push({k:'laundry',b:i});
    if(on('room'))out.push({k:'room',b:i})});
  (c.custom||[]).forEach(x=>{
    const ds=Object.values(x.days||[]).sort((a,b)=>a-b);if(ds.indexOf(d)<0)return;
    const k='x_'+x.id;
    if(x.who==='each')c.boys.forEach((_,i)=>out.push({k:k,b:i}));
    else if(x.who==='rotate')out.push({k:k,b:(Math.floor(dn/7)*ds.length+ds.indexOf(d))%n});
    else{const i=c.boys.findIndex(b=>b.id===x.who);if(i>=0)out.push({k:k,b:i})}});
  return out}
function choreName(c,k){if(NAMES[k])return NAMES[k];const x=(c.custom||[]).find(y=>'x_'+y.id===k);return x?x.name:k}
async function getJSON(path){
  const r=await fetch(DB+path);if(!r.ok)throw new Error('Database read failed: '+r.status);
  const j=await r.json();if(j&&j.error)throw new Error('Database error: '+j.error);return j}
async function send(topic,title,message,priority,tags){
  if(DRY){console.log('[dry run] '+topic+' | '+title+' | '+message);return}
  const r=await fetch(SERVER,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({topic:topic,title:title,message:message,priority:priority||3,tags:tags||[]})});
  console.log('sent to '+topic+': '+r.status)}
const slug=(b)=>(b.name||'').toLowerCase().replace(/[^a-z0-9]+/g,'')||b.id;
const list=a=>a.length<3?a.join(' and '):a.slice(0,-1).join(', ')+', and '+a[a.length-1];

async function main(){
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:TZ,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const g=t=>parts.find(p=>p.type===t).value;
  const TODAY=g('year')+'-'+g('month')+'-'+g('day'),hour=Number(g('hour'));
  const mode=process.env.FORCE_MODE||({7:'morning',17:'evening',20:'night'})[hour];
  if(!mode){console.log('Local hour is '+hour+'. Not an alert hour, nothing to send.');return}
  const cfg=await getJSON('/chores/config.json');
  if(!cfg||!cfg.boys){console.log('The board is not set up yet.');return}
  cfg.boys=Object.values(cfg.boys);
  const start=addDays(TODAY,-3);
  const raw=await getJSON('/chores/completions.json?orderBy=%22date%22&startAt=%22'+start+'%22')||{};
  const comps={};Object.keys(raw).forEach(k=>{const v=raw[k];if(v&&v.key)comps[v.key]=v});
  const finished=key=>comps[key]&&(comps[key].status==='done'||comps[key].status==='approved');
  const summary=[];
  for(const b of cfg.boys){
    const mine=due(cfg,TODAY).filter(e=>cfg.boys[e.b].id===b.id).map(e=>({name:choreName(cfg,e.k),key:TODAY+'_'+e.k+'_'+b.id}));
    const open=mine.filter(e=>!finished(e.key)).map(e=>e.name);
    summary.push({name:b.name,open:open,total:mine.length});
    const topic=PREFIX+'-'+slug(b);
    if(mode==='morning'&&mine.length)await send(topic,'Good morning, '+b.name,'Today: '+list(mine.map(e=>e.name))+'.',3,['sunrise']);
    if(mode==='evening'&&open.length)await send(topic,b.name+', chores still open',list(open)+'.',3,['broom']);
    if(mode==='night'&&open.length)await send(topic,'Last call, '+b.name,'Still open tonight: '+list(open)+'.',4,['warning'])}
  if(mode==='night'){
    const waiting=Object.values(comps).filter(c=>c.status==='done'&&cfg.boys.some(b=>b.id===c.boy)).length;
    const lines=summary.map(s=>s.name+': '+(s.total===0?'nothing due':s.open.length?s.open.length+' open ('+list(s.open)+')':'all done'));
    if(waiting)lines.push(waiting+' waiting for your approval');
    await send(PREFIX+'-parents','Chore check',lines.join('\n'),3,['clipboard'])}}
main().catch(e=>{console.error(e.message);process.exit(1)});
