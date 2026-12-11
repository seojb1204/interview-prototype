import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
const base='https://mock-interview.43-200-27-67.sslip.io';
const response=await fetch(base+'/api/status'),s=await response.json();
assert.equal(response.status,200);assert.equal(s.mediaEnabled,true);assert.equal(s.professorScope,'all-new');assert.equal(s.dev,false);
assert.equal(s.ai.model,'gpt-5-mini');assert.equal(s.ai.voiceProvider,'groq');
const results={mediaEnabled:true,professorScope:s.professorScope};
for(const p of ['/','/healthz','/app.js','/practice-ui.js','/video-capture.js','/models/selfie_segmenter.tflite','/vendor/vision_bundle.mjs','/vendor/wasm/vision_wasm_internal.wasm']){
 const r=await fetch(base+p),bytes=Buffer.from(await r.arrayBuffer());assert.equal(r.status,200,p);
 if(['/app.js','/practice-ui.js','/video-capture.js'].includes(p)){const expected=await readFile(new URL('../public'+p,import.meta.url));assert.equal(createHash('sha256').update(bytes).digest('hex'),createHash('sha256').update(expected).digest('hex'),p);}
 if(p==='/')assert.match(r.headers.get('permissions-policy'),/camera=\(self\)/);results[p]=200;
}
for(const p of ['/api/interviews','/api/interviews/nonexistent/video/nonexistent','/.env']){const r=await fetch(base+p);assert.equal(r.status,p==='/.env'?404:401,p);await r.arrayBuffer();results[p]=r.status;}
// The disabled login endpoint is POST, matching the server contract.
const denied=await fetch(base+'/auth/dev',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({id:'dev-admin'})});assert.equal(denied.status,404);await denied.arrayBuffer();results.developmentLoginPost=404;
console.log(JSON.stringify({passed:true,assetHashesMatch:true,...results}));
