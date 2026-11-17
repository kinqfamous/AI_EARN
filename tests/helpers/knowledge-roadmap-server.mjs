// Loopback-only public-source fixture for local production-build verification.
import http from 'node:http';
import {bundledRoadmap} from '../../src/lib/roadmap/published.ts';
let document=structuredClone(bundledRoadmap), revision=1, calls=0;
http.createServer(async(req,res)=>{
 const url=new URL(req.url,'http://127.0.0.1:3118');
 const json=(value,status=200)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
 if(req.method==='GET'&&url.pathname==='/__test/state')return json({revision,calls});
 if(req.method==='POST'&&url.pathname==='/__test/reset'){document=structuredClone(bundledRoadmap);revision++;return json({revision});}
 if(req.method==='POST'&&url.pathname==='/__test/development'){
  document=structuredClone(bundledRoadmap);document.version=2;
  const fact=document.facts.find(f=>f.key==='diamond-market');fact.status='in_development';
  document.article[fact.blocks[0]].text='Diamond Market is in development and has not launched.';
  revision++;return json({revision});
 }
 if(req.method==='POST'&&url.pathname==='/rest/v1/rpc/public_ai_roadmap'){
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>2000)return json({},413);}
  calls++;const body=JSON.parse(raw||'{}');return json(body.p_revision===String(revision)?{revision:String(revision),unchanged:true}:{revision:String(revision),document});
 }
 if(req.method==='POST'&&url.pathname==='/rest/v1/rpc/get_public_roadmap_supply')return json({status:'verified',dataTimestamp:new Date().toISOString(),lifetimeMinted:'1000',totalSupply:'900',totalBurned:'100',circulatingSupply:'500',stakedLocked:'400'});
 return json({code:'PGRST202'},404);
}).listen(3118,'127.0.0.1',()=>console.log('Public roadmap fixture ready on loopback:3118'));
