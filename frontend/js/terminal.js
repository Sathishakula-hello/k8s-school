/* The terminal, its YAML editor and the live cluster view. mountTerm(el, sim, {title, onRun}) returns {stop, run, focus} */
(function () {
'use strict';
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const paint = s => esc(s).replace(/\b(Running|Ready|Bound|Completed|Complete|Succeeded|deployed|Active)\b/g, '<span class="gd">$1</span>').replace(/\b(Pending|ContainerCreating|NotReady|Init:\d\/\d|Warning)\b/g, '<span class="wn">$1</span>').replace(/\b(CrashLoopBackOff|ImagePullBackOff|ErrImagePull|Error|OOMKilled|CreateContainerConfigError|Failed)\b/g, '<span class="err">$1</span>');
const podClass = (sim, p) => { const s = sim.podStatus(p); return sim.ready(p) || s.status === 'Completed' ? '' : /BackOff|Err|OOM/.test(s.status) ? 'e' : 'w'; };
function clusterHTML(sim) {
  if (!sim.installed) return `<p>There is no cluster yet. Create one and it will appear here.</p>` + (sim.docker.containers.length ? `<h3>Docker containers</h3><div class="svcs">${sim.docker.containers.map(c => `<div>${esc(c.name)} &nbsp; ${esc(c.image)} &nbsp; ${c.up ? 'up' : 'exited'}</div>`).join('')}</div>` : '');
  const pods = sim.list('Pod').filter(p => p.metadata.namespace !== 'kube-system'), pill = p => `<div class="pd ${podClass(sim, p)}">${esc(p.metadata.name)}<br>${esc(sim.podStatus(p).status)}</div>`;
  const wait = pods.filter(p => !p.spec.nodeName), svcs = sim.list('Service').filter(s => s.metadata.namespace !== 'kube-system' && s.metadata.name !== 'kubernetes');
  return `<div class="nodes">${sim.list('Node').map(n => `<div class="node ${sim.nodeReady(n) ? '' : 'down'}"><header>${esc(n.metadata.name)}<span>${sim.nodeReady(n) ? n.spec.unschedulable ? 'cordoned' : 'Ready' : 'NotReady'}</span></header><div class="pods">${pods.filter(p => p.spec.nodeName === n.metadata.name).map(pill).join('')}</div></div>`).join('')}</div>` + (wait.length ? `<h3>Not on a node yet</h3><div class="pods">${wait.map(pill).join('')}</div>` : '') + (svcs.length ? `<h3>Services and the pods they reach</h3><div class="svcs">${svcs.map(s => { const e = sim.endpoints(s); return `<div>${esc(s.metadata.namespace)}/${esc(s.metadata.name)} (${esc(s.spec.type)}) → ${e.length ? e.map(x => esc(x.pod ? x.pod.metadata.name : x.ip)).join(', ') : '<span class="err">no endpoints</span>'}</div>`; }).join('')}</div>` : '') + '<p>System pods in kube-system are not shown.</p>';
}
function mountTerm(el, sim, o = {}) {
  el.innerHTML = `<div class="term"><div class="tb" role="tablist"><button role="tab" class="on" data-v="t">Terminal</button><button role="tab" data-v="c">Cluster view</button><span>Simulated</span></div><div class="scr"><div class="out" aria-live="polite"></div><div class="inl"><span class="ps"></span><textarea rows="1" id="term-in" aria-label="Terminal input" autocapitalize="off" autocomplete="off" autocorrect="off" spellcheck="false"></textarea></div></div><div class="view" hidden></div></div>`;
  const q = s => el.querySelector(s), out = q('.out'), inp = q('textarea'), scr = q('.scr'), view = q('.view'); let at = null, dead = false; const hist = sim.hist.slice();
  const prompt = () => `${sim.host} ~ ➜`, setP = () => { q('.inl .ps').textContent = prompt(); }, down = () => { scr.scrollTop = scr.scrollHeight; }, grow = () => { inp.style.height = '22px'; inp.style.height = Math.max(22, inp.scrollHeight) + 'px'; };
  const print = (t, cls = '') => { const p = document.createElement('pre'); p.className = cls; p.innerHTML = paint(t); out.append(p); while (out.children.length > 400) out.firstChild.remove(); };
  const edit = r => {
    const d = document.createElement('div'); d.className = 'edit'; d.innerHTML = `<header><b></b><button class="btn" data-x>Cancel</button><button class="btn pri" data-s>Save and close</button></header><textarea id="term-edit" aria-label="File content" spellcheck="false" autocapitalize="off"></textarea>`; d.querySelector('b').textContent = r.edit; const ta = d.querySelector('textarea'); ta.value = r.text; q('.term').append(d); ta.focus(); ta.setSelectionRange(0, 0);
    const close = () => { d.remove(); down(); inp.focus(); }, save = () => { let m, bad = false; try { m = r.save(ta.value); sim.reconcile(); } catch (e) { m = e.message; bad = true; } print(m, bad ? 'err' : ''); close(); o.onRun && o.onRun(); };
    d.querySelector('[data-x]').onclick = close; d.querySelector('[data-s]').onclick = save;
    ta.onkeydown = e => { if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); } if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } if (e.key === 'Escape') close(); };
  };
  const run = line => {
    const p = document.createElement('pre'); p.className = 'in'; p.innerHTML = `<span class="ps">${esc(prompt())}</span> ${esc(line)}`; out.append(p); if (!line.trim()) return down(); hist.push(line); at = null; const r = sim.run(line);
    if (r.clear) out.textContent = ''; else if (r.edit) edit(r); else if (r.out) print(r.out, r.err ? 'err' : ''); setP(); down(); draw(); o.onRun && o.onRun();
  };
  const draw = () => { if (!view.hidden) view.innerHTML = clusterHTML(sim); };
  inp.addEventListener('input', grow);
  inp.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { const v = inp.value, hd = /<<-?\s*['"]?(\w+)/.exec(v); if (/\\$/.test(v) || hd && !new RegExp(`\\n${hd[1]}\\s*(\\n|$)`).test(v)) { setTimeout(grow); return; } e.preventDefault(); inp.value = ''; grow(); run(v); }
    else if (e.key === 'ArrowUp' && !inp.value.slice(0, inp.selectionStart).includes('\n') && hist.length) { e.preventDefault(); at = Math.max(0, (at ?? hist.length) - 1); inp.value = hist[at]; grow(); }
    else if (e.key === 'ArrowDown' && at !== null) { e.preventDefault(); at++; if (at >= hist.length) { at = null; inp.value = ''; } else inp.value = hist[at]; grow(); }
    else if (e.key === 'Tab' && !e.shiftKey && inp.value.trim()) { e.preventDefault(); const c = sim.complete(inp.value), last = inp.value.split(/\s+/).pop(); if (c.length === 1) inp.value = inp.value.slice(0, inp.value.length - last.length) + c[0] + ' '; else if (c.length) { let pre = c[0]; for (const x of c) while (!x.startsWith(pre)) pre = pre.slice(0, -1); if (pre.length > last.length) inp.value = inp.value.slice(0, inp.value.length - last.length) + pre; else { print(c.slice(0, 60).join('   ')); down(); } } }
    else if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); out.textContent = ''; } else if (e.key === 'c' && e.ctrlKey && inp.selectionStart === inp.selectionEnd) { inp.value = ''; grow(); }
  });
  scr.addEventListener('mouseup', () => { if (!String(getSelection())) inp.focus({ preventScroll: true }); });
  el.querySelectorAll('.tb button').forEach(b => { b.onclick = () => { const c = b.dataset.v === 'c'; el.querySelectorAll('.tb button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-selected', x === b); }); view.hidden = !c; scr.hidden = c; draw(); }; });
  print(o.hello || 'Type help to see what this terminal can do. Tab completes, Up brings back earlier commands.', 'hey'); setP();
  const timer = setInterval(() => { if (dead) return; sim.reconcile(); draw(); }, 1000);
  return { run, focus: () => inp.focus({ preventScroll: true }), put: t => { inp.value = t; grow(); inp.focus(); }, stop: () => { dead = true; clearInterval(timer); } };
}
Object.assign(window, { esc, mountTerm, podClass });
})();
