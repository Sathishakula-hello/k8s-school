# Run it for real | Troubleshoot, observe, upgrade and go to production

## troubleshooting | A method for troubleshooting | 9
Work from the outside in, and always read the events before you change anything.

[[debug]]

### Three commands that find most problems
```
kubectl get pods -o wide
kubectl describe pod POD        # read the Events at the bottom
kubectl logs POD --previous
```

### By symptom
| STATUS | Usual cause | Next step |
|---|---|---|
| **Pending** | Not enough CPU or memory requested, taint, nodeSelector, unbound PVC | `describe`, FailedScheduling |
| **ImagePullBackOff** | Wrong name or tag, private registry | Check the image and imagePullSecrets |
| **CreateContainerConfigError** | Missing ConfigMap, Secret or key | `describe` names it |
| **CrashLoopBackOff** | App exits: bad config, missing dependency, liveness probe | `logs --previous` |
| **OOMKilled** | Memory limit too low, or a leak | Compare use with the limit |
| **Running, 0/1** | Readiness probe failing | `describe`, test the endpoint |
| **Terminating** for a long time | A finalizer, or an unreachable node | Check the node first |

### Exit codes
- **0**: finished normally. The container had nothing left to do.
- **1** or **2**: the app reported an error. Read the logs.
- **126** or **127**: the command cannot be run, or was not found.
- **137**: killed with SIGKILL, often out of memory.
- **143**: ended by SIGTERM, a normal shutdown.

### The app runs but cannot be reached
1. Does the pod answer? `kubectl port-forward pod/web 8080:80`
2. Does the Service have endpoints? `kubectl get endpointslices`
3. Does the name resolve? `nslookup web` from another pod
4. Is a NetworkPolicy blocking it?
5. Is the Ingress pointing at the right Service and port?

The first step that fails tells you where the problem is.

### No shell in the image?
Add a temporary container next to the app:
```
kubectl debug -it web --image=busybox:1.37 --target=web
```

:::commands
kubectl describe pod POD | Events and reasons
kubectl logs POD --previous | Output before the last crash
kubectl get events --sort-by=.lastTimestamp | Recent events in order
kubectl debug -it POD --image=busybox:1.37 --target=CONTAINER | Attach a debug container
kubectl debug node/node01 -it --image=busybox:1.37 | Debug a node
kubectl get pod POD -o yaml | The full object, including status
:::quiz
? A container exits with code 137. What does it suggest?
+ It was killed, often for using too much memory
- The command was not found
- It shut down normally
- The image could not be pulled
! 137 = 128 + 9, and 9 is SIGKILL.
? A pod is Running 1/1, but its Service gives "connection refused". What do you check first?
+ The Service's endpoints and targetPort
- The node's kernel version
- etcd's health
- The Helm release history
! The pod is healthy, so look at the link between Service and pod.
? A Pending pod has no logs. Where do you look?
+ The Events in kubectl describe pod
- kubectl logs --previous
- The container's /var/log
- The Service's endpoints
! It has not started, so only the scheduler's events can explain it.
? The image has no shell. How do you investigate from inside the pod?
+ kubectl debug with a temporary container
- kubectl exec with --force
- Rebuild the image as root
- Restart the kubelet
! An ephemeral container joins the running pod without restarting it.

## observability | Logs, metrics and traces | 6
### Logs
Apps should write to **stdout and stderr**, not to files. The runtime saves the output on the node, and `kubectl logs` reads it. But those logs are rotated, and disappear with the pod. In production an agent on every node (Fluent Bit, Vector, Grafana Alloy) sends them to a store such as Loki, Elasticsearch or your cloud's service.

Write JSON, one object per line, with a request ID.

### Metrics
- **metrics-server**: current CPU and memory only. It serves `kubectl top` and the HPA.
- **Prometheus**: collects and stores metrics over time, with alerts.
- **Grafana**: dashboards.

The usual starting point is the `kube-prometheus-stack` Helm chart.

### What to alert on
Alert on what users feel: error rate, slow responses, no ready pods. Then on what will hurt soon: disks filling, certificates expiring, nodes not ready. An alert that needs no action should not exist.

### Traces
A trace follows one request through many services. **OpenTelemetry** is the standard way to produce them.

| Question | Use |
|---|---|
| Is something wrong? | Metrics |
| Where is it slow? | Traces |
| Why did it happen? | Logs |

:::commands
kubectl logs -f deployment/web | Follow the logs of one pod in a Deployment
kubectl logs -l app=web --tail=20 | Last lines from every matching pod
kubectl logs POD --since=1h | Only the last hour
kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/latest/download/components.yaml | Install metrics-server
kubectl top pods -A | Usage now
helm install monitoring prometheus-community/kube-prometheus-stack -n monitoring --create-namespace | Prometheus and Grafana
:::quiz
? Where should a containerised app write its logs?
+ To stdout and stderr
- To a file in /var/log
- To a ConfigMap
- To etcd
! The runtime captures both, and node agents can then forward them.
? kubectl top says metrics are not available. What is missing?
+ metrics-server
- Prometheus
- Grafana
- CoreDNS
! kubectl top and the HPA use metrics-server, not Prometheus.
? One request touches six services and is slow. What shows you where?
+ A trace
- A metric
- An event
- A readiness probe
! A trace shows the time spent in each service.

## upgrades-backup | Upgrades and etcd backup | 8
### Version rules
- Minor releases come about every four months, and three are supported at a time.
- Upgrade the control plane **one minor version at a time**: 1.36 → 1.37 → 1.38.
- The kubelet may be up to three minor versions *older* than the API server, but never newer. So **the control plane goes first**.

### Before you start
1. Read the release notes for removed APIs.
2. Check that your add-ons (CNI, ingress, cert-manager) support the new version.
3. Back up etcd.
4. Try it on a test cluster.

### Upgrade with kubeadm
```
# first control plane node (first point the apt repository at v1.38)
sudo apt-get install -y kubeadm='1.38.0-*'
sudo kubeadm upgrade plan
sudo kubeadm upgrade apply v1.38.0

# then each node in turn, including the first
kubectl drain node01 --ignore-daemonsets --delete-emptydir-data
sudo kubeadm upgrade node                     # not on the first control plane node
sudo apt-get install -y kubelet='1.38.0-*' kubectl='1.38.0-*'
sudo systemctl daemon-reload && sudo systemctl restart kubelet
kubectl uncordon node01
```
On a managed service: upgrade the control plane, then replace the node groups.

### Back up etcd
```
sudo etcdctl snapshot save /backup/etcd.db \
  --endpoints=https://127.0.0.1:2379 \
  --cacert=/etc/kubernetes/pki/etcd/ca.crt \
  --cert=/etc/kubernetes/pki/etcd/server.crt \
  --key=/etc/kubernetes/pki/etcd/server.key

etcdutl snapshot status /backup/etcd.db -w table
```
Restore into a **new** directory, then point the etcd static pod at it:
```
sudo etcdutl snapshot restore /backup/etcd.db --data-dir /var/lib/etcd-restored
```

> The snapshot holds all your Secrets, so encrypt it and store it off the machine. It holds **no** volume data. Use Velero or storage snapshots for that. A backup you have never restored is only a hope.

:::commands
kubeadm upgrade plan | What can I upgrade to?
sudo kubeadm upgrade apply v1.38.0 | Upgrade the first control plane node
kubectl drain node01 --ignore-daemonsets | Empty a node first
etcdctl snapshot save /backup/etcd.db | Back up etcd (add the certificate flags)
etcdutl snapshot status /backup/etcd.db | Check the snapshot
kubectl get nodes | Version of each node
:::quiz
? You are on 1.36 and want 1.38. What is the correct path?
+ 1.36 to 1.37, then to 1.38
- Directly to 1.38
- Workers to 1.38, then the control plane
- Reinstall the cluster
! kubeadm does not support skipping minor versions of the control plane.
? Why is the control plane upgraded before the nodes?
+ A kubelet must not be newer than the API server
- Nodes cannot restart without it
- etcd only accepts one version
- It is faster that way
! Older kubelets work with a newer API server, but not the reverse.
? What is missing from an etcd snapshot?
+ The data in your persistent volumes
- Secrets
- Deployments
- RBAC rules
! etcd stores Kubernetes objects. Application data lives in volumes.

## production | Production checklist | 6
Check each item before real users depend on the app.

### Reliability
- At least **2–3 replicas**, spread over nodes and zones
- **Readiness** probe, with a startup probe if the start is slow
- **Requests** on every container, and a memory limit
- **PodDisruptionBudget**, so maintenance cannot stop everything
- The app handles **SIGTERM** and finishes open requests

### Security
- Runs as **non-root**, read-only filesystem, all capabilities dropped
- **Versioned images**, scanned, from a registry you trust
- Secrets from a secret manager, never in Git
- Its **own service account** with minimal RBAC
- **Network policies**: deny by default, allow what is needed

### Delivery
- All manifests or charts in **Git**
- Deployed by a pipeline or a GitOps tool (**Argo CD**, **Flux**), not from a laptop
- Rolling back has been practised

### Operations
- Dashboards and alerts on errors and latency
- Logs kept outside the cluster
- Backups that have been **restored** at least once
- An upgrade planned at least every few months

### GitOps in one paragraph
A controller in the cluster watches a Git repository and applies what it finds. Git becomes the desired state, a pull request becomes the deployment, and `git revert` becomes the rollback. It is the reconciliation loop from your first lessons, applied to your whole platform.

### Where to go from here
- **KCNA**: concepts, multiple choice
- **CKAD**: for developers, hands-on
- **CKA**: for administrators, hands-on
- **CKS**: security. Requires that you have passed the CKA

The hands-on exams are solved in a terminal against the clock, and you may use the official documentation. Speed with `kubectl create … --dry-run=client -o yaml` matters a lot.

:::commands
kubectl create pdb web --selector=app=web --min-available=2 | Create a PodDisruptionBudget
kubectl diff -f k8s/ | What would this change?
kubectl apply -f k8s/ | Apply a whole folder
kubectl rollout status deployment/web --timeout=120s | Fail the pipeline if it is not healthy in time
:::quiz
? In GitOps, how do you roll back a bad change?
+ Revert the commit in Git
- Delete the namespace
- Restore etcd
- Restart Argo CD
! The controller then applies the earlier state.
? You run 3 replicas, all on one node. What is wrong?
+ One node failure stops the whole app
- They will conflict on port 80
- The Service only uses one of them
- The HPA cannot work
! Spread them with topology spread constraints or pod anti-affinity.
? Which certification is hands-on and aimed at application developers?
+ CKAD
- KCNA
- CKA
- CKS
! CKA is for administrators, and KCNA is multiple choice.
