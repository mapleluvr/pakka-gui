import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
const execute=promisify(execFile);
const script=fileURLToPath(new URL('./start-isolated.ps1',import.meta.url));
test('isolated launcher checks ports/digests before spawn and journals partial failure without GUI', {skip:process.platform!=='win32'},async()=>{
 const root=await mkdtemp(join(tmpdir(),'pakka-launch-check-'));
 const fake=join(root,'fake.mjs'), fail=join(root,'invalid.exe'), config=join(root,'isolated.json');
 const bytes='setTimeout(()=>process.exit(0),3000);';
 await writeFile(fake,bytes); await writeFile(fail,'Not an executable image');
 const job=(role,file)=>({role,exe:process.execPath,arguments:[file],cwd:root,ports:[],environment:{PAKKA_HOME:root}});
 const settings={root,environment:{PI_OFFLINE:'1'},files:[{path:fake,sha256:createHash('sha256').update(bytes).digest('hex')}],targets:[job('first',fake),job('second',fail)],gui:job('never-gui',fail)};
 settings.targets[1].exe=fail;
 const run=(args=[])=>execute('pwsh',['-NoProfile','-File',script,'-Config',config,'-StartTargets','-NoGui',...args],{timeout:15000});
 const server=createServer();
 try {
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  settings.targets[1].ports=[server.address().port];
  await writeFile(config,JSON.stringify(settings));
  await assert.rejects(run(),/occupied/);
  await assert.rejects(access(join(root,'manual-owner.json')));
  await new Promise(resolve=>server.close(resolve));
  settings.targets[1].ports=[];
  await writeFile(config,JSON.stringify(settings));
  assert.match((await run(['-CheckOnly'])).stdout,/no process started/);
  await assert.rejects(access(join(root,'manual-owner.json')));
  await assert.rejects(run());
  const owners=JSON.parse(await readFile(join(root,'manual-owner.json'),'utf8'));
  assert.deepEqual(owners.processes.map(x=>x.role),['first']);
  for(const p of owners.processes){assert.ok(p.id>0);assert.ok(p.startTime);assert.ok(p.path);}
  assert.equal(owners.processes[0].state,'started');
  assert.match(owners.stop,/Never remove writer claims/);
 } finally {
  server.close();
  // Own fake process exits itself. No Runtime/GUI is launched or killed.
  await new Promise(resolve=>setTimeout(resolve,3200));
  await rm(root,{recursive:true,force:true});
 }
});
