// Weekly test: sell a 7-day option at the range edge vs leave the LP position idle.
// Premiums are ESTIMATED from Deribit's 30-day ETH volatility index, not real 7-day quotes.
// Windows overlap, so the +/- is a rough 95% interval based on n/7 independent weeks.
import {createRequire} from 'module';const require=createRequire(import.meta.url);
require('./model.js');const M=globalThis.Model;
const DAY=864e5,g=async p=>(await(await fetch('https://www.deribit.com/api/v2/public/'+p)).json()).result;
const end=Date.now();let px=new Map,iv=new Map;
for(let e=end;e>Date.UTC(2021,3,1);e-=900*DAY){const s=e-900*DAY;
 const r=await g(`get_tradingview_chart_data?instrument_name=ETH-PERPETUAL&start_timestamp=${s}&end_timestamp=${e}&resolution=1D`);r.ticks.forEach((t,i)=>px.set(Math.floor(t/DAY),r.close[i]));
 const v=await g(`get_volatility_index_data?currency=ETH&start_timestamp=${s}&end_timestamp=${e}&resolution=1D`);v.data.forEach(d=>iv.set(Math.floor(d[0]/DAY),d[4]/100));}
const N=x=>{const t=1/(1+.2316419*Math.abs(x)),p=Math.exp(-x*x/2)/Math.sqrt(2*Math.PI)*t*(.31938153+t*(-.356563782+t*(1.781477937+t*(-1.821255978+t*1.330274429))));return x>=0?1-p:p};
const bs=(S,K,s,T,put)=>{const d=s*Math.sqrt(T),a=Math.log(S/K)/d+d/2,b=a-d;return put?K*N(-b)-S*N(-a):S*N(a)-K*N(b)};
const days=[...px.keys()].filter(d=>iv.has(d)&&px.has(d+7)).sort((a,b)=>a-b);
console.log('days',days.length,new Date(days[0]*DAY).toISOString().slice(0,10),new Date(days.at(-1)*DAY).toISOString().slice(0,10));
for(const side of['above','below'])for(const [lbl,from] of [['all',0],['last 12m',Math.floor(end/DAY)-365]])for(const hair of[1,.9])for(const apr of[0,.3]){
 let a=[],prem=0,fees=0;for(const d of days){if(d<from)continue;const S=px.get(d),p=M.samplePosition(side,S);const K=side=='above'?p.b:p.a,q=side=='above'?p.usdc/K:p.eth;
 const val=M.lpValue(p,S),net=bs(S,K,iv.get(d),7/365,side=='above')*q*hair*.9;
 let f=0;for(let i=1;i<=7;i++){const s=px.get(d+i)??0;if(s>=p.a&&s<=p.b)f+=val*apr/365}
 const r=M.settle(p,{q:{strike:K},qty:q,put:side=='above',net},px.get(d+7));a.push((r.earn-r.wait-f)/val*100);prem+=net/val*100;fees+=f/val*100}
 const n=a.length,m=a.reduce((x,y)=>x+y)/n,sd=Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0)/n),so=[...a].sort((x,y)=>x-y);
 console.log(side,lbl,'premium x'+hair,'feeAPR',apr,'| n',n,'avg edge %/wk',m.toFixed(3),'±',(1.96*sd/Math.sqrt(n/7)).toFixed(3),'win%',(a.filter(x=>x>0).length/n*100).toFixed(0),'avg prem',(prem/n).toFixed(2),'fees',(fees/n).toFixed(3),'p5',so[Math.floor(n*.05)].toFixed(2),'worst',so[0].toFixed(2));}
