import assert from 'node:assert/strict';
import test from 'node:test';
import {shareRead,readJson} from '../src/lib/client/read-request.ts';
import {coordinateHeartbeat} from '../src/lib/client/heartbeat.ts';
test('identical reads share only in-flight work; different users and resources remain isolated',async()=>{
 let calls=0,release;const first=shareRead('user-a:wallet',()=>{calls++;return new Promise(r=>release=r);});const second=shareRead('user-a:wallet',()=>{throw Error('duplicate');});assert.equal(first,second);await Promise.resolve();release({balance:1});await first;assert.equal(calls,1);assert.deepEqual(await shareRead('user-a:wallet',async()=>({balance:2})),{balance:2});assert.deepEqual(await shareRead('user-b:wallet',async()=>({balance:3})),{balance:3});
 await assert.rejects(shareRead('failure',async()=>{throw Error('offline');}));assert.equal(await shareRead('failure',async()=>1),1);
});
test('JSON reads have deadlines, no-store, session binding and safe error status',async()=>{
 const original=globalThis.fetch;let calls=0;globalThis.fetch=async(path,init)=>{calls++;assert.equal(init.cache,'no-store');assert.ok(init.signal);assert.equal(init.headers.Authorization,'Bearer fixture-token');return Response.json({code:'AUTH_REQUIRED'},{status:401});};
 try{await assert.rejects(readJson('/private','fixture-token'),e=>e.status===401);assert.equal(calls,1);}finally{globalThis.fetch=original;}
});
test('heartbeat coordination suppresses duplicate tabs without caching authorization',async()=>{
 const savedStorage=globalThis.localStorage,descriptor=Object.getOwnPropertyDescriptor(globalThis,'navigator');const values=new Map();globalThis.localStorage={getItem:k=>values.get(k)??null,setItem:(k,v)=>values.set(k,v)};
 let locked=false;Object.defineProperty(globalThis,'navigator',{configurable:true,value:{locks:{request:async(name,options,fn)=>{if(locked)return fn(null);locked=true;try{return await fn({name});}finally{locked=false;}}}}});
 try{let sends=0;await Promise.all([coordinateHeartbeat('user-a',async()=>{sends++;}),coordinateHeartbeat('user-a',async()=>{sends++;})]);await coordinateHeartbeat('user-a',async()=>{sends++;});assert.equal(sends,1);await coordinateHeartbeat('user-b',async()=>{sends++;});assert.equal(sends,2);}finally{if(savedStorage===undefined)delete globalThis.localStorage;else globalThis.localStorage=savedStorage;if(descriptor)Object.defineProperty(globalThis,'navigator',descriptor);else delete globalThis.navigator;}
});
