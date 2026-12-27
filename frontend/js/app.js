(async () => {
/* Routing, lessons, quizzes, labs and accounts. Content, grading and progress come from the FastAPI backend.
   Routes: #home #labs #commands #playground #exam #account, #LESSON, #cmd-LESSON, #quiz-LESSON, #lab-LESSON */
const $ = s => document.querySelector(s), main = $('#main'), side = $('#side'), body = document.body;

/* ---------- API ---------- */
async function api(path, method = 'GET', data) {
  let r; try { r = await fetch('/api' + path, { method, headers: data ? { 'Content-Type': 'application/json' } : {}, body: data && JSON.stringify(data) }); } catch (e) { throw new Error('The server cannot be reached. Check that it is running, then try again.'); }
  const j = r.status === 204 ? null : await r.json().catch(() => null); if (r.ok) return j;
  const d = j && j.detail; throw new Error(typeof d === 'string' ? d : Array.isArray(d) ? 'Some of the values are not allowed. Check them and try again.' : `The server answered with an error (${r.status}).`);
}
const toast = m => { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 6000); };
/* changes are sent one after another, so the first one can start the session that the next ones use */
let queue = Promise.resolve();
const send = (path, method, data) => { const r = queue.then(() => api(path, method, data)); queue = r.catch(() => {}); return r; };

/* ---------- course outline and progress ---------- */
const outline = await api('/course').catch(e => { main.innerHTML = `<div class="page"><h1>The course did not load</h1><p>${esc(e.message)}</p><button class="btn pri" onclick="location.reload()">Try again</button></div>`; throw e; });
const COURSE = outline.modules, LESSONS = COURSE.flatMap(m => m.lessons.map(l => Object.assign(l, { mod: m }))), byId = Object.fromEntries(LESSONS.map(l => [l.id, l]));
const EMPTY = { done: {}, quiz: {}, lab: {}, last: null, exams: [] }; let P = EMPTY, USER = null;
const setMe = m => { USER = m.username; P = m.progress || EMPTY; $('#acc').textContent = USER || 'Sign in'; };
const push = (path, method, data) => send(path, method, data).then(p => { P = p; }).catch(e => toast('Not saved. ' + e.message));
try { setMe(await api('/me')); } catch (e) { toast(e.message); }
const isDone = l => !!P.done[l.id], count = ls => ls.filter(isDone).length, nextUp = () => LESSONS.find(l => !isDone(l)) || LESSONS[0];
const labDone = id => (P.lab[id] || []).length, load = async l => l.data || (l.data = await api('/lessons/' + l.id));

/* ---------- a small Markdown renderer for our own content ---------- */
const inline = s => esc(s).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
const paintCode = (t, lang) => t.split('\n').map(l => { const m = /^(.*?)((?:^|\s)#(?!!).*)?$/.exec(l); let a = esc(m[1] || ''), c = m[2] ? `<span class="c">${esc(m[2])}</span>` : ''; if (lang === 'yaml') a = a.replace(/^(\s*(?:- )?)([\w./-]+)(:)/, '$1<span class="k">$2</span>$3').replace(/(&quot;.*?&quot;)/g, '<span class="q">$1</span>'); if (lang === 'dockerfile') a = a.replace(/^([A-Z]+)\b/, '<span class="k">$1</span>'); return a + c; }).join('\n');
const codeBlock = (t, lang) => `<div class="code"><button data-copy>Copy</button><pre tabindex="0">${paintCode(t, lang)}</pre></div>`;
const cells = l => l.replace(/^\||\|$/g, '').split('|').map(c => c.trim());
function md(src) {
  const L = src.split('\n'), out = []; let i = 0;
  while (i < L.length) { const l = L[i]; let m;
    if (!l.trim()) { i++; continue; }
    if ((m = /^```(\w*)/.exec(l))) { const b = []; i++; while (!/^```/.test(L[i])) b.push(L[i++]); i++; out.push(codeBlock(b.join('\n'), m[1])); continue; }
    if ((m = /^\[\[(\w+)\]\]/.exec(l))) { out.push(DIAGRAMS[m[1]]()); i++; continue; }
    if ((m = /^### (.+)/.exec(l))) { out.push(`<h3>${inline(m[1])}</h3>`); i++; continue; }
    if (l[0] === '|') { const r = []; while (L[i] && L[i][0] === '|') r.push(cells(L[i++])); out.push(`<div class="scroll"><table><thead><tr>${r[0].map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${r.slice(2).map(x => `<tr>${x.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); continue; }
    if (l[0] === '>') { const b = []; while (L[i] && L[i][0] === '>') b.push(L[i++].slice(1).trim()); out.push(`<blockquote><p>${inline(b.join(' '))}</p></blockquote>`); continue; }
    if ((m = /^(-|\d+\.) /.exec(l))) { const tag = m[1] === '-' ? 'ul' : 'ol', re = tag === 'ul' ? /^- / : /^\d+\. /, b = []; while (L[i] && re.test(L[i])) b.push(L[i++].replace(re, '')); out.push(`<${tag}>${b.map(x => `<li>${inline(x)}</li>`).join('')}</${tag}>`); continue; }
    const b = []; while (L[i] && L[i].trim() && !/^(```|\[\[|### |\||>|- |\d+\. )/.test(L[i])) b.push(L[i++]); out.push(`<p>${inline(b.join(' '))}</p>`);
  } return out.join('');
}
const cmdList = cs => `<div class="cmds">${cs.map(([c, d]) => `<div><code>${esc(c)}</code><button class="btn" data-copy="${esc(c)}">Copy</button><p>${inline(d)}</p></div>`).join('')}</div>`;

/* ---------- sidebar ---------- */
function drawSide(cur) {
  const n = count(LESSONS), open = new Set([...side.querySelectorAll('details[open]')].map(d => d.dataset.m)), top = side.scrollTop;
  side.innerHTML = `<div class="prog"><b>Your progress</b><span>${n} of ${LESSONS.length}</span><div class="bar"><i style="width:${n / LESSONS.length * 100}%"></i></div></div>` + COURSE.map(m => `<details data-m="${m.id}" ${(cur && cur.mod === m) || open.has(m.id) ? 'open' : ''}><summary>${esc(m.title)}<small>${count(m.lessons)}/${m.lessons.length}</small></summary><ul>${m.lessons.map(l => `<li><a href="#${l.id}" ${l === cur ? 'class="on" aria-current="page"' : ''}><i class="dot ${isDone(l) ? 'y' : ''}"></i>${esc(l.title)}${LABS[l.id] ? '<span class="tag">Lab</span>' : ''}</a></li>`).join('')}</ul></details>`).join('');
  side.scrollTop = top; const on = side.querySelector('a.on'); if (on) { const r = on.getBoundingClientRect(), s = side.getBoundingClientRect(); if (r.top < s.top || r.bottom > s.bottom) side.scrollTop += r.top - s.top - 120; }
}

/* ---------- home ---------- */
const ART = { why: '<path d="M8 44h52M8 44V28h14v16M26 44V18h14v26M44 44V8h14v36"/>', docker: '<path d="M8 30h48c0 12-10 18-24 18S8 42 8 30zM14 30v-9h9v9M23 30v-9h9v9M32 30v-9h9v9M23 21v-9h9v9"/>', architecture: '<path d="M22 6h20v12H22zM6 40h16v12H6zM24 40h16v12H24zM42 40h16v12H42zM32 18v10M14 40V28h36v12M32 28v12"/>', cluster: '<circle cx="32" cy="30" r="8"/><circle cx="32" cy="8" r="5"/><circle cx="53" cy="42" r="5"/><circle cx="11" cy="42" r="5"/><path d="M32 13v9M39 34l10 6M25 34l-10 6"/>', pods: '<path d="M32 6l22 12v24L32 54 10 42V18zM10 18l22 12 22-12M32 30v24"/>', probes: '<path d="M4 32h14l6-16 10 30 8-20 4 6h14"/>', workloads: '<path d="M20 8h34v34H20zM14 14v34h34M8 20v34h34"/>', networking: '<path d="M6 30h16M42 14h16M42 30h16M42 46h16M22 20h12v20H22zM34 26l8-12M34 30h8M34 34l8 12"/>', 'config-storage': '<ellipse cx="32" cy="13" rx="20" ry="7"/><path d="M12 13v32c0 4 9 7 20 7s20-3 20-7V13M12 29c0 4 9 7 20 7s20-3 20-7"/>', security: '<path d="M32 5l21 8v16c0 13-9 21-21 26C20 50 11 42 11 29V13zM23 30l7 7 12-14"/>', helm: '<circle cx="32" cy="30" r="15"/><circle cx="32" cy="30" r="4"/><path d="M32 4v22M32 34v22M6 30h22M36 30h22M14 12l15 15M35 33l15 15M50 12L35 27M29 33L14 48"/>', operate: '<path d="M8 50h48M12 42l12-14 10 8 18-24M42 12h10v10"/>' };
let stopView = null;
function home() {
  const n = count(LESSONS), nx = P.last && byId[P.last] && !isDone(byId[P.last]) ? byId[P.last] : nextUp(), started = n || P.last;
  main.innerHTML = `<section class="hero"><div><h1>Learn Kubernetes from the first container to production</h1><p>Why it exists, who built it, and how to run it: pods, probes, networking, storage, Docker and Helm. Read a short lesson, take its quiz, then do it yourself in a terminal in your browser.</p><div class="row"><a class="btn" href="#${nx.id}">${started ? 'Continue: ' + esc(nx.title) : 'Start the course'}</a><a class="btn" href="#playground">Open the playground</a></div><ul class="facts"><li><b>${LESSONS.length}</b>lessons</li><li><b>${Object.keys(LABS).length}</b>labs</li><li><b>${outline.questions}</b>quiz questions</li></ul></div>
  <div class="live"><h2>Delete a pod, or stop a node<span class="ctl2"><button id="less" aria-label="Fewer replicas">−</button><span id="reps"></span><button id="more" aria-label="More replicas">+</button></span></h2><div id="hero-nodes" class="nodes"></div><p class="say" id="say" aria-live="polite">$ kubectl get deployment web</p></div></section>
  <section class="sec"><h2>${n ? `${n} of ${LESSONS.length} lessons done` : 'The course, in order'}</h2><p>Start at the top if you are new. If you already use containers, begin with Architecture.</p><div class="mods">${COURSE.map(m => { const c = count(m.lessons), to = m.lessons.find(l => !isDone(l)) || m.lessons[0], labs = m.lessons.filter(l => LABS[l.id]).length; return `<a class="mod" href="#${to.id}"><span class="art"><svg viewBox="0 0 64 60" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" aria-hidden="true">${ART[m.id]}</svg></span><div><h3>${esc(m.title)}</h3><p>${esc(m.blurb)}</p><small><span>${m.lessons.length} lessons${labs ? `, ${labs} ${labs > 1 ? 'labs' : 'lab'}` : ''}</span><span>${c === m.lessons.length ? 'Done' : c ? `${c} done` : ''}</span></small><div class="bar"><i style="width:${c / m.lessons.length * 100}%"></i></div></div></a>`; }).join('')}</div></section>
  <section class="sec alt"><h2>Docker, Kubernetes and Helm have different jobs</h2><p>People often ask which one to learn. You will use all three, one after the other.</p><div class="three"><div><h3>Docker builds</h3><p>It turns your code and its libraries into an image that runs the same everywhere.</p><a href="#docker-basics">Learn Docker's part</a></div><div><h3>Helm describes</h3><p>It fills your manifests with the right values for each environment, and keeps a history of releases.</p><a href="#helm-why">Learn Helm's part</a></div><div><h3>Kubernetes runs</h3><p>It places containers on machines, connects them, replaces the ones that fail and rolls out new versions.</p><a href="#why-orchestration">Learn why it exists</a></div></div></section>
  <footer><p>Written for Kubernetes v1.38 and Helm 4. The terminal is a simulation: it copies the behaviour you need for learning, and nothing in it reaches a real machine.</p><p>${USER ? `Signed in as ${esc(USER)}. Your progress is saved to your account.` : 'You are a guest, so your progress is tied to this browser. <a href="#account">Create an account</a> to keep it and use it on other devices.'} ${n || started ? '<button class="btn" id="reset">Reset progress</button>' : ''}</p><p>An independent learning project, not affiliated with KodeKloud, the CNCF, Docker or Helm.</p></footer>`;
  heroCluster(); const r = $('#reset'); if (r) r.onclick = () => { if (r.dataset.sure) push('/progress', 'DELETE').then(() => { if (stopView) stopView(); home(); }); else { r.dataset.sure = 1; r.textContent = 'Click again to erase all progress'; } };
}
function heroCluster() { // a real Sim instance, driven by clicks
  const sim = new Sim({ setup: ['kubectl create deployment web --image=nginx:1.29 --replicas=6'] }), box = $('#hero-nodes'), say = $('#say'); let known = new Set(sim.pods().map(p => p.metadata.name)), sig = '';
  const dep = () => sim.get('Deployment', 'web'), draw = force => {
    sim.reconcile(); const pods = sim.pods(), fresh = pods.filter(p => !known.has(p.metadata.name)); known = new Set(pods.map(p => p.metadata.name)); const ready = pods.filter(p => sim.ready(p)).length; $('#reps').textContent = `${ready}/${dep().spec.replicas} ready`;
    const ns = sim.list('Node').slice(1), s = JSON.stringify([ns.map(n => n._down), pods.map(p => [p.metadata.name, p.spec.nodeName, podClass(sim, p)])]); if (s === sig && !force) return fresh; sig = s; const f = document.activeElement && document.activeElement.dataset.key;
    box.innerHTML = ns.map(n => { const nm = n.metadata.name; return `<div class="node ${n._down ? 'down' : ''}"><header>${nm}<button data-key="${nm}" data-node="${nm}">${n._down ? 'Start' : 'Stop'}</button></header><div class="pods">${pods.filter(p => p.spec.nodeName === nm).map(p => `<button class="pd ${podClass(sim, p)}" data-key="${p.metadata.name}" data-pod="${p.metadata.name}" aria-label="Delete pod ${p.metadata.name}">${p.metadata.name.split('-').pop()}</button>`).join('')}</div></div>`; }).join('') + (pods.some(p => !p.spec.nodeName) ? `<div class="node down"><header>Pending</header><div class="pods">${pods.filter(p => !p.spec.nodeName).map(p => `<span class="pd w">${p.metadata.name.split('-').pop()}</span>`).join('')}</div></div>` : ''); if (f) { const b = box.querySelector(`[data-key="${f}"]`); if (b) b.focus(); } return fresh; };
  box.onclick = e => { const b = e.target.closest('button'); if (!b) return; const want = dep().spec.replicas;
    if (b.dataset.pod) { const p = sim.get('Pod', b.dataset.pod); sim.remove(p); const f = draw()[0]; say.textContent = `$ kubectl delete pod …${b.dataset.pod.split('-').pop()}\nThe ReplicaSet counts ${want - 1} of ${want}, so it creates ${f ? f.metadata.name.split('-').pop() : 'a new pod'}${f && f.spec.nodeName ? ' on ' + f.spec.nodeName : ''}.`; }
    else { const n = sim.get('Node', b.dataset.node); n._down = !n._down; if (n._down) sim.pods().filter(p => p.spec.nodeName === n.metadata.name).forEach(p => sim.remove(p)); draw(); const pend = sim.pods().filter(p => !p.spec.nodeName).length; say.textContent = n._down ? (pend ? `No node is left. ${pend} pods wait as Pending until one returns.` : `${n.metadata.name} is down, so its pods are recreated on the other node. (A real cluster waits about five minutes first.)`) : `${n.metadata.name} is back. Running pods are not moved, but new ones can use it.`; } };
  const scale = d => { const o = dep(); o.spec.replicas = Math.max(1, Math.min(12, o.spec.replicas + d)); draw(); say.textContent = `$ kubectl scale deployment web --replicas=${o.spec.replicas}\nThe desired state changed, and the cluster follows.`; }; $('#more').onclick = () => scale(1); $('#less').onclick = () => scale(-1); say.style.whiteSpace = 'pre-line'; say.textContent = '$ kubectl create deployment web --image=nginx:1.29 --replicas=6\nSix copies are wanted. Try to break that.'; draw(true); const t = setInterval(draw, 400); stopView = () => clearInterval(t);
}

/* ---------- lesson ---------- */
const failed = (el, e) => { el.innerHTML = `<p>${esc(e.message)}</p><button class="btn pri">Try again</button>`; el.querySelector('button').onclick = () => route(); };
async function lesson(l, tab) {
  const i = LESSONS.indexOf(l), prev = LESSONS[i - 1], next = LESSONS[i + 1], lab = LABS[l.id], tabs = [['', 'Lesson'], ['cmd-', 'Commands'], ['quiz-', `Quiz${P.quiz[l.id] !== undefined ? ` ${P.quiz[l.id]}%` : ''}`]].concat(lab ? [['lab-', 'Lab']] : []);
  main.innerHTML = `<article class="less"><p class="crumb">${esc(l.mod.title)}, lesson ${l.mod.lessons.indexOf(l) + 1} of ${l.mod.lessons.length}, about ${l.mins} minutes</p><h1>${esc(l.title)}</h1><nav class="tabs" aria-label="Parts of this lesson">${tabs.map(t => `<a href="#${t[0] + l.id}" ${t[0] === tab ? 'class="on" aria-current="page"' : ''}>${t[1]}</a>`).join('')}</nav><div id="part"><p>Loading…</p></div><div class="end"><span class="row">${prev ? `<a class="btn" href="#${prev.id}">Previous</a>` : ''}</span><span class="row"><button class="btn" id="mark"></button>${next ? `<a class="btn pri" href="#${next.id}">Next: ${esc(next.title)}</a>` : '<a class="btn pri" href="#exam">Take the exam</a>'}</span></div></article>`;
  const part = $('#part'), mark = $('#mark'), fresh = () => { if (!part.isConnected) return; drawSide(l); mark.textContent = isDone(l) ? 'Done. Undo?' : 'Mark as done'; }; fresh();
  mark.onclick = () => { mark.disabled = true; push(`/lessons/${l.id}/done`, 'PUT', { done: !isDone(l) }).then(() => { mark.disabled = false; fresh(); }); };
  if (P.last !== l.id) push(`/lessons/${l.id}/opened`, 'PUT').then(fresh);
  let d; try { d = await load(l); } catch (e) { return failed(part, e); } if (!part.isConnected) return;
  if (tab === 'cmd-') part.innerHTML = cmdList(d.commands);
  else if (tab === 'quiz-') quiz(part, d.quiz, { submit: a => send(`/lessons/${l.id}/quiz`, 'POST', { answers: a }), done: fresh, next: next && `#${next.id}`, lab: lab && `#lab-${l.id}` });
  else { part.className = 'md'; part.innerHTML = md(d.body) + `<div class="row" style="margin-top:34px"><a class="btn pri" href="#quiz-${l.id}">Take the quiz</a>${lab ? `<a class="btn" href="#lab-${l.id}">Do the lab: ${esc(lab.title)}</a>` : ''}</div>`; mountDiagrams(part); }
}

/* ---------- quiz: the server grades every answer, the page never holds the solutions ---------- */
const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [a[i], a[j]] = [a[j], a[i]]; } return a; };
const optButtons = os => os.map((o, k) => `<button class="opt" data-k="${'ABCD'[k]}" data-i="${k}"><span>${inline(o)}</span></button>`).join('');
function quiz(el, src, o) { // src: [{id, q, options}]. pick is an index into the options as the server sent them
  const qs = src.map(q => ({ q, order: shuffle([0, 1, 2, 3]), pick: null, res: null })); let i = 0;
  const pips = () => `<div class="pips" aria-hidden="true">${qs.map((x, k) => `<i class="${k === i ? 'now' : x.pick === null ? '' : o.exam ? 'now' : x.res && x.res.correct ? 'y' : 'n'}" ${o.exam && k !== i && x.pick !== null ? 'style="opacity:.5"' : ''}></i>`).join('')}</div>`;
  const show = focus => { const x = qs[i]; el.innerHTML = `<div class="quiz">${pips()}<h2 tabindex="-1">${inline(x.q.q)}</h2>${optButtons(x.order.map(k => x.q.options[k]))}<div id="fb" aria-live="polite"></div><div class="row"><span class="crumb" style="margin:0 auto 0 0">Question ${i + 1} of ${qs.length}</span>${o.exam && i ? '<button class="btn" id="qp">Back</button>' : ''}<button class="btn pri" id="qn" ${x.pick === null ? 'disabled' : ''}>${i === qs.length - 1 ? 'See the result' : 'Next question'}</button></div></div>`;
    const btns = [...el.querySelectorAll('.opt')], nextB = el.querySelector('#qn'), fb = el.querySelector('#fb'), back = el.querySelector('#qp'); if (o.exam && x.pick !== null) btns[x.order.indexOf(x.pick)].classList.add('sel');
    btns.forEach((b, k) => { b.onclick = async () => { x.pick = x.order[k];
      if (o.exam) { btns.forEach(z => z.classList.toggle('sel', z === b)); nextB.disabled = false; return; }
      btns.forEach(z => { z.disabled = true; }); b.classList.add('sel');
      try { x.res = await api('/quiz/check', 'POST', { question: x.q.id, choice: x.pick }); } catch (e) { x.pick = null; b.classList.remove('sel'); btns.forEach(z => { z.disabled = false; }); fb.innerHTML = `<div class="why">${esc(e.message)}</div>`; return; }
      b.classList.remove('sel'); b.classList.add('n'); const good = btns[x.order.indexOf(x.res.answer)]; good.classList.remove('n'); good.classList.add('y');
      fb.innerHTML = `<div class="why"><b class="${x.res.correct ? 'good' : 'badt'}">${x.res.correct ? 'Correct' : 'Not quite'}</b>${inline(x.res.why)}</div>`; nextB.disabled = false; nextB.focus(); }; });
    nextB.onclick = () => { if (i < qs.length - 1) { i++; show(true); } else end(nextB, fb); }; if (back) back.onclick = () => { i--; show(true); }; if (focus) el.querySelector('h2').focus(); };
  const end = async (b, fb) => { b.disabled = true; let r; try { r = await o.submit(Object.fromEntries(qs.map(x => [x.q.id, x.pick]))); } catch (e) { fb.innerHTML = `<div class="why">${esc(e.message)}</div>`; b.disabled = false; return; } P = r.progress; if (o.done) o.done();
    el.innerHTML = `<div class="quiz"><p class="score">${r.right}/${r.total}</p><h2 tabindex="-1">${r.passed ? r.percent === 100 ? 'All correct' : 'Passed' : 'Not passed yet. You need 70%'}</h2>${o.extra ? o.extra(r) : ''}${r.review.length ? `<h3>Review these</h3>${r.review.map(x => `<div class="rev"><b>${inline(x.q)}</b><p class="good">${inline(x.answer)}</p><p>${inline(x.why)}</p></div>`).join('')}` : ''}<div class="row" style="margin-top:18px"><button class="btn" id="again">Try again</button>${o.lab ? `<a class="btn pri" href="${o.lab}">Do the lab</a>` : o.next ? `<a class="btn pri" href="${o.next}">Next lesson</a>` : ''}</div></div>`; el.querySelector('h2').focus(); el.querySelector('#again').onclick = () => o.again ? o.again() : quiz(el, src, o); };
  show();
}
const day = s => new Date(s * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const examTable = () => P.exams.length ? `<h2>Your last results</h2><div class="scroll"><table><thead><tr><th>Date</th><th>Score</th></tr></thead><tbody>${P.exams.map(x => `<tr><td>${day(x.taken)}</td><td>${x.score} of ${x.total}</td></tr>`).join('')}</tbody></table></div>` : '';
function exam() {
  main.innerHTML = `<div class="page"><h1>Practice exam</h1><div id="ex"><p>24 questions, two from each module, chosen at random. Answers are shown at the end, and 70% is a pass.</p><button class="btn pri" id="go">Start the exam</button>${examTable()}</div></div>`; const el = $('#ex');
  $('#go').onclick = async () => { try { quiz(el, await api('/exam'), { exam: true, submit: a => send('/exam', 'POST', { answers: a }), again: exam, extra: r => `<div class="scroll"><table><thead><tr><th>Module</th><th>Score</th></tr></thead><tbody>${Object.entries(r.modules).map(([m, s]) => `<tr><td>${esc(m)}</td><td>${s[0]} of ${s[1]}</td></tr>`).join('')}</tbody></table></div>` }); } catch (e) { toast(e.message); } };
}

/* ---------- account ---------- */
function account() {
  if (USER) {
    main.innerHTML = `<div class="page form"><h1>${esc(USER)}</h1><p>${count(LESSONS)} of ${LESSONS.length} lessons done. Your progress is saved to this account.</p><button class="btn pri" id="out">Sign out</button>${examTable()}<h2>Delete this account</h2><p>This removes the account and all its progress for good.</p><form id="del"><label for="delpw">Password<input id="delpw" type="password" autocomplete="current-password" required></label><p class="msg" role="alert"></p><button class="btn">Delete my account</button></form></div>`;
    $('#out').onclick = () => send('/logout', 'POST').then(() => { setMe({ username: null }); location.hash = 'home'; }).catch(e => toast(e.message));
    $('#del').onsubmit = e => { e.preventDefault(); send('/account/delete', 'POST', { password: $('#delpw').value }).then(() => { setMe({ username: null }); location.hash = 'home'; toast('Your account was deleted.'); }).catch(x => { $('#del .msg').textContent = x.message; }); }; return;
  }
  const draw = up => {
    main.innerHTML = `<div class="page form"><h1>${up ? 'Create an account' : 'Sign in'}</h1><p>${up ? 'Keep your progress and continue on any device. What you did as a guest comes with you.' : 'Continue where you stopped.'}</p><form id="auth"><label for="user">Username<input id="user" name="username" autocomplete="username" autocapitalize="off" spellcheck="false" required minlength="3" maxlength="30" pattern="[A-Za-z0-9_.\\-]+" title="Letters, numbers, dot, dash and underscore"></label><label for="pw">Password<input id="pw" name="password" type="password" autocomplete="${up ? 'new-password' : 'current-password'}" required minlength="8" maxlength="200"></label>${up ? '<small>At least 8 characters. There is no email reset, so keep it in a password manager.</small>' : ''}<p class="msg" role="alert"></p><button class="btn pri">${up ? 'Create account' : 'Sign in'}</button></form><p>${up ? 'Already have an account?' : 'New here?'} <button class="link" id="swap">${up ? 'Sign in' : 'Create an account'}</button></p></div>`;
    $('#swap').onclick = () => draw(!up); $('#auth').onsubmit = e => { e.preventDefault(); const b = $('#auth .btn'); b.disabled = true; send(up ? '/signup' : '/login', 'POST', { username: $('#user').value.trim(), password: $('#pw').value }).then(m => { setMe(m); location.hash = 'home'; }).catch(x => { b.disabled = false; $('#auth .msg').textContent = x.message; }); };
  }; draw(false);
}

/* ---------- labs ---------- */
function labView(l) {
  const lab = LABS[l.id], sim = new Sim(lab.opts), T = lab.tasks, ok = T.map(() => false); let i = 0; if (P.last !== l.id) push(`/lessons/${l.id}/opened`, 'PUT');
  main.innerHTML = `<div class="lab"><section class="task" aria-label="Task"></section><div id="term"></div></div>`; const el = $('.task'), term = mountTerm($('#term'), sim, { onRun: () => { const r = $('#res'); if (r && r.classList.contains('n')) { r.className = ''; r.textContent = ''; } } }); const orders = T.map(t => t.o ? shuffle(t.o) : null);
  const win = () => { if (ok[i]) return; ok[i] = true; push(`/lessons/${l.id}/lab`, 'PUT', { tasks: [i], complete: ok.every(Boolean) }); };
  const draw = () => { const t = T[i], sol = () => typeof t.sol === 'function' ? t.sol(sim) : t.sol;
    el.innerHTML = `<a class="back" href="#${l.id}">Back to the lesson</a><h1>${esc(lab.title)}</h1><p class="intro">${inline(lab.intro)}</p><div class="pips" aria-hidden="true">${T.map((x, k) => `<i class="${k === i ? 'now' : ok[k] ? 'y' : ''}"></i>`).join('')}</div><h2>${i + 1}. ${inline(t.t)}</h2>${t.o ? optButtons(orders[i]) : `<div class="btns"><button class="btn pri" id="chk">Check</button><button class="btn" id="hint">Hint</button><button class="btn" id="sol">Solution</button></div>`}<div id="help"></div><div id="res" role="status"></div><div class="end"><button class="btn" id="lp" ${i ? '' : 'disabled'}>Back</button><button class="btn" id="ln">${i < T.length - 1 ? 'Next task' : 'Finish'}</button></div>`;
    const res = (y, m) => { const r = $('#res'); r.className = 'res ' + (y ? 'y' : 'n'); r.textContent = m; if (y) { win(); $('#ln').classList.add('pri'); el.querySelectorAll('.pips i')[i].className = 'y'; } }; if (ok[i]) res(true, 'Done.');
    if (t.o) el.querySelectorAll('.opt').forEach((b, k) => { if (ok[i] && orders[i][k] === t.o[t.a]) b.classList.add('y'); b.onclick = () => { const y = orders[i][k] === t.o[t.a]; el.querySelectorAll('.opt').forEach(x => x.classList.remove('n')); b.classList.add(y ? 'y' : 'n'); res(y, y ? 'Correct. ' + t.why : 'Not that one. Look in the cluster and try again.'); }; });
    else { $('#chk').onclick = () => { let y = false; try { sim.reconcile(); y = !!t.check(sim); } catch (e) { y = false; } res(y, y ? 'Correct.' : 'Not there yet. If something is still starting, wait a few seconds and check again.'); if (y) $('#ln').focus(); }; $('#hint').onclick = () => { $('#help').innerHTML = `<div class="why">${inline(t.hint)}</div>`; }; $('#sol').onclick = () => { const s = sol(); $('#help').innerHTML = codeBlock(s, '') + '<button class="btn" id="use">Put it in the terminal</button>'; $('#use').onclick = () => term.put(s); }; }
    $('#lp').onclick = () => { i--; draw(); }; $('#ln').onclick = () => { if (i < T.length - 1) { i++; draw(); } else finish(); }; };
  const finish = () => { const n = LESSONS[LESSONS.indexOf(l) + 1], left = ok.filter(x => !x).length; el.innerHTML = `<a class="back" href="#${l.id}">Back to the lesson</a><h1>${left ? `${left} ${left > 1 ? 'tasks' : 'task'} left` : 'Lab complete'}</h1><p>${left ? 'Go back and finish them, or move on and return later.' : 'You solved every task. The cluster is still running, so keep experimenting if you like.'}</p><div class="btns">${left ? '<button class="btn pri" id="first">Go to the first open task</button>' : ''}<button class="btn" id="redo">Start again</button>${n ? `<a class="btn ${left ? '' : 'pri'}" href="#${n.id}">Next: ${esc(n.title)}</a>` : ''}</div>`; if (left) $('#first').onclick = () => { i = ok.indexOf(false); draw(); }; $('#redo').onclick = () => { term.stop(); labView(l); }; };
  draw(); if (innerWidth > 820) term.focus(); stopView = () => term.stop();
}
function playground() {
  const sim = new Sim(); main.innerHTML = '<div class="play" id="term"></div>';
  const t = mountTerm($('#term'), sim, { hello: 'Your own cluster: one control plane node and two workers. Docker and Helm are here too.\nTry: kubectl create deployment web --image=nginx:1.29 --replicas=3\nType help for everything this terminal supports. Reload the page for a clean cluster.' }); if (innerWidth > 820) t.focus(); stopView = () => t.stop();
}
const labs = () => { main.innerHTML = `<div class="page"><h1>Labs</h1><p>Each lab gives you a fresh simulated cluster, some with faults built in, and checks your work.</p>${COURSE.map(m => { const ls = m.lessons.filter(l => LABS[l.id]); return ls.length ? `<h2>${esc(m.title)}</h2><div class="lablist">${ls.map(l => { const n = LABS[l.id].tasks.length, d = labDone(l.id); return `<a href="#lab-${l.id}"><i class="dot ${d >= n ? 'y' : ''}"></i><span><b>${esc(LABS[l.id].title)}</b><small>${inline(LABS[l.id].intro)}</small></span><span class="tag">${d ? `${d}/${n}` : `${n} tasks`}</span></a>`; }).join('')}</div>` : ''; }).join('')}</div>`; };
async function commands() {
  main.innerHTML = `<div class="page"><h1>Command reference</h1><p>Every command from the course, by topic.</p><input class="filter" id="filter" type="search" placeholder="Filter, for example: rollout, logs, helm" aria-label="Filter commands"><div id="list"><p>Loading…</p></div></div>`; const f = $('#filter'), list = $('#list'); let all; try { all = await api('/commands'); } catch (e) { return failed(list, e); }
  const draw = () => { const w = f.value.toLowerCase().split(/\s+/).filter(Boolean); list.innerHTML = all.map(l => { const c = l.commands.filter(x => w.every(y => (x.join(' ') + l.title).toLowerCase().includes(y))); return c.length ? `<h2><a href="#${l.lesson}">${esc(l.title)}</a></h2>${cmdList(c)}` : ''; }).join('') || '<p>No command matches. Try a shorter word.</p>'; }; f.oninput = draw; draw();
}

/* ---------- routing ---------- */
const VIEWS = { home, labs, commands, playground, exam, account };
function route() {
  if (stopView) { stopView(); stopView = null; } const h = location.hash.slice(1) || 'home', m = /^(cmd-|quiz-|lab-)?(.+)$/.exec(h), l = byId[h] || (m[1] && byId[m[2]]), tab = byId[h] ? '' : m[1]; body.className = ''; $('#menu').setAttribute('aria-expanded', 'false'); $('#hits').hidden = true;
  const nav = l ? tab === 'lab-' ? 'labs' : 'home' : VIEWS[h] ? h : 'home'; document.querySelectorAll('#nav a').forEach(a => a.classList.toggle('on', a.hash === '#' + nav)); drawSide(l);
  if (l && tab === 'lab-' && LABS[l.id]) { body.className = 'lab-on'; labView(l); } else if (l) { body.className = 'lesson-on'; lesson(l, tab === 'lab-' ? '' : tab); } else (VIEWS[h] || home)();
  scrollTo(0, 0);
}
addEventListener('hashchange', () => { route(); main.focus({ preventScroll: true }); });
$('#menu').onclick = () => { const o = body.classList.toggle('side-open'); $('#menu').setAttribute('aria-expanded', o); }; $('#shade').onclick = () => { body.classList.remove('side-open'); $('#menu').setAttribute('aria-expanded', 'false'); };
side.addEventListener('click', e => { if (e.target.closest('a')) body.classList.remove('side-open'); });
document.addEventListener('click', e => { const b = e.target.closest('[data-copy]'); if (b) { const t = b.dataset.copy || b.parentElement.querySelector('pre').textContent, was = b.textContent; const say = m => { b.textContent = m; setTimeout(() => { b.textContent = was === 'Copied' ? 'Copy' : was; }, 1400); }; (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => say('Copied'), () => say('Select and copy')); } if (!e.target.closest('.find')) $('#hits').hidden = true; });
/* results belong to one version of the text (typed). Enter opens the first result, and waits for it if the search is still running */
let typed = 0, shown = 0, enter = 0;
const openHit = () => { const a = $('#hits a'); enter = 0; if (!a) return; location.hash = a.hash; $('#find').value = ''; $('#hits').hidden = true; typed++; };
$('#find').oninput = e => {
  const v = e.target.value.trim(), box = $('#hits'), n = ++typed; enter = 0; if (!v) { box.hidden = true; return; }
  setTimeout(async () => {
    if (n !== typed) return; let html; try { const r = await api('/search?q=' + encodeURIComponent(v.slice(0, 100))); html = r.map(l => `<a href="#${l.id}">${esc(l.title)}<small>${esc(l.module)}</small></a>`).join('') || '<p>Nothing found. Try one word, such as probe or ingress.</p>'; } catch (x) { html = `<p>${esc(x.message)}</p>`; }
    if (n !== typed) return; box.innerHTML = html; box.hidden = false; shown = n; if (enter === n) openHit();
  }, 150);
};
$('#find').onkeydown = e => { if (e.key === 'Enter' && e.target.value.trim()) { if (shown === typed) openHit(); else enter = typed; } if (e.key === 'Escape') { $('#hits').hidden = true; enter = 0; } };
route();
})();
