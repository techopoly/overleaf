# Personal Overleaf server

Overleaf Community Edition with a full TeX Live and "Sign in with Google", limited to the Google accounts you list. HTTPS certificates, updates and nightly backups are included.

## What you need

- **A server**: Ubuntu 24.04 on x86-64 or ARM, at least 2 CPU cores, 4 GB of memory and 40 GB of disk, with ports 80 and 443 open. Oracle Cloud has a free one, see below.
- **A domain name** or subdomain with a DNS `A` record pointing to the server's IP address. Google does not accept bare IP addresses.
- **A Google OAuth client**, created as follows.

### Create a free server on Oracle Cloud

1. Sign up at [oracle.com/cloud/free](https://www.oracle.com/cloud/free/). Choose the home region with care: it cannot be changed, and free servers only exist there.
2. Under **Compute > Instances**, create an instance:
   - Image: **Canonical Ubuntu 24.04**
   - Shape: **Ampere, VM.Standard.A1.Flex**, with 2 OCPUs and 12 GB of memory
   - Networking: create a new virtual cloud network, with a public IPv4 address
   - SSH keys: download the private key, as it is not shown again
   - Boot volume: 100 GB

   Check that the shape and volume are marked "Always Free-eligible". "Out of capacity" means no free servers are available at the moment; try another availability domain or try again later.
3. In the instance's subnet, open the security list and add ingress rules for source `0.0.0.0/0`, protocol TCP, destination ports `80` and `443`.
4. Connect with `ssh -i path/to/private.key ubuntu@SERVER-IP`.

Oracle can reclaim free servers that it considers idle, so keep copies of the backups elsewhere.

### Create the Google OAuth client

1. Open the [Google Cloud console](https://console.cloud.google.com/auth/clients) and create a project.
2. Set up the consent screen: any app name, audience **External**. While the app is in testing, add every Google account that should sign in as a **test user**.
3. Create a client of type **Web application** with this authorised redirect URI, using your own domain:
   `https://tex.example.com/auth/google/callback`
4. Keep the client ID and client secret at hand for the next step.

## Install

On the server, with `YOUR-NAME` replaced by the owner of this repository:

```bash
git clone --depth 1 -b personal https://github.com/YOUR-NAME/overleaf.git
cd overleaf/deploy
sudo ./setup.sh
```

The script asks for the domain, your Google address, and the client ID and secret. It then prints a link for setting a password, which gives you a second way to sign in if Google sign-in is ever unavailable.

## Everyday tasks

| Task | How |
| --- | --- |
| Let someone else in | Add their address to `GOOGLE_LOGIN_ALLOWED_EMAILS` in `deploy/.env` (and as a test user in Google), then run `sudo ./setup.sh` |
| Set or replace your password | Run `sudo ./password-link.sh` and open the link it prints. "Forgot your password?" on the login page does not work, because this server does not send email |
| Update | Change the version in `deploy/Dockerfile` and `deploy/base-arm64.Dockerfile`, push, wait for the build, then run `git pull` and `sudo ./setup.sh` on the server |
| Back up now | `sudo ./backup.sh` |
| Restore | `sudo ./restore.sh /srv/overleaf/backups/DATE` |
| See logs | `sudo docker compose logs`, and `sudo docker compose exec overleaf tail /var/log/overleaf/web.log` |

Removing an address from the list stops new Google sign-ins. It does not end a session that is already open or disable that person's password. To do that, delete the account.

Backups run every night at 03:30 and stop the site for about a minute. The last 7 are kept in `/srv/overleaf/backups` on the same server, so copy them somewhere else regularly, and check now and then that new ones appear. If one is missing, the reason is in `/var/log/overleaf-backup.log`.

## Security

Community Edition does not isolate LaTeX compiles. Anyone who can compile a document can read the server container's files and settings, including the secrets in `.env`. Only let in people you trust, and be careful with `.tex` files from unknown sources.

## How it fits together

- `services/web/modules/google-login`: the sign-in module.
- `deploy/Dockerfile`: adds TeX Live and the module to the official image.
- `deploy/base-arm64.Dockerfile`: the official image rebuilt for ARM, for which Overleaf publishes none.
- `.github/workflows/personal-build.yml`: for both processor types, builds the image, installs it on a test machine, checks it with `deploy/ci/smoke-test.sh`, and publishes it to the GitHub container registry.

No files from upstream Overleaf are changed, so its updates merge without conflicts.

Overleaf is licensed under the [AGPL v3](../LICENSE), and so are these additions. The site footer links to this repository because the licence requires offering the source to the people who use a modified version.
