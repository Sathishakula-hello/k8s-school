# Docker's role | Build and run the images that Kubernetes schedules

## docker-basics | Images and containers | 7
Docker packages software. Kubernetes runs what Docker packaged. So the image is the handover point between the two.

- An **image** is a read-only template: a stack of filesystem layers plus some metadata (default command, environment, port).
- A **container** is a running instance of an image, with a thin writable layer on top.
- A **registry** (Docker Hub, GHCR, ECR…) stores images so other machines can pull them.

One image can start any number of containers, and each gets its own writable layer. When the container is removed, that layer goes with it, so **anything worth keeping belongs in a volume or an outside database**.

[[layers]]

### Reading an image name
```
registry.example.com/team/shop-api:2.4.1
└── registry ───────┘ └ path ─────┘ └ tag
```
Without a registry, Docker Hub is assumed. Without a tag, `latest` is assumed.

> `latest` is only a default name. It does not mean "newest", and it can point at a different image tomorrow. In production, use a specific version, or a digest (`@sha256:…`) which can never change.

### The life of a container
`docker run` pulls the image if needed, creates the container and starts its main process. **The container lives exactly as long as that process.** `docker run ubuntu` exits at once because its shell has nothing to do. The same rule explains many crashing pods later on.

:::commands
docker pull nginx:1.29 | Download an image
docker images | List local images
docker run -d --name web -p 8080:80 nginx:1.29 | Run in the background, map host 8080 to container 80
docker ps -a | List containers, including stopped ones
docker logs web | Show the output of the main process
docker exec -it web sh | Open a shell in a running container
docker stop web | Send SIGTERM, then SIGKILL after 10 seconds
docker rm web | Remove a stopped container
docker inspect web | Full details as JSON
:::quiz
? What is the relationship between an image and a container?
+ A container is a running instance of an image
- An image is a running instance of a container
- A container holds several images at once
- An image is a snapshot of a running VM
! Many containers can run from one image, each with its own writable layer.
? You run docker run -d ubuntu and it stops immediately. Why?
+ Its main process finished, so the container ended
- The image was not pulled correctly
- Containers need a published port to keep running
- Ubuntu images cannot run in the background
! A container lives as long as its main process. Give it something long-running, such as a server.
? In docker run -p 8080:80, which side is the container's port?
+ 80
- 8080
- Both are the container's
- Neither, it is a protocol setting
! The order is host:container.
? Why avoid the latest tag in production?
+ It can point to a different image from one day to the next
- It is always slower to download
- It cannot be pulled from private registries
- It includes debugging tools by default
! Rollbacks and debugging depend on knowing precisely which image ran.

## dockerfile | Writing a Dockerfile | 9
A Dockerfile is the recipe for an image. Each instruction adds a layer or a piece of metadata.

```dockerfile
FROM python:3.13-slim          # base image
WORKDIR /app                   # directory for the next steps
COPY requirements.txt .        # copy the dependency list first
RUN pip install --no-cache-dir -r requirements.txt
COPY . .                       # then the source code
EXPOSE 8000                    # documentation only
USER 1000                      # do not run as root
CMD ["python", "app.py"]       # default process
```

### Order decides build speed
Docker reuses a cached layer until something in it changes, then rebuilds **that layer and everything after it**. Dependencies change rarely and code changes constantly, so copy the dependency list and install *before* you copy the code.

### CMD and ENTRYPOINT
- `ENTRYPOINT` is the program that always runs.
- `CMD` is the default arguments, or the default program if there is no entrypoint.

In a pod spec, `command:` replaces ENTRYPOINT and `args:` replaces CMD. The names do not line up, which confuses almost everyone once.

Use the JSON form, `["python", "app.py"]`. The plain string form wraps your app in a shell, and the shell does not pass on SIGTERM, so your app cannot shut down cleanly.

### Multi-stage builds
Compile in one image, then ship only the result in another:

```dockerfile
FROM golang:1.26 AS build
WORKDIR /src
COPY . .
RUN CGO_ENABLED=0 go build -o /app

FROM gcr.io/distroless/static
COPY --from=build /app /app
ENTRYPOINT ["/app"]
```
The final image has no compiler, shell or package manager. It downloads faster and has far less to attack.

### Good habits
- Add a `.dockerignore` for `.git`, `node_modules` and local secrets.
- Never put a password in `ENV`, `ARG` or a `COPY`. Anyone with the image can read it, even if a later layer deletes it.
- Run as a non-root user.

:::commands
docker build -t shop:1.0 . | Build from ./Dockerfile and tag the result
docker build --no-cache -t shop:1.0 . | Build again without cached layers
docker history shop:1.0 | Show each layer and its size
docker run --rm shop:1.0 | Try the image
docker rmi shop:1.0 | Remove an image
:::quiz
? Why copy requirements.txt and install before copying the rest of the code?
+ Code changes then reuse the cached dependency layer
- Python can only install from the first layer
- It reduces the number of layers to one
- It stops the code from being included in the image
! A change invalidates its layer and all layers after it. Put the stable steps first.
? What is the main benefit of a multi-stage build?
+ The final image leaves out compilers and build tools
- The image can run on several clouds
- The container starts several processes
- Each stage is deployed to a separate node
! Only the last stage is shipped, so build tools stay behind.
? Which pod field overrides the image's ENTRYPOINT?
+ command
- args
- entrypoint
- exec
! command replaces ENTRYPOINT, and args replaces CMD.
? You COPY a secret in one step and RUN rm on it in the next. Is it safe?
+ No, the earlier layer still contains it
- Yes, the file is gone from the image
- Yes, as long as the image is private
- No, but only if the image runs as root
! Layers are additive. Deleting only hides the file in later layers.

## docker-data-net | Volumes, networks and registries | 7
### Volumes
A container's own filesystem disappears with the container. Mount storage to keep data:

- **Named volume**: managed by Docker. Good for databases.
- **Bind mount**: a folder from your machine. Good for live-editing code.

Kubernetes has the same idea with more options: volumes, PersistentVolumes and PersistentVolumeClaims.

### Networks
Containers on the same *user-defined* network reach each other **by container name** through Docker's DNS. The default bridge network does not offer that.

`-p 8080:80` publishes a port to your machine. Containers on a shared network do not need it to talk to each other.

### Registries
Build on your laptop, push to a registry, and the cluster pulls from there. The tag tells Docker where to push:

```
docker tag shop:1.0 ghcr.io/acme/shop:1.0
docker push ghcr.io/acme/shop:1.0
```

For a private registry, the cluster needs its own credentials: a Secret of type `docker-registry`, listed under `imagePullSecrets` in the pod.

### Docker Compose
Compose runs several containers on *one* machine from a single file. It is excellent for local development. It does not reschedule across machines or do gradual rollouts, which is where Kubernetes takes over.

:::commands
docker volume create dbdata | Create a named volume
docker run -d --name db -e POSTGRES_PASSWORD=secret -v dbdata:/var/lib/postgresql/data postgres:17 | Run Postgres with a volume
docker network create shopnet | Create a network with name lookup
docker run -d --name api --network shopnet nginx:1.29 | Attach a container to it
docker tag shop:1.0 ghcr.io/acme/shop:1.0 | Give an image a registry name
docker push ghcr.io/acme/shop:1.0 | Upload it
docker compose up -d | Start everything in compose.yaml
:::quiz
? Two containers must reach each other by name. What do they need?
+ A shared user-defined network
- Published ports on the host
- The default bridge network
- A shared named volume
! Docker's DNS resolves container names only on user-defined networks.
? What happens to files written inside a container with no volume, once it is removed?
+ They are lost
- They move into the image
- They stay in the Docker cache
- They are copied to the host
! The writable layer belongs to the container and is deleted with it.
? How does docker push know which registry to use?
+ From the registry part of the image name
- From the EXPOSE line in the Dockerfile
- From the running container's network
- From the order of the layers
! ghcr.io/acme/shop:1.0 goes to ghcr.io. With no registry part, Docker Hub is used.

## docker-vs-k8s | Where Docker ends and Kubernetes begins | 6
"Kubernetes or Docker?" is usually the wrong question, because they do different jobs. **Docker builds the image, Helm packages the manifests and Kubernetes runs the result.**

[[roles]]

### Did Kubernetes drop Docker?
Only as the thing that runs containers on nodes. The kubelet talks to a runtime through a standard interface, the **Container Runtime Interface (CRI)**. Docker Engine does not speak it, so Kubernetes carried an adapter called *dockershim*.

[[cri]]

- **December 2020**: v1.20 deprecates dockershim.
- **May 2022**: v1.24 removes it.

Nodes now use **containerd** or **CRI-O** directly. Docker itself is built on containerd, so the piece doing the work barely changed.

**Your Docker images still work.** `docker build` produces a standard OCI image, which every CRI runtime can run.

### In practice
- On your laptop: keep using `docker build` and `docker run`.
- On a node: use `crictl`, because `docker ps` will show nothing.

:::commands
kubectl get nodes -o wide | The last column shows each node's container runtime
crictl ps | List containers on a node, run on the node itself
crictl images | List images on a node
kind load docker-image shop:1.0 | Copy a local image into a kind cluster
:::quiz
? What was removed in Kubernetes v1.24?
+ The dockershim adapter for Docker Engine
- Support for images built with Docker
- The containerd runtime
- The Container Runtime Interface
! Images built with docker build follow the OCI standard and still run.
? Which component does the kubelet use to start containers on a current node?
+ A CRI runtime such as containerd
- The Docker CLI
- The kube-proxy
- Helm
! The kubelet speaks CRI to containerd or CRI-O.
? In a typical workflow, which tool is responsible for producing the image?
+ Docker
- Kubernetes
- Helm
- etcd
! Docker (or another builder) makes the image, Helm templates the manifests, and Kubernetes runs it.
? You SSH to a node and docker ps is not found. What should you use to list containers?
+ crictl ps
- helm list
- kubectl exec
- etcdctl get
! crictl talks to whichever CRI runtime the node uses.
