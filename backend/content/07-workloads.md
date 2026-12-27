# Workloads | Deployments, StatefulSets, Jobs and scaling

## labels | Labels, selectors and annotations | 5
**Labels** are key-value pairs on any object. They are how Kubernetes objects find each other: a Service finds its pods by label, and so does a ReplicaSet. Nothing is linked by name or by IP.

```yaml
metadata:
  labels:
    app: shop
    tier: frontend
    env: prod
```

**Selectors** query them:

- Equality: `app=shop`, `env!=prod`
- Sets: `env in (prod, staging)`, `tier notin (db)`, or just `app` (the key exists)

[[labels]]

### Annotations
Also key-value pairs, but **not searchable**. They hold notes for tools and people: a change reason, a build number, settings for an ingress controller.

### Recommended names
Tools understand a common set: `app.kubernetes.io/name`, `/instance`, `/version`, `/component`, `/part-of`, `/managed-by`. Helm adds these for you.

> The most common Service bug is a selector that matches no pod. Kubernetes accepts it without complaint, and the Service simply has no endpoints.

:::commands
kubectl get pods --show-labels | Show all labels
kubectl get pods -l app=shop,tier=frontend | Filter: both must match
kubectl get pods -l 'env in (prod, staging)' | Filter by a set
kubectl label pod web env=prod | Add a label
kubectl label pod web env=dev --overwrite | Change a label
kubectl label pod web env- | Remove a label
kubectl annotate deployment web kubernetes.io/change-cause="update to 1.29" | Add an annotation
:::quiz
? How does a Service know which pods to send traffic to?
+ Its selector matches the pods' labels
- It lists pod names in its spec
- It uses the pods' annotations
- It shares a name with the Deployment
! Pods can come and go freely, as long as the labels match.
? Which one can you use in a selector?
+ A label
- An annotation
- Both
- Neither
! Annotations are for information only.
? What does kubectl label pod web env- do?
+ Removes the label env
- Sets env to an empty value
- Lists pods without env
- Fails, because the value is missing
! A trailing minus removes a label, an annotation or a taint.

## replicasets | ReplicaSets | 4
A **ReplicaSet** keeps a set number of identical pods running. It counts the pods that match its selector, creates more if there are too few, and deletes some if there are too many.

[[ownership]]

You will rarely create one yourself. A Deployment creates ReplicaSets for you and adds updates and rollback on top. Knowing they exist explains two things you will see:

- Pod names such as `web-7c5ddbdf54-x8k2p`: Deployment, then ReplicaSet hash, then a random suffix.
- Old ReplicaSets with 0 pods. They are kept as rollback history, 10 by default (`revisionHistoryLimit`).

### A useful trick
Change a label on a misbehaving pod so that it no longer matches. The ReplicaSet lets go of it and creates a replacement, and the Service stops sending it traffic. The original keeps running for you to investigate.

:::commands
kubectl get rs | List ReplicaSets
kubectl describe rs NAME | Selector, counts and events
kubectl get pods -l app=web | Pods it manages
kubectl label pod POD app=debug --overwrite | Detach a pod for investigation
:::quiz
? You delete a pod that belongs to a ReplicaSet. What happens?
+ A new pod is created to replace it
- The ReplicaSet is deleted too
- The replica count drops by one
- The same pod restarts with the same name
! To have fewer pods, scale the Deployment instead.
? Why do old ReplicaSets with 0 pods remain after updates?
+ They are kept so you can roll back
- They failed to delete
- They hold logs from old pods
- They reserve resources for scaling
! Rolling back scales an old ReplicaSet up again.
? In the pod name web-7c5ddbdf54-x8k2p, what is the middle part?
+ The ReplicaSet's hash of the pod template
- The node's identifier
- The image digest
- The creation time
! A changed template gives a new hash, so a new ReplicaSet.

## deployments | Deployments and rollouts | 9
A **Deployment** is the usual way to run a stateless app. It manages ReplicaSets to give you updates without downtime.

```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
spec:
  replicas: 3
  selector:
    matchLabels: { app: web }      # must match the labels below
  template:
    metadata:
      labels: { app: web }
    spec:
      containers:
        - name: nginx
          image: nginx:1.29
```

### Rolling update
When the pod template changes, the Deployment creates a new ReplicaSet and shifts pods over in steps.

[[rolling]]

- **maxSurge** (25%): how many *extra* pods may exist during the update
- **maxUnavailable** (25%): how many may be *missing*

Setting `maxSurge: 1, maxUnavailable: 0` never drops below full capacity.

The other strategy, `Recreate`, stops everything first and then starts the new version. That means downtime, but two versions never run together, which some apps need.

### What triggers a rollout?
Only a change to the **pod template**. Changing `replicas` just scales.

A changed ConfigMap does not trigger one either. Run `kubectl rollout restart` so pods pick it up.

### Rolling back
```
kubectl rollout undo deployment/web
```
This scales the previous ReplicaSet up again. It does **not** undo database migrations, so make those work with both the old and the new version.

:::commands
kubectl create deployment web --image=nginx:1.29 --replicas=3 | Create
kubectl scale deployment web --replicas=5 | Scale
kubectl set image deployment/web nginx=nginx:1.30 | Update the image
kubectl rollout status deployment/web | Wait for the update to finish
kubectl rollout history deployment/web | List revisions
kubectl rollout undo deployment/web | Go back one revision
kubectl rollout undo deployment/web --to-revision=2 | Go back to a specific one
kubectl rollout restart deployment/web | Replace all pods gradually
kubectl rollout pause deployment/web | Pause to make several changes at once
:::quiz
? Which change starts a new rollout?
+ A new image in the pod template
- A higher replica count
- A new label on the Deployment itself
- An edit to a ConfigMap it uses
! Only changes inside spec.template create a new ReplicaSet.
? You want full capacity at all times during an update. What do you set?
+ maxUnavailable: 0
- maxSurge: 0
- replicas: 0
- strategy: Recreate
! Then an old pod is removed only when a new one is ready. maxSurge must be at least 1.
? An update uses an image tag that does not exist. What do users notice with default settings?
+ Nothing much, as old pods keep serving
- Complete downtime
- Errors on every request
- An automatic rollback to the last version
! New pods never become ready, so the rollout stalls. Kubernetes does not roll back on its own.
? You changed a ConfigMap that is read as environment variables. How do pods get the new values?
+ kubectl rollout restart
- They update within a minute
- kubectl scale to the same count
- kubectl get configmap --refresh
! Environment variables are read once, when the container starts.

## daemon-stateful | DaemonSets and StatefulSets | 7
### DaemonSet: one pod per node
For agents that every node needs: log collectors, monitoring, network plugins. When a node joins it gets a pod automatically. There is no replica count.

You already have some: `kube-proxy` and your CNI plugin.

To run on control plane nodes too, the pod needs a **toleration** for their taint.

### StatefulSet: pods with an identity
Deployment pods are interchangeable. A database's are not: one is the primary, and each has its own data. A StatefulSet gives each pod:

- a **stable name**: `db-0`, `db-1`, `db-2`
- its **own volume**, reattached if the pod is recreated
- a **stable DNS name** through a headless Service: `db-0.db.shop.svc.cluster.local`
- **ordered** start (0, 1, 2) and stop (2, 1, 0)

```yaml
apiVersion: apps/v1
kind: StatefulSet
metadata: { name: db }
spec:
  serviceName: db            # the headless Service
  replicas: 3
  selector: { matchLabels: { app: db } }
  template:
    metadata: { labels: { app: db } }
    spec:
      containers:
        - name: redis
          image: redis:8
          volumeMounts: [{ name: data, mountPath: /data }]
  volumeClaimTemplates:      # one volume per pod
    - metadata: { name: data }
      spec:
        accessModes: ["ReadWriteOnce"]
        resources: { requests: { storage: 1Gi } }
```

> A StatefulSet does **not** set up replication, failover or backups. For real databases use an operator, such as CloudNativePG for Postgres, or a managed database.

Scaling down or deleting a StatefulSet leaves its volumes in place by default, to protect your data.

:::commands
kubectl get ds -A | DaemonSets in all namespaces
kubectl get sts | StatefulSets
kubectl rollout status sts/db | Wait for the ordered start
kubectl get pvc | One claim per StatefulSet pod
kubectl scale sts db --replicas=1 | Removes the highest numbers first
:::quiz
? You need a log collector on every node, including future ones. What do you use?
+ DaemonSet
- Deployment with many replicas
- StatefulSet
- CronJob
! It adds a pod to each new node automatically.
? Which guarantee does a StatefulSet add over a Deployment?
+ Stable names and a separate volume for each pod
- Automatic database replication
- Faster rolling updates
- One pod on each node
! Replication and failover are the application's job, or an operator's.
? You scale a StatefulSet from 3 to 1. What happens to the other two volumes by default?
+ They are kept
- They are deleted at once
- They merge into the first volume
- They attach to db-0
! Scale up again and db-1 and db-2 get their old data back.

## jobs | Jobs and CronJobs | 6
### Job: run to completion
For work that ends: a migration, a report, a batch import. A Job creates pods until enough of them **succeed**.

```yaml
apiVersion: batch/v1
kind: Job
metadata: { name: migrate }
spec:
  backoffLimit: 4                 # retries before giving up
  activeDeadlineSeconds: 600      # overall time limit
  ttlSecondsAfterFinished: 3600   # tidy up after an hour
  template:
    spec:
      restartPolicy: Never        # Never or OnFailure, not Always
      containers:
        - name: migrate
          image: busybox:1.37
          command: ["sh", "-c", "echo migrating; sleep 3; echo done"]
```
Use `completions` and `parallelism` to process many items: 10 completions, 3 at a time.

### CronJob: a Job on a schedule
```
┌ minute  ┌ hour  ┌ day of month  ┌ month  ┌ day of week
0         2       *               *        *      → every day at 02:00
*/5       *       *               *        *      → every 5 minutes
0         9       *               *        1-5    → weekdays at 09:00
```
Two settings matter:

- `concurrencyPolicy`: `Allow` (default), `Forbid` (skip if the last run is still going) or `Replace`.
- `timeZone: "Asia/Kolkata"`: without it, the schedule uses the control plane's time zone, usually UTC.

> A CronJob can occasionally run twice or miss a run. Write the task so that running it again is harmless.

:::commands
kubectl create job migrate --image=busybox:1.37 -- sh -c "echo done" | Create a Job
kubectl get jobs | Completions
kubectl logs job/migrate | Output
kubectl create cronjob report --image=busybox:1.37 --schedule="0 2 * * *" -- echo report | Create a CronJob
kubectl create job test-run --from=cronjob/report | Run a CronJob now
kubectl wait --for=condition=complete job/migrate --timeout=60s | Wait, useful in scripts
:::quiz
? Which restartPolicy values may a Job use?
+ Never or OnFailure
- Always or Never
- Only Always
- Any of the three
! Always would restart a finished task forever.
? What does the schedule */15 * * * * mean?
+ Every 15 minutes
- At 15 minutes past each hour only
- Every 15 hours
- On the 15th of each month
! */n means every n units of that field.
? A nightly job sometimes runs for longer than a day. How do you prevent overlap?
+ concurrencyPolicy: Forbid
- parallelism: 0
- backoffLimit: 1
- restartPolicy: Never
! Forbid skips a run while the previous one is still active.

## autoscaling | Autoscaling | 7
There are three separate things to scale.

[[hpa]]

| Scaler | Changes | Based on |
|---|---|---|
| **HPA** (Horizontal Pod Autoscaler) | Number of pods | CPU, memory or custom metrics |
| **VPA** (Vertical Pod Autoscaler) | Requests of each pod | Past use. A separate add-on |
| **Cluster Autoscaler** or **Karpenter** | Number of nodes | Pods that cannot be scheduled |

### HPA
```yaml
apiVersion: autoscaling/v2
kind: HorizontalPodAutoscaler
metadata: { name: web }
spec:
  scaleTargetRef: { apiVersion: apps/v1, kind: Deployment, name: web }
  minReplicas: 2
  maxReplicas: 10
  metrics:
    - type: Resource
      resource:
        name: cpu
        target: { type: Utilization, averageUtilization: 60 }
```

**desired = ceil(current replicas × current use ÷ target)**. With 4 pods at 90% and a target of 60%: 4 × 90 ÷ 60 = **6 pods**.

### It needs two things
1. **metrics-server** installed.
2. **CPU requests** on the pods. The percentage is measured against the *request*. Without one, TARGETS shows `<unknown>` and nothing scales.

### Behaviour
It scales up quickly, but waits 5 minutes before scaling down, so it does not bounce. When you use an HPA, leave `replicas` out of your manifest, or every deploy will reset the count.

For queue length or other events, look at **KEDA**, which can also scale to zero.

:::commands
kubectl autoscale deployment web --min=2 --max=10 --cpu=60% | Create an HPA (older versions: --cpu-percent=60)
kubectl get hpa | Current use and replicas
kubectl describe hpa web | Why it did or did not scale
kubectl top pods | The numbers it sees
:::quiz
? An HPA shows cpu: <unknown>/60%. What is a likely cause?
+ The pods have no CPU request
- The target is set too high
- The Deployment has a readiness probe
- The Service has no endpoints
! Utilisation is a percentage of the request. A missing metrics-server gives the same symptom.
? 3 pods run at 100% CPU, and the target is 50%. How many pods will the HPA want?
+ 6
- 4
- 5
- 2
! 3 × 100 ÷ 50 = 6.
? The HPA added pods, but they are Pending because no node has room. What adds nodes?
+ Cluster Autoscaler or Karpenter
- The VPA
- kube-proxy
- A higher maxReplicas
! Node scalers react to pods that cannot be scheduled.
