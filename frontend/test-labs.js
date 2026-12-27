// node test-labs.js [part/total] [lab-id] : plays every lab from start to finish with its own solution.
// A lab id prints that lab's session.
require('./js/sim-core.js'); require('./js/sim-kubectl.js'); require('./js/sim-tools.js'); const LABS = require('./js/labs.js');
const fs = require('fs'), path = require('path'), arg = process.argv.slice(2), part = (arg.find(a => /^\d+\/\d+$/.test(a)) || '1/1').split('/').map(Number), show = arg.find(a => a in LABS);
let bad = 0, tasks = 0; const no = m => { bad++; console.log('FAIL ' + m); }, t0 = Date.now(), dir = path.join(__dirname, '../backend/content');
const ids = fs.readdirSync(dir).flatMap(f => [...fs.readFileSync(path.join(dir, f), 'utf8').matchAll(/^## ([a-z0-9-]+) \| /gm)].map(m => m[1]));
const mine = Object.entries(LABS).filter(([id], i) => show ? id === show : i % part[1] === part[0] - 1);
for (const [id, lab] of mine) {
  if (!ids.includes(id)) no(`lab ${id} has no lesson`); const s = new Sim(lab.opts);
  lab.tasks.forEach((t, i) => { tasks++; if (t.o) { if (!(t.a in t.o) || !t.why) no(`${id} #${i + 1}: bad question`); return; }
    if (t.check(s)) no(`${id} #${i + 1}: already passes before it is solved`); const sol = typeof t.sol === 'function' ? t.sol(s) : t.sol, r = s.run(sol); if (show) console.log(`$ ${sol}\n${r.out}\n`); s.settle(3);
    if (!t.check(s)) no(`${id} #${i + 1}: solution does not pass\n   ${sol}\n   ${r.out}`); if (/simulator error|\(type "help"/.test(r.out)) no(`${id} #${i + 1}: ${r.out}`); });
}
console.log(`played ${mine.length} labs, ${tasks} tasks, ${bad} problems, ${Date.now() - t0} ms`); process.exit(bad ? 1 : 0);
