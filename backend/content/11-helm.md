# Helm | Package, configure and release applications

## helm-why | What Helm is for | 6
One app might need a Deployment, a Service, an Ingress, a ConfigMap and an HPA. Now run it in dev, staging and production, with small differences. Copying YAML three times means three places to forget a change.

**Helm** is the package manager for Kubernetes. It does three jobs:

1. **Templating**: one set of manifests, with different values for each environment
2. **Packaging**: bundle, version and share them
3. **Release management**: install, upgrade and roll back as one unit

[[helm]]

### Three words to know
| Term | Meaning | Compare with |
|---|---|---|
| **Chart** | The package: templates and default values | An installer |
| **Release** | One installation of a chart, with a name | An installed app |
| **Repository** | Where charts are published | An app store |

One chart can be installed many times: `helm install shop-dev ./shop` and `helm install shop-prod ./shop` are two releases.

### Who made it
Helm began in 2015 at **Deis**, a company later bought by Microsoft. Matt Butcher is among its creators.
- **Helm 2** ran a component called *Tiller* in the cluster, with very broad permissions.
- **Helm 3** (November 2019) removed Tiller. Helm now uses your own kubeconfig permissions.
- **Helm 4** (November 2025) is current. It uses server-side apply for new releases and changed some flag names. Existing v2-format charts still work.

### Where Helm stores releases
As Secrets in the release's namespace, one per revision. There is no server and no database.

### Alternatives
**Kustomize** (`kubectl apply -k`) patches plain YAML with no templates. It is simpler for your own apps. Helm is stronger for sharing with others and is how most third-party software is delivered.

:::commands
helm version | Installed version
helm repo add podinfo https://stefanprodan.github.io/podinfo | Add a repository
helm repo update | Refresh the list of charts
helm search repo podinfo | Search the repositories you added
helm search hub grafana | Search the public Artifact Hub
:::quiz
? What is a Helm release?
+ One named installation of a chart in a cluster
- A new version of the Helm program
- A packaged chart file
- A repository of charts
! The same chart can be installed several times under different names.
? What did Helm 3 remove?
+ Tiller, the component inside the cluster
- Support for templates
- The values.yaml file
- Rollbacks
! Tiller often had cluster-admin rights, which was a security problem.
? Where does Helm keep the history of a release?
+ In Secrets in the release's namespace
- In a local database on your laptop
- In the chart repository
- In the Deployment's logs
! So any teammate with access sees the same history.

## helm-using | Installing and managing releases | 8
### Install
```
helm repo add podinfo https://stefanprodan.github.io/podinfo
helm repo update
helm install demo podinfo/podinfo --namespace demo --create-namespace
```

### Look at the settings first
```
helm show values podinfo/podinfo > defaults.yaml
```

### Change them
With `--set` for one value, or a file for anything you want to keep:
```yaml
# prod.yaml
replicaCount: 3
service:
  type: LoadBalancer
```
```
helm upgrade --install demo podinfo/podinfo -n demo -f prod.yaml --set image.tag=6.9.3
```
Later sources win: chart defaults, then `-f` files in order, then `--set`.

`upgrade --install` installs the release if it is new and upgrades it if not. That makes it the right command for pipelines.

> Without `--reuse-values`, an upgrade starts from the chart's defaults again. A value you once gave with `--set` is lost if you do not repeat it. Keep everything in a values file, in Git.

### Undo
```
helm history demo -n demo
helm rollback demo 1 -n demo
```
A rollback creates a **new** revision with the old content. It does not restore data in volumes or databases.

### Safer upgrades
- `helm template` or `--dry-run`: read the output first.
- `--rollback-on-failure`: go back automatically if the upgrade does not become healthy. In Helm 3 it is `--atomic`.
- The `helm-diff` plugin shows exactly what will change.

:::commands
helm install demo podinfo/podinfo -n demo --create-namespace | Install
helm list -A | All releases
helm status demo -n demo | State of a release
helm upgrade --install demo podinfo/podinfo -n demo -f prod.yaml | Install or upgrade
helm get values demo -n demo | The values you supplied
helm get manifest demo -n demo | The YAML that was applied
helm history demo -n demo | Revisions
helm rollback demo 1 -n demo | Go back to revision 1
helm uninstall demo -n demo | Remove the release
:::quiz
? values.yaml has replicaCount 1, prod.yaml has 3, and you pass --set replicaCount=5. What is used?
+ 5
- 3
- 1
- It is an error
! --set wins over files, and files win over the chart's defaults.
? A release is at revision 4 and you roll back to 2. What is the new current revision?
+ 5
- 2
- 3
- 4
! The rollback is recorded as a new revision, so the history stays complete.
? Why is upgrade --install a good choice in a pipeline?
+ The same command works for the first and all later deploys
- It skips the Kubernetes API
- It deletes the old release first
- It builds the image too
! It is safe to repeat.
? Which command lists the options a chart offers?
+ helm show values
- helm get values
- helm history
- helm lint
! get values shows only what you supplied to an installed release.

## helm-charts | Writing your own chart | 10
```
helm create shop
```
```
shop/
├── Chart.yaml            name and versions
├── values.yaml           default settings
├── charts/               dependencies
└── templates/
    ├── deployment.yaml
    ├── service.yaml
    ├── _helpers.tpl      reusable snippets, not rendered
    └── NOTES.txt         message shown after install
```

### Two versions in Chart.yaml
```yaml
apiVersion: v2
name: shop
version: 0.3.0          # the chart. Raise it on every chart change
appVersion: "1.8.2"     # the application inside it
```

### Templates
Anything in `{{ }}` is replaced when Helm renders the chart:
```yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: {{ .Release.Name }}
spec:
  replicas: {{ .Values.replicaCount }}
  template:
    spec:
      containers:
        - name: {{ .Chart.Name }}
          image: "{{ .Values.image.repository }}:{{ .Values.image.tag | default .Chart.AppVersion }}"
          resources:
            {{- toYaml .Values.resources | nindent 12 }}
```

| Object | Contains |
|---|---|
| `.Values` | Merged settings |
| `.Release` | Name, Namespace, Revision |
| `.Chart` | Content of Chart.yaml |

### Conditions and loops
```yaml
{{- if .Values.ingress.enabled }}
# …the Ingress…
{{- end }}

env:
{{- range $key, $value := .Values.env }}
  - name: {{ $key }}
    value: {{ $value | quote }}
{{- end }}
```

### Three habits that prevent most bugs
- **`| quote`** strings. An unquoted `yes` or `1.10` turns into a boolean or a number.
- **`{{-`** removes the blank space before it. Without it you get stray empty lines.
- **`toYaml … | nindent N`** inserts a block at the right indentation.

### Check before you ship
```
helm lint ./shop
helm template ./shop -f prod.yaml
```

### Share it
Charts can live in the same registry as your images:
```
helm package ./shop
helm push shop-0.3.0.tgz oci://ghcr.io/acme/charts
helm install shop oci://ghcr.io/acme/charts/shop --version 0.3.0
```

:::commands
helm create shop | Create a starter chart
helm lint ./shop | Check for mistakes
helm template ./shop | Render locally, with no cluster needed
helm install shop ./shop --dry-run --debug | Render and check, without installing
helm dependency update ./shop | Download the charts it depends on
helm package ./shop | Make a .tgz file
helm push shop-0.3.0.tgz oci://ghcr.io/acme/charts | Publish to a registry
:::quiz
? What is the difference between version and appVersion in Chart.yaml?
+ version is the chart's, appVersion is the application's
- version is for Helm, appVersion is for Kubernetes
- They must always be equal
- appVersion is the API version of the templates
! You can fix a template without the application changing.
? Which command shows the final YAML without a cluster?
+ helm template
- helm status
- helm get manifest
- helm history
! get manifest works only on an installed release.
? values.yaml has version: 1.10, and the template prints 1.1. Why?
+ YAML read it as a number
- Helm rounds versions
- The template is missing a loop
- 1.10 is a reserved value
! Quote it in values.yaml: "1.10". Also use | quote in the template.
? What does toYaml .Values.resources | nindent 12 do?
+ Inserts the block as YAML, indented by 12 spaces
- Limits the block to 12 lines
- Deletes 12 characters from each line
- Repeats the block 12 times
! nindent also starts on a new line, which keeps the template readable.
