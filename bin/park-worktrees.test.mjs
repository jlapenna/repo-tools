import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,readdirSync,utimesSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,spawn} from 'node:child_process';

const here=dirname(fileURLToPath(import.meta.url));
function fixture(t,{detached=false,merged=false,oldCommits=false}={}) {
  const root=mkdtempSync(join(tmpdir(),'park-worktree-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const primary=join(root,'primary'),path=join(root,'checkout'),bins=join(root,'bin');
  const env={...process.env,OPEN_PRS_JSON:'[]',MERGED_PRS_JSON:'[]'};
  if(oldCommits) {
    env.GIT_AUTHOR_DATE=env.GIT_COMMITTER_DATE=new Date(Date.now()-48*3600*1000).toISOString();
  }
  const run=(command,args=[],extra={})=>{
    const r=spawnSync(command,args,{cwd:primary,env,...extra,encoding:'utf8'});
    return {status:r.status,stdout:r.stdout??'',stderr:r.stderr??''};
  };
  const git=(...args)=>{
    const r=run('git',['-c','user.name=Test','-c','user.email=test@example.invalid',...args]);
    assert.equal(r.status,0,r.stderr);return r.stdout.trim();
  };
  mkdirSync(primary);mkdirSync(bins);
  git('init','-q','-b','main');
  writeFileSync(join(primary,'.gitignore'),'node_modules/\n.nx/\n.env\nlocal-state/\n');
  writeFileSync(join(primary,'source.txt'),'base\n');
  git('add','.');git('commit','-qm','base');
  git('worktree','add',...(detached?['--detach']:['-b','feature']),path);
  writeFileSync(join(path,'source.txt'),'unmerged work\n');
  git('-C',path,'commit','-qam','work');
  const head=git('-C',path,'rev-parse','HEAD');
  if(merged) {
    git('merge','--squash',head);git('commit','-qm','squash');
    env.MERGED_PRS_JSON=JSON.stringify([{headRefName:'original-name',headRefOid:head,mergeCommit:{oid:git('rev-parse','HEAD')}}]);
  }
  writeFileSync(join(bins,'gh'),`#!/bin/sh
if [ "$FAIL_PR_LOOKUP" = yes ]; then exit 1; fi
[ "$1" = api ] || exit 2
case "$4" in
  */commits/*)
    if [ "$FAIL_ASSOCIATED" = yes ]; then
      [ -z "$ASSOCIATED_ERROR_JSON" ] || printf '%s\\n' "$ASSOCIATED_ERROR_JSON"
      exit 1
    fi
    if [ -n "$ASSOCIATED_PRS_JSON" ]; then printf '%s\\n' "$ASSOCIATED_PRS_JSON"; exit; fi
    tip=\${4##*/commits/}; tip=\${tip%%/*}
    printf '%s\\n' "$MERGED_PRS_JSON" | jq --arg tip "$tip" '[[.[] | select(.headRefOid==$tip) | {state:"closed",head:{sha:.headRefOid},merged_at:"2026-08-25T00:00:00Z",merge_commit_sha:.mergeCommit.oid}]]';;
  *) printf '[%s]\\n' "$OPEN_PRS_JSON";;
esac
`,{mode:0o755});
  env.PATH=bins+':'+env.PATH;
  const prune=(...args)=>run('bash',[join(here,'prune-merged-worktrees.sh'),'--repo',primary,'--base','main',...args,path]);
  const restore=(archive,...args)=>run('bash',[join(here,'restore-worktree.sh'),archive,...args]);
  const archives=()=> {
    const folder=join(primary,'.git','parked-worktrees');
    return existsSync(folder)?readdirSync(folder).map(n=>join(folder,n)):[];
  };
  return {root,primary,path,bins,env,run,git,head,prune,restore,archives};
}

test('old squash merges are discovered by commit for renamed and detached checkouts',t=>{
  for(const detached of [false,true]) {
    const f=fixture(t,{detached,merged:true});
    const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
    assert.match(r.stdout,/REMOVED/);assert.equal(existsSync(f.path),false);
  }
});

test('associated PR evidence preserves mismatched, unmerged and unverifiable checkouts',t=>{
  for(const kind of ['different-head','wrong-base','closed-unmerged','new-open','malformed','outage','unknown-commit','other-422']) {
    const f=fixture(t,{merged:true});
    const proof={state:'closed',head:{sha:f.head},merged_at:'2026-08-25T00:00:00Z',merge_commit_sha:f.git('rev-parse','main')};
    if(kind==='different-head')proof.head.sha=f.git('rev-parse','main');
    if(kind==='wrong-base')proof.merge_commit_sha=f.head;
    if(kind==='closed-unmerged')proof.merged_at=null;
    if(kind==='new-open'){proof.state='open';proof.merged_at=null;}
    f.env.ASSOCIATED_PRS_JSON=kind==='malformed'?'[{"unexpected":true}]':JSON.stringify([[proof]]);
    if(kind==='outage')f.env.FAIL_ASSOCIATED='yes';
    if(kind==='unknown-commit'||kind==='other-422') {
      f.env.FAIL_ASSOCIATED='yes';
      f.env.ASSOCIATED_ERROR_JSON=JSON.stringify([{status:'422',message:kind==='unknown-commit'?'No commit found for SHA: '+f.head:'Validation failed'}]);
    }
    const r=f.prune('--delete');
    assert.equal(r.status,1,r.stderr+r.stdout);
    assert.equal(existsSync(f.path),true);
    assert.equal(f.git('rev-parse','feature'),f.head);
  }
});

test('parking is opt-in and an audit has no archive or removal side effects',t=>{
  const f=fixture(t);
  assert.match(f.prune().stdout,/KEEP.*unverified:unmerged/);
  const r=f.prune('--park-unmerged');
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/SAFE.*parkable:unmerged/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
});

test('parking preserves history, private ignored files and state, omitting only ignored caches',t=>{
  const f=fixture(t);
  mkdirSync(join(f.path,'node_modules'));writeFileSync(join(f.path,'node_modules','reinstallable.bin'),Buffer.alloc(1024*1024));
  mkdirSync(join(f.path,'local-state'));writeFileSync(join(f.path,'local-state','data.bin'),Buffer.from([0,1,2,255]));
  writeFileSync(join(f.path,'.env'),'FAKE_TEST_VALUE=preserved\n',{mode:0o600});
  // Tracked content under a normally ignored cache name must never be omitted.
  mkdirSync(join(f.path,'.nx'));writeFileSync(join(f.path,'.nx','tracked.txt'),'keep tracked data');
  f.git('-C',f.path,'add','-f','.nx/tracked.txt');f.git('-C',f.path,'commit','-qm','tracked cache-name content');
  const head=f.git('-C',f.path,'rev-parse','HEAD');
  const r=f.prune('--park-unmerged','--delete');assert.equal(r.status,0,r.stderr+r.stdout);
  assert.match(r.stdout,/PARKED/);assert.equal(existsSync(f.path),false);
  assert.equal(f.git('rev-parse','feature'),head);
  const [archive]=f.archives();const manifest=JSON.parse(readFileSync(join(archive,'manifest.json')));
  assert.equal(f.git('rev-parse',manifest.ref),head);
  assert.deepEqual(manifest.excludedCaches,['./node_modules']);
  const restored=f.restore(archive);assert.equal(restored.status,0,restored.stderr);
  assert.equal(readFileSync(join(f.path,'source.txt'),'utf8'),'unmerged work\n');
  assert.equal(readFileSync(join(f.path,'.env'),'utf8'),'FAKE_TEST_VALUE=preserved\n');
  assert.deepEqual(readFileSync(join(f.path,'local-state','data.bin')),Buffer.from([0,1,2,255]));
  assert.equal(readFileSync(join(f.path,'.nx','tracked.txt'),'utf8'),'keep tracked data');
  assert.equal(existsSync(join(f.path,'node_modules')),false);
  assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),head);
  assert.equal(f.git('-C',f.path,'status','--porcelain'),'');
});

test('detached parked history survives garbage collection and restores without branch rewriting',t=>{
  const f=fixture(t,{detached:true});
  const r=f.prune('--park-unmerged','--delete');assert.equal(r.status,0,r.stderr+r.stdout);
  const [archive]=f.archives();f.git('gc','--prune=now');
  assert.equal(f.restore(archive).status,0);assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),f.head);
});

test('dirty, live, locked, and open-PR checkouts are retained even in parking mode',async t=>{
  for(const kind of ['dirty','live','locked','open']) {
    const f=fixture(t);let child;
    if(kind==='dirty')writeFileSync(join(f.path,'source.txt'),'unsaved\n');
    if(kind==='locked')f.git('worktree','lock',f.path);
    if(kind==='open')f.env.OPEN_PRS_JSON=JSON.stringify([{head:{ref:'different-local-name',sha:f.head}}]);
    if(kind==='live') {
      child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{cwd:f.path,stdio:'ignore'});
      await new Promise(resolve=>child.once('spawn',resolve));
      t.after(()=>child.kill());
    }
    const r=f.prune('--park-unmerged','--delete');
    assert.equal(r.status,1);assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);
    assert.deepEqual(f.archives(),[]);
    if(child){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
  }
});

test('missing ownership evidence and archive failure never delete the checkout',t=>{
  const f=fixture(t);f.env.FAIL_PR_LOOKUP='yes';
  assert.match(f.prune('--park-unmerged','--delete').stdout,/KEEP.*pr-data-unavailable/);
  assert.deepEqual(f.archives(),[]);f.env.FAIL_PR_LOOKUP='';
  writeFileSync(join(f.bins,'tar'),'#!/bin/sh\nexit 99\n',{mode:0o755});
  const r=f.prune('--park-unmerged','--delete');
  assert.equal(r.status,1);assert.match(r.stdout,/FAILED/);
  assert.equal(existsSync(f.path),true);assert.equal(f.git('rev-parse','feature'),f.head);
});

test('large unrelated open-PR lists use one known-ref query, and known descendant PRs protect work',t=>{
  const f=fixture(t);
  f.env.OPEN_PRS_JSON=JSON.stringify(Array.from({length:1000},(_,i)=>({head:{ref:'foreign-'+i,sha:i.toString(16).padStart(40,'0')}})));
  const trace=join(f.root,'git-calls');
  const realGit=spawnSync('which',['git'],{encoding:'utf8'}).stdout.trim();
  f.env.GIT_TRACE_CALLS=trace;f.env.REAL_GIT=realGit;
  writeFileSync(join(f.bins,'git'),'#!/bin/sh\nprintf "%s\\n" "$*" >> "$GIT_TRACE_CALLS"\nexec "$REAL_GIT" "$@"\n',{mode:0o755});
  assert.match(f.prune('--park-unmerged').stdout,/SAFE.*parkable/);
  const calls=readFileSync(trace,'utf8').split('\n');
  assert.equal(calls.filter(s=>s.includes('merge-base --is-ancestor')).length,1);
  assert.equal(calls.filter(s=>s.includes('for-each-ref --contains')).length,1);
  f.git('-C',f.path,'checkout','-b','next');
  writeFileSync(join(f.path,'source.txt'),'next\n');f.git('-C',f.path,'commit','-qam','next');
  const next=f.git('-C',f.path,'rev-parse','HEAD');f.git('-C',f.path,'checkout','feature');
  f.env.OPEN_PRS_JSON=JSON.stringify([{head:{ref:'published-name',sha:next}}]);
  assert.match(f.prune('--park-unmerged','--delete').stdout,/KEEP.*open-pr/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
});

test('initialized submodule history is retained until it can be archived independently',t=>{
  const f=fixture(t);
  f.git('-C',f.path,'-c','protocol.file.allow=always','submodule','add',f.primary,'child');
  f.git('-C',f.path,'commit','-qam','submodule');
  const r=f.prune('--park-unmerged','--delete');
  assert.equal(r.status,1);assert.match(r.stdout,/KEEP.*parking-refused/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
});

test('a resource lock checks ignored files again immediately before removal',t=>{
  const f=fixture(t);
  const input=join(f.path,'.env'),hook=join(f.root,'remove-hook');
  writeFileSync(input,'original private input\n');
  writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.resource-lock"\nflock 9\nprintf "changed under lock\\n" > "$1/.env"\n"$2" "$1"\n',{mode:0o755});
  const r=f.prune('--park-unmerged','--remove-hook',hook,'--delete');
  assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP.*parking-refused/);
  assert.equal(readFileSync(input,'utf8'),'changed under lock\n');
  assert.deepEqual(f.archives(),[]);
  assert.equal(f.git('for-each-ref','--format=%(refname)','refs/parked-worktrees'),'');
  // The same locked transaction succeeds when the input stays unchanged.
  writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.resource-lock"\nflock 9\n"$2" "$1"\n',{mode:0o755});
  const parked=f.prune('--park-unmerged','--remove-hook',hook,'--delete');
  assert.equal(parked.status,0,parked.stderr+parked.stdout);assert.match(parked.stdout,/PARKED/);
  assert.equal(f.restore(f.archives()[0]).status,0);
  assert.equal(readFileSync(input,'utf8'),'changed under lock\n');
});

test('repeated resource refusals do not accumulate snapshots or protected refs',t=>{
  const f=fixture(t),hook=join(f.root,'refuse-hook');
  writeFileSync(hook,'#!/bin/sh\nexit 75\n',{mode:0o755});
  for(let attempt=0;attempt<3;attempt++) {
    const r=f.prune('--park-unmerged','--remove-hook',hook,'--delete');
    assert.equal(r.status,1);assert.match(r.stdout,/KEEP.*parking-refused/);
    assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
    assert.equal(f.git('for-each-ref','--format=%(refname)','refs/parked-worktrees'),'');
    assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),f.head);
  }
});

test('restore refuses corrupted archives and preserves a branch moved since parking',t=>{
  const f=fixture(t);assert.equal(f.prune('--park-unmerged','--delete').status,0);
  const [archive]=f.archives();const packed=join(archive,'files.tar.gz'),saved=readFileSync(packed);
  writeFileSync(packed,Buffer.concat([saved,Buffer.from('corruption')]));
  assert.match(f.restore(archive).stderr,/checksum mismatch/);assert.equal(existsSync(f.path),false);
  writeFileSync(packed,saved);const base=f.git('rev-parse','main');f.git('update-ref','refs/heads/feature',base);
  assert.equal(f.restore(archive).status,0);assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),f.head);
  assert.equal(f.git('rev-parse','feature'),base);
});

test('36-hour cutoff includes recent ignored-file writes and Git ref activity',t=>{
  const f=fixture(t,{oldCommits:true});
  delete f.env.GIT_AUTHOR_DATE;delete f.env.GIT_COMMITTER_DATE;
  // Backdated commits also backdate reflogs, so create real recent checkout
  // activity independently before aging only the working-directory files.
  f.git('-C',f.path,'checkout','--detach');f.git('-C',f.path,'checkout','feature');
  const old=new Date(Date.now()-48*3600*1000);
  function ageTree(folder) {
    for(const entry of readdirSync(folder,{withFileTypes:true})) {
      const path=join(folder,entry.name);if(entry.isDirectory())ageTree(path);utimesSync(path,old,old);
    }
    utimesSync(folder,old,old);
  }
  ageTree(f.path);
  // Old file timestamps alone cannot hide a newly created checkout/ref.
  let r=f.prune('--park-unmerged','--idle-hours','36');
  assert.match(r.stdout,/KEEP.*recent:git-ref/);
  for(const log of [join(f.primary,'.git','logs','refs','heads','feature'),join(f.primary,'.git','worktrees','checkout','logs','HEAD')]) {
    const text=readFileSync(log,'utf8').replace(/ \d+ ([+-]\d{4})\t/g,(_,zone)=>' '+Math.floor(old.getTime()/1000)+' '+zone+'\t');
    writeFileSync(log,text);
  }
  r=f.prune('--park-unmerged','--idle-hours','36');
  assert.match(r.stdout,/SAFE.*parkable/);
  writeFileSync(join(f.path,'.env'),'recent ignored local input\n');
  r=f.prune('--park-unmerged','--idle-hours','36','--delete');
  assert.match(r.stdout,/KEEP.*recent:file/);assert.equal(existsSync(f.path),true);
  assert.deepEqual(f.archives(),[]);
});

test('explicit cold-checkout retirement needs an age window and preserves PR work without GitHub access',t=>{
  const f=fixture(t,{oldCommits:true});
  const old=new Date(Date.now()-48*3600*1000);
  for(const name of readdirSync(f.path))utimesSync(join(f.path,name),old,old);
  utimesSync(f.path,old,old);
  f.env.FAIL_PR_LOOKUP='yes';
  assert.equal(f.prune('--park-inactive','--delete').status,2);
  assert.equal(existsSync(f.path),true);
  const r=f.prune('--park-inactive','--idle-hours','36','--delete');
  assert.equal(r.status,0,r.stderr+r.stdout);assert.match(r.stdout,/PARKED/);
  assert.equal(f.git('rev-parse','feature'),f.head);
  const [archive]=f.archives();assert.equal(f.restore(archive).status,0);
  assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),f.head);
  // A recent write keeps the restored checkout, regardless of PR metadata.
  writeFileSync(join(f.path,'source.txt'),'still working\n');
  const kept=f.prune('--park-inactive','--idle-hours','36','--delete');
  assert.equal(kept.status,1);assert.match(kept.stdout,/KEEP.*dirty/);
});

test('present but unverifiable origin/main aborts instead of falling back to local main',t=>{
  const f=fixture(t);
  // Integrate the checkout tip into local main only, and leave dirty local edits.
  f.git('merge','--ff-only',f.head);
  writeFileSync(join(f.path,'source.txt'),'unsaved\n');
  // Create a distinct origin/main commit whose object becomes unavailable.
  const remoteCommit=f.git('commit-tree',f.git('rev-parse','HEAD^{tree}'),'-p',f.head,'-m','remote tip');
  f.git('update-ref','refs/remotes/origin/main',remoteCommit);
  rmSync(join(f.primary,'.git','objects',remoteCommit.slice(0,2),remoteCommit.slice(2)));
  assert.equal(f.run('git',['-C',f.primary,'rev-parse','-q','--verify','origin/main']).status,0);
  assert.notEqual(f.run('git',['-C',f.primary,'rev-parse','-q','--verify','origin/main^{commit}']).status,0);
  for(const mode of [['--park-unmerged'],['--park-inactive','--idle-hours','1']]) {
    const r=f.run('bash',[join(here,'prune-merged-worktrees.sh'),'--repo',f.primary,...mode,'--delete',f.path]);
    assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stderr,/unknown base ref: origin\/main/);
    assert.equal(existsSync(f.path),true);
    assert.equal(readFileSync(join(f.path,'source.txt'),'utf8'),'unsaved\n');
    assert.deepEqual(f.archives(),[]);
  }
});
