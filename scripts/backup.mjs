// Consistent SQLite backup, including WAL content, without stopping the app.
import { DatabaseSync, backup } from 'node:sqlite';
import { mkdir, chmod } from 'node:fs/promises';
import path from 'node:path';
const source=process.env.DB_PATH;
if(!source || !path.isAbsolute(source))throw new Error('Absolute DB_PATH is required');
const directory=path.join(path.dirname(source),'backups');await mkdir(directory,{recursive:true,mode:0o700});
const destination=path.join(directory,`interview-${new Date().toISOString().replace(/[:.]/g,'-')}.sqlite`);
const db=new DatabaseSync(source,{readOnly:true});
try{await backup(db,destination);await chmod(destination,0o600);}finally{db.close();}
const copy=new DatabaseSync(destination,{readOnly:true});
try{if(copy.prepare('PRAGMA integrity_check').get().integrity_check!=='ok')throw new Error('Backup integrity check failed');}finally{copy.close();}
console.log('SQLite backup completed; integrity check passed');
