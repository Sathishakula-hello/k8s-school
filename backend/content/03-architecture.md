# Architecture | What is inside a cluster, and how a request moves through it

## architecture | The big picture | 7
A cluster is a set of machines, called **nodes**, in two groups:

- The **control plane** makes decisions: it stores the desired state and schedules work.
- **Worker nodes** run your containers.

[[arch]]

### What happens when you create a Deployment
[[flow]]

1. `kubectl` sends your YAML to the **API server** over HTTPS.
2. The API server checks who you are (authentication), whether you may do this (authorization), and whether the object is valid (admission). It then saves it in **etcd**.
3. The **Deployment controller** notices the new Deployment and creates a ReplicaSet. The **ReplicaSet controller** creates the Pods. They have no node yet, so they are `Pending`.
4. The **scheduler** picks a node for each pod and writes that choice to the API server.
5. The **kubelet** on that node sees a pod assigned to it and asks **containerd** to pull the image and start it.
6. The kubelet reports status back, and `kubectl get pods` shows `Running`.

> Components never call each other directly. They all watch the API server and react. So any of them can restart without losing work.

:::commands
kubectl cluster-info | Address of the control plane
kubectl get nodes -o wide | Nodes with IP, OS and runtime
kubectl get pods -n kube-system | The cluster's own components
kubectl get events --sort-by=.lastTimestamp | Follow the steps above as they happen
:::quiz
? Which component is the only one that reads and writes etcd?
+ The API server
- The scheduler
- The kubelet
- The controller manager
! Everything else goes through the API server, which keeps checks and access control in one place.
? A new pod exists but has no node yet. Which component acts next?
+ The scheduler
- kube-proxy
- The container runtime
- CoreDNS
! The scheduler watches for pods without a node and assigns one.
? How does the kubelet learn that it should start a pod?
+ It watches the API server for pods assigned to its node
- The scheduler sends it a direct message
- etcd calls it when data changes
- kubectl connects to it over SSH
! Components communicate by watching the API server.

## control-plane | Control plane components | 7
### kube-apiserver
The front door. Every `kubectl` command, controller and node talks to it over a REST API. It holds no state itself, so you can run several copies behind a load balancer.

### etcd
A consistent key-value store that holds **all cluster state**. If you lose etcd without a backup, you lose the cluster's definition. It uses the Raft protocol and needs a **majority** of members to accept writes:

| Members | Majority needed | Can lose |
|---|---|---|
| 1 | 1 | 0 |
| 3 | 2 | 1 |
| 4 | 3 | 1 |
| 5 | 3 | 2 |

A fourth member adds no safety, which is why etcd clusters have odd sizes.

### kube-scheduler
Chooses a node for each new pod in two steps: **filter** out nodes that cannot run it (not enough CPU, wrong labels, taints), then **score** the rest and take the best. It only *decides*. It does not start anything.

### kube-controller-manager
Runs the built-in reconciliation loops in one process: Deployments, ReplicaSets, Jobs, node health, service accounts and more.

### cloud-controller-manager
On a cloud provider, creates load balancers and routes, and tracks the machines behind nodes.

### Where they run
With kubeadm these are **static pods**: the kubelet starts them from files in `/etc/kubernetes/manifests`, with no API server needed. That is how the API server itself can start. On EKS, GKE and AKS the provider runs them and you never see them.

:::commands
kubectl get pods -n kube-system -l tier=control-plane | The control plane as static pods
kubectl logs -n kube-system kube-scheduler-controlplane | Scheduler logs
ls /etc/kubernetes/manifests | Static pod files, on the control plane node
etcdctl endpoint health | Check etcd
:::quiz
? The scheduler is down. What still works?
+ Running pods continue, but new pods stay Pending
- All pods stop within a minute
- New pods run on a random node
- kubectl can no longer list pods
! Existing pods are run by the kubelet. Only the choice of node for new pods stops.
? How many members can a 5-member etcd cluster lose and still accept writes?
+ 2
- 1
- 3
- 4
! It needs a majority of 3, so it survives losing 2.
? How does the API server start on a kubeadm cluster if pods are normally created through the API server?
+ The kubelet starts it from a file in /etc/kubernetes/manifests
- A Deployment creates it
- etcd launches it as a child process
- The scheduler places it first
! Static pods are run by the kubelet straight from disk.
? What are the scheduler's two phases?
+ Filter, then score
- Pull, then run
- Watch, then delete
- Cordon, then drain
! It removes nodes that cannot run the pod, then ranks the ones that can.

## worker-nodes | Worker node components | 5
Every node, including control plane nodes, runs three things.

### kubelet
The agent on the node. It takes the pods assigned to it, has the runtime start their containers, runs **probes**, restarts failed containers and reports status. It is a system service, not a pod, so when a node is `NotReady` this is the first thing to check.

### Container runtime
Pulls images and runs containers. Usually **containerd** or **CRI-O**.

### kube-proxy
Programs the node's packet rules so that traffic for a Service's virtual IP reaches a real pod. Despite the name, traffic does not pass through a proxy process: the kernel forwards it. Some network plugins, such as Cilium, can replace it.

### When a node dies
The kubelet renews a lease every 10 seconds. After about 40 seconds of silence the node becomes `NotReady` and is tainted. Pods tolerate that for 300 seconds by default, then they are evicted, and their controllers create replacements elsewhere. So by default **expect over five minutes** before pods move off a dead node.

:::commands
kubectl get nodes | Node status
kubectl describe node node01 | Capacity, conditions, taints and pods
systemctl status kubelet | Check the agent, on the node
journalctl -u kubelet -n 50 | Read its logs, on the node
kubectl top nodes | CPU and memory use, needs metrics-server
:::quiz
? A node shows NotReady. What is the best first check on that node?
+ The kubelet service and its logs
- The CoreDNS configuration
- The Deployment's replica count
- The Helm release history
! The kubelet reports node status. If it stops, the node goes NotReady.
? What does kube-proxy do?
+ Programs rules that send Service traffic to pods
- Terminates TLS for incoming requests
- Pulls images through a proxy
- Assigns IP addresses to pods
! Pod IPs come from the CNI plugin. TLS is usually ended by an ingress or gateway.
? With default settings, roughly how long until pods on a dead node are replaced?
+ A little over five minutes
- About ten seconds
- About one hour
- They are never replaced
! About 40 seconds to notice, then a 300-second toleration.

## kubectl-yaml | kubectl and YAML | 8
### Every object has the same shape
```yaml
apiVersion: v1          # which API group and version
kind: Pod               # what type of object
metadata:               # name, namespace, labels
  name: web
  labels:
    app: web
spec:                   # what you want
  containers:
    - name: web
      image: nginx:1.29
```
Kubernetes adds a fifth part, `status`, which is what is true right now. Controllers exist to bring `status` in line with `spec`.

### Three ways to work
- **Imperative commands**: `kubectl create deployment …`. Quick for learning and one-off tasks.
- **Imperative with files**: `kubectl create -f`. Fails if the object exists.
- **Declarative**: `kubectl apply -f`. Creates or updates. Keep these files in Git.

### Let kubectl write your YAML
Do not type manifests from memory:

```
kubectl create deployment web --image=nginx:1.29 --dry-run=client -o yaml > web.yaml
```

### Find any field
`kubectl explain pod.spec.containers.livenessProbe` prints the documentation for exactly the version your cluster runs.

### YAML mistakes that cost an hour
- Tabs are not allowed. Indent with spaces.
- A dash starts a list item. `containers` is a list, so each container begins with `-`.
- `"true"` is text and `true` is a boolean. Environment variable values must be text, so quote them.

:::commands
kubectl get pods -o wide | More columns
kubectl get pod web -o yaml | The full object
kubectl describe pod web | Readable summary with events
kubectl explain pod.spec | Built-in documentation
kubectl apply -f web.yaml | Create or update from a file
kubectl diff -f web.yaml | Preview what apply would change
kubectl api-resources | All types, short names and API groups
kubectl get pods -o jsonpath='{.items[*].metadata.name}' | Extract single fields
:::quiz
? Which field holds what you want, as opposed to what is currently true?
+ spec
- status
- metadata
- kind
! Controllers work to make status match spec.
? You run kubectl create -f web.yaml twice. What happens the second time?
+ It fails with AlreadyExists
- It updates the object silently
- It creates a second copy
- It deletes and recreates the object
! create is for new objects. apply handles both creating and updating.
? What does --dry-run=client -o yaml do?
+ Prints the manifest without creating anything
- Creates the object for a short time
- Validates the file on every node
- Exports an existing object to Git
! It is the fastest way to get a correct starting manifest.
? An environment variable is written as value: true and is rejected. Why?
+ Values must be strings, so it needs quotes
- true is a reserved word in Kubernetes
- Booleans must be capitalised
- Environment variables need a Secret
! Write value: "true". The same applies to numbers.
