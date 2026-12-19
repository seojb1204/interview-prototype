// Fixed public, unauthenticated GETs only. No .env, account endpoints, writes or redirects.
// Supply the full GitHub SHA, not a potentially stale local tracking branch.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { get } from 'node:https';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { AIRLINES, BANK_OPTIONS, BANK_VERSION } from '../question-bank.mjs';
import { POLICY } from '../policy.mjs';

const origin = 'https://mock-interview.43-200-27-67.sslip.io';
const root = fileURLToPath(new URL('../', import.meta.url));
const git = (...args) => execFileSync('git', args, {cwd: root, windowsHide:true, maxBuffer: 2 ** 22});
const digest = value => createHash('sha256').update(value).digest('hex');
const textFiles = ['index.html','app.js','style.css','practice-ui.js','speech-analysis.js','video-capture.js'];
const fixed = [...textFiles,'models/selfie_segmenter.tflite'];
const integrated = ['navigation.js','admin.js','records.js','review.js','setup.js','ui.js','chunk-queue.js','input-meter.js'];
const cameraFile = 'camera-review.js';
const route = name => name === 'index.html' ? '/' : '/' + name;
const paths = new Set(['/healthz','/api/status', ...fixed.map(route), ...integrated.map(route), route(cameraFile), '/vendor/vision_bundle.mjs']);

export const publicFileAllowed = path => paths.has(path);

function readPublic(path) {
  if (!publicFileAllowed(path)) throw Error('Unexpected public path');
  return new Promise((ok,fail) => {
    const request = get(origin + path, {
      headers: {'Accept-Encoding':'identity','Cache-Control':'no-cache'},
      signal: AbortSignal.timeout(15000), rejectUnauthorized:true
    }, response => {
      if (response.statusCode !== 200) {
        response.destroy();
        return fail(Error(path + ' HTTP ' + response.statusCode));
      }
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1048576) return response.destroy(Error('Public response too large'));
        chunks.push(chunk);
      });
      response.on('error',fail);
      response.on('end',() => ok({bytes: Buffer.concat(chunks), headers: response.headers}));
    });
    request.on('error',fail);
  });
}

export function fileMatch(file, bytes, expected) {
  const result = {sha256:digest(bytes), gitSha256:digest(expected), bytes:bytes.length,
    exact:bytes.equals(expected)};
  if (!result.exact && textFiles.includes(file)) {
    const normalize = b => Buffer.from(b.toString('latin1').replaceAll('\r\n','\n'),'latin1');
    result.lineEndingsOnly = normalize(bytes).equals(normalize(expected));
  }
  return result;
}

// Field names are part of the client/server contract. Never persist a full live response.
export function statusContract(status, requirePortal = false, requireCamera = false) {
  const expected = ['dev','mediaEnabled','professorScope','policy','airlines','bankOptions','bankVersion','ai','google'];
  if (requirePortal) expected.push('dongseol');
  if (requireCamera) expected.push('videoAnalysis');
  const keys = Object.keys(status);
  const extra = keys.filter(key => !expected.includes(key)).sort();
  const missing = expected.filter(key => !keys.includes(key));
  return { extra, missing, matches: !extra.length && !missing.length && (!requirePortal || status.dongseol === true),
    dongseol:typeof status.dongseol === 'boolean' ? status.dongseol : null };
}

export async function checkRelease(sha, read, model) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw Error('Supply the complete commit hash');
  const base = file => git('show',sha + ':' + file);
  const expectedModel = model ?? (git('ls-tree','--name-only',sha,'--','model-policy.mjs').length ? 'gpt-6-luna' : 'gpt-5-mini');
  const portal = git('ls-tree','--name-only',sha,'--','dongseol.mjs').toString().trim() === 'dongseol.mjs';
  const expected = (portal ? fixed.concat(integrated) : fixed).map(file => [file,base('public/' + file)]);
  const vendor = 'node_modules/@mediapipe/tasks-vision';
  const camera=Boolean(git('ls-tree','--name-only',sha,'--','public/'+cameraFile).length);
  if (camera) expected.push([cameraFile,base('public/'+cameraFile)]);
  const lock = JSON.parse(base('package-lock.json')).packages[vendor];
  const installed = JSON.parse(readFileSync(resolve(root,'node_modules/.package-lock.json'))).packages[vendor];
  if (!lock?.integrity || lock.integrity !== installed?.integrity) throw Error('Check local npm ci against the target lockfile');
  expected.push(['vendor/vision_bundle.mjs',readFileSync(resolve(root,vendor,'vision_bundle.mjs'))]);
  const started = new Date().toISOString();
  const health = await read('/healthz');
  const status = await read('/api/status');
  const s = JSON.parse(status.bytes);
  const fingerprints = {};
  for (const [file, bytes] of expected) {
    const routeName = route(file);
    const live = await read(routeName);
    fingerprints[routeName] = fileMatch(file,live.bytes,bytes);
    if (file === 'index.html') {
      const policy = live.headers['permissions-policy'] || '';
      fingerprints[routeName].selfMedia = ['camera','microphone'].every(k => policy.includes(k + '=(self)'));
    }
  }
  const checks = {
    healthy:JSON.parse(health.bytes).status === 'ok',
    noStore:status.headers['cache-control'] === 'no-store',
    ...(camera ? {videoAnalysis:s.videoAnalysis===true} : {}),
    production:s.dev === false, media:s.mediaEnabled === true, scope:s.professorScope === 'all-new',
    bank:s.bankVersion === BANK_VERSION && isDeepStrictEqual(s.airlines,AIRLINES) && isDeepStrictEqual(s.bankOptions,BANK_OPTIONS),
    policy:isDeepStrictEqual(s.policy,POLICY),
    googleConfigured:s.google === 'configured-unverified',
    aiConfigured:s.ai?.provider === 'openai' && s.ai?.model === expectedModel && s.ai?.evaluation === 'configured-unverified',
    voiceConfigured:s.ai?.voiceProvider === 'groq' && s.ai?.voiceModel === 'whisper-large-v3-turbo' && s.ai?.voice === 'configured-unverified',
    selfMedia:fingerprints['/'].selfMedia
  };
  return {origin, started, finished:new Date().toISOString(), sha, deployedCodeProven:false,
    scope:'Public entry files and selected status flags only. No provider calls or private routes.',
    visionBundleFromLock:lock.version, expectedModel, checks, apiStatus:statusContract(s,portal,camera), fingerprints,
    exactPublicMatch:Object.values(fingerprints).every(x => x.exact)};
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , mode, sha, model, ...rest] = process.argv;
  if (mode !== '--public' || rest.length || (model && !/^[\w.:-]+$/.test(model))) throw Error('Usage: node scripts/release-check.mjs --public FULL_SHA [APPROVED_MODEL_ID]');
  const report = await checkRelease(sha, readPublic, model);
  console.log(JSON.stringify(report,null,2));
  if (!report.exactPublicMatch || !report.apiStatus.matches || !Object.values(report.checks).every(Boolean)) process.exitCode = 1;
}
