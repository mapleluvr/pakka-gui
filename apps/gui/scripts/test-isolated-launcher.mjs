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

test(
  'isolated launcher journals the child before waiting and requires its observed path before continuing',
  { skip: process.platform !== 'win32' },
  async () => {
    // Windows may not expose the image immediately after Start-Process. Model both
    // outcomes on the same process object, without relying on machine load.
    const probe = `
 function Start-Process {
  $child = [pscustomobject]@{ Id=$PID; StartTime=[datetime]::UtcNow; Path=$null; waited=$false }
  $child | Add-Member ScriptMethod WaitForExit {
   param($ms)
   $saved = Get-Content -LiteralPath (Join-Path $env:PROBE_ROOT 'manual-owner.json') -Raw | ConvertFrom-Json
   $row = $saved.processes[0]
   if ($row.id -ne $this.Id -or $row.state -ne 'path-pending' -or $row.path) { throw 'Missing pending owner' }
   $this.waited=$true
   return $false
  }
  $child | Add-Member ScriptMethod Refresh {
   if ($this.waited -and $env:PROBE_MODE -eq 'late') { $this.Path='observed.exe' }
  }
  return $child
 }
 & $env:PROBE_LAUNCHER -Config (Join-Path $env:PROBE_ROOT 'isolated.json') -StartTargets -NoGui
 `;
    for (const mode of ['late', 'missing']) {
      const root = await mkdtemp(join(tmpdir(), 'pakka-launch-path-'));
      try {
        const job = {
          role: 'first',
          exe: process.execPath,
          cwd: root,
          ports: [],
          environment: { PAKKA_HOME: root },
        };
        const targets = mode === 'late' ? [job] : [job, { ...job, role: 'must-not-start' }];
        await writeFile(
          join(root, 'isolated.json'),
          JSON.stringify({ root, environment: {}, files: [], targets }),
        );
        const run = execute('pwsh', ['-NoProfile', '-NonInteractive', '-Command', probe], {
          env: { ...process.env, PROBE_ROOT: root, PROBE_MODE: mode, PROBE_LAUNCHER: script },
          timeout: 15000,
        });
        if (mode === 'late') await run;
        else await assert.rejects(run, /Process path unavailable/);
        const { processes } = JSON.parse(await readFile(join(root, 'manual-owner.json'), 'utf8'));
        assert.deepEqual(
          processes.map((p) => [p.role, p.state, p.path]),
          [
            [
              'first',
              mode === 'late' ? 'started' : 'path-unavailable',
              mode === 'late' ? 'observed.exe' : null,
            ],
          ],
        );
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    }
  },
);
