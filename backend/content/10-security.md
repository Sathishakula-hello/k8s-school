# Security and scheduling | Who can do what, and which pods run where

## rbac | RBAC: who can do what | 8
**Role-Based Access Control** has two halves: *what* is allowed, and *who* it is given to.

[[rbac]]

| | In one namespace | In the whole cluster |
|---|---|---|
| **What** | Role | ClusterRole |
| **Who gets it** | RoleBinding | ClusterRoleBinding |

```yaml
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: pod-reader, namespace: shop }
rules:
  - apiGroups: [""]                    # "" is the core group
    resources: [pods, pods/log]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: read-pods, namespace: shop }
subjects:
  - kind: ServiceAccount
    name: ci
    namespace: shop
roleRef:
  kind: Role
  name: pod-reader
  apiGroup: rbac.authorization.k8s.io
```

- Nothing is allowed unless a rule says so. There are no deny rules.
- A **RoleBinding can point to a ClusterRole**. The permissions then apply only in that namespace. This lets you write a role once and reuse it.
- `roleRef` cannot be changed. Delete the binding and create it again.

### Dangerous permissions
`create pods`, `get secrets`, `*` on anything, `escalate`, `bind` and `impersonate` can each lead to far more access than they seem to give. `cluster-admin` should belong to very few people and no applications.

### Always test
```
kubectl auth can-i delete pods -n shop --as=system:serviceaccount:shop:ci
```

:::commands
kubectl create role pod-reader --verb=get,list,watch --resource=pods -n shop | Create a Role
kubectl create rolebinding read-pods --role=pod-reader --serviceaccount=shop:ci -n shop | Give it to a service account
kubectl create clusterrolebinding ops-view --clusterrole=view --user=asha | Give a user read access everywhere
kubectl auth can-i list pods -n shop --as=system:serviceaccount:shop:ci | Test as someone else
kubectl auth can-i --list | Everything you may do
kubectl describe role pod-reader -n shop | Read a role
:::quiz
? A RoleBinding in namespace shop points to the ClusterRole view. What does the user get?
+ View access in shop only
- View access in every namespace
- Nothing, as the types do not match
- Admin access in shop
! The kind of binding decides the reach.
? How do you forbid one action to a user who has a broad role?
+ Give them a narrower role, as there are no deny rules
- Add a rule with the verb deny
- Create a second binding with lower priority
- Add an annotation to the user
! RBAC only adds permissions.
? Which command tests what a service account may do?
+ kubectl auth can-i … --as=system:serviceaccount:NS:NAME
- kubectl describe serviceaccount NAME
- kubectl get rolebinding --test
- kubectl exec into a pod using it
! It asks the API server directly, which is faster and more reliable than reading roles by eye.

## service-accounts | Service accounts | 5
People use user accounts. **Pods use service accounts** to talk to the API server.

- Every namespace has one named `default`, and pods use it unless told otherwise.
- Kubernetes mounts a short-lived token into the pod and refreshes it automatically.
- The `default` account has almost no permissions. Leave it that way.

```yaml
apiVersion: v1
kind: ServiceAccount
metadata: { name: ci, namespace: shop }
---
spec:
  serviceAccountName: ci
  automountServiceAccountToken: true
```

### Two rules
1. **One service account per app.** If you give permissions to `default`, every pod in the namespace gets them.
2. **Most apps never call the Kubernetes API.** For those, set `automountServiceAccountToken: false`, so that a break-in does not find a token.

### Cloud permissions
Cloud providers can link a service account to a cloud role: IRSA or Pod Identity on AWS, Workload Identity on Google Cloud and Azure. The pod gets temporary credentials, and no key is stored in a Secret.

:::commands
kubectl create serviceaccount ci -n shop | Create one
kubectl get sa -n shop | List them
kubectl create token ci -n shop | Short-lived token, for use outside the cluster
kubectl set serviceaccount deployment/web ci | Use it in a Deployment
kubectl auth whoami | Who does the API server think I am?
:::quiz
? Which account does a pod use if you do not specify one?
+ The namespace's default service account
- The user who created it
- cluster-admin
- None at all
! It is best to keep that account without permissions.
? Your app never calls the Kubernetes API. What is the good practice?
+ Turn off token mounting
- Bind it to cluster-admin
- Give it a permanent token
- Run it in kube-system
! A token that is not there cannot be stolen.
? How should a pod on AWS get access to an S3 bucket?
+ Link its service account to an IAM role
- Put access keys in a ConfigMap
- Bake the keys into the image
- Make the bucket public
! The pod receives temporary credentials that rotate by themselves.

## pod-security | Security context and Pod Security | 7
Containers share the node's kernel, so reduce what a compromised one can do.

```yaml
spec:
  securityContext:
    runAsNonRoot: true
    runAsUser: 10001
    fsGroup: 10001
    seccompProfile: { type: RuntimeDefault }
  containers:
    - name: api
      image: ghcr.io/stefanprodan/podinfo:6.9.3
      securityContext:
        allowPrivilegeEscalation: false
        readOnlyRootFilesystem: true
        capabilities: { drop: [ALL] }
      volumeMounts: [{ name: tmp, mountPath: /tmp }]
  volumes:
    - name: tmp
      emptyDir: {}
```

- **runAsNonRoot**: refuses to start a container that would run as root.
- **readOnlyRootFilesystem**: an attacker cannot write tools to disk. Give the app an `emptyDir` where it does need to write.
- **drop ALL**: removes special kernel permissions. Web apps rarely need any.
- **privileged: true** gives nearly full control of the node. Only for trusted system agents.

> Official `nginx` starts as root on port 80 and fails with these settings. Use `nginxinc/nginx-unprivileged`, which listens on 8080.

### Enforce it for a namespace
**Pod Security Admission** is built in. Turn it on with a label:
```
kubectl label namespace shop pod-security.kubernetes.io/enforce=restricted
```
| Level | Allows |
|---|---|
| privileged | Everything |
| baseline | Blocks the known dangerous settings |
| restricted | Requires the good practice above |

Start with `warn=restricted` to see what would break. For custom rules, such as "only images from our registry", use ValidatingAdmissionPolicy, Kyverno or OPA Gatekeeper.

### Images
Scan them (Trivy, Grype), keep base images small and up to date, and pin versions.

:::commands
kubectl exec POD -- id | Which user is it running as?
kubectl label ns shop pod-security.kubernetes.io/warn=restricted | Warn only
kubectl label ns shop pod-security.kubernetes.io/enforce=restricted | Reject pods that do not comply
trivy image nginx:1.29 | Scan an image for known vulnerabilities
:::quiz
? A pod with runAsNonRoot: true does not start, and its image runs as root. What is a proper fix?
+ Use an image or runAsUser that is not root
- Set privileged: true
- Remove all probes
- Move the pod to kube-system
! The setting did its job by refusing to start as root.
? An app fails after you set readOnlyRootFilesystem, because it writes to /tmp. What do you do?
+ Mount an emptyDir at /tmp
- Make the container privileged
- Add a ConfigMap at /tmp
- Run the app as root
! Give it one writable place and keep the rest read-only.
? How do you enforce the restricted standard on a namespace?
+ With a label on the namespace
- With a Role in the namespace
- With a NetworkPolicy
- With an annotation on each pod
! Pod Security Admission reads the pod-security.kubernetes.io labels.

## scheduling | Taints, affinity and where pods run | 8
The scheduler usually chooses well. These tools let you influence it.

[[taints]]

### nodeSelector: go here
```yaml
nodeSelector: { disk: ssd }
```
The pod runs only on nodes with that label. If there are none, it stays `Pending`.

### Affinity: go here, or prefer to
- `requiredDuringScheduling…`: a hard rule
- `preferredDuringScheduling…`: a wish

**Pod anti-affinity** keeps copies apart. For spreading evenly over nodes or zones, **topology spread constraints** are simpler:
```yaml
topologySpreadConstraints:
  - maxSkew: 1
    topologyKey: topology.kubernetes.io/zone
    whenUnsatisfiable: ScheduleAnyway
    labelSelector: { matchLabels: { app: web } }
```

### Taints and tolerations: keep out, unless
A **taint** on a node repels pods. A **toleration** on a pod lets it ignore that taint.
```
kubectl taint nodes node01 gpu=true:NoSchedule
```
```yaml
tolerations:
  - { key: gpu, operator: Equal, value: "true", effect: NoSchedule }
```
| Effect | New pods | Pods already there |
|---|---|---|
| NoSchedule | Kept out | Stay |
| PreferNoSchedule | Avoided if possible | Stay |
| NoExecute | Kept out | Evicted |

> A toleration *permits*, it does not *attract*. To reserve GPU nodes you need both: a taint to keep others out, and a nodeSelector to bring the GPU pods in.

### Maintenance
`cordon` stops new pods arriving. `drain` also evicts the current ones. A **PodDisruptionBudget** (`minAvailable: 2`) makes a drain wait rather than take down too many copies.

:::commands
kubectl label node node01 disk=ssd | Label a node
kubectl taint nodes node01 gpu=true:NoSchedule | Add a taint
kubectl taint nodes node01 gpu=true:NoSchedule- | Remove it, with a trailing minus
kubectl cordon node01 | No new pods
kubectl drain node01 --ignore-daemonsets --delete-emptydir-data | Empty the node
kubectl uncordon node01 | Back in service
kubectl describe pod POD | FailedScheduling explains why each node was rejected
:::quiz
? You add a toleration for the gpu taint to a pod. Will it now run on the GPU node?
+ It may, but nothing directs it there
- Yes, always
- No, tolerations only affect DaemonSets
- Yes, unless the node is cordoned
! Add a nodeSelector or node affinity to direct it there.
? Which taint effect also removes pods that are already running?
+ NoExecute
- NoSchedule
- PreferNoSchedule
- NoStart
! NoSchedule only concerns new pods.
? You drained a node, did the maintenance and it is Ready, but gets no pods. Why?
+ It is still cordoned
- Its kubelet is stopped
- Its labels were removed
- Drained nodes must be rejoined
! Run kubectl uncordon.
? What does a PodDisruptionBudget with minAvailable: 2 do during a drain?
+ Holds back evictions that would leave fewer than 2 pods
- Creates 2 extra pods
- Cancels the drain
- Protects against node crashes
! It covers voluntary disruptions only. A crash does not ask first.
