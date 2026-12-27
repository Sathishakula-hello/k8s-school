# Why Kubernetes | The problems that led here, and the people who solved them

## why-containers | From servers to containers | 6
Kubernetes makes sense once you know what hurt before it. Each era fixed one problem and exposed the next.

[[eras]]

### Physical servers
One application per machine, because two on the same machine fought over ports, libraries and memory. Most servers sat largely idle, and buying a new one took weeks.

### Virtual machines
A hypervisor splits one machine into several, each with its own full operating system. Isolation became good and utilisation improved. The cost is that every VM carries a complete OS: gigabytes of disk, a boot time in minutes, and another system to patch.

### Containers
A container is **a normal Linux process with a restricted view of the machine**. Two kernel features do the work:

- **Namespaces** limit what the process can *see*: its own process list, network interfaces, hostname and filesystem.
- **Control groups (cgroups)** limit what it can *use*: CPU, memory and I/O.

All containers on a machine share the host kernel, so they start in well under a second and weigh megabytes rather than gigabytes.

> The other half of the win is packaging. The image carries the app *and* its libraries, so what you tested on a laptop is the same filesystem that runs in production.

| | Virtual machine | Container |
|---|---|---|
| Isolates with | Hypervisor, own kernel | Namespaces and cgroups, shared kernel |
| Typical size | Gigabytes | Megabytes |
| Starts in | Tens of seconds or more | Under a second |
| Isolation | Stronger | Weaker, since the kernel is shared |

They work together: most Kubernetes clusters run containers *on* virtual machines.

:::commands
docker run --rm alpine echo hello | Start a container, run one command, clean up
docker run --rm alpine uname -r | Shows the host kernel version, because the kernel is shared
docker ps | List running containers
:::quiz
? What does a container share with other containers on the same host?
+ The host's kernel
- The same process list
- The same root filesystem
- The same guest operating system
! Containers are processes on one kernel. Namespaces give each its own view of processes, network and files.
? Which kernel feature limits how much memory a container can use?
+ Control groups (cgroups)
- Namespaces
- The hypervisor
- The image layers
! Namespaces control what a process can see. Cgroups control what it can use.
? Why might you still choose a VM over a container?
+ You need stronger isolation or a different kernel
- You need the workload to start faster
- You need to ship smaller packages
- You need to run more copies per server
! A VM has its own kernel, so a kernel exploit in one guest does not directly expose the others.

## why-orchestration | The problem Kubernetes solves | 6
Docker made running *one* container easy. Real systems have hundreds, spread over many machines, and that raises questions Docker alone does not answer:

- A server dies at 3 a.m. Who restarts its containers somewhere else?
- Traffic doubles. Who adds copies, and who sends requests to them?
- Containers get new IP addresses each time. How do services find each other?
- You ship a new version. How do you replace the old one without downtime, and go back if it breaks?
- Which machine has room for the next container?

Answering these with scripts is possible, and many teams did. A **container orchestrator** answers them once, for everybody.

### The key idea: desired state
You do not tell Kubernetes *what to do*. You tell it *what you want*, and it keeps working to make that true.

| Imperative (a script) | Declarative (Kubernetes) |
|---|---|
| Start 3 copies of web | There should be 3 copies of web |
| Runs once, then forgets | Compared with reality continuously |
| Breaks if a step fails halfway | Keeps retrying until reality matches |

This comparison is called the **reconciliation loop**: observe the actual state, compare it with the desired state, act on the difference, repeat. Almost every feature you will meet is a controller running this loop.

[[loop]]

### What you get
- **Self-healing**: failed containers restart, and pods from dead nodes are recreated elsewhere.
- **Scaling**: change one number, or let it change with load.
- **Service discovery and load balancing**: stable names in front of changing pods.
- **Rollouts and rollbacks**: gradual replacement, with history.
- **Configuration and storage**: kept outside the image and attached at run time.

### When not to use it
Kubernetes has a real operating cost. For one small app, a single VM, Docker Compose or a serverless container platform is often the better choice. It pays off when you have several services, several teams, or strict uptime needs.

:::commands
kubectl create deployment web --image=nginx:1.29 --replicas=3 | Declare that three copies should exist
kubectl get pods -w | Watch reality move towards the declaration
kubectl delete pod POD_NAME | Remove one and see a replacement appear
kubectl scale deployment web --replicas=5 | Change the desired state
:::quiz
? You asked for 3 replicas and one pod crashes for good. What does Kubernetes do?
+ Creates a new pod to get back to 3
- Waits for you to run the command again
- Lowers the replica count to 2
- Restarts the whole cluster
! The controller sees 2 pods where 3 are wanted, and acts on the difference.
? What is meant by "declarative" configuration?
+ You describe the end result and the system works out the steps
- You list each command in the order it should run
- You write configuration in a compiled language
- You approve every change by hand before it runs
! The declaration is stored, so the system can keep comparing it with reality long after you made it.
? Which situation is the weakest case for Kubernetes?
+ One small internal app with a few users
- Forty microservices owned by six teams
- A service that needs zero-downtime releases
- A workload whose traffic varies widely
! The operating cost of a cluster is rarely worth it for one small app.

## history | Who built Kubernetes | 7
Kubernetes came out of Google, which had been running nearly everything in containers for about a decade before Docker existed.

[[timeline]]

### Borg and Omega
Google's internal cluster manager, **Borg**, dates from around 2003–2004. It ran Search, Gmail and more by scheduling containers across huge fleets. **Omega** followed as a research redesign. Both were closed, but their lessons shaped Kubernetes: group related containers together, give every group its own IP, and label things instead of naming them by position.

### Docker lights the fuse
In March 2013 **Solomon Hykes** of dotCloud showed Docker at PyCon. Suddenly any developer could build and run a container. Three Google engineers, **Joe Beda, Brendan Burns and Craig McLuckie**, saw that everyone would soon need something to *manage* containers, and argued that Google should build it in the open. **Brian Grant** and **Tim Hockin** were among the first to join them.

### Open source
- **June 2014**: the first public commit lands and Kubernetes is announced.
- **July 2015**: version 1.0 ships. Google donates the project to the new **Cloud Native Computing Foundation (CNCF)**, part of the Linux Foundation.
- **March 2018**: Kubernetes is the first project to graduate from the CNCF.

Neutral ownership mattered. Competitors such as Red Hat, Microsoft, IBM and later Amazon could invest without handing control to Google.

### The rivals
**Docker Swarm** was simpler but did less. **Apache Mesos** with Marathon was proven at large scale but harder to adopt. By late 2017 Docker itself announced Kubernetes support and every major cloud offered or had announced a managed version.

### The name
*Kubernetes* is Greek for helmsman or pilot. **K8s** replaces the eight letters between K and s. The internal codename was *Project Seven*, after Seven of Nine from Star Trek, which is why the logo's wheel has seven spokes.

### Today
Three minor releases ship each year, and each is patched for about 14 months. As this course was written, **v1.38** (December 2026) was current.

:::commands
kubectl version | Show the client and server versions
kubectl api-versions | List the API groups this cluster serves
:::quiz
? Which internal Google system most influenced Kubernetes?
+ Borg
- Bigtable
- Spanner
- MapReduce
! Borg had scheduled Google's containers for about a decade. Pods, labels and IP-per-pod respond to its lessons.
? Who are credited as the three co-founders?
+ Joe Beda, Brendan Burns and Craig McLuckie
- Solomon Hykes, Linus Torvalds and Tim Hockin
- Brian Grant, Matt Butcher and Solomon Hykes
- Kelsey Hightower, Joe Beda and Matt Butcher
! Hykes created Docker. Grant and Hockin joined Kubernetes very early, and Butcher co-created Helm.
? Why did donating the project to the CNCF help it win?
+ Competitors could contribute without one company controlling it
- The CNCF paid each company to adopt it
- It made the source code closed to rivals
- It merged the code with Docker Swarm
! Neutral governance let Red Hat, Microsoft, Amazon and others build on it safely.
? What does the 8 in K8s stand for?
+ The eight letters between K and s
- The eight founding engineers
- The eighth version of Borg
- The eight components of the control plane
! ubernete is eight letters.
