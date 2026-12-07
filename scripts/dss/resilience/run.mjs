import { spawn } from 'node:child_process';

const [target,...options]=process.argv.slice(2);
if (target==='--help') {
  console.log('node scripts/dss/resilience/run.mjs --isolated. Uses local built artifacts, test fixtures and new disposable Docker namespaces.');
  process.exit(0);
}
if (target!=='--isolated'||options.length) throw Error('Expected --isolated with no external target');
const commands=[
 ['--test','scripts/dss/resilience/jobs.test.mjs','scripts/dss/resilience/releases.test.mjs'],
 ['scripts/dss/resilience/rehearse.mjs','--isolated'],
 ['scripts/trip-integration.mjs','--dss'],
 ['scripts/trip-integration.mjs','--dss-rollback'],
];
for (const args of commands) {
  const started=new Date().toISOString();
  const child=spawn(process.execPath,args,{stdio:'inherit',windowsHide:true});
  const code=await new Promise((res,rej)=>{child.once('error',rej);child.once('exit',res);});
  console.log(JSON.stringify({command:[process.execPath,...args],target:'generated isolated fixture',started,ended:new Date().toISOString(),exit_code:code}));
  if (code!==0) { process.exitCode=code??1; break; }
}
