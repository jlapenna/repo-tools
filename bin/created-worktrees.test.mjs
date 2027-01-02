// Required verify consumer: creation-age retirement must preserve real dirty
// Git/file state and refuse unknown age, occupied or changing snapshots.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,rmSync,readdirSync,unlinkSync,symlinkSync,cpSync,chmodSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync,spawn} from 'node:child_process';

const here=dirname(fileURLToPath(import.meta.url));
const realStat=spawnSync('which',['stat'],{encoding:'utf8'}).stdout.trim();
function fixture(t) {
  const root=mkdtempSync(join(tmpdir(),'created-worktree-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const primary=join(root,'primary'),path=join(root,'checkout'),bins=join(root,'bin');
  mkdirSync(primary);mkdirSync(bins);
  const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',CREATED_TEST_BIRTH:String(Math.floor(Date.now()/1000)-73*3600)};
  const run=(command,args,extra={})=>spawnSync(command,args,{cwd:root,env,encoding:'utf8',...extra});
  const git=(...args)=>{
    const r=run('git',['-C',primary,'-c','user.name=Test','-c','user.email=test@example.invalid',...args]);
    assert.equal(r.status,0,r.stderr);return r.stdout.trim();
  };
  git('init','-q','-b','main');
  writeFileSync(join(primary,'.gitignore'),'.env\nlocal-state/\nnode_modules/\n');
  for(const name of ['mixed','staged-delete','unstaged-delete'])writeFileSync(join(primary,name),'base\n');
  git('add','.');git('commit','-qm','base');
  git('worktree','add','-qb','feature',path);
  // Positive-age fixtures mock ONLY the synthetic Git-link birth query.
  // A separate negative control below uses the real, freshly-created link.
  writeFileSync(join(bins,'stat'),`#!/bin/sh
if [ "$*" = "-c %W -- ${path}/.git" ]; then
  case "$CREATED_TEST_AGE" in fresh) exec '${realStat}' "$@";; unknown) echo 0;; *) printf '%s\\n' "$CREATED_TEST_BIRTH";; esac
else exec '${realStat}' "$@"; fi
`,{mode:0o700});
  writeFileSync(join(bins,'gh'),'#!/bin/sh\nexit 199\n',{mode:0o700});
  env.PATH=bins+':'+env.PATH;
  const prune=(...args)=>run('bash',[join(here,'prune-merged-worktrees.sh'),'--repo',primary,'--retire-created-hours','72',...args,path]);
  const archives=()=>existsSync(join(primary,'.git','parked-worktrees'))?readdirSync(join(primary,'.git','parked-worktrees')).map(n=>join(primary,'.git','parked-worktrees',n)):[];
  const semantic=()=>['ls-files --stage -z','diff --cached --binary','diff --binary','status --porcelain=v1 --untracked-files=all -z'].map(s=>git('-C',path,...s.split(' ')));
  return {root,primary,path,env,run,git,prune,archives,semantic};
}

test('creation-age mode is explicit, has no audit side effects, and rejects fresh/unknown birth evidence',t=>{
  const f=fixture(t);
  for(const age of ['fresh','unknown']) {
    f.env.CREATED_TEST_AGE=age;
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP.*creation-age/);assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
  delete f.env.CREATED_TEST_AGE;
  const report=f.prune();assert.equal(report.status,0,report.stderr);
  assert.match(report.stdout,/SAFE.*parkable:created-age/);assert.deepEqual(f.archives(),[]);
  assert.equal(f.prune('--park-inactive','--idle-hours','72').status,2);
});

test('landed checkouts are removed outright, leftover edits included, and never archived',t=>{
  for(const state of ['clean','dirty']) {
    const f=fixture(t);
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    if(state==='dirty'){writeFileSync(join(f.path,'mixed'),'leftover\n');writeFileSync(join(f.path,'untracked'),'leftover\n');}
    const report=f.prune();assert.equal(report.status,0,report.stderr);assert.match(report.stdout,/SAFE.*landed:ancestor/);
    const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
    assert.match(r.stdout,/REMOVED/);assert.equal(existsSync(f.path),false);assert.deepEqual(f.archives(),[]);
    // Checkout retirement keeps the branch even when it skips the archive.
    assert.match(f.git('branch','--list','feature'),/feature/);
  }
  // A primary parked on the checkout's unmerged commit does not make it landed.
  {
    const f=fixture(t);
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    writeFileSync(join(f.path,'mixed'),'unlanded\n');f.git('-C',f.path,'commit','-qam','unlanded');
    f.git('checkout','-q','--detach',f.git('-C',f.path,'rev-parse','HEAD'));
    const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
    assert.match(r.stdout,/PARKED/);assert.equal(f.archives().length,1);
  }
  // A landed parent never takes a nested checkout with it.
  {
    const f=fixture(t),child=join(f.path,'nested-child');
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    f.git('worktree','add','-qb','child',child);f.git('worktree','lock',child);
    writeFileSync(join(child,'mixed'),'child work\n');
    for(const mode of [['--retire-created-hours','72'],['--park-unmerged']]) {
      const r=f.run('bash',[join(here,'prune-merged-worktrees.sh'),'--repo',f.primary,...mode,'--delete',f.path]);
      assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP.*nested-worktree/);
      assert.equal(readFileSync(join(child,'mixed'),'utf8'),'child work\n');assert.deepEqual(f.archives(),[]);
    }
  }
  // Unlanded work in the same mode is still archived.
  const f=fixture(t);
  writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
  writeFileSync(join(f.path,'mixed'),'unlanded\n');f.git('-C',f.path,'commit','-qam','unlanded');
  const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
  assert.match(r.stdout,/PARKED/);assert.equal(f.archives().length,1);
});

test('dirty index and working files round-trip after GC, without resurrecting tracked deletions',t=>{
  const f=fixture(t);
  writeFileSync(join(f.path,'mixed'),'staged\n');f.git('-C',f.path,'add','mixed');writeFileSync(join(f.path,'mixed'),'working\n');
  f.git('-C',f.path,'rm','-q','staged-delete');unlinkSync(join(f.path,'unstaged-delete'));
  writeFileSync(join(f.path,'staged-only'),'only staged object\n');f.git('-C',f.path,'add','staged-only');unlinkSync(join(f.path,'staged-only'));
  writeFileSync(join(f.path,'untracked'),Buffer.from([0,1,255]));writeFileSync(join(f.path,'.env'),'FAKE_LOCAL_INPUT=kept\n',{mode:0o600});
  mkdirSync(join(f.path,'node_modules'));writeFileSync(join(f.path,'node_modules','cache'),'reinstall');
  symlinkSync('mixed',join(f.path,'link'));
  const before=f.semantic();const index=f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','index');const original=readFileSync(index);
  const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);assert.match(r.stdout,/PARKED/);assert.equal(existsSync(f.path),false);
  const [archive]=f.archives();const m=JSON.parse(readFileSync(join(archive,'manifest.json')));
  assert.equal(m.version,2);assert.equal(f.git('rev-parse',m.ref),m.source.head);assert.equal(f.git('rev-parse',m.index_ref),m.index_tree);
  assert.deepEqual(readFileSync(join(archive,'index')),original);
  f.git('gc','--prune=now');
  const restored=f.run('bash',[join(here,'restore-worktree.sh'),archive]);assert.equal(restored.status,0,restored.stderr);
  assert.deepEqual(f.semantic(),before);assert.equal(readFileSync(join(f.path,'.env'),'utf8'),'FAKE_LOCAL_INPUT=kept\n');
  assert.deepEqual(readFileSync(join(f.path,'untracked')),Buffer.from([0,1,255]));assert.equal(existsSync(join(f.path,'node_modules')),false);
  for(const name of ['staged-delete','unstaged-delete','staged-only'])assert.equal(existsSync(join(f.path,name)),false);
});

test('split index, unmerged operations, Git locks and foreign live sessions stay',async t=>{
  for(const kind of ['split','operation','locked','live']) {
    const f=fixture(t);let child;
    if(kind==='split')f.git('-C',f.path,'update-index','--split-index');
    if(kind==='operation')writeFileSync(f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','MERGE_HEAD'),f.git('rev-parse','HEAD')+'\n');
    if(kind==='locked')f.git('worktree','lock',f.path);
    if(kind==='live') {child=spawn('sleep',['120'],{cwd:f.path,detached:true,stdio:'ignore'});await new Promise(resolve=>child.once('spawn',resolve));t.after(()=>child.kill());}
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
    if(child){child.kill();await new Promise(resolve=>child.once('exit',resolve));}
  }
});

test('consumer lock rejects added ignored files and staging-only changes',t=>{
  for(const kind of ['ignored','index']) {
    const f=fixture(t);writeFileSync(join(f.path,'mixed'),'dirty working\n');mkdirSync(join(f.path,'local-state'));
    const hook=join(f.root,'hook');
    const mutation=kind==='ignored'?'printf new > "$1/local-state/new-private"':'printf staged > "$1/late"; git -C "$1" add late; rm "$1/late"';
    writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.lock"\nflock 9\n'+mutation+'\n"$2" "$1"\n',{mode:0o700});
    const r=f.prune('--delete','--remove-hook',hook);assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);
    // Changed snapshots retain their original recovery evidence as well.
    assert.equal(f.archives().length,1);
  }
});

test('actual high-level cleanup accepts its own parent cwd after the tool moves outside',t=>{
  for(const mode of ['created','merged']) {
    const f=fixture(t);
    if(mode==='merged')writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    const actor=`import subprocess,sys,json
subject,primary,target,outside,mode=sys.argv[1:]
args=['bash',subject,'--repo',primary,'--delete']
args+=['--retire-created-hours','72'] if mode=='created' else ['--base','main']
r=subprocess.run(args+[target],cwd=outside,capture_output=True,text=True)
print(json.dumps({'rc':r.returncode,'stdout':r.stdout,'stderr':r.stderr}))
`;
    const result=f.run('python3',['-c',actor,join(here,'prune-merged-worktrees.sh'),f.primary,f.path,f.root,mode],{cwd:f.path});
    assert.equal(result.status,0,result.stderr);
    const r=JSON.parse(result.stdout);assert.equal(r.rc,0,r.stderr+r.stdout);
    assert.match(r.stdout,mode==='created'?/PARKED/:/REMOVED/);assert.equal(existsSync(f.path),false);
  }
});

test('an unavailable process scanner is KEEP before any snapshot or removal',t=>{
  const f=fixture(t),commands=join(f.root,'commands');
  cpSync(here,commands,{recursive:true});
  writeFileSync(join(commands,'scan-live-processes.sh'),'#!/bin/sh\nexit 75\n',{mode:0o700});
  const r=f.run('bash',[join(commands,'prune-merged-worktrees.sh'),'--repo',f.primary,'--retire-created-hours','72','--delete',f.path]);
  assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP.*occupancy-unverifiable/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
});

test('a nested independent primary remains intact even inside an ignored directory',t=>{
  const f=fixture(t),nested=join(f.path,'local-state','separate-primary');
  mkdirSync(nested,{recursive:true});f.git('-C',nested,'init','-q','-b','main');
  writeFileSync(join(nested,'private-work'),'nested owner work\n');
  const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
  assert.match(r.stdout,/KEEP.*nested-independent-git-checkout/);
  assert.equal(readFileSync(join(nested,'private-work'),'utf8'),'nested owner work\n');
  assert.equal(existsSync(join(nested,'.git')),true);assert.deepEqual(f.archives(),[]);
});

test('worktree-only configuration and full-index sparse checkout are retained before capture',t=>{
  for(const kind of ['config','sparse']) {
    const f=fixture(t);
    if(kind==='config') {
      f.git('config','extensions.worktreeConfig','true');
      f.git('-C',f.path,'config','--worktree','core.fileMode','false');
    } else {
      f.git('-C',f.path,'sparse-checkout','init','--no-sparse-index','--no-cone');
      f.git('-C',f.path,'sparse-checkout','set','--no-cone','/mixed');
      assert.doesNotMatch(f.git('-C',f.path,'ls-files','--sparse','--stage'),/^040000/m);
      assert.match(f.git('-C',f.path,'ls-files','-t'),/^S /m);
    }
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,kind==='config'?/KEEP.*worktree-config-needs-independent-recovery/:/KEEP.*sparse-checkout-needs-independent-recovery/);
    assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
});

test('dangling sparse metadata is retained rather than silently lost',t=>{
  const f=fixture(t),sparse=f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','info/sparse-checkout');
  mkdirSync(dirname(sparse),{recursive:true});symlinkSync('missing-private-patterns',sparse);
  const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
  assert.match(r.stdout,/KEEP.*sparse-checkout-needs-independent-recovery/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
});

test('identity-only worktree configuration survives private retirement and restoration',t=>{
  const f=fixture(t);
  f.git('config','extensions.worktreeConfig','true');
  f.git('-C',f.path,'config','--worktree','user.name','First identity');
  f.git('-C',f.path,'config','--worktree','--add','user.name','Last "quoted" identity\nsecond line');
  f.git('-C',f.path,'config','--worktree','user.email','local@example.invalid');
  const config=f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','config.worktree');
  chmodSync(config,0o664);
  const original=readFileSync(config);
  writeFileSync(join(f.path,'mixed'),'staged identity work\n');f.git('-C',f.path,'add','mixed');
  writeFileSync(join(f.path,'mixed'),'unstaged identity work\n');
  const before=f.semantic();
  const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
  assert.equal(existsSync(f.path),false);
  const [archive]=f.archives();const m=JSON.parse(readFileSync(join(archive,'manifest.json')));
  assert.equal(m.version,3);assert.equal(m.source.worktree_config.mode,0o664);assert.deepEqual(readFileSync(join(archive,'config.worktree')),original);
  f.git('gc','--prune=now');
  const restored=f.run('bash',[join(here,'restore-worktree.sh'),archive]);assert.equal(restored.status,0,restored.stderr);
  const newConfig=f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','config.worktree');
  assert.equal(f.run('stat',['-c','%a',newConfig]).stdout.trim(),'664');
  assert.deepEqual(readFileSync(newConfig),original);assert.deepEqual(f.semantic(),before);
  const identity=f.run('git',['-C',f.path,'config','--get','user.name']);
  assert.equal(identity.status,0);assert.equal(identity.stdout,'Last "quoted" identity\nsecond line\n');
  // Same UID with a changed primary group must fail before creating a checkout.
  const manifest=join(archive,'manifest.json');const saved=readFileSync(manifest);
  m.source.worktree_config.group_write_gid=process.getgid()+1;
  writeFileSync(manifest,JSON.stringify(m));
  const alternate=join(f.root,'changed-primary-group');
  const refused=f.run('bash',[join(here,'restore-worktree.sh'),archive,'--path',alternate]);
  assert.equal(refused.status,75,refused.stderr);assert.equal(existsSync(alternate),false);
  assert.match(refused.stderr,/primary-group-changed/);writeFileSync(manifest,saved);

});

test('identity configuration changes and changed extension semantics retain the checkout',t=>{
  for(const kind of ['identity','extension']) {
    const f=fixture(t);f.git('config','extensions.worktreeConfig','true');
    f.git('-C',f.path,'config','--worktree','user.name','Before snapshot');
    const hook=join(f.root,'config-hook');
    const mutation=kind==='identity'?'git -C "$1" config --worktree user.name "After snapshot"':'git -C "$1" config --local extensions.worktreeConfig false';
    writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.lock"\nflock 9\n'+mutation+'\n"$2" "$1"\n',{mode:0o700});
    const r=f.prune('--delete','--remove-hook',hook);assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);assert.equal(f.archives().length,1);
    const [archive]=f.archives();assert.match(readFileSync(join(archive,'config.worktree'),'utf8'),/Before snapshot/);
  }
});

test('identity recovery rejects includes, nonidentity settings and redirected config files',t=>{
  const differentGroup=process.getgroups().find(g=>g!==process.getgid());
  const kinds=['include','nonidentity','symlink','writable'];
  if(differentGroup!==undefined)kinds.push('different-group');
  for(const kind of kinds) {
    const f=fixture(t);f.git('config','extensions.worktreeConfig','true');
    f.git('-C',f.path,'config','--worktree','user.name','Safe identity');
    const config=f.git('-C',f.path,'rev-parse','--path-format=absolute','--git-path','config.worktree');
    if(kind==='include')f.git('-C',f.path,'config','--worktree','include.path','/missing');
    if(kind==='nonidentity')f.git('-C',f.path,'config','--worktree','core.hooksPath','/missing');
    if(kind==='symlink') {const copy=join(f.root,'identity-source');writeFileSync(copy,readFileSync(config));unlinkSync(config);symlinkSync(copy,config);}
    if(kind==='writable') {const changed=f.run('chmod',['0666',config]);assert.equal(changed.status,0,changed.stderr);}
    if(kind==='different-group') {
      const changed=f.run('chgrp',[String(differentGroup),config]);assert.equal(changed.status,0,changed.stderr);
      const mode=f.run('chmod',['0664',config]);assert.equal(mode.status,0,mode.stderr);
    }
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
});

function resolvedMergeFixture(t,{missing=false,unresolved=false}={}) {
  const f=fixture(t);
  f.git('config','user.name','Merge recovery fixture');
  f.git('config','user.email','merge@example.invalid');
  f.git('config','gc.auto','0');
  f.env.GIT_EDITOR='true';f.env.GIT_MERGE_AUTOEDIT='no';
  f.git('switch','-qc','merge-side');
  writeFileSync(join(f.primary,'mixed'),'side\n');f.git('commit','-qam','side');
  writeFileSync(join(f.path,'mixed'),'ours\n');f.git('-C',f.path,'commit','-qam','ours');
  const parents=[f.git('-C',f.path,'rev-parse','HEAD'),f.git('rev-parse','merge-side')];
  const conflict=f.run('git',['-C',f.path,'merge','--no-edit','merge-side']);
  assert.equal(conflict.status,1,conflict.stderr+conflict.stdout);
  const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
  const auto=readFileSync(join(admin,'AUTO_MERGE'),'utf8').trim();
  assert.equal(f.git('cat-file','-t',auto),'tree');
  if(missing)unlinkSync(join(f.primary,'.git','objects',auto.slice(0,2),auto.slice(2)));
  if(!unresolved){writeFileSync(join(f.path,'mixed'),'resolved\n');f.git('-C',f.path,'add','mixed');}
  writeFileSync(join(admin,'MERGE_RR'),'');
  const controls={};
  for(const name of ['MERGE_HEAD','MERGE_MSG','MERGE_MODE','ORIG_HEAD','AUTO_MERGE','MERGE_RR']){
    const file=join(admin,name);controls[name]=readFileSync(file);
    chmodSync(file,0o664);
  }
  return {...f,admin,auto,parents,controls};
}

test('resolved ordinary merge round-trips available and preexisting-missing advisory trees',t=>{
  for(const missing of [false,true]){
    const f=resolvedMergeFixture(t,{missing});const before=f.semantic();
    const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
    assert.equal(existsSync(f.path),false);
    const [archive]=f.archives();const manifest=JSON.parse(readFileSync(join(archive,'manifest.json')));
    assert.equal(manifest.version,4);
    assert.equal(manifest.source.merge_state.auto_merge.status,missing?'preexisting-missing':'available-tree');
    for(const [name,bytes]of Object.entries(f.controls))assert.deepEqual(readFileSync(join(archive,'merge-'+name)),bytes);
    // The other parent now survives only via the snapshot's protected refs/pack.
    f.git('switch','-q','main');f.git('update-ref','-d','refs/heads/merge-side',f.parents[1]);
    f.git('gc','--prune=now');
    const restored=f.run('bash',[join(here,'restore-worktree.sh'),archive]);assert.equal(restored.status,0,restored.stderr);
    assert.deepEqual(f.semantic(),before);
    const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
    for(const [name,bytes]of Object.entries(f.controls)){
      assert.deepEqual(readFileSync(join(admin,name)),bytes);
      assert.equal(f.run('stat',['-c','%a',join(admin,name)]).stdout.trim(),'664');
    }
    const state=f.run('git',['-C',f.path,'cat-file','--batch-check'],{input:f.auto+'\n'});
    assert.equal(state.status,0,state.stderr);
    assert.equal(state.stdout.includes(' missing'),missing);
    f.git('-C',f.path,'merge','--continue');
    assert.deepEqual(f.git('-C',f.path,'show','-s','--format=%P','HEAD').split(' '),f.parents);
    assert.equal(readFileSync(join(f.path,'mixed'),'utf8'),'resolved\n');
  }
});

test('resolved-merge retirement still refuses all unresolved and unsupported operation state',t=>{
  for(const kind of ['unresolved','autostash','rerere','lock','symlink']){
    const f=resolvedMergeFixture(t,{unresolved:kind==='unresolved'});
    if(kind==='autostash')writeFileSync(join(f.admin,'MERGE_AUTOSTASH'),f.parents[0]+'\n');
    if(kind==='rerere')writeFileSync(join(f.admin,'MERGE_RR'),'unsupported rerere record\n');
    if(kind==='lock')writeFileSync(join(f.admin,'index.lock'),'');
    if(kind==='symlink'){
      const outside=join(f.root,'private-merge-message');writeFileSync(outside,'fixture only\n');
      unlinkSync(join(f.admin,'MERGE_MSG'));symlinkSync(outside,join(f.admin,'MERGE_MSG'));
    }
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
});

test('consumer-lock merge-control changes retain the checkout and exact earlier evidence',t=>{
  const f=resolvedMergeFixture(t,{missing:true});
  const hook=join(f.root,'merge-change-hook');
  writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.lock"\nflock 9\nadmin=$(git -C "$1" rev-parse --absolute-git-dir)\nprintf "changed after snapshot\\n" >"$admin/MERGE_MSG"\n"$2" "$1"\n',{mode:0o700});
  const r=f.prune('--delete','--remove-hook',hook);assert.equal(r.status,1,r.stderr+r.stdout);
  assert.match(r.stdout,/KEEP/);assert.equal(existsSync(f.path),true);
  const [archive]=f.archives();assert.deepEqual(readFileSync(join(archive,'merge-MERGE_MSG')),f.controls.MERGE_MSG);
});

test('every merge-control lock retains the resolved checkout before archive preparation',t=>{
  for(const name of ['MERGE_HEAD','AUTO_MERGE','MERGE_RR','ORIG_HEAD','MERGE_MSG','MERGE_MODE']){
    const f=resolvedMergeFixture(t,{missing:true});
    writeFileSync(join(f.admin,name+'.lock'),'');
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP.*merge-control-lock/);
    assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
  for(const name of ['MERGE_HEAD','AUTO_MERGE']){
    const f=resolvedMergeFixture(t,{missing:true});
    symlinkSync(join(f.root,'absent-lock-target'),join(f.admin,name+'.lock'));
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP.*merge-control-lock/);
    assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
});

test('autostash pseudoref locks retain final-state-absent merges before retirement',t=>{
  for(const kind of ['regular','dangling','consumer-race']){
    const f=resolvedMergeFixture(t,{missing:true});
    const lock=join(f.admin,'MERGE_AUTOSTASH.lock');
    assert.equal(existsSync(join(f.admin,'MERGE_AUTOSTASH')),false);
    let r;
    if(kind==='consumer-race'){
      const hook=join(f.root,'autostash-lock-hook');
      writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.lock"\nflock 9\nadmin=$(git -C "$1" rev-parse --absolute-git-dir)\nprintf "pending pseudoref\\n" >"$admin/MERGE_AUTOSTASH.lock"\n"$2" "$1"\n',{mode:0o700});
      r=f.prune('--delete','--remove-hook',hook);
    }else{
      if(kind==='regular')writeFileSync(lock,'pending pseudoref\n');
      else symlinkSync(join(f.root,'absent-lock-target'),lock);
      r=f.prune('--delete');
    }
    assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,kind==='consumer-race'?/KEEP.*snapshot-or-resources-changed/:/KEEP.*merge-control-lock/);
    assert.equal(existsSync(f.path),true);
    assert.equal(f.archives().length,kind==='consumer-race'?1:0);
  }
});

test('missing advisory classification never invokes a configured promisor transport',t=>{
  const f=resolvedMergeFixture(t,{missing:true});
  const transport=join(f.root,'unexpected-fetch'),marker=join(f.root,'transport-invoked');
  writeFileSync(transport,'#!/bin/sh\nprintf "unexpected hydration\\n" >>"$FIXTURE_TRANSPORT_MARKER"\nexit 93\n',{mode:0o700});
  f.env.GIT_SSH_COMMAND=transport;f.env.GIT_SSH_VARIANT='ssh';f.env.FIXTURE_TRANSPORT_MARKER=marker;
  f.git('config','remote.origin.url','ssh://fixture.invalid/unavailable');
  f.git('config','remote.origin.promisor','true');
  f.git('config','extensions.partialClone','origin');
  const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
  assert.equal(existsSync(marker),false,'inspection must not call even the private fake transport');
  const [archive]=f.archives();const m=JSON.parse(readFileSync(join(archive,'manifest.json')));
  assert.equal(m.source.merge_state.auto_merge.status,'preexisting-missing');
});


test('standalone empty rerere metadata round-trips with dirty state and identity configuration',t=>{
  for(const mode of ['600','664']){
    const f=fixture(t);
    f.git('config','extensions.worktreeConfig','true');
    f.git('-C',f.path,'config','--worktree','user.name','Idle rerere fixture');
    const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
    const marker=join(admin,'MERGE_RR');writeFileSync(marker,'');
    chmodSync(marker,parseInt(mode,8));
    assert.equal(existsSync(join(admin,'MERGE_HEAD')),false);
    const identity=readFileSync(join(admin,'config.worktree'));
    const original=f.git('commit-tree',f.git('rev-parse','HEAD^{tree}'),'-p',f.git('rev-parse','HEAD'),'-m','prior recovery commit');
    const originalBytes=Buffer.from(original+'\n');writeFileSync(join(admin,'ORIG_HEAD'),originalBytes);
    chmodSync(join(admin,'ORIG_HEAD'),parseInt(mode,8));
    writeFileSync(join(f.path,'mixed'),'staged idle rerere work\n');f.git('-C',f.path,'add','mixed');
    writeFileSync(join(f.path,'mixed'),'unstaged idle rerere work\n');
    const before=f.semantic(),index=readFileSync(join(admin,'index'));
    const report=f.prune();assert.equal(report.status,0,report.stderr+report.stdout);assert.deepEqual(f.archives(),[]);
    const removed=f.prune('--delete');assert.equal(removed.status,0,removed.stderr+removed.stdout);
    const [archive]=f.archives();const m=JSON.parse(readFileSync(join(archive,'manifest.json')));
    assert.equal(existsSync(f.path),false);f.git('gc','--prune=now');
    const restored=f.run('bash',[join(here,'restore-worktree.sh'),archive]);assert.equal(restored.status,0,restored.stderr);
    const recovered=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
    // Baseline must reach the real restore boundary: old code loses this file.
    assert.equal(existsSync(join(recovered,'MERGE_RR')),true,'restoration must preserve the original empty rerere marker');
    assert.deepEqual(readFileSync(join(recovered,'MERGE_RR')),Buffer.alloc(0));
    assert.equal(m.version,4);assert.equal(m.source.merge_state.kind,'idle-empty-rerere');
    assert.deepEqual(Object.values(m.operation_refs),[original]);assert.deepEqual(readFileSync(join(archive,'merge-MERGE_RR')),Buffer.alloc(0));
    assert.deepEqual(readFileSync(join(recovered,'ORIG_HEAD')),originalBytes);
    assert.equal(f.git('cat-file','-t',original),'commit');
    assert.equal(f.run('stat',['-c','%a',join(recovered,'ORIG_HEAD')]).stdout.trim(),mode);
    assert.equal(f.run('stat',['-c','%a',join(recovered,'MERGE_RR')]).stdout.trim(),mode);
    assert.deepEqual(readFileSync(join(recovered,'index')),index);
    assert.deepEqual(readFileSync(join(recovered,'config.worktree')),identity);
    assert.deepEqual(f.semantic(),before);
  }
});

test('standalone rerere refuses nonempty, redirected, locked or active operation metadata',t=>{
  for(const kind of ['nonempty','symlink','lock','dangling-lock','other-merge','autostash','rebase','unmerged-index','orig-noncommit','orig-missing','orig-symlink','orig-invalid','operation-log']){
    const f=fixture(t),admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir'),marker=join(admin,'MERGE_RR');
    writeFileSync(marker,kind==='nonempty'?'pending rerere record\n':'');
    if(kind==='symlink'){unlinkSync(marker);const outside=join(f.root,'outside-marker');writeFileSync(outside,'');symlinkSync(outside,marker);}
    if(kind==='lock')writeFileSync(marker+'.lock','');
    if(kind==='dangling-lock')symlinkSync(join(f.root,'missing'),marker+'.lock');
    if(kind==='other-merge')writeFileSync(join(admin,'MERGE_MSG'),'pending merge\n');
    if(kind==='autostash')writeFileSync(join(admin,'MERGE_AUTOSTASH.lock'),'');
    if(kind==='rebase')writeFileSync(join(admin,'REBASE_HEAD'),f.git('rev-parse','HEAD')+'\n');
    if(kind==='unmerged-index'){
      const oid=f.git('rev-parse','HEAD:mixed');
      const stages='0 '+('0'.repeat(oid.length))+'\tmixed\n100644 '+oid+' 1\tmixed\n100644 '+oid+' 2\tmixed\n';
      const staged=f.run('git',['-C',f.path,'update-index','--index-info'],{input:stages});assert.equal(staged.status,0,staged.stderr);
    }
    if(kind==='orig-noncommit')writeFileSync(join(admin,'ORIG_HEAD'),f.git('rev-parse','HEAD^{tree}')+'\n');
    if(kind==='orig-missing')writeFileSync(join(admin,'ORIG_HEAD'),'f'.repeat(f.git('rev-parse','HEAD').length)+'\n');
    if(kind==='orig-symlink'){if(existsSync(join(admin,'ORIG_HEAD')))unlinkSync(join(admin,'ORIG_HEAD'));const outside=join(f.root,'outside-original');writeFileSync(outside,f.git('rev-parse','HEAD')+'\n');symlinkSync(outside,join(admin,'ORIG_HEAD'));}
    if(kind==='orig-invalid')writeFileSync(join(admin,'ORIG_HEAD'),'not-an-object\n');
    if(kind==='operation-log'){mkdirSync(join(admin,'logs'),{recursive:true});writeFileSync(join(admin,'logs','ORIG_HEAD'),'opaque operation log\n');}
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP/);
    assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  }
});

test('consumer-lock standalone rerere changes retain the checkout and original empty archive',t=>{
  for(const kind of ['content','lock']){
    const f=fixture(t),admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');writeFileSync(join(admin,'MERGE_RR'),'');
    const hook=join(f.root,'idle-rerere-hook');
    const mutation=kind==='content'?'printf "pending rerere record\\n" >"$admin/MERGE_RR"':'printf "pending lock\\n" >"$admin/MERGE_RR.lock"';
    writeFileSync(hook,'#!/bin/bash\nset -euo pipefail\nexec 9>"$1.lock"\nflock 9\nadmin=$(git -C "$1" rev-parse --absolute-git-dir)\n'+mutation+'\n"$2" "$1"\n',{mode:0o700});
    const r=f.prune('--delete','--remove-hook',hook);assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP.*snapshot-or-resources-changed/);assert.equal(existsSync(f.path),true);
    const [archive]=f.archives();assert.deepEqual(readFileSync(join(archive,'merge-MERGE_RR')),Buffer.alloc(0));
  }
});


test('standalone empty rerere retains a foreign live checkout',async t=>{
  const f=fixture(t),admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');writeFileSync(join(admin,'MERGE_RR'),'');
  const child=spawn('sleep',['120'],{cwd:f.path,detached:true,stdio:'ignore'});
  await new Promise(resolve=>child.once('spawn',resolve));t.after(()=>child.kill());
  const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);assert.match(r.stdout,/KEEP.*live/);
  assert.equal(existsSync(f.path),true);assert.deepEqual(f.archives(),[]);
  child.kill();await new Promise(resolve=>child.once('exit',resolve));
});

test('clean landed checkouts bypass creation-age and stale operation checks, while dirty young ones stay',t=>{
  for(const blocker of ['fresh','stale-rebase']) {
    const f=fixture(t);
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    if(blocker==='fresh')f.env.CREATED_TEST_AGE='fresh';
    if(blocker==='stale-rebase'){
      const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
      writeFileSync(join(admin,'REBASE_HEAD'),f.git('rev-parse','HEAD')+'\n');
    }
    const report=f.prune();assert.equal(report.status,0,report.stderr);assert.match(report.stdout,/SAFE.*landed:ancestor/);
    const r=f.prune('--delete');assert.equal(r.status,0,r.stderr+r.stdout);
    assert.match(r.stdout,/REMOVED/);assert.equal(existsSync(f.path),false);assert.deepEqual(f.archives(),[]);
  }
  // A fresh worktree created off main with uncommitted edits must NOT be wiped as landed:ancestor.
  {
    const f=fixture(t);
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    f.env.CREATED_TEST_AGE='fresh';
    writeFileSync(join(f.path,'mixed'),'wip edit\n');
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP.*creation-age-younger-than-window/);
    assert.equal(readFileSync(join(f.path,'mixed'),'utf8'),'wip edit\n');
    assert.deepEqual(f.archives(),[]);
  }
  // A paused rebase (e.g. --autostash stopped on exec) can appear clean at main tip; keep it.
  for(const age of ['fresh','old']) {
    const f=fixture(t);
    writeFileSync(join(f.root,'bin','gh'),'#!/bin/sh\nprintf "[[]]\\n"\n',{mode:0o700});
    if(age==='fresh')f.env.CREATED_TEST_AGE='fresh';
    const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
    mkdirSync(join(admin,'rebase-merge'),{recursive:true});
    writeFileSync(join(admin,'rebase-merge','autostash'),f.git('rev-parse','HEAD')+'\n');
    const r=f.prune('--delete');assert.equal(r.status,1,r.stderr+r.stdout);
    assert.match(r.stdout,/KEEP/);
    assert.equal(existsSync(join(admin,'rebase-merge','autostash')),true);
    assert.deepEqual(f.archives(),[]);
  }
});

test('blobless partial clones archive idle ORIG_HEAD without false closure refusal',t=>{
  const root=mkdtempSync(join(tmpdir(),'created-partial-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const origin=join(root,'origin.git'),seed=join(root,'seed'),primary=join(root,'primary'),wt=join(root,'checkout'),bins=join(root,'bin');
  mkdirSync(bins);
  const env={...process.env,GIT_OPTIONAL_LOCKS:'0',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',CREATED_TEST_BIRTH:String(Math.floor(Date.now()/1000)-73*3600)};
  const run=(command,args,extra={})=>spawnSync(command,args,{cwd:root,env,encoding:'utf8',...extra});
  const g=(cwd,...args)=>{const r=run('git',['-C',cwd,'-c','user.name=Test','-c','user.email=test@example.invalid',...args]);assert.equal(r.status,0,r.stderr);return r.stdout.trim();};
  g(root,'init','--bare','-q','-b','main',origin);
  g(origin,'config','uploadpack.allowFilter','true');
  g(root,'clone','-q',origin,seed);
  writeFileSync(join(seed,'a.txt'),'one\n');g(seed,'add','.');g(seed,'commit','-qm','c1');
  const c1=g(seed,'rev-parse','HEAD');
  writeFileSync(join(seed,'a.txt'),'two\n');g(seed,'commit','-qam','c2');
  g(seed,'push','-q','origin','HEAD:refs/heads/main');
  g(root,'clone','-q','--filter=blob:none','file://'+origin,primary);
  const missingCheck=run('git',['-C',primary,'rev-list','--objects','--missing=print',c1],{env:{...env,GIT_NO_LAZY_FETCH:'1'}});
  assert.equal(missingCheck.status,0,missingCheck.stderr);
  assert.match(missingCheck.stdout,/^\?/m,'expected promisor-missing blob in partial clone');
  g(primary,'worktree','add','-qb','feature',wt);
  writeFileSync(join(wt,'a.txt'),'unlanded\n');g(wt,'commit','-qam','unlanded');
  const admin=g(wt,'rev-parse','--absolute-git-dir');
  writeFileSync(join(admin,'MERGE_RR'),'');
  writeFileSync(join(admin,'ORIG_HEAD'),c1+'\n');
  writeFileSync(join(bins,'stat'),`#!/bin/sh\nif [ "$*" = "-c %W -- ${wt}/.git" ]; then printf '%s\\n' "$CREATED_TEST_BIRTH"; else exec '${realStat}' "$@"; fi\n`,{mode:0o700});
  writeFileSync(join(bins,'gh'),'#!/bin/sh\nexit 199\n',{mode:0o700});
  env.PATH=bins+':'+env.PATH;
  const r=run('bash',[join(here,'prune-merged-worktrees.sh'),'--repo',primary,'--retire-created-hours','72','--delete',wt]);
  assert.equal(r.status,0,r.stderr+r.stdout);assert.match(r.stdout,/PARKED/);assert.equal(existsSync(wt),false);
});

test('conflicting cherry-pick started during apply-phase landing lookup retains expired squash-merged checkout',t=>{
  const f=fixture(t);
  writeFileSync(join(f.path,'mixed'),'ours\n');
  f.git('-C',f.path,'commit','-qam','ours');
  const head=f.git('-C',f.path,'rev-parse','HEAD');
  // Prepare a conflicting commit on a side branch before squashing feature onto main.
  f.git('checkout','-qb','conflict-side','main');
  writeFileSync(join(f.primary,'mixed'),'theirs\n');
  f.git('commit','-qam','theirs');
  const conflicting=f.git('rev-parse','HEAD');
  f.git('checkout','-q','main');
  f.git('merge','--squash',head);
  f.git('commit','-qm','squash feature');
  const squash=f.git('rev-parse','HEAD');
  const counter=join(f.root,'commit-pr-calls');
  writeFileSync(join(f.root,'bin','gh'),`#!/bin/sh
case "$4" in
  */commits/*)
    n=0
    [ -f '${counter}' ] && n=$(cat '${counter}')
    n=$((n + 1))
    printf '%s\\n' "$n" > '${counter}'
    if [ "$n" -eq 2 ]; then
      git -C '${f.path}' -c user.name=Test -c user.email=test@example.invalid cherry-pick '${conflicting}' >/dev/null 2>&1 || true
    fi
    printf '[[{"state":"closed","head":{"sha":"%s"},"merged_at":"2026-08-25T00:00:00Z","merge_commit_sha":"%s"}]]\\n' '${head}' '${squash}'
    ;;
  *) printf '[[]]\\n' ;;
esac
`,{mode:0o700});
  const admin=f.git('-C',f.path,'rev-parse','--absolute-git-dir');
  const r=f.prune('--delete');
  assert.equal(r.status,1,r.stderr+r.stdout);
  assert.match(r.stdout,/KEEP.*unverified:plan-changed/);
  assert.equal(existsSync(f.path),true);
  assert.equal(existsSync(join(admin,'CHERRY_PICK_HEAD')),true);
  assert.equal(f.git('-C',f.path,'rev-parse','HEAD'),head);
  assert.deepEqual(f.archives(),[]);
});
