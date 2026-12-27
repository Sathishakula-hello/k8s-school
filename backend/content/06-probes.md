# Health probes | Startup, liveness and readiness, and how to tune them

## probes-overview | Why probes exist | 6
Without probes, Kubernetes knows one thing about your container: **is the main process running?** That misses the two most common failures:

- The process is alive but stuck, for example in a deadlock. Nothing restarts it.
- The process is alive but still loading. Users are sent to it and get errors.

Probes are questions the **kubelet** keeps asking the container. There are three, and each has a different consequence:

| Probe | It asks | If it keeps failing |
|---|---|---|
| **Startup** | Has it finished starting? | The container is restarted |
| **Liveness** | Is it stuck beyond recovery? | The container is restarted |
| **Readiness** | Can it take traffic right now? | The pod is removed from Services, **not** restarted |

[[probesim]]

### Order
If there is a startup probe, liveness and readiness **wait until it succeeds once**. After that it never runs again. The other two run for the rest of the container's life.

### If you leave one out
A missing probe counts as success. No readiness probe means the pod gets traffic the moment the process starts.

:::commands
kubectl describe pod web | Shows each probe and its failures in Events
kubectl get pods | READY 0/1 with status Running points to a readiness problem
kubectl explain pod.spec.containers.livenessProbe | All probe fields
kubectl get endpointslices | See which pods receive traffic
:::quiz
? A readiness probe fails. What does Kubernetes do?
+ Stops sending Service traffic to that pod
- Restarts the container
- Deletes the pod
- Moves the pod to another node
! The pod keeps running and gets traffic again once the probe passes.
? Which component runs the probes?
+ The kubelet on the pod's node
- The API server
- The Service
- The scheduler
! Checks are local to the node, so they do not depend on the control plane being up.
? A container has no readiness probe. When does it start receiving traffic?
+ As soon as it is running
- Never
- After 30 seconds
- After the liveness probe passes
! A probe that is not defined counts as passed.
? Which probe stops running after its first success?
+ Startup
- Liveness
- Readiness
- All of them
! Its only job is to say that starting is finished.

## startup-probe | Startup probe | 7
### The problem
A Java app takes 90 seconds to start. A liveness probe checks every 10 seconds and gives up after 3 failures, so it kills the container at about 30 seconds. It starts again, is killed again, and **never comes up**.

You could add `initialDelaySeconds: 120` to the liveness probe. But then a fast start still waits two minutes for protection, and a start slower than usual still dies.

### The solution
```yaml
containers:
  - name: api
    image: ghcr.io/acme/api:3.1
    ports:
      - { name: http, containerPort: 8080 }
    startupProbe:
      httpGet: { path: /healthz, port: http }
      periodSeconds: 5
      failureThreshold: 60      # up to 5 × 60 = 300 seconds
    livenessProbe:
      httpGet: { path: /healthz, port: http }
      periodSeconds: 10
      failureThreshold: 3
```

**Time allowed = `periodSeconds` × `failureThreshold`.** This is a maximum, not a delay: if the app is up after 40 seconds, liveness takes over at 40 seconds.

### Choosing numbers
1. Measure the slowest start you have seen, on a busy node with a cold cache.
2. Allow two or three times that.
3. Keep `periodSeconds` small (2–5), so a fast start is noticed quickly.

### Do you need one?
Yes if starting takes longer than about 20–30 seconds, or varies a lot. An app that starts in two seconds does not.

:::commands
kubectl get pod api -w | READY stays 0/1 until the startup probe passes
kubectl describe pod api | Look for "Startup probe failed"
kubectl logs api --previous | What the app was doing when it was killed
:::quiz
? periodSeconds is 5 and failureThreshold is 60. How long may the app take to start?
+ 300 seconds
- 60 seconds
- 65 seconds
- 12 seconds
! Multiply the two.
? With that setting, the app is ready after 40 seconds. When do liveness checks begin?
+ At about 40 seconds
- At 300 seconds
- At 60 seconds
- Immediately at start
! The startup probe hands over as soon as it succeeds.
? Why is a startup probe better than a long initialDelaySeconds on liveness?
+ It adapts to how long the start really takes
- It uses less memory
- It runs on the control plane
- It lets the pod skip readiness checks
! A fixed delay is too long for fast starts and too short for slow ones.

## liveness-probe | Liveness probe | 7
A liveness probe answers one question: **would a restart help?** Use it for a process that is running but can never recover, such as a deadlock.

```yaml
livenessProbe:
  httpGet:
    path: /healthz
    port: 8080
  periodSeconds: 10
  timeoutSeconds: 2
  failureThreshold: 3
```
After three failures in a row the kubelet restarts the **container**. The pod keeps its name, node and IP, and the RESTARTS counter goes up.

### The mistake that takes down whole systems
**Never check a database or another service in a liveness probe.**

Picture 20 pods whose `/healthz` queries the database. The database slows down for a minute. All 20 probes fail and all 20 containers restart. They come back with empty caches and open new connections together, which hits the struggling database even harder. A short slowdown has become an outage, caused by the health check.

A liveness endpoint should do almost nothing: return 200 to show that the process can still answer.

### Do you need one?
If your app exits when something goes badly wrong, Kubernetes already restarts it. A liveness probe helps only if it can *hang*. A bad liveness probe is worse than none, so if you are unsure, start with readiness.

:::commands
kubectl get pods | A rising RESTARTS count is the sign
kubectl describe pod web | Look for "Liveness probe failed" and "Killing"
kubectl logs web --previous | Output from the killed container
kubectl get pod web -o jsonpath='{.status.containerStatuses[0].restartCount}' | Only the count
:::quiz
? What does a failing liveness probe cause?
+ A restart of the container inside the same pod
- A new pod on a different node
- Removal of the Deployment
- A rollback to the last version
! The pod object stays. Only the container is replaced.
? Why should a liveness probe not check the database?
+ A database problem would restart every pod at once
- Databases block health checks
- Probes cannot open network connections
- It would need a Secret in the probe
! Restarting the app cannot fix the database, and makes the load worse.
? Your app exits with an error when it hits a fatal problem. How important is a liveness probe?
+ Less important, since Kubernetes restarts exited containers anyway
- Essential, because nothing else restarts it
- Forbidden for apps that exit
- Required before a readiness probe works
! Liveness adds value for processes that hang without exiting.

## readiness-probe | Readiness probe | 7
A readiness probe answers: **should this pod get traffic right now?** Unlike liveness, failing is a normal, temporary state.

```yaml
readinessProbe:
  httpGet:
    path: /ready
    port: 8080
  periodSeconds: 5
  failureThreshold: 2
```

When it fails, the pod's address leaves the Service's endpoints. The pod keeps running, and returns when the probe passes.

### It also protects rollouts
A Deployment removes old pods **only as new ones become ready**. With a good readiness probe, a broken version never becomes ready, so the rollout stops with the old version still serving. Without one, the new pods count as ready at once and the bad version replaces everything.

> If you add only one probe, make it readiness.

### What to check
- Warm-up done: caches loaded, connection pool open.
- Things only *this pod* can be missing.

Be careful with shared dependencies here too. If every pod checks the same database and it blips, **all pods become unready together** and users get connection errors rather than a helpful error page. Often it is better to stay ready and handle the failure in the app.

### Liveness and readiness together
Use different endpoints: `/healthz` that does nearly nothing, and `/ready` that checks more. If you must share one, give liveness a much higher `failureThreshold`, so the pod leaves traffic long before it is restarted.

:::commands
kubectl get pods | READY 0/1 with status Running means not ready
kubectl get endpointslices -l kubernetes.io/service-name=web | Which pods get traffic
kubectl describe pod web | Look for "Readiness probe failed"
kubectl rollout status deployment/web | Waits until the new pods are ready
:::quiz
? A new version never passes its readiness probe. What happens to the rollout?
+ It stalls and old pods keep serving
- It completes and users see errors
- It deletes the Deployment
- It restarts the new pods until they pass
! Old pods are removed only as new ones become ready.
? A pod shows READY 0/1, STATUS Running, RESTARTS 0. What is most likely?
+ Its readiness probe is failing
- Its liveness probe is failing
- Its image cannot be pulled
- It has been evicted
! A liveness failure would raise the restart count.
? What is the risk of every pod's readiness check testing the same database?
+ A brief database problem removes all pods from the Service
- The database stores the probe results
- The pods restart in a loop
- The Service IP changes
! With no endpoints left, clients get connection errors.

## probe-tuning | Probe types and tuning | 7
### Four ways to ask
```yaml
httpGet:   { path: /healthz, port: 8080 }     # success = status 200–399
tcpSocket: { port: 5432 }                     # success = the port accepts a connection
exec:      { command: ["pg_isready"] }        # success = exit code 0
grpc:      { port: 9000 }                     # standard gRPC health service
```
Prefer `httpGet` or `grpc`. `tcpSocket` only shows that something is listening. `exec` starts a process for every check, which adds up with many pods and short periods.

### The settings
| Field | Default | Meaning |
|---|---|---|
| initialDelaySeconds | 0 | Wait before the first check |
| periodSeconds | 10 | Time between checks |
| timeoutSeconds | 1 | How long one check may take |
| failureThreshold | 3 | Failures in a row before acting |
| successThreshold | 1 | Passes needed to recover. Must be 1 for startup and liveness |

The default timeout of **one second** surprises people. A garbage collection pause or a busy node can exceed it.

### A complete example
```yaml
startupProbe:
  httpGet: { path: /healthz, port: http }
  periodSeconds: 3
  failureThreshold: 40         # up to 2 minutes to start
readinessProbe:
  httpGet: { path: /ready, port: http }
  periodSeconds: 5
  timeoutSeconds: 2
  failureThreshold: 2          # out of traffic after about 10 s
livenessProbe:
  httpGet: { path: /healthz, port: http }
  periodSeconds: 10
  timeoutSeconds: 3
  failureThreshold: 6          # restart after about 60 s
```
Readiness reacts quickly because it is cheap to undo. Liveness is patient because a restart is not.

### When a probe fails
1. `kubectl describe pod` and read the Events.
2. **connection refused**: wrong port, not started yet, or the app listens only on `127.0.0.1`. It must listen on `0.0.0.0`.
3. **statuscode: 404**: wrong path.
4. **context deadline exceeded**: too slow, so raise `timeoutSeconds` or make the endpoint cheaper.

:::commands
kubectl describe pod web | Read the exact probe error
kubectl exec web -- wget -qO- http://localhost:8080/healthz | Ask the same question by hand
kubectl edit deployment web | Change the probe settings
kubectl get events | Recent probe failures
:::quiz
? What is the default probe timeout?
+ 1 second
- 10 seconds
- 30 seconds
- There is none
! It is short, so slow endpoints fail under load.
? A probe says "connection refused", but the app works from inside the container. What is a common cause?
+ The app listens only on 127.0.0.1
- The image tag is latest
- The Service has no selector
- The pod has no labels
! The kubelet connects to the pod's IP, so the app must listen on 0.0.0.0.
? Why should liveness usually have a higher failureThreshold than readiness?
+ A restart costs more than a pause in traffic
- Liveness checks are more accurate
- Readiness runs only once
- Kubernetes requires them to differ
! Take the pod out of traffic first, and restart only if it stays broken.
? Which HTTP status counts as a pass for httpGet?
+ Any from 200 to 399
- Only 200
- Any below 500
- Any response at all
! Redirects count as success, which can hide a problem such as a redirect to a login page.
