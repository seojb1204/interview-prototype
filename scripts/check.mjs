import {readdir} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
for(const directory of ['.','public','scripts','tests','fixtures'])for(const name of await readdir(directory))if(/\.(mjs|js)$/.test(name)){
  const r=spawnSync(process.execPath,['--check',`${directory}/${name}`],{stdio:'inherit',windowsHide:true});if(r.status!==0)process.exit(r.status||1);
}
console.log('All application, browser, script and test JavaScript syntax checks passed.');
