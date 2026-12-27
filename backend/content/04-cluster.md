# Create a cluster | From a laptop cluster to kubeadm and the cloud

## cluster-options | Choosing how to run a cluster | 5
| Option | Best for | You manage |
|---|---|---|
| kind | Learning, CI tests | Almost nothing, nodes are containers |
| minikube | Learning, with ready-made add-ons | Almost nothing |
| k3s | Edge devices, small servers | One small binary |
| kubeadm | Your own servers, certification practice | Everything |
| EKS, GKE, AKS | Production on a cloud | Your workloads, often the nodes |

### Which should you use?
- **Learning**: `kind`. It creates a real multi-node cluster in about a minute and deletes as quickly.
- **Understanding**: build one with `kubeadm` at least once. You will know where the certificates, etcd and static pods live, which helps on the day something breaks.
- **Production**: a managed service, unless you have a strong reason and a team for it. The control plane is the hard part, and the provider runs it.

### What every cluster needs
However you create it, a cluster has the same parts: a control plane, a container runtime and kubelet on each node, and a **network plugin (CNI)**. The easy tools install the network plugin for you. kubeadm does not, which is the most common reason a new kubeadm cluster stays `NotReady`.

:::commands
kind create cluster | One-node cluster in Docker
minikube start | One-node cluster with add-ons
kubectl get nodes | Check any cluster, however it was made
:::quiz
? Which tool gives you a disposable multi-node cluster on a laptop fastest?
+ kind
- kubeadm
- EKS
- etcdctl
! kind runs each node as a container.
? On a managed service such as EKS or GKE, what does the provider always run for you?
+ The control plane
- Your Deployments
- Your container images
- Your application's database
! You still own workloads, and in many setups the worker nodes too.
? A new kubeadm cluster stays NotReady. What is the likely cause?
+ No network plugin has been installed
- Too few replicas are running
- Helm is missing from the control plane
- Docker Hub is unreachable
! Unlike kind and minikube, kubeadm leaves the CNI plugin to you.

## local-cluster | A local cluster with kind | 8
### Install
You need Docker running. Then install two programs, `kubectl` and `kind`:

```
# macOS
brew install kubectl kind

# Windows
winget install Kubernetes.kubectl
winget install Kubernetes.kind

# Linux
curl -LO "https://dl.k8s.io/release/$(curl -Ls https://dl.k8s.io/release/stable.txt)/bin/linux/amd64/kubectl"
sudo install kubectl /usr/local/bin/kubectl
# kind: download the binary from github.com/kubernetes-sigs/kind/releases
```

### Create
`kind create cluster` gives you one node. For something realistic, describe the nodes:

```yaml
# kind.yaml
kind: Cluster
apiVersion: kind.x-k8s.io/v1alpha4
nodes:
  - role: control-plane
    extraPortMappings:      # reach a NodePort from your machine
      - containerPort: 30080
        hostPort: 8080
  - role: worker
  - role: worker
```
```
kind create cluster --name dev --config kind.yaml
```

### Use your own images
kind nodes cannot see the images in your local Docker. Copy them in, or you will get `ImagePullBackOff`:

```
docker build -t shop:1.0 .
kind load docker-image shop:1.0 --name dev
```

> With the tag `latest`, Kubernetes always tries to pull from a registry, even if the image is already on the node. Use a real version tag for local images.

### minikube instead
`minikube start --nodes 3` is just as good. `minikube addons enable metrics-server` and `minikube service web` are handy extras.

:::commands
kind create cluster --name dev --config kind.yaml | Create a cluster from a file
kind get clusters | List clusters
kind load docker-image shop:1.0 --name dev | Make a local image available
kubectl cluster-info --context kind-dev | Check the connection
kind delete cluster --name dev | Delete it
minikube start --nodes 3 | The minikube equivalent
:::quiz
? You built shop:1.0 locally, and the pod in kind shows ImagePullBackOff. What fixes it?
+ kind load docker-image shop:1.0
- kubectl rollout restart
- docker run shop:1.0
- kubectl scale --replicas=0
! The nodes have their own image store, separate from your Docker.
? Why is latest a poor tag for a locally loaded image?
+ Kubernetes will try to pull it from a registry each time
- kind refuses to load images named latest
- It limits the pod to one replica
- It cannot be used with a Service
! For latest, imagePullPolicy defaults to Always. For other tags it is IfNotPresent.
? In a kind cluster, what is a node?
+ A container on your machine
- A virtual machine in the cloud
- A process inside the API server
- A folder in your home directory
! That is where the name comes from: Kubernetes in Docker.

## kubeadm-cluster | Build a cluster with kubeadm | 12
This is how you build a cluster on your own Linux machines. You need at least 2 CPUs and 2 GB of memory per machine, and the machines must reach each other.

### 1. Prepare every node
```
# Kubernetes expects swap to be off by default
sudo swapoff -a
sudo sed -i '/ swap / s/^/#/' /etc/fstab

# let the kernel forward and filter pod traffic
sudo modprobe overlay
sudo modprobe br_netfilter
cat <<EOT | sudo tee /etc/sysctl.d/k8s.conf
net.bridge.bridge-nf-call-iptables  = 1
net.ipv4.ip_forward                 = 1
EOT
sudo sysctl --system
```

### 2. Install a runtime and the tools on every node
```
sudo apt-get update
sudo apt-get install -y containerd apt-transport-https ca-certificates curl gpg

sudo mkdir -p -m 755 /etc/apt/keyrings
curl -fsSL https://pkgs.k8s.io/core:/stable:/v1.38/deb/Release.key | sudo gpg --dearmor -o /etc/apt/keyrings/kubernetes-apt-keyring.gpg
echo 'deb [signed-by=/etc/apt/keyrings/kubernetes-apt-keyring.gpg] https://pkgs.k8s.io/core:/stable:/v1.38/deb/ /' | sudo tee /etc/apt/sources.list.d/kubernetes.list

sudo apt-get update
sudo apt-get install -y kubelet kubeadm kubectl
sudo apt-mark hold kubelet kubeadm kubectl
```
Set containerd to use the **systemd cgroup driver** (`SystemdCgroup = true` in its `config.toml`) and restart it. If the kubelet and the runtime use different cgroup drivers, nodes become unstable under load.

### 3. Start the control plane, on one node
```
sudo kubeadm init --pod-network-cidr=10.244.0.0/16
```
Then copy the admin credentials, exactly as the output tells you:
```
mkdir -p $HOME/.kube
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config
sudo chown $(id -u):$(id -g) $HOME/.kube/config
```

### 4. Install a network plugin
Until this is done, nodes stay `NotReady` and CoreDNS stays `Pending`.
```
kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.33.1/manifests/calico.yaml
```

### 5. Join the workers
Run the `kubeadm join` command that `init` printed, on each worker. If you have lost it, print a new one. Tokens expire after 24 hours.
```
kubeadm token create --print-join-command
```

### For high availability
Run three control plane nodes behind a load balancer, and pass its address with `--control-plane-endpoint` **at the first `init`**. It is very awkward to add later.

:::commands
sudo kubeadm init --pod-network-cidr=10.244.0.0/16 | Create the control plane
sudo cp -i /etc/kubernetes/admin.conf $HOME/.kube/config | Give kubectl the admin credentials
kubeadm token create --print-join-command | Print a fresh join command
sudo kubeadm join IP:6443 --token TOKEN --discovery-token-ca-cert-hash HASH | Add a worker, run on the worker
kubeadm certs check-expiration | See when certificates expire
sudo kubeadm reset | Undo init or join on a node
:::quiz
? Straight after kubeadm init, kubectl says "connection to localhost:8080 was refused". What is missing?
+ The admin.conf file copied to ~/.kube/config
- A network plugin
- A worker node
- The Docker service
! Without a kubeconfig, kubectl falls back to localhost:8080.
? The control plane node is NotReady after init. What do you do next?
+ Install a CNI network plugin
- Run kubeadm init again
- Join more workers
- Restart etcd
! The node reports NotReady until a CNI configuration is present.
? You lost the join command and the token is two days old. What now?
+ kubeadm token create --print-join-command
- kubeadm reset on the control plane
- Copy admin.conf to the worker
- Delete the kube-system namespace
! Tokens last 24 hours. Creating one does not affect the running cluster.
? Why run apt-mark hold on kubelet, kubeadm and kubectl?
+ So a routine system update does not upgrade the cluster by accident
- So the packages can run without root
- So they start before containerd
- So they are deleted on reset
! Kubernetes upgrades must follow an order, so they should never happen as a side effect.

## managed-clusters | Managed clusters on a cloud | 6
The provider runs and patches the control plane. You choose the node type and count.

### Amazon EKS
```
eksctl create cluster --name shop --region eu-west-1 --nodes 3 --node-type t3.large
aws eks update-kubeconfig --name shop --region eu-west-1
```
### Google GKE
```
gcloud container clusters create-auto shop --region europe-west1
gcloud container clusters get-credentials shop --region europe-west1
```
Autopilot (`create-auto`) also manages the nodes, and you pay for what your pods request.

### Azure AKS
```
az group create --name shop-rg --location westeurope
az aks create --resource-group shop-rg --name shop --node-count 3 --generate-ssh-keys
az aks get-credentials --resource-group shop-rg --name shop
```

### What the cloud adds
- A Service of type `LoadBalancer` gets a real external address.
- A PersistentVolumeClaim creates a real cloud disk.
- Pods can use cloud permissions through their service account, with no stored keys.

> **Clusters cost money while idle.** Nodes, disks and load balancers are billed by the hour, and most control planes are too. Delete practice clusters the same day, and check that load balancers and disks went with them.

For anything lasting, create clusters with Terraform or a similar tool, so they can be reviewed and rebuilt.

:::commands
eksctl create cluster --name shop --nodes 3 | EKS
gcloud container clusters create-auto shop --region europe-west1 | GKE Autopilot
az aks create -g shop-rg -n shop --node-count 3 | AKS
aws eks update-kubeconfig --name shop | Add an EKS cluster to your kubeconfig
eksctl delete cluster --name shop | Delete it, so you stop paying
:::quiz
? What do commands like get-credentials and update-kubeconfig change?
+ Your local kubeconfig file
- The cluster's worker nodes
- The cloud account's password
- The API server's certificate
! They add a cluster, user and context so kubectl can connect.
? A LoadBalancer Service stays pending on kind but works on EKS. Why?
+ A cloud controller must create the actual load balancer
- kind does not support Services
- EKS uses another Service API version
- kind only allows one Service
! On bare metal, something like MetalLB can fill that role.
? What is the easiest way to waste money with practice clusters?
+ Leaving nodes, disks and load balancers running
- Creating too many namespaces
- Running kubectl too often
- Using too many labels
! Resources bill whether or not anything uses them.

## kubeconfig | kubeconfig and contexts | 5
`kubectl` reads `~/.kube/config`, which has three lists:

- **clusters**: API server addresses and their certificate authority
- **users**: credentials
- **contexts**: a named combination of cluster + user + default namespace

The `current-context` decides where your commands go.

```
kubectl config get-contexts
kubectl config use-context kind-dev
kubectl config set-context --current --namespace=shop
```

> Most "I deleted it in production" stories start with the wrong context. Show the current context in your shell prompt, or use `kubectx` and `kubens`, and give production a separate, read-only user.

### Several files
```
export KUBECONFIG=~/.kube/config:~/work/prod.yaml
```
kubectl merges them for that shell. `kubectl --context prod get pods` uses another context for one command only.

A kubeconfig is a credential. **Do not commit it or send it in chat.** Also treat files from others with care: a kubeconfig can name a program for kubectl to run.

:::commands
kubectl config current-context | Where will my commands go?
kubectl config get-contexts | All contexts
kubectl config use-context kind-dev | Switch
kubectl config set-context --current --namespace=shop | Change the default namespace
kubectl config view --minify | Show only the active settings
:::quiz
? What does a context combine?
+ A cluster, a user and a default namespace
- A pod, a node and an image
- A Service, a port and a hostname
- A chart, a release and values
! Switching context changes all three together.
? How can you avoid typing -n shop on every command?
+ kubectl config set-context --current --namespace=shop
- kubectl create namespace shop --default
- kubectl label namespace shop default=true
- kubectl use namespace shop
! It stores the default namespace in the current context.
? How should a kubeconfig file be treated?
+ As a secret credential
- As public documentation
- As a file to commit with the app
- As something the cluster regenerates daily
! It usually contains keys or tokens that give access to the cluster.
