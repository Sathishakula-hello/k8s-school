# Pods | The smallest thing Kubernetes runs

## pods | What a pod is | 7
Kubernetes does not run containers directly. It runs **pods**: one or more containers that are always placed together on one node and share a network and storage.

[[pod]]

Containers in a pod:
- share **one IP address**, so they reach each other on `localhost` and cannot use the same port
- can share **volumes**
- are scheduled, started and removed **together**

### One container per pod is normal
Add a second only if it exists to help the first and must live on the same node, such as a log shipper or a local proxy. A web app and its database should be **separate pods**, because you will want to scale and update them separately.

### Pods are disposable
A pod is never repaired or moved. If its node dies, the pod is gone, and a *new* pod with a new name and IP replaces it, provided something is managing it. So:

- never rely on a pod's IP. Use a Service.
- do not create bare pods for real work. Use a Deployment, which replaces them.

### A minimal pod
```yaml
apiVersion: v1
kind: Pod
metadata:
  name: web
  labels:
    app: web
spec:
  containers:
    - name: web
      image: nginx:1.29
      ports:
        - containerPort: 80
```
`containerPort` is documentation. It does not open or block anything.

:::commands
kubectl run web --image=nginx:1.29 --port=80 | Create a pod
kubectl get pods -o wide | List pods with IP and node
kubectl describe pod web | Details and events
kubectl logs web | Container output
kubectl exec -it web -- sh | Shell inside the container
kubectl port-forward pod/web 8080:80 | Reach the pod from your machine
kubectl delete pod web | Delete it
kubectl run web --image=nginx:1.29 --dry-run=client -o yaml | Generate the YAML
:::quiz
? Two containers in one pod need to talk. What address do they use?
+ localhost
- The Service's cluster IP
- The node's IP address
- The other container's image name
! They share one network namespace, so they also cannot both listen on the same port.
? A node fails, and a bare pod (no Deployment) was on it. What happens?
+ The pod is lost and nothing replaces it
- It moves to another node with the same IP
- The scheduler restarts it elsewhere
- It resumes from a snapshot
! Only a controller such as a ReplicaSet creates replacements.
? Should a web app and its database share a pod?
+ No, they need to scale and update separately
- Yes, it lowers network latency
- Yes, because they share data
- No, a pod may have only one container
! Three web replicas would mean three separate databases.
? What does containerPort do if you leave it out?
+ Nothing breaks, because it is informational
- The container cannot receive traffic
- The pod stays in Pending
- The port defaults to 80
! It is still useful to name ports, since Services and probes can refer to the name.

## pod-lifecycle | Lifecycle, restarts and shutdown | 8
### Phases
[[lifecycle]]

| Phase | Meaning |
|---|---|
| Pending | Accepted, but waiting for a node or an image |
| Running | On a node, and at least one container has started |
| Succeeded | All containers exited with code 0 and will not restart |
| Failed | All ended, at least one with an error |
| Unknown | The node cannot be reached |

The STATUS column in `kubectl get pods` often shows something more useful, the *reason*:

- **ImagePullBackOff**: wrong image name or tag, or missing registry credentials
- **CrashLoopBackOff**: the container starts, exits, and Kubernetes waits longer before each retry
- **CreateContainerConfigError**: a ConfigMap or Secret it needs does not exist
- **OOMKilled**: it used more memory than its limit

### restartPolicy
- `Always` (default): for servers
- `OnFailure`: for jobs that should retry
- `Never`: for jobs where you want to see the failure

Restarts happen **on the same node, in the same pod**, with delays of 10s, 20s, 40s… up to 5 minutes.

### Graceful shutdown
When a pod is deleted, two things start **at the same time**: it is removed from Service endpoints, and its containers receive `SIGTERM`. After `terminationGracePeriodSeconds` (30 by default), anything still running gets `SIGKILL`.

Because the two run in parallel, a pod can receive a few new requests *after* SIGTERM. Apps should finish their current requests, and a short pause helps:

```yaml
spec:
  terminationGracePeriodSeconds: 45
  containers:
    - name: web
      image: nginx:1.29
      lifecycle:
        preStop:
          sleep:
            seconds: 5
```

:::commands
kubectl get pod web -w | Watch the status change
kubectl logs web --previous | Logs from before the last restart
kubectl get events | What happened recently
kubectl delete pod web --grace-period=60 | Allow more time to shut down
kubectl delete pod web --force --grace-period=0 | Remove at once, as a last resort
:::quiz
? A pod shows CrashLoopBackOff. Which command helps most?
+ kubectl logs POD --previous
- kubectl scale --replicas=0
- kubectl get nodes
- kubectl cordon
! The current container may have only just started. The reason is in the one that crashed.
? What signal does a container receive first when its pod is deleted?
+ SIGTERM
- SIGKILL
- SIGHUP
- SIGSTOP
! SIGKILL follows if it is still running after the grace period.
? Why add a short preStop sleep?
+ Traffic can still arrive while endpoints are being updated
- The image needs time to be deleted
- The scheduler requires a pause
- It resets the restart counter
! Endpoint removal and SIGTERM happen in parallel, so a pause avoids dropped requests.
? A container exits with code 0 and restartPolicy is Always. What happens?
+ It is started again
- The pod becomes Succeeded
- The pod is deleted
- The pod moves to another node
! Always means always, even after success. That is why a one-off task needs a Job.

## init-sidecar | Init containers and sidecars | 7
### Init containers
They run **before** the app containers, one after another, and each must finish successfully. Use them to wait for a dependency, run a migration or download files.

```yaml
spec:
  initContainers:
    - name: wait-for-db
      image: busybox:1.37
      command: ["sh", "-c", "until nslookup db; do sleep 2; done"]
  containers:
    - name: api
      image: nginx:1.29
```
While they run, the status shows `Init:0/1`.

### Sidecars
A sidecar runs **beside** the app: shipping logs, refreshing certificates, proxying traffic. The native form is an init container with `restartPolicy: Always`:

```yaml
spec:
  initContainers:
    - name: log-shipper
      image: busybox:1.37
      restartPolicy: Always          # this makes it a sidecar
      command: ["sh", "-c", "tail -F /logs/app.log"]
      volumeMounts: [{ name: logs, mountPath: /logs }]
  containers:
    - name: app
      image: nginx:1.29
      volumeMounts: [{ name: logs, mountPath: /logs }]
  volumes:
    - name: logs
      emptyDir: {}
```
A native sidecar (stable since v1.33) starts before the app, stops after it, and does not keep a Job running forever. A plain second container guarantees none of that.

### Which one?
| Need | Use |
|---|---|
| Do something once, before the app | Init container |
| Run alongside the app the whole time | Sidecar |
| Something other pods use as well | A separate Deployment |

:::commands
kubectl logs POD -c wait-for-db | Logs from one named container
kubectl logs POD --all-containers | Logs from all of them
kubectl exec -it POD -c app -- sh | Choose the container to enter
kubectl describe pod POD | Shows init containers and their state
:::quiz
? A pod is stuck in Init:0/1. What does that mean?
+ The first init container has not finished
- The main container is crashing
- The image cannot be pulled
- No node has enough memory
! App containers do not start until every init container succeeds.
? How do you declare a native sidecar?
+ An init container with restartPolicy: Always
- A container with sidecar: true
- A second pod with the same labels
- A container that listens on another port
! This gives it an ordered start and stop around the app.
? How do two containers in a pod share files?
+ They mount the same volume
- They read each other's root filesystem
- They use a Service
- They copy files with kubectl cp
! An emptyDir volume lives as long as the pod and suits this well.

## resources | Requests, limits and QoS | 8
```yaml
resources:
  requests:            # reserved, used for scheduling
    cpu: 250m          # a quarter of a core
    memory: 256Mi
  limits:              # the most it may use
    memory: 256Mi
```

- **Requests** are what the scheduler counts. A node fits a pod only if its unreserved capacity covers the requests, whatever the *actual* use is.
- **Limits** are enforced at run time.

### CPU and memory behave differently
| Over the limit | What happens |
|---|---|
| CPU | Throttled: the container slows down |
| Memory | Killed: `OOMKilled`, exit code 137 |

CPU can be handed out again a moment later. Memory cannot be taken back without killing the process.

> A sensible default: always set requests, set the memory limit equal to the memory request, and think twice before setting a CPU limit. CPU limits often cause slow responses on nodes that have idle CPU.

### Units
`1000m` = 1 CPU core. `Mi` and `Gi` are powers of 1024. Beware of lower-case `m` for memory: `128m` means 0.128 bytes.

### QoS classes
When a node runs out of memory, this decides who is evicted first:

1. **BestEffort**: no requests or limits. Goes first.
2. **Burstable**: some set.
3. **Guaranteed**: every container has CPU and memory limits equal to its requests. Goes last.

### Defaults for a namespace
A **LimitRange** gives containers default requests and limits. A **ResourceQuota** caps the namespace's total.

:::commands
kubectl set resources deployment web --requests=cpu=100m,memory=128Mi --limits=memory=128Mi | Set on a Deployment
kubectl top pods | Actual use, needs metrics-server
kubectl describe node node01 | How much of the node is reserved
kubectl get pod web -o jsonpath='{.status.qosClass}' | The QoS class
kubectl create quota team --hard=pods=20,requests.cpu=4 | Cap a namespace
:::quiz
? A container exceeds its memory limit. What happens?
+ It is killed with reason OOMKilled
- It is slowed down until it frees memory
- It is moved to a larger node
- Its limit is raised automatically
! Only CPU is throttled.
? A pod is Pending with "Insufficient cpu", but the nodes are nearly idle. Why?
+ The scheduler counts requests, not actual use
- Idle nodes go to sleep
- CPU limits are set too low
- metrics-server is not installed
! Other pods have reserved the CPU, even if they are not using it.
? Which pods are evicted first when a node runs out of memory?
+ BestEffort
- Guaranteed
- Burstable
- Whichever is newest
! They promised nothing about their needs, so they are first to go.
? What does cpu: 250m mean?
+ A quarter of one CPU core
- 250 CPU cores
- 250 megahertz
- 250 megabytes of CPU cache
! m stands for milli: 1000m is one core.
