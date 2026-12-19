// Allowlist only. Do not glob scripts/ as it also contains paid, public
// and production validation tools. Every browser server uses test records.
import { mkdirSync,readdirSync,writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const media = process.argv.includes('--media');
const vision = process.argv.includes('--vision');
const args = process.argv.slice(2);
if (args.some(x => !['--media','--vision'].includes(x))) throw Error('Use only --media and/or --vision.');
const root = fileURLToPath(new URL('../',import.meta.url));
process.chdir(root);
const env = { ...process.env,PLAYWRIGHT_MODULE:process.env.PLAYWRIGHT_MODULE || 'playwright' };
for (const name of Object.keys(env)) {
  if (/^(OPENAI_|AI_|DS_|GOOGLE_|GROQ_|AWS_|VIDEO_|TRANSCRIPTION_|FAKE_VIDEO|DB_PATH|APP_ORIGIN|ADMIN_EMAIL)/i.test(name)) delete env[name];
}
if (!env.FFMPEG_PATH || spawnSync(env.FFMPEG_PATH,['-version'],{windowsHide:true}).status !== 0) {
  throw Error('Set FFMPEG_PATH to the local FFmpeg executable. No media checks will be skipped.');
}
const out = 'test-results/offline';
mkdirSync(out,{recursive:true});
const tests = readdirSync('tests').filter(name => name.endsWith('.test.mjs')).map(name => 'tests/'+name);
const stages = [
  ['syntax','scripts/check.mjs'],['unit','--test',...tests],
  ['evaluation','scripts/evaluation-check.mjs'],['speech','scripts/speech-check.mjs'],
  ['containers','scripts/video-check.mjs'],['classroom','scripts/classroom-check.mjs','--browser'],
  ['login','scripts/login-browser-check.mjs'],['portal','scripts/portal-browser-check.mjs'],
  ['bank','scripts/browser-check.mjs'],['application','scripts/application-browser-check.mjs'],
  ['practice','scripts/practice-browser-check.mjs'],['roles','scripts/roles-browser-check.mjs'],
  ['recovery','scripts/recovery-browser-check.mjs'],['resume','scripts/resume-browser-check.mjs'],
  ['screens','scripts/screen-check.mjs']
];
if (vision) stages.push(['visual-engine','scripts/visual-check.mjs'],['visual-browser','scripts/visual-browser-check.mjs','--native']);
else stages.push(['visual-browser','scripts/visual-browser-check.mjs']);
if (media) stages.push(['av-desktop','scripts/av-check.mjs'],['av-mobile','scripts/av-check.mjs','--mobile'],
  ['av-90','scripts/av-check.mjs','--seconds=90'],['av-600','scripts/av-check.mjs','--mobile','--seconds=600']);

const summary = { node:process.version,media,vision,stages:[] };
for (const [name,...argv] of stages) {
  const start = Date.now();
  const res = spawnSync(process.execPath,argv,{
    encoding:'utf8',windowsHide:true,env,timeout:name === 'av-600' ? 760000 : 180000,maxBuffer:4*1024*1024
  });
  const log = (res.stdout || '') + (res.stderr || '') + (res.error?.message || '');
  writeFileSync(out+'/'+name+'.log',log);
  const result = { name,passed:res.status === 0,ms:Date.now()-start };
  if (result.passed && name === 'unit') {
    result.tests = Number(log.match(/(?:^|\s)pass (\d+)/m)?.[1]);
    if (!result.tests || /(?:^|\s)skipped [1-9]/m.test(log)) result.passed = false;
  }
  summary.stages.push(result);
  writeFileSync(out+'/summary.json',JSON.stringify(summary,null,2)+'\n');
  console.log((result.passed ? 'OK ' : 'FAIL ') + name + ' · ' + result.ms + ' ms');
  if (!result.passed) {
    console.error(log.slice(-700));
    process.exitCode = 1;
  }
}
