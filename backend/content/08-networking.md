# Networking | How pods find and reach each other, and the outside world

## network-model | The network model and CNI | 6
Kubernetes sets simple rules and leaves the implementation to a plugin:

1. Every pod gets its **own IP address**.
2. Every pod can reach every other pod **without NAT**, on any node.
3. Agents on a node can reach the pods on that node.

So a pod behaves like a small machine on a flat network, and there are no port conflicts between pods.

[[netmodel]]

### CNI plugins
The **Container Network Interface** plugin does the real work: it gives pods their IPs and routes between nodes.

| Plugin | Known for |
|---|---|
| Flannel | Simple. No NetworkPolicy support |
| Calico | Network policies, BGP routing |
| Cilium | eBPF-based, can replace kube-proxy, good visibility |
| AWS VPC CNI | Pods get real VPC addresses |

### Three address ranges
- **Node network**: your real network, such as 192.168.1.0/24
- **Pod network**: such as 10.244.0.0/16, with a slice for each node
- **Service network**: such as 10.96.0.0/12. These are *virtual* and exist only as rules on each node

They must not overlap with each other, or with networks you connect to over a VPN. Changing them later is very hard.

### Four kinds of traffic
1. Container to container: `localhost`
2. Pod to pod: directly by IP
3. Pod to Service: a stable virtual IP
4. Outside to Service: NodePort, LoadBalancer, Ingress or Gateway

:::commands
kubectl get pods -o wide | Pod IPs and nodes
kubectl get pods -n kube-system | Find your CNI plugin
kubectl get nodes -o jsonpath='{.items[*].spec.podCIDR}' | Pod range of each node
kubectl exec POD -- wget -qO- http://POD_IP | Test pod-to-pod traffic
:::quiz
? What gives a pod its IP address?
+ The CNI plugin
- kube-proxy
- CoreDNS
- The scheduler
! kube-proxy handles Services, and CoreDNS handles names.
? Can two pods on the same node both listen on port 80?
+ Yes, each has its own IP address
- No, they would conflict
- Only if they are in different namespaces
- Only with hostNetwork: true
! With hostNetwork they would share the node's ports and could conflict.
? Where do Service IPs exist?
+ Only as forwarding rules on the nodes
- On a network card of the control plane
- On one pod of the Service
- On a dedicated router
! That is why pinging a Service IP often fails even though connections work.

## services | Services | 9
Pods come and go, and their IPs change. A **Service** gives them one stable name and address, and spreads connections across the pods that are **ready**.

[[service]]

```yaml
apiVersion: v1
kind: Service
metadata: { name: web }
spec:
  type: ClusterIP
  selector: { app: web }
  ports:
    - port: 80            # the Service's port
      targetPort: 8080    # the container's port
```

### Types
| Type | Reachable from | Use |
|---|---|---|
| **ClusterIP** (default) | Inside the cluster | Service to service |
| **NodePort** | Any node's IP, port 30000–32767 | Testing, simple setups |
| **LoadBalancer** | An external address from the cloud | One public entry point |
| **ExternalName** | Inside. A DNS alias only | Naming an outside service |

They build on each other: a LoadBalancer includes a NodePort, which includes a ClusterIP.

### Three ports, often mixed up
- `port`: what clients of the Service use
- `targetPort`: where the container listens
- `nodePort`: opened on every node

### Headless Services
With `clusterIP: None` there is no virtual IP. DNS returns the pod IPs themselves. StatefulSets use this so that you can address each pod.

### The Service does not work?
Look at the endpoints first: `kubectl get endpointslices -l kubernetes.io/service-name=web`

- **Empty**: the selector does not match the pod labels, or no pod is ready.
- **Has addresses but the connection is refused**: `targetPort` is wrong.

> Load balancing is per *connection*. gRPC and other long-lived HTTP/2 connections stay on one pod, so they need client-side balancing or a mesh.

:::commands
kubectl expose deployment web --port=80 --target-port=8080 | Create a ClusterIP Service
kubectl expose deployment web --type=NodePort --port=80 --name=web-np | Create a NodePort Service
kubectl get svc | List Services
kubectl describe svc web | Selector, ports and endpoints
kubectl get endpoints web | Short view of the endpoints
kubectl run tmp --rm -it --image=busybox:1.37 -- wget -qO- http://web | Test from inside the cluster
kubectl port-forward svc/web 8080:80 | Reach it from your machine
:::quiz
? A Service has no endpoints, but the pods are running and ready. What do you check?
+ That the selector matches the pod labels
- That the nodePort is in range
- That the Service has a cluster IP
- That the pods share a node
! With pods ready, a mismatched selector is the usual cause.
? The app listens on 8080 and clients should use port 80. How do you set the Service?
+ port: 80, targetPort: 8080
- port: 8080, targetPort: 80
- port: 80, nodePort: 8080
- containerPort: 80, port: 8080
! port is the Service's side, and targetPort is the container's side.
? Which type gives you a Service that only works inside the cluster?
+ ClusterIP
- NodePort
- LoadBalancer
- Ingress
! It is the default. Ingress is a separate object, not a Service type.
? What does a headless Service return from DNS?
+ The IPs of the individual pods
- One virtual IP
- The node's IP
- Nothing
! This lets clients choose or address one specific pod.

## dns | DNS and service discovery | 5
**CoreDNS** runs in `kube-system` and gives every Service a name:

```
<service>.<namespace>.svc.cluster.local
```

From inside the same namespace the short name is enough:

| From namespace shop, to reach | Use |
|---|---|
| api in shop | `http://api` |
| api in payments | `http://api.payments` |
| api in payments, in full | `http://api.payments.svc.cluster.local` |

This works because each pod's `/etc/resolv.conf` lists search domains, starting with its own namespace.

> Use names instead of IP addresses in configuration. The same manifest then works in every namespace and cluster.

### ndots and slow outside lookups
Pods have `ndots:5`. Any name with fewer than five dots is first tried with each search domain. So `api.stripe.com` causes several failed lookups before the right one. If your app calls outside hosts often, add a final dot (`api.stripe.com.`) or lower `ndots` in the pod's `dnsConfig`.

### Checking DNS
1. `kubectl exec POD -- nslookup web`
2. Are the CoreDNS pods running?
3. If the short name fails but the full name works, you are in a different namespace.

:::commands
kubectl run tmp --rm -it --image=busybox:1.37 -- nslookup web | Look up a Service
kubectl exec POD -- cat /etc/resolv.conf | Search domains and DNS server
kubectl get pods -n kube-system -l k8s-app=kube-dns | CoreDNS pods
kubectl logs -n kube-system -l k8s-app=kube-dns | CoreDNS logs
:::quiz
? A pod in namespace shop calls http://api, but api lives in payments. What happens?
+ The name is not found
- It reaches api in payments
- The request goes to every namespace
- It is blocked by RBAC
! Short names resolve in the pod's own namespace. Use api.payments.
? What is the full name of Service db in namespace data?
+ db.data.svc.cluster.local
- data.db.svc.cluster.local
- db.svc.data.cluster.local
- svc.db.data.cluster.local
! The order is service, namespace, svc, cluster domain.
? Which component answers DNS queries in the cluster?
+ CoreDNS
- kube-proxy
- etcd
- The kubelet
! It watches the API server for Services and answers from that.

## ingress-gateway | Ingress and Gateway API | 8
One cloud load balancer per Service gets expensive. **Ingress** puts many Services behind one address and routes by host and path. It usually handles TLS as well.

[[ingress]]

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata: { name: shop }
spec:
  ingressClassName: traefik
  tls:
    - hosts: [shop.example.com]
      secretName: shop-tls
  rules:
    - host: shop.example.com
      http:
        paths:
          - path: /api
            pathType: Prefix
            backend: { service: { name: api, port: { number: 80 } } }
          - path: /
            pathType: Prefix
            backend: { service: { name: web, port: { number: 80 } } }
```

### It needs a controller
An Ingress object is only rules. Without an **ingress controller** in the cluster, nothing happens. Options include Traefik, HAProxy, Contour, and the ones from cloud providers.

> **ingress-nginx is retired.** The widely used community controller stopped receiving fixes, security ones included, in March 2026, and its repository is archived. Many tutorials still install it. Choose another controller, or Gateway API, for anything new. The separate product from F5/NGINX is a different project.

### Gateway API
The successor to Ingress. The Ingress API still works but gets no new features. Gateway API splits the work by role:

| Object | Owned by | Says |
|---|---|---|
| GatewayClass | Infrastructure provider | Which controller |
| Gateway | Cluster team | Ports, hostnames, TLS |
| HTTPRoute | App team | Paths and backends |

```yaml
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: shop }
spec:
  parentRefs: [{ name: public }]
  hostnames: ["shop.example.com"]
  rules:
    - matches: [{ path: { type: PathPrefix, value: /api } }]
      backendRefs:
        - { name: api, port: 80, weight: 90 }
        - { name: api-v2, port: 80, weight: 10 }   # 10% to the new version
```
Weighted splits, header matching and redirects are part of the standard, where Ingress needed controller-specific annotations. Gateway API is installed as an add-on (CRDs), and needs a controller too.

### TLS certificates
**cert-manager** gets and renews certificates from Let's Encrypt and stores them as Secrets.

:::commands
kubectl create ingress shop --class=traefik --rule="shop.example.com/api*=api:80" --rule="shop.example.com/*=web:80" | Create an Ingress
kubectl get ingress | Hosts and address
kubectl describe ingress shop | Rules and their backends
kubectl get ingressclass | Which controllers are available
kubectl get gateway,httproute -A | Gateway API objects, if installed
curl -H "Host: shop.example.com" http://ADDRESS/ | Test before DNS is set up
:::quiz
? You create an Ingress, but it never gets an address and nothing responds. What is the likely cause?
+ No ingress controller is installed
- The pods have no liveness probe
- The Service must be a LoadBalancer
- The namespace has no quota
! An Ingress is only data until a controller acts on it.
? What is the main advantage of Ingress over a LoadBalancer Service for each app?
+ Many Services share one external address
- It encrypts traffic between pods
- It removes the need for Services
- It gives each pod a public IP
! It also gives you routing by host and path, and one place for TLS.
? In Gateway API, which object does an app team normally own?
+ HTTPRoute
- GatewayClass
- Gateway
- IngressClass
! The cluster team owns the Gateway, and app teams attach routes to it.
? What is the status of the community ingress-nginx controller?
+ Retired and no longer getting security fixes
- Required for all new clusters
- Built in to the API server
- Renamed to Gateway API
! It was retired in March 2026. Use another controller or Gateway API.

## network-policies | Network policies | 7
By default **every pod can reach every other pod**, in all namespaces. If one is broken into, it can probe everything. A **NetworkPolicy** is a firewall that uses labels.

[[netpol]]

```yaml
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata: { name: db-allow-api, namespace: shop }
spec:
  podSelector: { matchLabels: { app: db } }     # protects these pods
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector: { matchLabels: { app: api } }
      ports:
        - port: 5432
```

### How the rules work
- A pod with **no** policy accepts everything.
- Once **any** policy selects a pod for a direction, only what is listed is allowed.
- Policies only **add** permissions. There is no "deny" rule and no order.
- Replies to allowed connections are always allowed.

### Start with deny-all
```yaml
spec:
  podSelector: {}               # every pod in the namespace
  policyTypes: [Ingress, Egress]
```
Then allow what is needed. **Remember DNS**: blocking egress also blocks lookups, so allow port 53, UDP and TCP, to kube-system. Otherwise everything looks broken.

### A dash changes the meaning
```yaml
- from:                                   # AND: api pods in the prod namespace
    - namespaceSelector: { matchLabels: { env: prod } }
      podSelector: { matchLabels: { app: api } }

- from:                                   # OR: any prod pod, or local api pods
    - namespaceSelector: { matchLabels: { env: prod } }
    - podSelector: { matchLabels: { app: api } }
```

> Policies are enforced by the CNI plugin. With plain Flannel they are accepted but **do nothing**. Always test that a blocked connection really is blocked.

:::commands
kubectl get netpol | List policies
kubectl describe netpol db-allow-api | Read the rules in words
kubectl exec api -- wget -qO- -T 2 http://db:5432 | Test an allowed path
kubectl run intruder --rm -it --image=busybox:1.37 -- wget -qO- -T 2 http://db | Test a blocked path
:::quiz
? A pod is not selected by any NetworkPolicy. What traffic does it accept?
+ All traffic
- None
- Only from its own namespace
- Only from Services
! Isolation starts only when at least one policy selects the pod.
? Two policies select the same pod. One allows api, the other allows metrics. What is allowed?
+ Both api and metrics
- Neither, as they conflict
- Only the first by name
- Only the most recent
! Policies are combined. There is no deny rule and no priority.
? After a deny-all egress policy, apps fail to find any host by name. What did you forget?
+ Allowing DNS on port 53
- Restarting CoreDNS
- Opening a NodePort
- Adding a Service account
! Lookups are egress traffic too.
? Your policies have no effect at all. What is the likely cause?
+ The CNI plugin does not support them
- They need a rollout restart
- They only apply to Services
- They must be in kube-system
! Flannel alone does not enforce policies. Calico and Cilium do.
