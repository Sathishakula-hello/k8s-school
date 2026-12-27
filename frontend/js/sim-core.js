/* Simulated cluster: object store, scheduler, controllers, pod status, networking.
   Pure logic, no DOM, so it can be tested in Node. Commands live in sim-kubectl.js and sim-tools.js. */
(function (root) {
'use strict';
const yaml = root.jsyaml || (typeof require !== 'undefined' ? require('../vendor/js-yaml.js') : null);

const KINDS = {
  Pod: ['pods', 'po', true, 'v1'], Service: ['services', 'svc', true, 'v1'], ConfigMap: ['configmaps', 'cm', true, 'v1'],
  Secret: ['secrets', '', true, 'v1'], Namespace: ['namespaces', 'ns', false, 'v1'], Node: ['nodes', 'no', false, 'v1'],
  ServiceAccount: ['serviceaccounts', 'sa', true, 'v1'], PersistentVolume: ['persistentvolumes', 'pv', false, 'v1'],
  PersistentVolumeClaim: ['persistentvolumeclaims', 'pvc', true, 'v1'], ResourceQuota: ['resourcequotas', 'quota', true, 'v1'],
  LimitRange: ['limitranges', 'limits', true, 'v1'], Endpoints: ['endpoints', 'ep', true, 'v1'], Event: ['events', 'ev', true, 'v1'],
  Deployment: ['deployments', 'deploy', true, 'apps/v1'], ReplicaSet: ['replicasets', 'rs', true, 'apps/v1'],
  DaemonSet: ['daemonsets', 'ds', true, 'apps/v1'], StatefulSet: ['statefulsets', 'sts', true, 'apps/v1'],
  Job: ['jobs', '', true, 'batch/v1'], CronJob: ['cronjobs', 'cj', true, 'batch/v1'],
  Ingress: ['ingresses', 'ing', true, 'networking.k8s.io/v1'], NetworkPolicy: ['networkpolicies', 'netpol', true, 'networking.k8s.io/v1'],
  Role: ['roles', '', true, 'rbac.authorization.k8s.io/v1'], RoleBinding: ['rolebindings', '', true, 'rbac.authorization.k8s.io/v1'],
  ClusterRole: ['clusterroles', '', false, 'rbac.authorization.k8s.io/v1'], ClusterRoleBinding: ['clusterrolebindings', '', false, 'rbac.authorization.k8s.io/v1'],
  HorizontalPodAutoscaler: ['horizontalpodautoscalers', 'hpa', true, 'autoscaling/v2'], StorageClass: ['storageclasses', 'sc', false, 'storage.k8s.io/v1'],
  PodDisruptionBudget: ['poddisruptionbudgets', 'pdb', true, 'policy/v1'],
};
const kindOf = w => {
  w = String(w).toLowerCase().split('.')[0];
  if (w === 'endpointslices' || w === 'endpointslice') return 'Endpoints';
  return Object.keys(KINDS).find(k => k.toLowerCase() === w || KINDS[k][0] === w || (KINDS[k][1] && KINDS[k][1] === w));
};

// image name -> port it listens on (0 = exits straight away without a command)
const IMAGES = { nginx: 80, httpd: 80, redis: 6379, postgres: 5432, mysql: 3306, mongo: 27017, busybox: 0, alpine: 0, ubuntu: 0, debian: 0, python: 0, node: 0, golang: 0, perl: 0,
  'curlimages/curl': 0, 'polinux/stress': 0, 'ghcr.io/stefanprodan/podinfo': 9898, 'registry.k8s.io/pause': 1, 'nginxinc/nginx-unprivileged': 8080 };
const NEEDS_ENV = { postgres: ['POSTGRES_PASSWORD', 'Error: Database is uninitialized and superuser password is not specified.\n       You must specify POSTGRES_PASSWORD to a non-empty value for the superuser.'],
  mysql: ['MYSQL_ROOT_PASSWORD', '[ERROR] [Entrypoint]: Database is uninitialized and password option is not specified\n    You need to specify one of the following as an environment variable:\n    - MYSQL_ROOT_PASSWORD'] };

const clone = o => o === undefined ? undefined : JSON.parse(JSON.stringify(o));
const hash = s => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return h; };
const ALPHA = 'bcdfghjklmnpqrstvwxz2456789';
const word = (n, len) => { let s = ''; for (let i = 0; i < len; i++) { s += ALPHA[n % ALPHA.length]; n = Math.floor(n / ALPHA.length) + 7919 * (i + 1); } return s; };
const splitImage = im => { const i = im.lastIndexOf(':'); return i > im.lastIndexOf('/') ? [im.slice(0, i), im.slice(i + 1)] : [im, 'latest']; };
const milli = q => q === undefined ? 0 : /m$/.test(q) ? parseFloat(q) : parseFloat(q) * 1000;
const bytes = q => { const m = /^([\d.]+)\s*([KMGT]?i?)B?$/i.exec(String(q || 0)); if (!m) return 0; const u = m[2].toLowerCase(), p = ' kmgt'.indexOf(u[0] || ' '); return m[1] * Math.pow(u[1] === 'i' ? 1024 : 1000, p); };
const matches = (sel, labels) => {
  if (!sel) return false; labels = labels || {};
  const ml = sel.matchLabels || sel.matchExpressions ? sel.matchLabels || {} : sel;
  if (!Object.entries(ml).every(([k, v]) => String(labels[k]) === String(v))) return false;
  return (sel.matchExpressions || []).every(e => { const v = labels[e.key], has = v !== undefined;
    return e.operator === 'In' ? has && e.values.map(String).includes(String(v)) : e.operator === 'NotIn' ? !has || !e.values.map(String).includes(String(v)) : e.operator === 'Exists' ? has : !has; });
};
const age = ms => { const s = Math.max(0, Math.floor(ms / 1000)); if (s < 120) return s + 's'; const m = Math.floor(s / 60); if (m < 120) return m + 'm'; const h = Math.floor(m / 60); return h < 48 ? h + 'h' : Math.floor(h / 24) + 'd'; };

class SimError extends Error {}

class Sim {
  constructor(opts = {}) {
    this.opts = opts; this.offset = 0; this.seq = 1; this.objs = []; this.hist = [];
    this.host = 'controlplane'; this.ns = 'default'; this.installed = false; this.joined = {}; this.kubeconfig = false; this.cni = false; this.mode = opts.mode || 'cluster';
    this.docker = { images: [], containers: [], volumes: [], networks: ['bridge', 'host', 'none'], pushed: [], loaded: [] };
    this.helm = { repos: {}, releases: [] };
    this.files = {}; this.kindClusters = []; this.editing = null;
    if (this.mode === 'cluster') { this.boot(['controlplane', 'node01', 'node02']); this.offset = 0; }
    for (const [f, t] of Object.entries(opts.files || {})) this.files[f] = t;
    if (opts.setup) for (const c of [].concat(opts.setup)) typeof c === 'string' ? this.run(c) : c(this);
    this.settle(20); this.hist = [];
  }
  now() { return Date.now() + this.offset; }
  skip(ms) { this.offset += ms; this.reconcile(); }
  settle(sec) { for (let i = 0; i < sec; i++) this.skip(1000); }

  /* ---------- bootstrapping ---------- */
  boot(names, opts = {}) {
    this.installed = true; this.kubeconfig = true; this.cni = opts.cni !== false;
    for (const n of ['default', 'kube-system', 'kube-public', 'kube-node-lease']) this.put({ kind: 'Namespace', metadata: { name: n, labels: { 'kubernetes.io/metadata.name': n } } });
    names.forEach((n, i) => this.addNode(n, i === 0));
    this.put({ kind: 'StorageClass', metadata: { name: 'standard', annotations: { 'storageclass.kubernetes.io/is-default-class': 'true' } }, provisioner: 'rancher.io/local-path', reclaimPolicy: 'Delete', volumeBindingMode: 'Immediate' });
    this.put({ kind: 'ClusterRole', metadata: { name: 'cluster-admin' }, rules: [{ apiGroups: ['*'], resources: ['*'], verbs: ['*'] }] });
    this.put({ kind: 'ClusterRole', metadata: { name: 'view' }, rules: [{ apiGroups: ['*'], resources: ['pods', 'services', 'deployments', 'configmaps'], verbs: ['get', 'list', 'watch'] }] });
    this.put({ kind: 'Deployment', metadata: { name: 'coredns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { replicas: 2, selector: { matchLabels: { 'k8s-app': 'kube-dns' } }, template: { metadata: { labels: { 'k8s-app': 'kube-dns' } }, spec: { priorityClassName: 'system-cluster-critical', tolerations: [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }], containers: [{ name: 'coredns', image: 'registry.k8s.io/coredns/coredns:v1.14.2' }] } } } });
    this.put({ kind: 'Service', metadata: { name: 'kubernetes', namespace: 'default', labels: { component: 'apiserver' } }, spec: { type: 'ClusterIP', clusterIP: '10.96.0.1', ports: [{ name: 'https', port: 443, targetPort: 6443, protocol: 'TCP' }] } });
    this.put({ kind: 'Service', metadata: { name: 'kube-dns', namespace: 'kube-system', labels: { 'k8s-app': 'kube-dns' } }, spec: { type: 'ClusterIP', clusterIP: '10.96.0.10', selector: { 'k8s-app': 'kube-dns' }, ports: [{ name: 'dns', port: 53, targetPort: 53, protocol: 'UDP' }] } });
    const ds = (name, image) => this.put({ kind: 'DaemonSet', metadata: { name, namespace: 'kube-system' }, spec: { selector: { matchLabels: { 'k8s-app': name } }, template: { metadata: { labels: { 'k8s-app': name } }, spec: { hostNetwork: true, tolerations: [{ operator: 'Exists' }], containers: [{ name, image }] } } } });
    ds('kube-proxy', 'registry.k8s.io/kube-proxy:v1.38.0'); if (this.cni) ds('calico-node', 'quay.io/calico/node:v3.33.1');
    this.reconcile();
  }
  addNode(name, cp) {
    const i = this.list('Node').length;
    const labels = { 'kubernetes.io/hostname': name, 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' }; if (cp) labels['node-role.kubernetes.io/control-plane'] = '';
    this.put({ kind: 'Node', metadata: { name, labels }, spec: { podCIDR: `10.244.${i}.0/24`, taints: cp ? [{ key: 'node-role.kubernetes.io/control-plane', effect: 'NoSchedule' }] : [] }, _ip: `172.18.0.${i + 2}`, _cpu: 2000, _mem: 4 * 1024 ** 3 });
    if (cp) for (const c of ['etcd', 'kube-apiserver', 'kube-controller-manager', 'kube-scheduler']) this.put({ kind: 'Pod', metadata: { name: `${c}-${name}`, namespace: 'kube-system', labels: { component: c, tier: 'control-plane' } }, spec: { nodeName: name, hostNetwork: true, containers: [{ name: c, image: `registry.k8s.io/${c}:${c === 'etcd' ? '3.6.6-0' : 'v1.38.0'}` }] }, _static: true, _at: this.now() });
  }
  nodeReady(n) { return this.cni && !n._down; }

  /* ---------- object store ---------- */
  list(kind, ns) { return this.objs.filter(o => o.kind === kind && (!ns || !KINDS[kind][2] || o.metadata.namespace === ns)); }
  get(kind, name, ns) { return this.objs.find(o => o.kind === kind && o.metadata.name === name && (!KINDS[kind][2] || o.metadata.namespace === (ns || 'default'))); }
  put(o) {
    const [, , nsd, api] = KINDS[o.kind]; const m = o.metadata;
    if (nsd) { m.namespace = m.namespace || this.ns; if (!this.get('Namespace', m.namespace)) throw new SimError(`Error from server (NotFound): namespaces "${m.namespace}" not found`); } else delete m.namespace;
    o.apiVersion = o.apiVersion || api; m._t = this.now(); m.uid = 'u' + this.seq++;
    this.admit(o); this.objs.push(o);
    if (o.kind === 'Namespace') { m.labels = Object.assign({ 'kubernetes.io/metadata.name': m.name }, m.labels); this.put({ kind: 'ServiceAccount', metadata: { name: 'default', namespace: m.name } }); this.put({ kind: 'ConfigMap', metadata: { name: 'kube-root-ca.crt', namespace: m.name }, data: { 'ca.crt': '-----BEGIN CERTIFICATE-----…' } }); }
    return o;
  }
  /* defaulting and validation, the parts a learner meets */
  admit(o) {
    const s = o.spec = o.spec || (['ConfigMap', 'Secret', 'Role', 'ClusterRole', 'RoleBinding', 'ClusterRoleBinding', 'ServiceAccount', 'StorageClass', 'Namespace'].includes(o.kind) ? undefined : {});
    const bad = (path, msg) => { throw new SimError(`The ${o.kind} "${o.metadata.name}" is invalid: ${path}: ${msg}`); };
    if (!/^[a-z0-9]([-a-z0-9.:]*[a-z0-9])?$/.test(o.metadata.name || '')) bad('metadata.name', `Invalid value: "${o.metadata.name}": a lowercase RFC 1123 subdomain must consist of lower case alphanumeric characters, '-' or '.'`);
    const podSpec = (p, path) => { if (!p || !Array.isArray(p.containers) || !p.containers.length) bad(path + '.containers', 'Required value'); p.containers.forEach((c, i) => { if (!c.name) bad(`${path}.containers[${i}].name`, 'Required value'); if (!c.image) bad(`${path}.containers[${i}].image`, 'Required value');
      const r = c.resources || {}; for (const k of ['cpu', 'memory']) { const f = k === 'cpu' ? milli : bytes; if (r.requests && r.limits && r.limits[k] && f(r.requests[k]) > f(r.limits[k])) bad(`${path}.containers[${i}].resources.requests`, `Invalid value: "${r.requests[k]}": must be less than or equal to ${k} limit of ${r.limits[k]}`); } }); };
    if (o.kind === 'Pod') { podSpec(s, 'spec'); s.restartPolicy = s.restartPolicy || 'Always'; s.serviceAccountName = s.serviceAccountName || 'default'; }
    if (['Deployment', 'ReplicaSet', 'DaemonSet', 'StatefulSet'].includes(o.kind)) {
      if (o.kind !== 'DaemonSet' && s.replicas === undefined) s.replicas = 1;
      if (!s.selector) bad('spec.selector', 'Required value'); if (!s.template) bad('spec.template', 'Required value'); podSpec(s.template.spec, 'spec.template.spec');
      if (!matches(s.selector, (s.template.metadata || {}).labels)) bad('spec.template.metadata.labels', `Invalid value: ${JSON.stringify((s.template.metadata || {}).labels || null)}: \`selector\` does not match template \`labels\``);
      if (o.kind === 'Deployment') s.strategy = s.strategy || { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' } };
    }
    if (o.kind === 'Job') { if (!s.template) bad('spec.template', 'Required value'); podSpec(s.template.spec, 'spec.template.spec'); if (!['Never', 'OnFailure'].includes(s.template.spec.restartPolicy)) bad('spec.template.spec.restartPolicy', 'Required value: valid values: "OnFailure", "Never"'); s.completions = s.completions || 1; s.parallelism = s.parallelism || 1; }
    if (o.kind === 'CronJob' && (!s.schedule || s.schedule.trim().split(/\s+/).length !== 5)) bad('spec.schedule', `Invalid value: "${s.schedule}": expected exactly 5 fields`);
    if (o.kind === 'Service') {
      s.type = s.type || 'ClusterIP'; if (!s.ports || !s.ports.length) bad('spec.ports', 'Required value');
      s.ports.forEach((p, i) => { p.protocol = p.protocol || 'TCP'; if (p.targetPort === undefined) p.targetPort = p.port; if (s.type !== 'ClusterIP') { if (p.nodePort && (p.nodePort < 30000 || p.nodePort > 32767)) bad(`spec.ports[${i}].nodePort`, `Invalid value: ${p.nodePort}: provided port is not in the valid range. The range of valid ports is 30000-32767`); p.nodePort = p.nodePort || 30000 + hash(o.metadata.name + p.port) % 2767; } else delete p.nodePort; });
      if (!s.clusterIP) { const h = hash(o.metadata.name + o.metadata.namespace); s.clusterIP = `10.${96 + h % 14}.${(h >> 8) % 250 + 1}.${(h >> 16) % 250 + 1}`; }
    }
    if (o.kind === 'Secret') { o.type = o.type || 'Opaque'; if (o.stringData) { o.data = o.data || {}; for (const k in o.stringData) o.data[k] = b64(String(o.stringData[k])); delete o.stringData; } }
  }
  apply(doc) {
    if (!doc || typeof doc !== 'object') throw new SimError('error: no objects passed to apply');
    if (!doc.kind) throw new SimError('error: error validating data: kind not set');
    if (!doc.apiVersion) throw new SimError('error: error validating data: apiVersion not set');
    if (!KINDS[doc.kind]) throw new SimError(`error: resource mapping not found for name: "${(doc.metadata || {}).name}": no matches for kind "${doc.kind}" in version "${doc.apiVersion}"`);
    if (doc.apiVersion !== KINDS[doc.kind][3] && !(doc.kind === 'HorizontalPodAutoscaler')) throw new SimError(`error: resource mapping not found: no matches for kind "${doc.kind}" in version "${doc.apiVersion}"\nensure CRDs are installed first`);
    if (!doc.metadata || !doc.metadata.name) throw new SimError('error: resource name may not be empty');
    doc = clone(doc); const ns = doc.metadata.namespace || this.ns, cur = this.get(doc.kind, doc.metadata.name, ns), ref = this.ref(doc);
    if (!cur) { doc.metadata.namespace = ns; this.put(doc); return `${ref} created`; }
    const before = JSON.stringify(this.clean(cur));
    const next = clone(cur); next.metadata.labels = doc.metadata.labels || cur.metadata.labels; next.metadata.annotations = Object.assign({}, cur.metadata.annotations, doc.metadata.annotations);
    if (!Object.keys(next.metadata.annotations).length) delete next.metadata.annotations;
    for (const k of ['spec', 'data', 'stringData', 'rules', 'subjects', 'roleRef']) if (doc[k]) next[k] = k === 'spec' ? Object.assign({}, cur.spec, doc.spec) : doc[k];
    if (doc.kind === 'Pod') { const strip = s => { const c = clone(s); delete c.nodeName; delete c.restartPolicy; delete c.serviceAccountName; c.containers.forEach(x => delete x.image); return JSON.stringify(c, Object.keys(flat(c)).sort()); }; if (strip(cur.spec) !== strip(Object.assign({}, cur.spec, doc.spec))) throw new SimError(`The Pod "${doc.metadata.name}" is invalid: spec: Forbidden: pod updates may not change fields other than \`spec.containers[*].image\`, \`spec.initContainers[*].image\`, \`spec.activeDeadlineSeconds\`, \`spec.tolerations\` (only additions to existing tolerations)\n(delete the pod and create it again, or use: kubectl replace --force -f FILE)`); }
    this.admit(next); if (JSON.stringify(this.clean(next)) === before) return `${ref} unchanged`;
    Object.assign(cur, next); return `${ref} configured`;
  }
  ref(o) { const api = KINDS[o.kind][3], g = api.includes('/') ? '.' + api.split('/')[0] : ''; return `${o.kind.toLowerCase()}${g}/${o.metadata.name}`; }
  remove(o) {
    this.objs = this.objs.filter(x => x !== o);
    if (o.kind === 'Namespace') this.objs = this.objs.filter(x => x.metadata.namespace !== o.metadata.name);
    for (const c of this.objs.filter(x => x._owner === o.metadata.uid)) this.remove(c);
  }
  clean(o) {
    const c = { apiVersion: o.apiVersion, kind: o.kind, metadata: {} };
    for (const k in o) if (k[0] !== '_' && !(k in c)) c[k] = clone(o[k]);
    for (const k in o.metadata) if (k[0] !== '_') c.metadata[k] = clone(o.metadata[k]);
    if (o.metadata._t) c.metadata.creationTimestamp = new Date(o.metadata._t).toISOString().replace(/\.\d+/, '');
    if (c.spec === undefined) delete c.spec;
    if (o.kind === 'Pod') { const st = this.podStatus(o); c.status = { phase: st.phase, podIP: o._podIP, hostIP: o.spec.nodeName ? (this.get('Node', o.spec.nodeName) || {})._ip : undefined, qosClass: this.qos(o), containerStatuses: st.containers.map(x => ({ name: x.name, ready: x.ready, restartCount: x.restarts, image: x.image })) }; }
    if (o.kind === 'Deployment') { const p = this.podsOf(o); c.status = { replicas: p.length, readyReplicas: p.filter(x => this.ready(x)).length }; }
    return c;
  }

  /* ---------- controllers ---------- */
  children(o, kind) { return this.objs.filter(x => x.kind === kind && x._owner === o.metadata.uid); }
  podsOf(o) { return o.kind === 'Deployment' ? this.children(o, 'ReplicaSet').flatMap(r => this.children(r, 'Pod')) : o.kind === 'CronJob' ? this.children(o, 'Job').flatMap(r => this.children(r, 'Pod')) : this.children(o, 'Pod'); }
  mkPod(owner, tpl, name, node) {
    const m = clone(tpl.metadata || {}); m.name = name || `${owner.metadata.name}-${word(hash(owner.metadata.uid + this.seq + 'p'), 5)}`; m.namespace = owner.metadata.namespace;
    const spec = clone(tpl.spec); if (node) spec.nodeName = node;
    const p = { kind: 'Pod', metadata: m, spec, _owner: owner.metadata.uid, _ownerRef: `${owner.kind}/${owner.metadata.name}` };
    this.put(p); if (node) { p._at = this.now(); this.giveIP(p); } return p;
  }
  giveIP(p) { const n = this.get('Node', p.spec.nodeName); const i = this.list('Node').indexOf(n); p._podIP = p.spec.hostNetwork ? n._ip : `10.244.${i}.${this.seq++ % 250 + 2}`; }
  scaleSet(rs, n) { // delete the pods that are not ready first, like the real controller
    let ps = this.children(rs, 'Pod'); while (ps.length < n) { this.mkPod(rs, rs.spec.template); ps = this.children(rs, 'Pod'); }
    if (ps.length > n) ps.sort((a, b) => this.ready(a) - this.ready(b) || b.metadata._t - a.metadata._t).slice(0, ps.length - n).forEach(p => this.remove(p));
  }
  reconcile() {
    if (!this.installed) return;
    for (const h of this.list('HorizontalPodAutoscaler')) { const d = this.get('Deployment', h.spec.scaleTargetRef.name, h.metadata.namespace); if (d && d.spec.replicas < (h.spec.minReplicas || 1)) d.spec.replicas = h.spec.minReplicas; if (d && d.spec.replicas > h.spec.maxReplicas) d.spec.replicas = h.spec.maxReplicas; }
    for (const d of this.list('Deployment')) this.rollDeployment(d);
    for (const r of this.list('ReplicaSet')) if (!r._owner) this.scaleSet(r, r.spec.replicas);
    for (const d of this.list('DaemonSet')) {
      const want = this.list('Node').filter(n => this.fits({ spec: Object.assign({}, d.spec.template.spec) }, n, true) === true).map(n => n.metadata.name), ps = this.children(d, 'Pod'), h = hash(JSON.stringify(d.spec.template));
      for (const p of ps) if (!want.includes(p.spec.nodeName) || p._h !== h) this.remove(p);
      for (const n of want) if (!this.children(d, 'Pod').some(p => p.spec.nodeName === n)) this.mkPod(d, d.spec.template, null, n)._h = h;
    }
    for (const s of this.list('StatefulSet')) {
      const ps = this.children(s, 'Pod'), h = hash(JSON.stringify(s.spec.template));
      for (const p of ps) if (+p.metadata.name.split('-').pop() >= s.spec.replicas) this.remove(p);
      for (let i = 0; i < s.spec.replicas; i++) {
        let p = this.get('Pod', `${s.metadata.name}-${i}`, s.metadata.namespace); if (p && p._h !== h && this.children(s, 'Pod').every(x => this.ready(x))) { this.remove(p); p = null; }
        if (!p) { const tpl = clone(s.spec.template); for (const v of s.spec.volumeClaimTemplates || []) { const n = `${v.metadata.name}-${s.metadata.name}-${i}`; if (!this.get('PersistentVolumeClaim', n, s.metadata.namespace)) this.put({ kind: 'PersistentVolumeClaim', metadata: { name: n, namespace: s.metadata.namespace }, spec: clone(v.spec) }); tpl.spec.volumes = (tpl.spec.volumes || []).concat({ name: v.metadata.name, persistentVolumeClaim: { claimName: n } }); } p = this.mkPod(s, tpl, `${s.metadata.name}-${i}`); p._h = h; }
        if (!this.ready(p)) break; // ordered start
      }
    }
    for (const c of this.list('CronJob')) { const every = /^\*\/(\d+)/.exec(c.spec.schedule), gap = (every ? +every[1] : /^\*/.test(c.spec.schedule) ? 1 : 0) * 6e4; const last = c._last || c.metadata._t; if (gap && !c.spec.suspend && this.now() - last >= gap) { c._last = this.now(); const j = { kind: 'Job', metadata: { name: `${c.metadata.name}-${Math.floor(this.now() / 6e4)}`, namespace: c.metadata.namespace }, spec: clone(c.spec.jobTemplate.spec), _owner: c.metadata.uid }; if (!this.get('Job', j.metadata.name, c.metadata.namespace)) this.put(j); const js = this.children(c, 'Job'); if (js.length > 3) this.remove(js[0]); } }
    for (const j of this.list('Job')) { const ps = this.children(j, 'Pod'), done = ps.filter(p => this.podStatus(p).phase === 'Succeeded').length, act = ps.filter(p => !['Succeeded', 'Failed'].includes(this.podStatus(p).phase)).length, failed = ps.length - done - act; if (done >= j.spec.completions && !j._done) j._done = this.now(); if (!j._done && failed <= (j.spec.backoffLimit ?? 6)) for (let i = act; i < Math.min(j.spec.parallelism, j.spec.completions - done); i++) this.mkPod(j, j.spec.template); }
    for (const c of this.list('PersistentVolumeClaim')) if (!c.spec.volumeName) this.bind(c);
    for (const p of this.list('Pod')) if (!p.spec.nodeName) this.schedule(p); else if (!p._at) { p._at = this.now(); this.giveIP(p); }
    for (const p of this.list('Pod')) if (p._static && !p._podIP) this.giveIP(p);
  }
  rollDeployment(d) {
    const want = d.spec.replicas, h = word(hash(JSON.stringify(d.spec.template)), 10), name = `${d.metadata.name}-${h}`;
    let sets = this.children(d, 'ReplicaSet'), cur = sets.find(r => r.metadata.name === name);
    if (d.spec.paused && sets.length && !cur) { return; }
    if (!cur) {
      const tpl = clone(d.spec.template); tpl.metadata = tpl.metadata || {}; tpl.metadata.labels = Object.assign({}, tpl.metadata.labels, { 'pod-template-hash': h });
      cur = this.put({ kind: 'ReplicaSet', metadata: { name, namespace: d.metadata.namespace, labels: clone(tpl.metadata.labels) }, spec: { replicas: 0, selector: { matchLabels: clone(tpl.metadata.labels) }, template: tpl }, _owner: d.metadata.uid });
    }
    if (d._cur !== name) { d._rev = (d._rev || 0) + 1; cur._rev = d._rev; cur._cause = (d.metadata.annotations || {})['kubernetes.io/change-cause']; d._cur = name; }
    sets = this.children(d, 'ReplicaSet'); const old = sets.filter(r => r !== cur), oldPods = () => old.flatMap(r => this.children(r, 'Pod'));
    const pct = (v, up) => typeof v === 'string' && v.endsWith('%') ? Math[up ? 'ceil' : 'floor'](parseFloat(v) * want / 100) : +v; const ru = d.spec.strategy.rollingUpdate || {};
    if (d.spec.strategy.type === 'Recreate') { old.forEach(r => { r.spec.replicas = 0; this.scaleSet(r, 0); }); cur.spec.replicas = want; this.scaleSet(cur, want); return; }
    const surge = pct(ru.maxSurge ?? '25%', true), unav = pct(ru.maxUnavailable ?? '25%', false);
    const readyAll = () => this.children(cur, 'Pod').concat(oldPods()).filter(p => this.ready(p)).length;
    // drop old pods while enough stay available
    for (const r of old) for (const p of this.children(r, 'Pod').sort((a, b) => this.ready(a) - this.ready(b))) if (!this.ready(p) || readyAll() - 1 >= want - unav) this.remove(p);
    const room = Math.max(this.children(cur, 'Pod').length, Math.min(want, want + surge - oldPods().length)); cur.spec.replicas = Math.min(room, want); this.scaleSet(cur, cur.spec.replicas);
    for (const r of old) r.spec.replicas = this.children(r, 'Pod').length;
  }
  fits(p, n, daemon) {
    const s = p.spec, tol = s.tolerations || [];
    if (s.nodeSelector && !matches({ matchLabels: s.nodeSelector }, n.metadata.labels)) return "didn't match Pod's node affinity/selector";
    const req = ((s.affinity || {}).nodeAffinity || {}).requiredDuringSchedulingIgnoredDuringExecution;
    if (req && !req.nodeSelectorTerms.some(t => matches({ matchExpressions: t.matchExpressions || [] }, n.metadata.labels))) return "didn't match Pod's node affinity/selector";
    for (const t of n.spec.taints || []) if (t.effect !== 'PreferNoSchedule' && !tol.some(x => (!x.key || x.key === t.key) && (!x.effect || x.effect === t.effect) && ((x.operator === 'Exists') || (x.value || '') === (t.value || '')))) return `had untolerated taint(s)`;
    if (daemon) return true;
    if (n.spec.unschedulable) return 'were unschedulable'; if (!this.nodeReady(n)) return 'had untolerated taint(s)';
    const anti = (((s.affinity || {}).podAntiAffinity || {}).requiredDuringSchedulingIgnoredDuringExecution) || [];
    const on = this.list('Pod').filter(x => x.spec.nodeName === n.metadata.name);
    for (const a of anti) if (on.some(x => matches(a.labelSelector, x.metadata.labels))) return "didn't match pod anti-affinity rules";
    const sum = k => (k === 'cpu' ? milli : bytes); const need = (q, k) => (q.spec.containers || []).reduce((t, c) => t + sum(k)(((c.resources || {}).requests || (c.resources || {}).limits || {})[k]), 0);
    if (on.reduce((t, x) => t + need(x, 'cpu'), 0) + need(p, 'cpu') > n._cpu) return 'Insufficient cpu';
    if (on.reduce((t, x) => t + need(x, 'memory'), 0) + need(p, 'memory') > n._mem) return 'Insufficient memory';
    return true;
  }
  schedule(p) {
    const nodes = this.list('Node'), why = {}, ok = [];
    for (const v of p.spec.volumes || []) if (v.persistentVolumeClaim) { const c = this.get('PersistentVolumeClaim', v.persistentVolumeClaim.claimName, p.metadata.namespace); if (!c || !c.spec.volumeName) { p._why = c ? `0/${nodes.length} nodes are available: pod has unbound immediate PersistentVolumeClaims.` : `0/${nodes.length} nodes are available: persistentvolumeclaim "${v.persistentVolumeClaim.claimName}" not found.`; return; } }
    for (const n of nodes) { const r = this.fits(p, n); r === true ? ok.push(n) : why[r] = (why[r] || 0) + 1; }
    if (!ok.length) { p._why = `0/${nodes.length} nodes are available: ${Object.entries(why).map(([k, v]) => /^Insuff/.test(k) ? `${v} ${k}` : `${v} node(s) ${k}`).join(', ')}.`; return; }
    const load = n => this.list('Pod').filter(x => x.spec.nodeName === n.metadata.name && !x.metadata.namespace.startsWith('kube-')).length;
    ok.sort((a, b) => load(a) - load(b)); p.spec.nodeName = ok[0].metadata.name; p._at = this.now(); delete p._why; this.giveIP(p);
  }
  bind(c) {
    const need = bytes(((c.spec.resources || {}).requests || {}).storage), modes = c.spec.accessModes || [];
    const pv = this.list('PersistentVolume').find(v => !v._claim && bytes(v.spec.capacity.storage) >= need && modes.every(m => v.spec.accessModes.includes(m)) && (v.spec.storageClassName || '') === (c.spec.storageClassName === undefined ? 'standard' : c.spec.storageClassName));
    if (pv) { pv._claim = `${c.metadata.namespace}/${c.metadata.name}`; c.spec.volumeName = pv.metadata.name; return; }
    const sc = c.spec.storageClassName === undefined ? 'standard' : c.spec.storageClassName;
    if (sc && this.get('StorageClass', sc)) { c.spec.storageClassName = sc; const name = 'pvc-' + word(hash(c.metadata.uid + 'v'), 8); this.put({ kind: 'PersistentVolume', metadata: { name }, spec: { capacity: { storage: c.spec.resources.requests.storage }, accessModes: modes, persistentVolumeReclaimPolicy: 'Delete', storageClassName: sc }, _claim: `${c.metadata.namespace}/${c.metadata.name}` }); c.spec.volumeName = name; }
  }

  /* ---------- pod status, derived from the spec and elapsed time ---------- */
  imageOK(image) { const [n, t] = splitImage(image.replace(/^docker\.io\/(library\/)?/, '')); if (this.docker.loaded.includes(`${n}:${t}`) || this.docker.pushed.includes(`${n}:${t}`)) return true; if (/^(registry\.k8s\.io|quay\.io)\//.test(n)) return true; return n in IMAGES && /^(latest|stable|alpine|mainline|v?\d)/.test(t); }
  port(c) { const n = splitImage(c.image)[0]; return IMAGES[n] !== undefined ? IMAGES[n] : (((c.ports || [])[0] || {}).containerPort || (this.docker.images.find(i => i.name === n) || {}).port || 8080); }
  env(p, c) {
    const out = {}, ns = p.metadata.namespace; let missing = null;
    const src = (kind, name, opt) => { const o = this.get(kind, name, ns); if (!o && !opt) missing = missing || `${kind.toLowerCase()} "${name}" not found`; return o; };
    const val = (o, k, sec) => sec ? unb64(o.data[k]) : o.data[k];
    for (const f of c.envFrom || []) { const sec = !!f.secretRef, o = src(sec ? 'Secret' : 'ConfigMap', (f.secretRef || f.configMapRef).name); if (o) for (const k in o.data || {}) out[(f.prefix || '') + k] = val(o, k, sec); }
    for (const e of c.env || []) { if (e.valueFrom) { const r = e.valueFrom.secretKeyRef || e.valueFrom.configMapKeyRef; if (r) { const sec = !!e.valueFrom.secretKeyRef, o = src(sec ? 'Secret' : 'ConfigMap', r.name); if (o) { if (!(o.data || {})[r.key]) missing = missing || `couldn't find key ${r.key} in ${sec ? 'Secret' : 'ConfigMap'} ${ns}/${r.name}`; else out[e.name] = val(o, r.key, sec); } } else if (e.valueFrom.fieldRef) out[e.name] = e.valueFrom.fieldRef.fieldPath === 'metadata.name' ? p.metadata.name : e.valueFrom.fieldRef.fieldPath === 'metadata.namespace' ? ns : p._podIP || ''; } else out[e.name] = String(e.value ?? ''); }
    return { vars: out, missing };
  }
  exits(p, c) { // null = keeps running, otherwise {code, after(ms), reason, log}
    const cmd = [].concat(c.command || [], c.args || []).join(' '), base = splitImage(c.image)[0];
    const oom = /--vm-bytes[ =]?"?(\d+)M/.exec(cmd), lim = ((c.resources || {}).limits || {}).memory; if (oom && lim && oom[1] * 1e6 > bytes(lim)) return { code: 137, after: 500, reason: 'OOMKilled', log: 'stress: info: [1] dispatching hogs: 0 cpu, 0 io, 1 vm, 0 hdd\nstress: FAIL: [1] (415) <-- worker 7 got signal 9' };
    if (oom || /while true|while :|sleep (infinity|inf|\d+[hd])|tail -f/.test(cmd)) return null;
    const ex = /exit (\d+)/.exec(cmd), sl = [...cmd.matchAll(/sleep (\d+)/g)].reduce((t, m) => t + +m[1], 0);
    if (ex || /(^|\s)false$/.test(cmd)) return { code: ex ? +ex[1] : 1, after: sl * 1000 + 300 };
    if (cmd && !IMAGES[base]) return { code: 0, after: sl * 1000 + 300 };
    if (IMAGES[base] === 0 && !cmd) return { code: 0, after: 200 };
    const need = NEEDS_ENV[base]; if (need && !this.env(p, c).vars[need[0]]) return { code: 1, after: 300, log: need[1] };
    const u = (c.securityContext || {}).runAsUser ?? (p.spec.securityContext || {}).runAsUser; if (['nginx', 'httpd'].includes(base) && u) return { code: 1, after: 300, log: 'nginx: [emerg] mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)' };
    return null;
  }
  probeOK(c, pr) {
    const g = pr.httpGet || pr.tcpSocket; const named = v => { const n = (c.ports || []).find(x => x.name === v); return n ? n.containerPort : +v; };
    if (g) { if (named(g.port) !== this.port(c)) return `dial tcp: connect: connection refused`; if (!pr.httpGet) return true; const path = g.path || '/', base = splitImage(c.image)[0]; if (['nginx', 'httpd'].includes(base) && !['/', '/index.html'].includes(path)) return 'HTTP probe failed with statuscode: 404'; return true; }
    if (pr.exec) { const s = pr.exec.command.join(' '); return /false|missing|nofile|exit [1-9]/.test(s) ? 'command returned non-zero exit code' : true; }
    return true;
  }
  podStatus(p) {
    const t = p.spec.nodeName && p._at ? this.now() - p._at : 0, cs = p.spec.containers || [], base = { ready: false, restarts: 0 };
    const all = (state, o) => cs.map(c => Object.assign({ name: c.name, image: c.image, state }, base, o));
    if (p._static) return { phase: 'Running', status: 'Running', containers: all('Running', { ready: true }) };
    if (!p.spec.nodeName) return { phase: 'Pending', status: 'Pending', msg: p._why, containers: all('Waiting') };
    const node = this.get('Node', p.spec.nodeName); if (node && !this.nodeReady(node) && !p.spec.hostNetwork) return { phase: 'Pending', status: 'Pending', containers: all('Waiting') };
    for (const v of p.spec.volumes || []) { const n = v.configMap ? ['ConfigMap', v.configMap.name] : v.secret ? ['Secret', v.secret.secretName] : null; if (n && !this.get(n[0], n[1], p.metadata.namespace)) return { phase: 'Pending', status: 'ContainerCreating', msg: `MountVolume.SetUp failed for volume "${v.name}" : ${n[0].toLowerCase()} "${n[1]}" not found`, warn: 'FailedMount', containers: all('Waiting') }; }
    let wait = 1200; const inits = (p.spec.initContainers || []);
    for (let i = 0; i < inits.length; i++) {
      const c = inits[i]; if (c.restartPolicy === 'Always') continue; // native sidecar
      const pre = `Init:${i}/${inits.length}`; const cmd = [].concat(c.command || [], c.args || []).join(' '); const dep = /nslookup ([\w-]+)/.exec(cmd);
      if (!this.imageOK(c.image)) return { phase: 'Pending', status: 'Init:ImagePullBackOff', containers: all('Waiting') };
      if (dep && !this.get('Service', dep[1], p.metadata.namespace)) return { phase: 'Pending', status: pre, msg: `waiting for ${dep[1]}`, containers: all('Waiting') };
      if (/exit [1-9]/.test(cmd)) return { phase: 'Pending', status: 'Init:CrashLoopBackOff', containers: all('Waiting') };
      wait += 1000; if (t < wait) return { phase: 'Pending', status: pre, containers: all('Waiting') };
    }
    if (t < wait) return { phase: 'Pending', status: 'ContainerCreating', containers: all('Waiting') };
    const run = t - wait, pol = p.spec.restartPolicy || 'Always', out = [];
    const sidecars = inits.filter(c => c.restartPolicy === 'Always');
    for (const c of cs.concat(sidecars)) {
      const r = { name: c.name, image: c.image, state: 'Running', ready: true, restarts: 0 }; out.push(r);
      if (!this.imageOK(c.image)) { r.state = run < 8000 ? 'ErrImagePull' : 'ImagePullBackOff'; r.ready = false; continue; }
      const nonroot = (c.securityContext || {}).runAsNonRoot ?? (p.spec.securityContext || {}).runAsNonRoot, uid = (c.securityContext || {}).runAsUser ?? (p.spec.securityContext || {}).runAsUser;
      if (nonroot && !uid && !/unprivileged|podinfo/.test(c.image)) { r.state = 'CreateContainerConfigError'; r.msg = 'container has runAsNonRoot and image will run as root'; r.ready = false; continue; }
      const miss = this.env(p, c).missing; if (miss) { r.state = 'CreateContainerConfigError'; r.msg = miss; r.ready = false; continue; }
      const e = this.exits(p, c);
      if (e && run > e.after) { r.exit = e; r.ready = false; if (pol === 'Never' || (pol === 'OnFailure' && !e.code)) { r.state = e.reason || (e.code ? 'Error' : 'Completed'); r.done = true; } else { r.restarts = Math.min(9, Math.floor(Math.log2(run / (e.after + 2500) + 1))); r.state = e.after > 5000 && run % (e.after + 8000) < e.after ? 'Running' : r.restarts || run > 3000 ? 'CrashLoopBackOff' : e.reason || (e.code ? 'Error' : 'Completed'); r.ready = r.state === 'Running'; } continue; }
      const sp = c.startupProbe, lp = c.livenessProbe, rp = c.readinessProbe, win = x => ((x.initialDelaySeconds || 0) + (x.periodSeconds || 10) * (x.failureThreshold || 3)) * 1000;
      if (sp) { const ok = this.probeOK(c, sp); if (ok !== true) { r.ready = false; r.probe = ['Startup', ok]; r.restarts = Math.floor(run / win(sp)); if (r.restarts > 3) r.state = 'CrashLoopBackOff'; continue; } if (run < (sp.initialDelaySeconds || 0) * 1000) { r.ready = false; continue; } }
      if (lp) { const ok = this.probeOK(c, lp); if (ok !== true) { r.probe = ['Liveness', ok]; r.restarts = Math.floor(run / win(lp)); if (r.restarts > 3) { r.state = 'CrashLoopBackOff'; r.ready = false; continue; } } }
      if (rp) { const ok = this.probeOK(c, rp); if (ok !== true) { r.ready = false; r.probe = r.probe || ['Readiness', ok]; } else if (run < (rp.initialDelaySeconds || 0) * 1000) r.ready = false; }
    }
    const main = out.filter(r => !sidecars.some(s => s.name === r.name)), badc = out.find(r => r.state !== 'Running' && !r.done);
    if (main.every(r => r.done)) { const f = main.find(r => r.exit.code); return { phase: f ? 'Failed' : 'Succeeded', status: f ? f.state : 'Completed', containers: out }; }
    const pend = badc && /Pull|Config/.test(badc.state); return { phase: pend ? 'Pending' : 'Running', status: badc ? badc.state : 'Running', msg: badc && badc.msg, containers: out };
  }
  ready(p) { const s = this.podStatus(p); return s.phase === 'Running' && s.containers.every(c => c.ready); }
  qos(p) { const cs = p.spec.containers.map(c => c.resources || {}), any = cs.some(r => r.requests || r.limits); if (!any) return 'BestEffort'; return cs.every(r => r.limits && r.limits.cpu && r.limits.memory && (!r.requests || (String(r.requests.cpu ?? r.limits.cpu) === String(r.limits.cpu) && String(r.requests.memory ?? r.limits.memory) === String(r.limits.memory)))) ? 'Guaranteed' : 'Burstable'; }
  events(p) {
    const s = this.podStatus(p), ev = [], add = (t, r, f, m) => ev.push([t, r, f, m]);
    if (!p.spec.nodeName) { add('Warning', 'FailedScheduling', 'default-scheduler', p._why || 'no nodes available to schedule pods'); return ev; }
    add('Normal', 'Scheduled', 'default-scheduler', `Successfully assigned ${p.metadata.namespace}/${p.metadata.name} to ${p.spec.nodeName}`);
    if (s.warn) { add('Warning', s.warn, 'kubelet', s.msg); return ev; }
    for (const c of s.containers) {
      if (c.state === 'Waiting') continue; const img = c.image;
      if (/Pull/.test(c.state)) { add('Normal', 'Pulling', 'kubelet', `Pulling image "${img}"`); add('Warning', 'Failed', 'kubelet', `Failed to pull image "${img}": rpc error: code = NotFound desc = failed to pull and unpack image: ${img}: not found`); add('Warning', 'Failed', 'kubelet', 'Error: ErrImagePull'); if (c.state === 'ImagePullBackOff') add('Normal', 'BackOff', 'kubelet', `Back-off pulling image "${img}"`); continue; }
      add('Normal', 'Pulled', 'kubelet', `Successfully pulled image "${img}" in 1.1s`); if (/Config/.test(c.state)) { add('Warning', 'Failed', 'kubelet', `Error: ${c.msg}`); continue; }
      add('Normal', 'Created', 'kubelet', `Created container: ${c.name}`); add('Normal', 'Started', 'kubelet', `Started container ${c.name}`);
      if (c.probe) { add('Warning', 'Unhealthy', 'kubelet', `${c.probe[0]} probe failed: ${c.probe[1]}`); if (c.probe[0] !== 'Readiness' && c.restarts) add('Normal', 'Killing', 'kubelet', `Container ${c.name} failed ${c.probe[0].toLowerCase()} probe, will be restarted`); }
      if (c.state === 'CrashLoopBackOff') add('Warning', 'BackOff', 'kubelet', `Back-off restarting failed container ${c.name} in pod ${p.metadata.name}`);
    }
    return ev;
  }
  logs(p, c, prev) {
    const st = this.podStatus(p), r = st.containers.find(x => x.name === c.name) || {}; if (['ContainerCreating', 'Pending'].includes(st.status) || /Pull|Config|^Init/.test(r.state + st.status)) throw new SimError(`Error from server (BadRequest): container "${c.name}" in pod "${p.metadata.name}" is waiting to start: ${/Pull/.test(r.state) ? 'trying and failing to pull image' : st.status}`);
    if (prev && !r.restarts) throw new SimError(`Error from server (BadRequest): previous terminated container "${c.name}" in pod "${p.metadata.name}" not found`);
    const e = this.exits(p, c); if (e && e.log) return e.log;
    const cmd = [].concat(c.command || [], c.args || []).join(' '), echos = [...cmd.matchAll(/echo (?:"([^"]*)"|'([^']*)'|([^;&|>]+))/g)].map(m => (m[1] || m[2] || m[3]).trim().replace(/\$\(?(\w+)\)?/g, (x, k) => this.env(p, c).vars[k] ?? (k === 'date' ? new Date(this.now()).toUTCString() : x))); if (echos.length) return echos.join('\n');
    const base = splitImage(c.image)[0], d = new Date(p._at + 1500).toISOString().slice(0, 19).replace(/-/g, '/').replace('T', ' ');
    if (base === 'nginx') return `/docker-entrypoint.sh: Configuration complete; ready for start up\n${d} [notice] 1#1: using the "epoll" event method\n${d} [notice] 1#1: nginx/1.29.4\n${d} [notice] 1#1: start worker processes`;
    if (base === 'redis') return `1:C oO0OoO0OoO0Oo Redis is starting oO0OoO0OoO0Oo\n1:M * Running mode=standalone, port=6379.\n1:M * Ready to accept connections tcp`;
    if (base === 'postgres') return 'PostgreSQL init process complete; ready for start up.\nLOG:  database system is ready to accept connections';
    if (/coredns/.test(base)) return '.:53\nCoreDNS-1.14.2\nlinux/amd64'; return cmd ? '' : `${d} server listening on :${this.port(c)}`;
  }

  /* ---------- networking ---------- */
  endpoints(svc) { if (!svc.spec.selector) return svc.metadata.name === 'kubernetes' ? [{ ip: '172.18.0.2', port: 6443 }] : []; return this.list('Pod', svc.metadata.namespace).filter(p => matches({ matchLabels: svc.spec.selector }, p.metadata.labels) && this.ready(p)).flatMap(p => svc.spec.ports.map(x => { let tp = x.targetPort; if (isNaN(tp)) { const n = p.spec.containers.flatMap(c => c.ports || []).find(q => q.name === tp); if (!n) return null; tp = n.containerPort; } return { ip: p._podIP, port: +tp, sp: x.port, pod: p }; })).filter(Boolean); }
  resolve(host, ns) { const [n, sns] = host.split('.'); if (host.split('.').length > 2 && host.split('.')[2] !== 'svc') return null; return this.get('Service', n, sns || ns); }
  allowed(src, dst, port) {
    const pol = this.list('NetworkPolicy', dst.metadata.namespace).filter(n => matches({ matchLabels: {}, ...(n.spec.podSelector || {}) }, dst.metadata.labels) && (n.spec.policyTypes || ['Ingress']).includes('Ingress'));
    if (!pol.length) return true; if (!src) return false;
    const nsl = (this.get('Namespace', src.metadata.namespace) || { metadata: {} }).metadata.labels;
    return pol.some(n => (n.spec.ingress || []).some(r => (!r.ports || r.ports.some(x => !x.port || +x.port === port)) && (!r.from || r.from.some(f => (f.podSelector ? matches({ matchLabels: {}, ...f.podSelector }, src.metadata.labels) : true) && (f.namespaceSelector ? matches({ matchLabels: {}, ...f.namespaceSelector }, nsl) : src.metadata.namespace === dst.metadata.namespace) && (f.podSelector || f.namespaceSelector)))));
  }
  fetch(url, src, host) { // {ok, body, err}
    const m = /^(?:https?:\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/.exec(url); if (!m) return { err: 'malformed URL' };
    const h = m[1], port = +(m[2] || 80), path = m[3] || '/', ns = src ? src.metadata.namespace : null;
    const serve = (p, port) => { if (!this.allowed(src, p, port)) return { err: 'timeout' }; const c = p.spec.containers.find(c => this.port(c) === port); if (!c || !this.ready(p) && this.podStatus(p).phase !== 'Running') return { err: 'refused' }; return { ok: true, pod: p, body: this.page(p, c) }; };
    const viaSvc = s => { const ep = this.endpoints(s).filter(e => e.sp === port); if (!ep.length) return { err: 'refused' }; const e = ep[this.seq++ % ep.length]; return serve(e.pod, e.port); };
    const byIP = this.list('Pod').find(p => p._podIP === h && !p.spec.hostNetwork); if (byIP) return serve(byIP, port);
    const svcIP = this.list('Service').find(s => s.spec.clusterIP === h); if (svcIP) return viaSvc(svcIP);
    if (src) { const s = this.resolve(h, ns); return s ? viaSvc(s) : { err: 'dns' }; }
    if (h === 'localhost' || h === '127.0.0.1') { const c = this.docker.containers.find(c => c.up && c.ports.some(x => x[0] === port)); if (c) { const inner = c.ports.find(x => x[0] === port)[1], img = splitImage(c.image)[0], own = this.docker.images.find(i => i.name === img && i.built); return (own ? own.port || inner : IMAGES[img]) === inner ? { ok: true, body: own ? own.page : WELCOME[img] || 'OK' } : { err: 'refused' }; } }
    const node = this.list('Node').find(n => n._ip === h || n.metadata.name === h) || (h === 'localhost' && { });
    if (node) { const s = this.list('Service').find(s => s.spec.ports.some(p => p.nodePort === port)); if (s) { const p = s.spec.ports.find(p => p.nodePort === port); const ep = this.endpoints(s).filter(e => e.sp === p.port); return ep.length ? serve(ep[0].pod, ep[0].port) : { err: 'refused' }; } }
    const vh = host || h; for (const i of this.list('Ingress')) for (const r of i.spec.rules || []) if (!r.host || r.host === vh) { const hit = (r.http.paths || []).filter(p => path.startsWith(p.path || '/')).sort((a, b) => b.path.length - a.path.length)[0]; if (hit) { const s = this.get('Service', hit.backend.service.name, i.metadata.namespace); if (!s) return { ok: true, body: '503 Service Temporarily Unavailable' }; const ep = this.endpoints(s); return ep.length ? { ok: true, pod: ep[0].pod, body: this.page(ep[0].pod, ep[0].pod.spec.containers[0]) } : { ok: true, body: '503 Service Temporarily Unavailable' }; } }
    return { err: node ? 'refused' : 'dns' };
  }
  page(p, c) { const img = splitImage(c.image)[0], own = this.docker.images.find(i => i.name === img && i.built); if (own) return own.page; for (const v of c.volumeMounts || []) if (/html$|htdocs$/.test(v.mountPath)) { const vol = (p.spec.volumes || []).find(x => x.name === v.name), cm = vol && vol.configMap && this.get('ConfigMap', vol.configMap.name, p.metadata.namespace); if (cm && cm.data['index.html']) return cm.data['index.html']; } if (/podinfo/.test(img)) return `{\n  "hostname": "${p.metadata.name}",\n  "version": "${splitImage(c.image)[1]}",\n  "message": "greetings from podinfo"\n}`; return WELCOME[img] || 'OK'; }

  /* ---------- RBAC ---------- */
  can(verb, res, ns, as) {
    if (!as) return true; const sa = /^system:serviceaccount:([^:]+):(.+)$/.exec(as); const k = kindOf(res); if (k) res = KINDS[k][0];
    const hit = b => (b.subjects || []).some(s => sa ? s.kind === 'ServiceAccount' && s.name === sa[2] && (s.namespace || b.metadata.namespace) === sa[1] : s.kind === 'User' && s.name === as);
    const ok = r => r && (r.rules || []).some(x => (x.verbs.includes(verb) || x.verbs.includes('*')) && (x.resources.includes(res) || x.resources.includes('*')));
    return this.list('ClusterRoleBinding').some(b => hit(b) && ok(this.get('ClusterRole', b.roleRef.name))) || this.list('RoleBinding', ns).some(b => hit(b) && ok(b.roleRef.kind === 'ClusterRole' ? this.get('ClusterRole', b.roleRef.name) : this.get('Role', b.roleRef.name, ns)));
  }
  /* helpers used by lab checks */
  pods(ns = 'default', sel) { return this.list('Pod', ns).filter(p => !sel || matches({ matchLabels: sel }, p.metadata.labels)); }
  ok(kind, name, ns = 'default') { const o = this.get(kind, name, ns); if (!o) return false; if (kind === 'Pod') return this.ready(o); const p = this.podsOf(o); return p.length === o.spec.replicas && p.every(x => this.ready(x)); }
  ran(re) { return this.hist.some(h => re.test(h)); }
}
const flat = o => { const r = {}; const w = x => { if (x && typeof x === 'object') for (const k in x) { r[k] = 1; w(x[k]); } }; w(o); return r; };
const b64 = s => typeof btoa !== 'undefined' ? btoa(unescape(encodeURIComponent(s))) : Buffer.from(s).toString('base64');
const unb64 = s => { try { return typeof atob !== 'undefined' ? decodeURIComponent(escape(atob(s))) : Buffer.from(s, 'base64').toString(); } catch (e) { return s; } };
const WELCOME = { nginx: '<!DOCTYPE html>\n<html>\n<head><title>Welcome to nginx!</title></head>\n<body><h1>Welcome to nginx!</h1></body>\n</html>', httpd: '<html><body><h1>It works!</h1></body></html>' };
Object.assign(root, { Sim, SimError, SimLib: { KINDS, IMAGES, kindOf, clone, hash, word, splitImage, milli, bytes, matches, age, b64, unb64, yaml, WELCOME } });
if (typeof module !== 'undefined') module.exports = root;
})(typeof window !== 'undefined' ? window : globalThis);
