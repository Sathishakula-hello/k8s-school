# Configuration and storage | Settings, secrets and data that outlives a pod

## namespaces | Namespaces | 5
A **namespace** divides one cluster into parts. Names must be unique only within a namespace, and access rules, quotas and network policies are applied per namespace.

A new cluster has:

- `default`: where things go if you do not say otherwise
- `kube-system`: the cluster's own components
- `kube-public` and `kube-node-lease`: internal use

### How to divide
By team or by application is common: `shop`, `payments`, `monitoring`. Use separate *clusters* for production and testing if you can, because a namespace is not a hard security wall: the pods still share nodes and a kernel.

### Not everything is in a namespace
Nodes, PersistentVolumes, StorageClasses, ClusterRoles and namespaces themselves belong to the whole cluster.

> `kubectl delete namespace shop` deletes **everything inside it**, with no confirmation.

:::commands
kubectl get ns | List namespaces
kubectl create namespace shop | Create one
kubectl get pods -n shop | Look inside one
kubectl get pods -A | Look in all of them
kubectl config set-context --current --namespace=shop | Make it your default
kubectl api-resources --namespaced=false | Types that have no namespace
:::quiz
? Which of these belongs to a namespace?
+ Service
- Node
- PersistentVolume
- ClusterRole
! The other three belong to the whole cluster.
? Does a namespace block network traffic from other namespaces?
+ No, you need a NetworkPolicy for that
- Yes, always
- Yes, except for kube-system
- Only when RBAC is enabled
! A namespace organises objects. By itself it does not isolate the network.
? What happens when you delete a namespace?
+ Everything inside it is deleted
- Its objects move to default
- It fails if it is not empty
- Only its pods are deleted
! There is no confirmation and no undo.

## configmaps | ConfigMaps | 6
The same image should run in every environment, so settings live outside it. A **ConfigMap** holds plain settings.

```yaml
apiVersion: v1
kind: ConfigMap
metadata: { name: app-config }
data:
  LOG_LEVEL: info
  app.properties: |
    cache.size=200
    theme=dark
```

### As environment variables
```yaml
envFrom:
  - configMapRef: { name: app-config }       # every key
env:
  - name: LEVEL                              # or a single key
    valueFrom:
      configMapKeyRef: { name: app-config, key: LOG_LEVEL }
```

### As files
```yaml
volumeMounts:
  - { name: config, mountPath: /etc/app }
volumes:
  - name: config
    configMap: { name: app-config }          # each key becomes a file
```

### Do updates arrive?
| Used as | After the ConfigMap changes |
|---|---|
| Environment variable | Never, until the pod restarts |
| Mounted file | Within about a minute. The app must re-read it |
| Mounted with `subPath` | Never, until the pod restarts |

The reliable method is `kubectl rollout restart`, or a new ConfigMap name for each version.

If the ConfigMap does not exist, the pod waits in `CreateContainerConfigError`, or in `ContainerCreating` if it is mounted as a volume. The size limit is 1 MiB.

:::commands
kubectl create configmap app-config --from-literal=LOG_LEVEL=info | From values
kubectl create configmap app-files --from-file=app.properties | From a file
kubectl get configmap app-config -o yaml | Read it
kubectl exec POD -- env | Check what the container sees
kubectl set env deployment/web --from=configmap/app-config | Add all keys as variables
:::quiz
? You update a ConfigMap used through envFrom. When do running pods see the change?
+ After they are restarted
- Immediately
- Within about a minute
- After the Service is recreated
! Environment variables are set when the process starts.
? A pod shows CreateContainerConfigError. What should you suspect?
+ A ConfigMap or Secret it refers to is missing
- The image tag is wrong
- The liveness probe failed
- The node is out of memory
! kubectl describe pod names the missing object or key.
? What becomes of each key when a ConfigMap is mounted as a volume?
+ A file whose name is the key
- An environment variable
- A line in one shared file
- A folder with a file in it
! The file's content is the value.

## secrets | Secrets | 7
A **Secret** is used like a ConfigMap but is meant for sensitive values.

```yaml
apiVersion: v1
kind: Secret
metadata: { name: db-auth }
type: Opaque
stringData:                     # plain text here, stored as base64
  password: s3cr3t
```

### base64 is not encryption
```
kubectl get secret db-auth -o jsonpath='{.data.password}' | base64 -d
```
Anyone allowed to read the Secret can read the value. The protection has to come from elsewhere:

1. **RBAC**: very few people should be able to read Secrets. Anyone who can *create pods* in a namespace can also read its Secrets, by mounting them.
2. **Encryption at rest**: not on by default in a self-managed cluster. Without it, etcd and its backups hold readable values.
3. **Never in Git** as plain YAML.

### How teams manage them
- **External Secrets Operator**: copies values from Vault, AWS Secrets Manager and similar.
- **Sealed Secrets** or **SOPS**: encrypted files that are safe to commit.
- **Secrets Store CSI Driver**: mounts from a vault, without creating a Secret object.

### Files or variables?
Prefer **files**. Environment variables leak more easily, through crash reports, debug pages and child processes.

### Types
`Opaque` for general use, `kubernetes.io/tls` for certificates, `kubernetes.io/dockerconfigjson` for registry logins.

:::commands
kubectl create secret generic db-auth --from-literal=password=s3cr3t | Create a Secret
kubectl create secret tls shop-tls --cert=tls.crt --key=tls.key | For a certificate
kubectl create secret docker-registry regcred --docker-server=ghcr.io --docker-username=USER --docker-password=TOKEN | For a registry
kubectl get secret db-auth -o jsonpath='{.data.password}' | Read the encoded value
echo czNjcjN0 | base64 -d | Decode base64
kubectl describe secret db-auth | Shows sizes only, not values
:::quiz
? How are Secret values protected by base64?
+ They are not, since anyone can decode it
- They are encrypted with the cluster's key
- They are hashed and cannot be read back
- They are signed by the API server
! It is an encoding that lets YAML carry binary data.
? A developer cannot read Secrets but can create pods in the namespace. Are the Secrets safe from them?
+ No, they can mount a Secret in a pod and read it
- Yes, RBAC blocks all access
- Yes, if the Secrets are Opaque
- No, but only in the default namespace
! Permission to create pods effectively includes reading the namespace's Secrets.
? Which is a sensible way to keep secrets in Git?
+ Encrypted with SOPS or Sealed Secrets
- As base64 in the manifest
- In a ConfigMap
- In a private repository, as plain text
! Private repositories get cloned, forked and leaked.

## volumes | Volumes | 5
A container's own files vanish when it restarts. A **volume** is storage attached to the *pod*, and its type decides how long it lives.

| Type | Lives as long as | Use for |
|---|---|---|
| `emptyDir` | The pod | Scratch space, sharing between containers |
| `configMap`, `secret` | The object | Settings as files |
| `hostPath` | The node's disk | Node agents only |
| `persistentVolumeClaim` | Independently of any pod | Real data |

```yaml
spec:
  containers:
    - name: web
      image: nginx:1.29
      volumeMounts:
        - { name: cache, mountPath: /cache }
  volumes:
    - name: cache
      emptyDir: { sizeLimit: 500Mi }
```

An `emptyDir` survives a container **restart**, but not the removal of the pod.

> **Avoid `hostPath` in apps.** The data stays on one node, so a rescheduled pod will not find it. It also gives the container access to the node's files, which is a serious security risk.

Two names connect the parts: `volumeMounts[].name` must equal `volumes[].name`.

:::commands
kubectl describe pod web | See Mounts and Volumes
kubectl exec web -- ls /cache | Look inside a mount
kubectl cp web:/cache/report.txt ./report.txt | Copy a file out
:::quiz
? A container using emptyDir crashes and restarts in the same pod. What about its data?
+ It is still there
- It is lost
- It moves to a PersistentVolume
- It is copied to the new image
! emptyDir belongs to the pod, not to the container.
? Why is hostPath a poor choice for application data?
+ A pod moved to another node will not find its data
- It is limited to 1 MiB
- It only works on Windows nodes
- It requires a StorageClass
! It also exposes the node's filesystem to the container.
? Which volume type outlives the pod and can follow it to another node?
+ persistentVolumeClaim
- emptyDir
- configMap
- hostPath
! Provided the storage behind it is reachable from the new node.

## persistent-storage | PersistentVolumes, claims and StorageClasses | 8
Kubernetes separates *asking* for storage from *providing* it.

[[storage]]

- **PersistentVolumeClaim (PVC)**: the request. "10 GiB, one node at a time."
- **PersistentVolume (PV)**: the actual storage.
- **StorageClass**: how to create a PV automatically when a claim appears.

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata: { name: data }
spec:
  accessModes: [ReadWriteOnce]
  storageClassName: standard      # leave out to use the default class
  resources:
    requests: { storage: 10Gi }
```
The pod then uses the claim by name:
```yaml
volumes:
  - name: data
    persistentVolumeClaim: { claimName: data }
```

### Access modes
| Mode | Meaning |
|---|---|
| ReadWriteOnce (RWO) | Read-write by one **node**. Several pods on that node can share it |
| ReadWriteOncePod (RWOP) | Read-write by one pod only |
| ReadOnlyMany (ROX) | Read-only by many nodes |
| ReadWriteMany (RWX) | Read-write by many nodes. Needs a file system such as NFS or EFS |

Cloud disks are RWO. That is why a Deployment with 3 replicas on one disk gets stuck.

### Reclaim policy
What happens to the storage when the claim is deleted:
- **Delete**: storage goes too. The default for automatic volumes.
- **Retain**: storage stays until you clean it up. **Use it for data you care about.**

### A claim stuck in Pending
- The StorageClass does not exist, or none is marked as default.
- No existing PV matches the size, mode and class.
- `volumeBindingMode: WaitForFirstConsumer` is waiting for a pod. That is normal: the disk is then created in the zone where the pod will run.

:::commands
kubectl get storageclass | Classes, and which is the default
kubectl get pvc | Claims and whether they are Bound
kubectl get pv | Volumes and their reclaim policy
kubectl describe pvc data | Why a claim is Pending
kubectl patch pv NAME -p '{"spec":{"persistentVolumeReclaimPolicy":"Retain"}}' | Protect a volume
:::quiz
? What does a pod refer to in order to use persistent storage?
+ A PersistentVolumeClaim
- A PersistentVolume
- A StorageClass
- A node's disk path
! The claim keeps the pod independent of how the storage is provided.
? ReadWriteOnce means the volume can be mounted read-write by…
+ one node
- one pod only
- one container
- one namespace
! For exactly one pod, use ReadWriteOncePod.
? You delete a PVC whose volume has reclaim policy Delete. What happens to the data?
+ The storage is deleted as well
- It is kept until an admin removes it
- It is backed up to etcd
- It moves to another claim
! Change the policy to Retain for important data, and keep backups.
? A PVC is Pending and its class uses WaitForFirstConsumer. No pod uses it yet. Is this a problem?
+ No, it binds once a pod uses it
- Yes, the class is broken
- Yes, the size is too large
- No, it will bind after five minutes
! Waiting lets the disk be created in the right zone.
